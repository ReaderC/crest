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
    candidate_private, clipboard_holds_image_or_files, clipboard_holds_unrestorable, clipboard_marked_private, clipboard_text_bytes, first_seen_copy, restore_before, restore_over_nothing, same_copy_text, settle_sequence, terminal_in_front, PrivateCheck, RestoreExpected, TextSize, MAX_CLIPBOARD_TEXT_BYTES,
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
/// its window: the next press waits out the watcher, about a second at most (its 200 ms watch, the
/// first-seen read, the settle and the restore), and then reads a clipboard the watcher has already
/// put back.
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
/// it, so every exit (landed, blocked, aborted, a panic unwinding through the copy, the watcher
/// finishing) leaves the flag as it should be without a clear at each return.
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
/// Not gated on a capture running: a press during one still releases Alt into the
/// window in front, and the mask is what keeps that release from opening its menu;
/// the key is unassigned, so repeating it costs nothing.
#[cfg(windows)]
pub fn mask_alt() {
    let front = unsafe { GetForegroundWindow() };
    if terminal_in_front(front) {
        return;
    }
    if unsafe { GetAsyncKeyState(VK_MENU.0 as i32) } < 0 {
        // Judged again as late as the send allows: the foreground may have
        // moved to a terminal since the check above, where the mask key would
        // clear the selection instead of protecting it.
        let now = unsafe { GetForegroundWindow() };
        if now != front || terminal_in_front(now) {
            return;
        }
        let key = |flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), dwFlags: flags, ..Default::default() } },
        };
        let sent = unsafe { SendInput(&[key(Default::default()), key(KEYEVENTF_KEYUP)], std::mem::size_of::<INPUT>() as i32) };
        if sent == 1 {
            // The mask went down but its release was blocked: let it go, so
            // no key is left held by a half-sent mask.
            unsafe { SendInput(&[key(KEYEVENTF_KEYUP)], std::mem::size_of::<INPUT>() as i32) };
        }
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
/// holds an image, files, the Vault's secret, a private-marked text or other content only text
/// could not be put back over; the card then says to copy by hand. A selection UI Automation
/// could only read imprecisely is never sent as read: it goes through the same copy fallback,
/// and a refusal there answers "imprecise" rather than the gate that refused. The other refusal
/// codes name their cause for the card: "foreground" (the window changed, or the chord was
/// blocked), "vault" (a secret on a timed clear), "clipboard-busy" (the clipboard held,
/// changing, or unreadable at first sight), "private" (the selection's own copy carried a
/// private mark), "clipboard-private" (the text already on the clipboard carries one, so
/// copying over it is refused), beside "terminal", "clipboard",
/// "clipboard-other" and "unconfirmed". Only text is saved and restored on the fallback:
/// rich-text formatting on the clipboard is lost to the copy, as with any Ctrl+C. The restore
/// is marked private (vault.rs), so histories do not record it; the selection itself may still
/// land in one (not Crest's own, see CAPTURING).
#[cfg(windows)]
pub fn capture_selection(uia: bool) -> (String, bool, Option<&'static str>) {
    let lock = CAPTURE_LOCK.lock();
    // The generation is taken under the lock. Taking over CAPTURING here drops any flag a panicked
    // capture left, so a capture that never copies leaves no stale flag behind either; a late-copy
    // watcher cannot be holding the flag at this point, as it keeps the lock until it finishes.
    let generation = CAPTURE_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    CAPTURING.store(0, Ordering::Relaxed);
    let front = unsafe { GetForegroundWindow() };
    let answer = uia_selection(uia);
    // A selection that could only be read imprecisely goes through the copy
    // fallback below and is refused as "imprecise" where that fails.
    let imprecise = matches!(answer, Uia::Imprecise);
    match answer {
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
        // check says nothing about the new window, so nothing is copied there. An imprecise
        // selection takes the same path: the copy is the selection itself, where the direct
        // read could not be trusted to be.
        Uia::Copy | Uia::Imprecise => {
            let result = if unsafe { GetForegroundWindow() } != front {
                (String::new(), false, Some("foreground"))
            } else if terminal_in_front(front) {
                // Ctrl+C there interrupts the running command when nothing is selected (and in a
                // plain console even then); a selection UI Automation could read directly above
                // is still translated, only the simulated copy is refused.
                (String::new(), false, Some("terminal"))
            } else if clipboard_holds_image_or_files() == Some(true) {
                // The fallback saves and restores text only, so copying now would destroy the
                // image or files on the clipboard for good.
                (String::new(), false, Some("clipboard"))
            } else if crate::vault::secret_on_clipboard() {
                // The Vault's secret is cleared after 30 s only while the clipboard sequence
                // is unchanged (vault.rs clear_if_unchanged); restoring it under a new
                // sequence would leave it there for good.
                (String::new(), false, Some("vault"))
            } else if clipboard_holds_unrestorable() == Some(true) {
                // Content in formats that are neither text, a picture nor files is the same
                // shape: `before` would be None and the restore would empty the clipboard
                // over it.
                (String::new(), false, Some("clipboard-other"))
            } else {
                // A clipboard too held to judge here is not refused yet: the
                // gates run again as late as the chord allows (copy_selection),
                // and only a clipboard still held then answers clipboard-busy.
                // The private-mark gate on the old text runs there too, bound
                // to the sequence `before` is read at.
                copy_selection(front.0 as isize, generation, lock)
            };
            if imprecise && result.0.is_empty() {
                // The fallback was refused, or copied nothing: the selection
                // could not be read exactly and could not be copied either,
                // which is the reason the card states, over the gate's own.
                // A password refusal on the retry keeps its own answer: the
                // card must say the field is not read, not that the selection
                // was imprecise.
                (String::new(), result.1, Some("imprecise"))
            } else {
                result
            }
        }
    }
}

#[cfg(windows)]
fn copy_selection(front: isize, generation: u64, lock: CaptureLockGuard) -> (String, bool, Option<&'static str>) {
    // What was on the clipboard before, to put back after. Only a clipboard with no text on it may
    // be restored as empty: a clipboard another process is holding (a manager, Excel) answers
    // ClipboardOccupied, and treating that as "no text" would clear the user's text on the restore.
    // Occupied, or a text that cannot be converted, gives the capture up before anything is sent,
    // answering clipboard-busy; pressing again once the holder lets go works. A text too large
    // to save and put back whole refuses the fallback before it is read, answering
    // clipboard-other: the selection is not copied over what cannot be restored. The sequence
    // is read around the text and must not move between the two: a copy landing in between
    // would make `before` stale, and the restore would overwrite that newer copy with it.
    let mut before = None;
    let mut seq = 0;
    let mut settled = false;
    for _ in 0..3 {
        seq = unsafe { GetClipboardSequenceNumber() };
        match clipboard_text_bytes() {
            TextSize::Bytes(bytes) if bytes > MAX_CLIPBOARD_TEXT_BYTES => {
                return (String::new(), false, Some("clipboard-other"));
            }
            TextSize::Held | TextSize::Unreadable => {
                return (String::new(), false, Some("clipboard-busy"));
            }
            _ => {}
        }
        match arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
            Ok(text) => before = Some(text),
            Err(arboard::Error::ContentNotAvailable) => before = None,
            Err(_) => return (String::new(), false, Some("clipboard-busy")),
        }
        if unsafe { GetClipboardSequenceNumber() } == seq {
            settled = true;
            break;
        }
    }
    if !settled {
        return (String::new(), false, Some("clipboard-busy"));
    }
    // The old text's private marks gate the copy the same way the Vault's secret
    // does: a password manager that copied an entry marked "don't record" clears
    // it on a timer judged by the clipboard sequence, and copying over it, then
    // restoring it under a new sequence, defeats that clear and leaves the entry
    // pasteable. The marks are read at the sequence `before` was read at and the
    // sequence must not move across the read, so the judgement belongs to that
    // content; a marked text arriving later moves the sequence and the late gate
    // below gives the capture up untouched. Ordinary text copied in an InPrivate
    // window carries the mark and is refused the same way, as the mark alone
    // counts as private. A copy made through a browser extension may carry no
    // mark at all; that residue cannot be told from an ordinary copy and stays.
    // The marks that do not refuse are Crest's own where no timed clear runs:
    // a restore's (the text put back by the last capture carries Crest's marks,
    // and refusing over them would break every second press) and a Vault
    // username copy's (vault::restore_on_clipboard, own_private_on_clipboard).
    // Anything else marked refuses as "clipboard-private": the mark is on the
    // text already there, not on the selection, and the card says so.
    // The vault's own secret first, by sequence or by the hash of the text
    // already read: a clipboard manager rewriting the secret copy moves the
    // sequence, and without the hash the secret fell through to the generic
    // marked-text refusal below, naming the wrong reason.
    if crate::vault::secret_text_on_clipboard(seq, before.as_deref().unwrap_or("")) {
        return (String::new(), false, Some("vault"));
    }
    let marked = clipboard_marked_private();
    if unsafe { GetClipboardSequenceNumber() } != seq {
        return (String::new(), false, Some("clipboard-busy"));
    }
    match marked {
        Some(true)
            if !crate::vault::restore_on_clipboard(seq, before.as_deref().unwrap_or(""))
                && !crate::vault::own_private_on_clipboard(seq, before.as_deref().unwrap_or("")) =>
        {
            return (String::new(), false, Some("clipboard-private"));
        }
        None => return (String::new(), false, Some("clipboard-busy")),
        // Unmarked, or marked only by a restore of Crest's own.
        Some(_) => {}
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
    // Why the capture gave up before a copy landed, for the card; a chord already
    // sent still goes to the watcher below, which only restores and never answers.
    let mut refusal: Option<&'static str> = None;
    let mut refused_password = false;
    for attempt in 0..2 {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(100));
        }
        // The chord goes only to the window the check cleared, rechecked before every send: if the
        // foreground moved meanwhile, the check says nothing about the new window, and copying
        // there could take a password the check never saw. Aborting touches nothing on the
        // clipboard; a chord already sent may still land late, which the watcher below puts back.
        if unsafe { GetForegroundWindow() }.0 as isize != front {
            refusal = Some("foreground");
            break;
        }
        if attempt > 0 {
            // Half a second has passed since the check, long enough for focus to move inside the
            // same window, onto a password field the first chord never threatened. The password
            // judgement is cheap next to the wait already spent, so it runs again and only a
            // fresh Copy clears the retry; before the first chord it just ran in capture_selection,
            // and the gap since is the gates below, closed by the foreground and sequence
            // recheck after them. A refusal still leaves the first chord to the watcher, which
            // restores over it if it lands.
            match uia_selection(false) {
                Uia::Copy | Uia::Imprecise => {}
                Uia::Password => {
                    refused_password = true;
                    break;
                }
                Uia::Unconfirmed => {
                    refusal = Some("unconfirmed");
                    break;
                }
                _ => break,
            }
            if unsafe { GetForegroundWindow() }.0 as isize != front {
                refusal = Some("foreground");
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
                refusal = Some("clipboard-busy");
            }
            break;
        }
        // As in capture_selection, rechecked as late as the send allows: the Vault's
        // secret and content that cannot be put back must not be copied over, whenever
        // they arrived, and a clipboard too held to judge is refused as busy rather
        // than read as holding an image.
        let gate = if crate::vault::secret_on_clipboard() {
            Some("vault")
        } else {
            match (clipboard_holds_image_or_files(), clipboard_holds_unrestorable()) {
                (Some(true), _) => Some("clipboard"),
                (_, Some(true)) => Some("clipboard-other"),
                (None, _) | (_, None) => Some("clipboard-busy"),
                _ => None,
            }
        };
        if let Some(code) = gate {
            refusal = Some(code);
            foreign = !sent_once;
            break;
        }
        // The gates opened the clipboard twice; the foreground and the sequence
        // are judged once more after them, immediately before the chord, so it
        // cannot go to a window the check never cleared or over a copy that
        // arrived while the gates ran.
        if unsafe { GetForegroundWindow() }.0 as isize != front {
            refusal = Some("foreground");
            break;
        }
        if unsafe { GetClipboardSequenceNumber() } != seq {
            if sent_once {
                landed = true;
            } else {
                foreign = true;
                refusal = Some("clipboard-busy");
            }
            break;
        }
        let chord = ctrl_c();
        let sent = unsafe { SendInput(&chord, std::mem::size_of::<INPUT>() as i32) } as usize;
        if sent < 12 {
            // Blocked before the C went down (UIPI, a higher-integrity window
            // in front; the C down is the chord's twelfth key): no copy was
            // triggered this time. Whatever part of the chord was inserted is
            // let go, so no Ctrl is left held. With no chord sent at all there
            // is nothing to wait for; after one, it may still land.
            if sent > 0 {
                release_chord_keys();
            }
            refusal = Some("foreground");
            break;
        }
        // The C went down, so the copy is triggered however much of the chord
        // after it was blocked; a part-sent chord is let go and then waited
        // for like a whole one, never read as "nothing was pressed".
        sent_once = true;
        if sent < chord.len() {
            release_chord_keys();
        }
        if crate::clipboard::wait_for(Duration::from_millis(400), || unsafe { GetClipboardSequenceNumber() } != seq) {
            // Any increase is taken for this capture's copy, however many steps: some apps write
            // the clipboard in two rounds (text, then rich formats, as WeChat does), and the
            // sequence moves once per round. A manual copy inside this same window cannot be
            // told from that second round; that residue is accepted, as with the late-copy
            // watcher below. The candidate is fixed at first sight and the settle after it
            // lets the second round finish before the marks are judged and the restore runs.
            landed = true;
            break;
        }
    }
    if !landed {
        if !sent_once || foreign {
            return (String::new(), refused_password, refusal);
        }
        // A slow app may still deliver the copy after this. Watch briefly off-thread: a sequence
        // move within that window is taken for ours and put back once the sequence settles,
        // however many steps it moved, as an app writing in two rounds moves it twice for one
        // copy. Anything later cannot be told from the user's own copy, and overwriting that
        // would be worse than leaving a late selection behind. The window is 200 ms, kept that
        // short because every millisecond of it is a span in which the user's own manual copy
        // is indistinguishable from the late one and would be put back over; inside 200 ms that
        // residue remains and is accepted. The watcher keeps the capture lock (and the
        // CAPTURING guard) until it finishes, so the next press cannot start a round whose
        // `before` is this round's selection, nor clear this round's flag: it waits out the
        // window and the settle and restore after a move, about a second at most, on its own
        // thread. No foreground recheck here, as on the main path: the restore judges content,
        // and abandoning it because the user switched windows during the settle would leave
        // the selection on the clipboard for no gain; the Vault's secret is still judged,
        // inside the restore itself.
        thread::spawn(move || {
            let _lock = lock;
            let _guard = guard;
            let landed = crate::clipboard::wait_for(Duration::from_millis(200), || unsafe { GetClipboardSequenceNumber() } != seq);
            if landed {
                // The expected copy is fixed from what is there as the change is first seen, not
                // from whatever a long settle ends on: a copy the user makes during the settle is
                // then a different content and the restore leaves it alone. The settle itself is
                // short (only the second round of a two-round copy is waited for), so the span
                // in which a manual copy can be taken for the late one stays near the 200 ms.
                // Retried briefly: the sequence moves before the text is always readable, and a
                // clipboard held at first sight must not abandon the restore with the selection
                // left to be recorded as the user's own copy.
                match first_seen_copy(Duration::from_millis(200)) {
                    // Nothing readable: the chord cleared the clipboard, and
                    // putting `before` back over nothing covers no copy of
                    // the user's (restore_over_nothing re-judges that).
                    None => restore_over_nothing(before.as_deref()),
                    Some(expected) => {
                        // The quiet answer is not needed here: the restore
                        // re-judges the content over its own window either way.
                        let _ = settle_sequence(Duration::from_millis(300));
                        restore_before(before.as_deref(), expected);
                    }
                }
            }
        });
        return (String::new(), refused_password, refusal);
    }
    // Fix the candidate as the copy is first seen, before any settle: the settle only lets a
    // second round (rich formats after the text, a trailing newline, the private marks) finish
    // so the judgements after it see the whole copy; it never re-decides what the copy was
    // beyond that round's trailing whitespace. A copy the user makes during the settle is then
    // a different content, neither translated (the candidate stands) nor put back over
    // (restore_before leaves a different content alone). A clipboard that never goes quiet
    // inside the cap still gets its candidate restored over if it is still there, rather than
    // being left with the selection on it, but the candidate is not translated: its marks may
    // still be in flight. When nothing could be fixed at first sight, the translation is given
    // up and only an empty clipboard is restored over (below).
    let mut candidate = first_seen_copy(Duration::from_millis(200));
    // The private marks are judged on the candidate content itself
    // (candidate_private), while the copy is the clipboard's content and before
    // the restore puts `before` back over them: a marked copy (a password
    // manager's entry) is refused whatever the focus check said. Judged before
    // the settle and again after it, as an app writing in two rounds may put
    // the marks in the second one; a candidate already marked at first sight
    // stays refused even if the clipboard is copied over meanwhile, and a
    // candidate no longer there after the settle is refused too, as its marks
    // can no longer be told.
    let mut private = matches!(&candidate, Some(RestoreExpected::Text(text)) if matches!(candidate_private(text), PrivateCheck::Private));
    let (_, quiet) = settle_sequence(Duration::from_millis(250));
    let mut refusal: Option<&'static str> = None;
    match &mut candidate {
        Some(RestoreExpected::Text(text)) => {
            // The second round may have changed the text by trailing
            // whitespace alone: that settled text is the candidate, for the
            // translation and the restore alike, rather than the first
            // round's. Anything more is a different content and is not adopted.
            if let Ok(current) = arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
                if current != *text && same_copy_text(text, &current) {
                    *text = current;
                }
            }
            if !private {
                match candidate_private(text) {
                    PrivateCheck::Private | PrivateCheck::Replaced(true) => private = true,
                    PrivateCheck::Clear => {
                        if !quiet {
                            refusal = Some("clipboard-busy");
                        }
                    }
                    PrivateCheck::Replaced(false) | PrivateCheck::Busy => {
                        refusal = Some("clipboard-busy");
                    }
                }
            }
        }
        Some(RestoreExpected::Oversize { bytes, seq: fixed_seq, .. }) => {
            // Only the bounded head could be returned, for the over-long card,
            // and only while it is still the marked-or-not content it was
            // fixed from: the marks, the size and the sequence are judged
            // together, as the whole text is never read to bind them by.
            let judged_seq = unsafe { GetClipboardSequenceNumber() };
            let marked = clipboard_marked_private();
            let same_size = matches!(clipboard_text_bytes(), TextSize::Bytes(current) if current == *bytes);
            if judged_seq != *fixed_seq
                || unsafe { GetClipboardSequenceNumber() } != judged_seq
                || !same_size
            {
                refusal = Some("clipboard-busy");
            } else {
                match marked {
                    Some(true) => private = true,
                    None => refusal = Some("clipboard-busy"),
                    Some(false) if !quiet => refusal = Some("clipboard-busy"),
                    Some(false) => {}
                }
            }
        }
        _ => {}
    }
    if crate::vault::secret_on_clipboard() {
        // The Vault's secret landed during the copy window: restoring over it would leave
        // it on the clipboard past its 30 s clear, so nothing is put back and nothing is
        // translated, and the card names the Vault rather than a private mark in general.
        return (String::new(), false, Some("vault"));
    }
    let (text, expected) = match candidate {
        // One past the tool's limit, as the direct read caps it: the frontend only needs to
        // know the selection is over-long, not to carry the whole of it. The candidate itself
        // is moved into the restore judgement, never cloned whole.
        Some(RestoreExpected::Text(text)) => (text.chars().take(5001).collect(), RestoreExpected::Text(text)),
        Some(RestoreExpected::Oversize { bytes, prefix, seq }) => {
            (prefix.chars().take(5001).collect(), RestoreExpected::Oversize { bytes, prefix, seq })
        }
        Some(RestoreExpected::Files) => (String::new(), RestoreExpected::Files),
        Some(RestoreExpected::Picture) => (String::new(), RestoreExpected::Picture),
        // Nothing readable at first sight: no candidate was fixed, so nothing here can be
        // told from a copy the user made during the settle. Reading the clipboard now and
        // adopting what is there would translate that copy and then put `before` back over
        // it, the exact absorption the first-seen snapshot exists to prevent. The capture
        // gives up the translation, answering clipboard-busy. The settle above has already
        // run, so a second round still in flight is not left to land after CAPTURING clears.
        None => {
            // But an empty clipboard is not a copy to protect: the chord landed and
            // cleared it (WeChat's first round can leave only empty text), and leaving
            // it empty loses what was there before. restore_over_nothing puts `before`
            // back only where nothing readable is there at the judged sequence.
            restore_over_nothing(before.as_deref());
            return (String::new(), false, Some("clipboard-busy"));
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
    if let Some(code) = refusal {
        return (String::new(), false, Some(code));
    }
    if nothing_to_translate {
        return (String::new(), false, None);
    }
    // The guard clears CAPTURING on drop.
    (text, false, None)
}

/// Lets go of every key a part-sent chord may have left held: the mask, C and
/// Ctrl. Releasing a key that was never inserted is harmless.
#[cfg(windows)]
fn release_chord_keys() {
    let key = |vk: VIRTUAL_KEY| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: KEYEVENTF_KEYUP, ..Default::default() } },
    };
    let keys = [key(VIRTUAL_KEY(0xE8)), key(VK_C), key(VK_CONTROL)];
    unsafe { SendInput(&keys, std::mem::size_of::<INPUT>() as i32) };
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
