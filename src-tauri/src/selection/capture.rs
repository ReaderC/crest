//! Capturing the selected text: one capture at a time, UI Automation first, the
//! simulated copy as the fallback, and the old clipboard text put back after.

use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(windows)]
use std::sync::Mutex;
#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::Duration;

#[cfg(windows)]
use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_C, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

#[cfg(windows)]
use super::guard::{
    clipboard_holds_image_or_files, clipboard_holds_unrestorable, copied_is_private, first_seen_copy, restore_before, settle_sequence, terminal_in_front, RestoreExpected,
};
#[cfg(windows)]
use super::uia::{uia_selection, Uia};

/// One capture at a time: a repeated shortcut must not interleave two save-copy-restore rounds, whose
/// "old text" would then be the first round's selection, left on the clipboard at the end.
#[cfg(windows)]
static CAPTURE_LOCK: CaptureLock = CaptureLock::new();

/// The capture lock, hand-rolled over a flag and a condvar instead of a plain `Mutex<()>`: the
/// late-copy watcher has to keep the lock on its own thread (copy_selection), and a std
/// `MutexGuard` is not `Send`, so it cannot move into that thread. This guard holds only a
/// `&'static` reference to the lock, which is `Send`, and dropping it (on the capture thread,
/// on the watcher thread, or while unwinding a panic) frees the lock and wakes the next press.
/// Poison is taken through `into_inner` everywhere: a panicked capture must not wedge every
/// later press behind a poisoned flag.
#[cfg(windows)]
struct CaptureLock {
    taken: Mutex<bool>,
    free: std::sync::Condvar,
}

#[cfg(windows)]
struct CaptureLockGuard {
    lock: &'static CaptureLock,
}

#[cfg(windows)]
impl CaptureLock {
    const fn new() -> Self {
        Self { taken: Mutex::new(false), free: std::sync::Condvar::new() }
    }

    fn lock(&'static self) -> CaptureLockGuard {
        let mut taken = self.taken.lock().unwrap_or_else(|e| e.into_inner());
        while *taken {
            taken = self.free.wait(taken).unwrap_or_else(|e| e.into_inner());
        }
        *taken = true;
        CaptureLockGuard { lock: self }
    }
}

#[cfg(windows)]
impl Drop for CaptureLockGuard {
    fn drop(&mut self) {
        let mut taken = self.lock.taken.lock().unwrap_or_else(|e| e.into_inner());
        *taken = false;
        self.lock.free.notify_one();
    }
}

/// While a capture's simulated copy is on the clipboard, Crest's own history poll (spawn) records nothing:
/// the selection is not a copy the user made. Other histories (Win+V, cloud) may still take it: only the
/// app in front decides what its copy carries, and no private mark can be added to it from here. The value
/// is the generation of the capture that owns the flag, 0 when idle: its owner may clear only its own
/// generation, never a newer capture's flag, and a newer capture takes the flag over at its start so a
/// panicked owner cannot leave it set (which would silence the history poll for good). A late-copy
/// watcher keeps CAPTURE_LOCK until it is done (copy_selection), so no newer capture can start inside
/// its window and supersede it: the next press waits out the watcher's 200 ms at most, and then reads
/// a clipboard the watcher has already put back.
static CAPTURING: AtomicU64 = AtomicU64::new(0);

/// Whether a capture owns the clipboard window now, from before its Ctrl+C until
/// the old text is put back (the late-copy watcher included): the history poll
/// (clipboard.rs) steps over it, as the selection is not a copy the user made.
pub(crate) fn is_capturing() -> bool {
    CAPTURING.load(Ordering::Relaxed) != 0
}
/// Which capture owns CAPTURING: only that generation's guard may clear the flag.
#[cfg(windows)]
static CAPTURE_GEN: AtomicU64 = AtomicU64::new(0);

/// Owns CAPTURING for one generation: dropping it clears the flag only while that generation still owns
/// it, so every exit (landed, blocked, aborted, a panic unwinding through the copy, the watcher being
/// superseded) leaves the flag as it should be without a clear at each return.
#[cfg(windows)]
struct CapturingGuard(u64);

#[cfg(windows)]
impl Drop for CapturingGuard {
    fn drop(&mut self) {
        let _ = CAPTURING.compare_exchange(self.0, 0, Ordering::Relaxed, Ordering::Relaxed);
    }
}

/// The menu mask key (see `ctrl_c`), sent the moment the shortcut fires while Alt is still held:
/// the shortcut's own key is consumed, so without it the Alt release that follows looks like Alt
/// alone and a browser opens its menu, moving focus off the page before the selection is read.
/// A terminal is the exception: it has no menu bar for Alt to open, and it clears its selection
/// on key input: the mask key itself would erase the very selection the direct read is about
/// to take (Windows Terminal's TermControl exposes it perfectly well until a key arrives).
#[cfg(windows)]
pub fn mask_alt() {
    if terminal_in_front(unsafe { GetForegroundWindow() }) {
        return;
    }
    if unsafe { GetAsyncKeyState(VK_MENU.0 as i32) } < 0 {
        let key = |flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), dwFlags: flags, ..Default::default() } },
        };
        unsafe { SendInput(&[key(Default::default()), key(KEYEVENTF_KEYUP)], std::mem::size_of::<INPUT>() as i32) };
    }
}

/// The selected text in the app in front, for translating it (shell.rs), whether it sits in a password
/// field, and why it was refused when that could not be told apart. First UI Automation reads the
/// selection directly, leaving the clipboard alone; where no pattern answers but the focused
/// element confirms it is no password field, Ctrl+C is the fallback, then the old text goes back.
/// A window/pane frame with no pattern answering is refused instead (uia_read): that shape is an
/// embedded terminal as often as a self-drawn app like WeChat, which loses the copy path for now. "" when nothing was selected or the app would not
/// copy. A password field is refused either way (read or copied, never), and so is a field whose
/// password state UI Automation cannot confirm (a timeout, a failed query): refusing a translation is
/// recoverable, sending a password to a provider is not. The simulated copy itself is refused (#280)
/// in a terminal or console, where Ctrl+C interrupts instead of copying, and while the clipboard
/// holds an image, files, the Vault's secret or other content only text could not be put back
/// over; the card then says to copy by
/// hand. Only text is saved and restored on the fallback: rich-text formatting on the clipboard is
/// lost to the copy, as with any Ctrl+C. The restore is marked private (vault.rs), so histories do
/// not record it; the selection itself may still land in one (not Crest's own, see CAPTURING).
#[cfg(windows)]
pub fn capture_selection(uia: bool) -> (String, bool, Option<&'static str>) {
    let lock = CAPTURE_LOCK.lock();
    // The generation is taken under the lock. Taking over CAPTURING here drops any flag a panicked
    // capture left, so a capture that never copies leaves no stale flag behind either; a late-copy
    // watcher cannot be holding the flag at this point, as it keeps the lock until it finishes.
    let generation = CAPTURE_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    CAPTURING.store(0, Ordering::Relaxed);
    let front = unsafe { GetForegroundWindow() };
    match uia_selection(uia) {
        Uia::Text(text) => (text, false, None),
        // UI Automation positively said nothing is selected: answer at once instead of simulating a
        // copy and waiting out its timeout (twice, with the retry) to learn the same thing. In a
        // terminal that answer is not trusted as "nothing selected": a visual selection there is
        // often not exposed as a text range at all, so the degenerate range says nothing about
        // what the user marked, and the copy fallback is refused there anyway. The card then
        // says the terminal is not copied from and to copy by hand, which is true either way.
        // A classic console never answers the password question, so it arrives as
        // Unconfirmed; the terminal card is the true reason there, not the password one.
        Uia::Empty | Uia::Unconfirmed if terminal_in_front(front) => (String::new(), false, Some("terminal")),
        Uia::Empty => (String::new(), false, None),
        Uia::Password => (String::new(), true, None),
        Uia::Unconfirmed => (String::new(), false, Some("unconfirmed")),
        // The copy goes to the window the check just cleared: if the foreground changed meanwhile, the
        // check says nothing about the new window, so nothing is copied there.
        Uia::Copy => {
            if unsafe { GetForegroundWindow() } != front {
                (String::new(), false, Some("unconfirmed"))
            } else if terminal_in_front(front) {
                // Ctrl+C there interrupts the running command when nothing is selected (and in a
                // plain console even then); a selection UI Automation could read directly above
                // is still translated, only the simulated copy is refused.
                (String::new(), false, Some("terminal"))
            } else if clipboard_holds_image_or_files() {
                // The fallback saves and restores text only, so copying now would destroy the
                // image or files on the clipboard for good.
                (String::new(), false, Some("clipboard"))
            } else if crate::vault::secret_on_clipboard() || clipboard_holds_unrestorable() {
                // The Vault's secret is cleared after 30 s only while the clipboard sequence
                // is unchanged (vault.rs clear_if_unchanged); restoring it under a new
                // sequence would leave it there for good. Content in formats that are
                // neither text, a picture nor files is the same shape: `before` would be
                // None and the restore would empty the clipboard over it.
                (String::new(), false, Some("clipboard-other"))
            } else {
                copy_selection(front.0 as isize, generation, lock)
            }
        }
    }
}

#[cfg(windows)]
fn copy_selection(front: isize, generation: u64, lock: CaptureLockGuard) -> (String, bool, Option<&'static str>) {
    // What was on the clipboard before, to put back after. Only a clipboard with no text on it may
    // be restored as empty: a clipboard another process is holding (a manager, Excel) answers
    // ClipboardOccupied, and treating that as "no text" would clear the user's text on the restore.
    // Occupied, or a text that cannot be converted, gives the capture up before anything is sent;
    // the card says nothing was selected, which is wrong in detail but leaves the clipboard alone,
    // and pressing again once the holder lets go works. The sequence is read around the text and
    // must not move between the two: a copy landing in between would make `before` stale, and the
    // restore would overwrite that newer copy with it.
    let mut before = None;
    let mut seq = 0;
    let mut settled = false;
    for _ in 0..3 {
        seq = unsafe { GetClipboardSequenceNumber() };
        match arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
            Ok(text) => before = Some(text),
            Err(arboard::Error::ContentNotAvailable) => before = None,
            Err(_) => return (String::new(), false, None),
        }
        if unsafe { GetClipboardSequenceNumber() } == seq {
            settled = true;
            break;
        }
    }
    if !settled {
        return (String::new(), false, None);
    }
    // `front` is the window the password check cleared, as an integer: the late-copy watcher below
    // takes it to another thread, and HWND is not Send.
    CAPTURING.store(generation, Ordering::Relaxed);
    let guard = CapturingGuard(generation);
    // The shortcut's own keys are often still physically held when this runs, and a synthetic chord
    // sent into that state can be swallowed by the app in front (a browser selection then reads as
    // "nothing selected"). One retry with a clean chord covers it; a second copy of the same
    // selection is harmless.
    let mut landed = false;
    let mut sent_once = false;
    // A clipboard change before a chord is sent is a copy this capture did not make: the capture
    // gives up and leaves that copy where its maker put it. After a chord, the sequence may move
    // more than one step for this capture's own copy (below), so no step count is foreign there.
    let mut foreign = false;
    for attempt in 0..2 {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(100));
        }
        // The chord goes only to the window the check cleared, rechecked before every send: if the
        // foreground moved meanwhile, the check says nothing about the new window, and copying
        // there could take a password the check never saw. Aborting touches nothing on the
        // clipboard; a chord already sent may still land late, which the watcher below puts back.
        if unsafe { GetForegroundWindow() }.0 as isize != front {
            break;
        }
        if attempt > 0 {
            // Half a second has passed since the check, long enough for focus to move inside the
            // same window, onto a password field the first chord never threatened. The password
            // judgement is cheap next to the wait already spent, so it runs again and only a
            // fresh Copy clears the retry; before the first chord it just ran in capture_selection,
            // and the foreground recheck above covers the gap since. A refusal still leaves the
            // first chord to the watcher, which restores over it if it lands.
            if !matches!(uia_selection(false), Uia::Copy) {
                break;
            }
            if unsafe { GetForegroundWindow() }.0 as isize != front {
                break;
            }
        }
        // The clipboard gates again, as late as the send allows, on the retry as on the first
        // chord: the sequence must still be the one `before` was read at, and no image or files
        // may have arrived meanwhile, which only text could be put back over. A change before any
        // chord was sent is a copy this capture did not make, and it gives up untouched. A change
        // after the first chord is that chord landing late (the retry's sleep and password check
        // give it a few hundred milliseconds to do so): it is this capture's copy, read and put
        // back below, not a foreign copy to abandon with the selection left on the clipboard.
        if unsafe { GetClipboardSequenceNumber() } != seq {
            if sent_once {
                landed = true;
            } else {
                foreign = true;
            }
            break;
        }
        if clipboard_holds_image_or_files() || crate::vault::secret_on_clipboard() || clipboard_holds_unrestorable() {
            // As in capture_selection, rechecked as late as the send allows: the Vault's
            // secret and content that cannot be put back must not be copied over, whenever
            // they arrived.
            foreign = !sent_once;
            break;
        }
        let chord = ctrl_c();
        let sent = unsafe { SendInput(&chord, std::mem::size_of::<INPUT>() as i32) };
        if (sent as usize) < chord.len() {
            // Blocked (UIPI, a higher-integrity window in front): nothing was pressed this time.
            // With no chord sent at all there is nothing to wait for; after one, it may still land.
            break;
        }
        sent_once = true;
        if crate::clipboard::wait_for(Duration::from_millis(400), || unsafe { GetClipboardSequenceNumber() } != seq) {
            // Any increase is taken for this capture's copy, however many steps: some apps write
            // the clipboard in two rounds (text, then rich formats, as WeChat does), and the
            // sequence moves once per round. A manual copy inside this same window cannot be
            // told from that second round; that residue is accepted, as with the late-copy
            // watcher below. The read waits for the sequence to settle first (below), so the
            // text and the restore both see the final round, not an intermediate one.
            landed = true;
            break;
        }
    }
    if !landed {
        if !sent_once || foreign {
            return (String::new(), false, None);
        }
        // A slow app may still deliver the copy after this. Watch briefly off-thread: a sequence
        // move within that window, with the same window in front, is taken for ours and put
        // back once the sequence settles, however many steps it moved, as an app writing in
        // two rounds moves it twice for one copy. Anything later cannot be told from the user's
        // own copy, and overwriting that would be worse than leaving a late selection behind.
        // The window is 200 ms, kept that short because every millisecond of it is a span in
        // which the user's own manual copy is indistinguishable from the late one and would be
        // put back over; inside 200 ms that residue remains and is accepted. The watcher keeps
        // the capture lock (and the CAPTURING guard) until it finishes, so the next press cannot
        // start a round whose `before` is this round's selection, nor clear this round's flag:
        // it waits out the window (and the short settle after a move) instead, on its own thread.
        thread::spawn(move || {
            let _lock = lock;
            let _guard = guard;
            let landed = crate::clipboard::wait_for(Duration::from_millis(200), || unsafe { GetClipboardSequenceNumber() } != seq);
            if landed && unsafe { GetForegroundWindow() }.0 as isize == front {
                // The expected copy is fixed from what is there as the change is first seen, not
                // from whatever a long settle ends on: a copy the user makes during the settle is
                // then a different content and the restore leaves it alone. The settle itself is
                // short (only the second round of a two-round copy is waited for), so the span
                // in which a manual copy can be taken for the late one stays near the 200 ms.
                // Retried briefly: the sequence moves before the text is always readable, and a
                // clipboard held at first sight must not abandon the restore with the selection
                // left to be recorded as the user's own copy.
                let expected = first_seen_copy(Duration::from_millis(200));
                if expected.is_none() && unsafe { GetForegroundWindow() }.0 as isize == front
                    && !crate::vault::secret_on_clipboard() && !clipboard_holds_unrestorable() {
                    if let Some(before) = before.as_deref().filter(|b| !b.is_empty()) {
                        let _ = crate::vault::copy_private(before, false);
                    }
                }
                if let Some(expected) = expected {
                    let _ = settle_sequence(Duration::from_millis(300));
                    if unsafe { GetForegroundWindow() }.0 as isize == front && !crate::vault::secret_on_clipboard() {
                        restore_before(before.as_deref(), expected);
                    }
                }
            }
        });
        return (String::new(), false, None);
    }
    // Fix the candidate as the copy is first seen, before any settle: the settle only lets a
    // second round (rich formats after the text) finish so the restore is not overwritten by a
    // round still in flight; it never re-decides what the copy was. A copy the user makes during
    // the settle is then a different content, neither translated (the candidate stands) nor put
    // back over (restore_before leaves a different content alone). A clipboard that never goes
    // quiet inside the cap still gets its candidate restored over if it is still there, rather
    // than being left with the selection on it. When nothing could be fixed at first sight,
    // both the translation and the restore are given up (below).
    let candidate = first_seen_copy(Duration::from_millis(200));
    // The private marks are read while the copy is the clipboard's content, before the
    // restore puts `before` back over them: a marked copy (a password manager's entry)
    // is refused whatever the focus check said. Read again after the settle when the
    // candidate text is still what is there, as an app writing in two rounds may put
    // the marks in the second one.
    let mut private = matches!(candidate, Some(RestoreExpected::Text(_))) && copied_is_private();
    let _ = settle_sequence(Duration::from_millis(250));
    if !private && matches!(candidate, Some(RestoreExpected::Text(_))) {
        // Read again after the settle whether or not the text still matches the candidate:
        // a second round may change the text (a trailing newline) and add the marks with
        // it, and the first round's text is then no safer to send. A private copy the user
        // made during the settle refuses the translation too (recoverable, unlike sending
        // a marked secret), and the restore below leaves that copy alone either way.
        private = copied_is_private();
    }
    if crate::vault::secret_on_clipboard() {
        // The Vault's secret landed during the copy window: restoring over it would leave
        // it on the clipboard past its 30 s clear, so nothing is put back and nothing is
        // translated. The card is the private one: the secret is marked not to be recorded,
        // and no password field was involved.
        return (String::new(), false, Some("private"));
    }
    let (text, expected) = match candidate {
        Some(RestoreExpected::Text(text)) => (text.clone(), RestoreExpected::Text(text)),
        Some(RestoreExpected::Files) => (String::new(), RestoreExpected::Files),
        Some(RestoreExpected::Picture) => (String::new(), RestoreExpected::Picture),
        // Nothing readable at first sight: no candidate was fixed, so nothing here can be
        // told from a copy the user made during the settle. Reading the clipboard now and
        // adopting what is there would translate that copy and then put `before` back over
        // it, the exact absorption the first-seen snapshot exists to prevent. The capture
        // gives up instead: no translation, and no restore either, as there is no fixed
        // content to judge a restore against and putting `before` back blind could cover
        // the user's own copy. The clipboard is left as it stands; an empty copy may have
        // cleared it, which pressing again after copying afresh repairs, where overwriting
        // a fresh copy would not be repairable. The settle above has already run, so a
        // second round still in flight is not left to land after CAPTURING clears.
        None => {
            // But an empty clipboard is not a copy to protect: the chord landed and
            // cleared it (WeChat's first round can leave only empty text), and leaving
            // it empty loses what was there before. With nothing readable on it now,
            // putting `before` back covers nothing of the user's.
            if first_seen_copy(Duration::from_millis(50)).is_none() && !crate::vault::secret_on_clipboard() && !clipboard_holds_unrestorable() {
                if let Some(before) = before.as_deref().filter(|b| !b.is_empty()) {
                    let _ = crate::vault::copy_private(before, false);
                }
            }
            return (String::new(), false, None);
        }
    };
    let nothing_to_translate = matches!(expected, RestoreExpected::Files | RestoreExpected::Picture);
    // Back what was there before ("" clears it when there was no text), judged by content over a
    // short window rather than by the sequence value alone (restore_before): a clipboard manager
    // rewriting the copy's formats moves the sequence again, and the restore must not be skipped
    // for that, nor overwrite a different copy the user made meanwhile.
    restore_before(before.as_deref(), expected);
    if private {
        // Refused, with its own card: the app asked for this text not to be recorded
        // (a private mark), which is not the same as a password field. Ordinary text
        // in an InPrivate window carries the mark too, and counts as private all the same.
        return (String::new(), false, Some("private"));
    }
    if nothing_to_translate {
        return (String::new(), false, None);
    }
    // One past the tool's limit, as the direct read caps it: the frontend only needs to know
    // the selection is over-long, not to carry the whole of it. The guard clears CAPTURING on drop.
    (text.chars().take(5001).collect(), false, None)
}

/// Ctrl+C, with every modifier let go first (Ctrl included), so the chord is clean even while the
/// shortcut's keys are still physically held: held Alt or Shift would turn it into another
/// combination in the app in front. First a harmless key (VK 0xE8, unassigned; AutoHotkey's menu
/// mask): Windows activates the menu bar when Alt is released with nothing else pressed in between,
/// which in a browser steals focus from the page and drops the selection before the copy lands; the
/// mask key counts as that something else, so neither the synthetic Alt release nor the user's
/// physical one afterwards opens a menu.
#[cfg(windows)]
fn ctrl_c() -> [INPUT; 14] {
    let key = |vk: VIRTUAL_KEY, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: flags, ..Default::default() } },
    };
    [
        key(VIRTUAL_KEY(0xE8), Default::default()),
        key(VIRTUAL_KEY(0xE8), KEYEVENTF_KEYUP),
        // Both sides of every modifier by name: lifting a generic key alone does not
        // always lift a specific left or right modifier still physically held.
        key(VK_LMENU, KEYEVENTF_KEYUP),
        key(VK_RMENU, KEYEVENTF_KEYUP),
        key(VK_LSHIFT, KEYEVENTF_KEYUP),
        key(VK_RSHIFT, KEYEVENTF_KEYUP),
        key(VK_LWIN, KEYEVENTF_KEYUP),
        key(VK_RWIN, KEYEVENTF_KEYUP),
        key(VK_LCONTROL, KEYEVENTF_KEYUP),
        key(VK_RCONTROL, KEYEVENTF_KEYUP),
        key(VK_CONTROL, Default::default()),
        key(VK_C, Default::default()),
        key(VK_C, KEYEVENTF_KEYUP),
        key(VK_CONTROL, KEYEVENTF_KEYUP),
    ]
}
