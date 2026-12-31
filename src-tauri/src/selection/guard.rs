//! The guards around the simulated copy: what must not be copied over, what must
//! not be copied from, and putting the old clipboard text back afterwards. The
//! formats judged here are the standard picture formats (CF_BITMAP, CF_TIFF,
//! CF_DIB, CF_DIBV5) and the registered PNG, image/png and JFIF formats, the
//! file formats (CF_HDROP and the virtual-file FileGroupDescriptorW,
//! FileGroupDescriptor and FileContents), and the other unrestorable standard
//! formats CF_WAVE and CF_ENHMETAFILE.

#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::core::{w, PCWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::HGLOBAL;
#[cfg(windows)]
use windows::Win32::System::DataExchange::{
    CloseClipboard, CountClipboardFormats, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
};
#[cfg(windows)]
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

/// The largest clipboard text the copy fallback will save, judge and put back,
/// in CF_UNICODETEXT bytes. Far above the history's own text limit, as a
/// restore must handle text the history would not keep; it only refuses the
/// pathological whole-document copy whose reading, comparing and rewriting
/// would stall the capture. A `before` over it refuses the fallback before
/// anything is copied; a candidate over it is restored over by size, without
/// being read whole (RestoreExpected::Oversize).
#[cfg(windows)]
pub(super) const MAX_CLIPBOARD_TEXT_BYTES: usize = 8 * 1024 * 1024;

/// One clipboard format is present. Asked without opening the clipboard, as
/// the restore and first-seen judgements do: the format list answers while
/// another process holds the clipboard, where OpenClipboard would fail.
#[cfg(windows)]
fn format_available(format: u32) -> bool {
    format != 0 && unsafe { IsClipboardFormatAvailable(format) }.is_ok()
}

#[cfg(windows)]
fn any_registered_format(names: &[PCWSTR]) -> bool {
    names.iter().any(|&name| format_available(unsafe { RegisterClipboardFormatW(name) }))
}

/// A picture format, standard or registered: a screenshot copy may carry only
/// the registered PNG, and some apps offer image/png or JFIF beside text.
#[cfg(windows)]
fn holds_picture_format() -> bool {
    [2u32, 6, 8, 17].iter().any(|&format| format_available(format))
        || any_registered_format(&[w!("PNG"), w!("image/png"), w!("JFIF")])
}

/// A file format: CF_HDROP, or the virtual-file formats an Outlook attachment
/// copy carries beside the file name as text.
#[cfg(windows)]
fn holds_file_format() -> bool {
    format_available(15)
        || any_registered_format(&[w!("FileGroupDescriptorW"), w!("FileGroupDescriptor"), w!("FileContents")])
}

/// The other standard formats only text could not be put back over: CF_WAVE
/// and CF_ENHMETAFILE.
#[cfg(windows)]
fn holds_other_format() -> bool {
    [12u32, 14].iter().any(|&format| format_available(format))
}

/// Whether the clipboard holds an image or files: the simulated copy must not
/// overwrite them, as only the old text could be put back. Checked as late as
/// the copy itself allows; a copy the user makes in the moment between is the
/// one residue, and it is theirs to have just made. Text beside an image (a
/// browser copy carrying both) is refused too: the image is the part that
/// cannot be restored. `None` is the clipboard being held by another process,
/// told apart from holding nothing: at a gate the caller refuses as busy or
/// lets the later gate decide, and in the restore it retries, where reading
/// "held" as "a new image copy" would abandon the restore mid-rewrite.
#[cfg(windows)]
pub(super) fn clipboard_holds_image_or_files() -> Option<bool> {
    unsafe {
        OpenClipboard(None).ok()?;
        let holds = holds_picture_format() || holds_file_format() || holds_other_format();
        let _ = CloseClipboard();
        Some(holds)
    }
}

/// Whether the clipboard holds content in formats that are neither text, a
/// picture nor files: no text format at all, but something there. The fallback
/// saves and restores text only, so `before` would be None and the restore
/// would empty the clipboard over content it cannot put back. Text beside
/// other formats is not this: the text is restored and only the formatting is
/// lost, as with any Ctrl+C, which the settings line states. `None` is the
/// clipboard being held, as in clipboard_holds_image_or_files.
#[cfg(windows)]
pub(super) fn clipboard_holds_unrestorable() -> Option<bool> {
    unsafe {
        OpenClipboard(None).ok()?;
        let holds = IsClipboardFormatAvailable(13).is_err() && CountClipboardFormats() != 0;
        let _ = CloseClipboard();
        Some(holds)
    }
}

/// The CF_UNICODETEXT size on the clipboard, without reading the text, as
/// three answers that must not be folded together: no text format at all,
/// a text format whose data cannot be had, and a size. The clipboard being
/// held is a fourth. Folding "cannot be had" into "no text" would let a
/// restore write over text it merely failed to read.
#[cfg(windows)]
#[derive(PartialEq)]
pub(super) enum TextSize {
    Bytes(usize),
    NoText,
    Unreadable,
    Held,
}

#[cfg(windows)]
pub(super) fn clipboard_text_bytes() -> TextSize {
    unsafe {
        if OpenClipboard(None).is_err() {
            return TextSize::Held;
        }
        let size = if IsClipboardFormatAvailable(13).is_err() {
            TextSize::NoText
        } else {
            // The format is there but its data cannot be had (a delayed
            // rendering that failed), or reports no size: that is "cannot
            // tell", not "no text".
            match GetClipboardData(13) {
                Ok(handle) => match GlobalSize(HGLOBAL(handle.0)) {
                    0 => TextSize::Unreadable,
                    bytes => TextSize::Bytes(bytes),
                },
                Err(_) => TextSize::Unreadable,
            }
        };
        let _ = CloseClipboard();
        size
    }
}

/// The first characters of the clipboard text, read bounded: an oversize
/// candidate is never read whole, but its head is what the over-long card is
/// judged by, as the direct read caps its text the same way.
#[cfg(windows)]
fn clipboard_text_prefix() -> String {
    unsafe {
        if OpenClipboard(None).is_err() {
            return String::new();
        }
        let prefix = GetClipboardData(13)
            .ok()
            .map(|handle| {
                let global = HGLOBAL(handle.0);
                let bytes = GlobalSize(global).min(20_004);
                let ptr = GlobalLock(global) as *const u16;
                let text = if ptr.is_null() {
                    String::new()
                } else {
                    // Up to the terminator only: the block can be larger
                    // than the string, and padding past it is not text.
                    let units = std::slice::from_raw_parts(ptr, bytes / 2);
                    let end = units.iter().position(|&unit| unit == 0).unwrap_or(units.len());
                    String::from_utf16_lossy(&units[..end])
                };
                let _ = GlobalUnlock(global);
                text
            })
            .unwrap_or_default();
        let _ = CloseClipboard();
        prefix
    }
}

/// A terminal or console window class, exactly: Windows Terminal, the classic console host (cmd,
/// PowerShell and every console app), mintty, ConEmu, PuTTY/KiTTY, Tera Term, Alacritty. Exact
/// names only, never a substring, so an unrelated window is not caught by a shared fragment.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_terminal_class(class: &str) -> bool {
    matches!(
        class.to_ascii_lowercase().as_str(),
        "cascadia_hosting_window_class"
            | "consolewindowclass"
            | "mintty"
            | "virtualconsoleclass"
            | "putty"
            | "kitty"
            | "teratermwin32"
            | "vtwin32"
            | "alacritty"
    )
}

/// A terminal's program name, exactly (the file name alone, any folder): the class above misses
/// the Electron and GPU terminals, whose window class is their toolkit's. The false-positive cost
/// is bounded: an unrelated program that happens to share one of these names loses only the
/// simulated copy, never a direct UI Automation read, and the card says to copy by hand, while a
/// missed terminal can have its running command interrupted, so the list errs on including.
/// Shells inside an IDE (VS Code, JetBrains) are not listed: the program is the editor, whose own
/// selection must keep working, and there the empty-selection answer in uia.rs usually refuses first.
/// Warp, Termius and electerm are listed by program name only: their window classes are
/// unverified, and a guessed class could catch an unrelated window.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_terminal_process(path: &str) -> bool {
    let name = path.rsplit(['\\', '/']).next().unwrap_or(path).to_ascii_lowercase();
    matches!(
        name.as_str(),
        "windowsterminal.exe"
            | "openconsole.exe"
            | "conhost.exe"
            | "cmd.exe"
            | "powershell.exe"
            | "pwsh.exe"
            | "mintty.exe"
            | "putty.exe"
            | "kitty.exe"
            | "conemu.exe"
            | "conemu64.exe"
            | "alacritty.exe"
            | "wezterm-gui.exe"
            | "hyper.exe"
            | "tabby.exe"
            | "waveterm.exe"
            | "fluentterminal.exe"
            | "terminus.exe"
            | "mobaxterm.exe"
            | "securecrt.exe"
            | "xshell.exe"
            | "windterm.exe"
            | "rio.exe"
            | "contour.exe"
            | "ghostty.exe"
            | "warp.exe"
            | "termius.exe"
            | "electerm.exe"
    )
}

/// The window in front is a terminal or console, by its class or its program. Either one telling
/// is enough: a renamed terminal program still shows its class, and a toolkit window still shows
/// its program. A window that answers neither is not treated as one, deliberately: a program
/// whose path cannot be queried (an elevated or protected app) would otherwise lose the copy
/// fallback everywhere, and the chord to such a window is blocked by integrity anyway.
#[cfg(windows)]
pub(super) fn terminal_in_front(front: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetWindowThreadProcessId};
    let mut class = [0u16; 64];
    let n = unsafe { GetClassNameW(front, &mut class) }.max(0) as usize;
    if is_terminal_class(&String::from_utf16_lossy(&class[..n])) {
        return true;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(front, Some(&mut pid)) };
    pid != 0 && crate::mixer::process_path(pid).is_some_and(|path| is_terminal_process(&path))
}

/// The clipboard sequence once it stops moving: unchanged for 40 ms, giving up at the limit and
/// answering the last value seen and whether it went quiet. An app that writes its copy in two
/// rounds moves the sequence twice a few tens of milliseconds apart; the settled value is the one
/// a snapshot is taken at. The limit is checked at the top of the loop, not only on a quiet
/// sample: a clipboard written continuously (a manager gone wrong) changes at every sample, and a
/// limit checked only when nothing changed would never fire, holding the capture lock for good.
#[cfg(windows)]
pub(super) fn settle_sequence(limit: Duration) -> (u32, bool) {
    let end = Instant::now() + limit;
    let mut last = unsafe { GetClipboardSequenceNumber() };
    let mut quiet_since = Instant::now();
    loop {
        if Instant::now() >= end {
            return (last, false);
        }
        thread::sleep(Duration::from_millis(10));
        let now = unsafe { GetClipboardSequenceNumber() };
        if now != last {
            last = now;
            quiet_since = Instant::now();
        } else if quiet_since.elapsed() >= Duration::from_millis(40) {
            return (last, true);
        }
    }
}

/// Whether two texts are the same copy, allowing the second round of a
/// two-round copy to add or drop trailing whitespace (a trailing newline is
/// the common shape): the candidate fixed at first sight and the settled text
/// then differ only there, and judging them different would abandon the
/// restore and leave the selection on the clipboard. Anything beyond trailing
/// whitespace is a different content, however much of the candidate it starts
/// with: a longer text is as likely the user's own wider copy, and absorbing
/// it would translate, or put the old text back over, what was never fixed.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn same_copy_text(a: &str, b: &str) -> bool {
    a == b || (!a.trim_end().is_empty() && a.trim_end() == b.trim_end())
}

/// What this capture's copy put on the clipboard, fixed at the snapshot: the
/// text read from it, files or a picture with no text to translate, or a text
/// too large to read whole. The restore judges against this and nothing
/// later: content that arrives after the snapshot is never absorbed as the
/// expected copy.
#[cfg(windows)]
pub(super) enum RestoreExpected {
    Text(String),
    /// Files, with or without the file paths as text beside them: nothing to
    /// translate, but the old text still goes back over them.
    Files,
    /// A picture with no text beside it: nothing to translate, but the old text still
    /// goes back over it, as over a file copy.
    Picture,
    /// A text over MAX_CLIPBOARD_TEXT_BYTES, judged by its size alone so it is
    /// never read, compared or rewritten whole; `prefix` is its bounded head,
    /// for the over-long card, and `seq` the sequence it was fixed at, so the
    /// head is only returned while it is still that content.
    Oversize { bytes: usize, prefix: String, seq: u32 },
}

/// Whether the clipboard holds an image but no files: a new image copy, told apart from the file
/// copy this capture may have made so the restore never puts the old text over it.
#[cfg(windows)]
fn clipboard_holds_image_only() -> bool {
    !holds_file_format() && (holds_picture_format() || holds_other_format())
}

/// The copy's content as first seen, retried briefly while the clipboard is held or its text is
/// not written yet: the first non-empty text, or files or a picture with no text. Fixed at
/// first sight, so a copy arriving later is a different content, never absorbed as this capture's.
/// Files beside a text are files, not a text: a file copy carries its paths as text, and
/// translating those while the restore destroys the file copy is the worse reading; a text
/// selection copy does not carry a file format.
#[cfg(windows)]
pub(super) fn first_seen_copy(window: Duration) -> Option<RestoreExpected> {
    let end = Instant::now() + window;
    loop {
        let seq = unsafe { GetClipboardSequenceNumber() };
        if let TextSize::Bytes(bytes) = clipboard_text_bytes() {
            if bytes > MAX_CLIPBOARD_TEXT_BYTES {
                return Some(RestoreExpected::Oversize { bytes, prefix: clipboard_text_prefix(), seq });
            }
        }
        match arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
            Ok(text) if !text.is_empty() => {
                return Some(if holds_file_format() { RestoreExpected::Files } else { RestoreExpected::Text(text) });
            }
            _ if holds_file_format() => return Some(RestoreExpected::Files),
            _ if clipboard_holds_image_only() => return Some(RestoreExpected::Picture),
            _ => {}
        }
        if Instant::now() >= end {
            return None;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

/// Put `before` back over this capture's copy, judging by content rather than by the clipboard
/// sequence alone. A clipboard manager (Ditto and its kin) may rewrite the formats of a copy it
/// just took (a file copy especially), moving the sequence again after the copy settled, or may
/// hold the clipboard open while it reads, so a restore checked against one sequence value and
/// tried once is skipped and the selection (or the files) is left as the clipboard's content.
/// For a short window the restore is retried while the clipboard still holds this capture's copy,
/// as the snapshot fixed it. A different new text is the user's own copy and is not overwritten,
/// and neither is a new image or file copy where a text was expected: no text plus an image or
/// files format is that copy, not a manager mid-rewrite, and the restore gives up at once. Where
/// files were expected, files still there are this capture's (a manual file copy inside the
/// window cannot be told from them and is put back over, the accepted residue); an empty or
/// unreadable clipboard with no image/files format is a manager mid-rewrite and is retried until
/// the window ends, then restored rather than left cleared. The write itself is bound to the
/// sequence the judgement was made at (vault::copy_private_at_seq), so a copy arriving between
/// judgement and write is re-judged, never waited out and overwritten.
#[cfg(windows)]
pub(super) fn restore_before(before: Option<&str>, expected: RestoreExpected) {
    let end = Instant::now() + Duration::from_millis(300);
    loop {
        if crate::vault::secret_on_clipboard() {
            return;
        }
        // An oversize candidate is judged by size, never read whole: the same
        // size is this capture's copy, a different readable text is the
        // user's, and no text is a manager mid-rewrite, retried as below.
        if let RestoreExpected::Oversize { bytes, prefix, .. } = &expected {
            let seq = unsafe { GetClipboardSequenceNumber() };
            match clipboard_text_bytes() {
                TextSize::Bytes(current) if current == *bytes => {
                    if crate::vault::secret_on_clipboard() {
                        return;
                    }
                    if crate::vault::copy_private_at_seq(before.unwrap_or(""), seq) {
                        return;
                    }
                }
                // A different size can still be this capture's copy after a
                // manager's rewrite (a trailing newline is two bytes): the
                // prefix is the second witness, as the hash is for ordinary
                // text. Only a prefix that no longer matches is the user's.
                TextSize::Bytes(current) if current > 2 && clipboard_text_prefix() != *prefix => return,
                TextSize::Bytes(current) if current > 2 => {
                    if crate::vault::secret_on_clipboard() {
                        return;
                    }
                    if crate::vault::copy_private_at_seq(before.unwrap_or(""), seq) {
                        return;
                    }
                }
                TextSize::Bytes(_) | TextSize::NoText => {
                    if clipboard_holds_image_or_files() == Some(true) {
                        return;
                    }
                    if Instant::now() >= end {
                        if clipboard_holds_unrestorable() == Some(false) {
                            let _ = crate::vault::copy_private_at_seq(before.unwrap_or(""), seq);
                        }
                        return;
                    }
                }
                // Held, or a text format whose data cannot be had: re-judged
                // inside the window, not read as a new copy of the user's,
                // and never written over on the strength of not reading it.
                TextSize::Held | TextSize::Unreadable => {}
            }
            if Instant::now() >= end {
                return;
            }
            thread::sleep(Duration::from_millis(25));
            continue;
        }
        let seq = unsafe { GetClipboardSequenceNumber() };
        let current = match arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
            Ok(text) => Some(text),
            Err(arboard::Error::ContentNotAvailable) => None,
            // Held by another process right now: retry inside the window.
            Err(_) => {
                if Instant::now() >= end {
                    return;
                }
                thread::sleep(Duration::from_millis(25));
                continue;
            }
        };
        if unsafe { GetClipboardSequenceNumber() } != seq {
            // The content changed while it was read: the snapshot judges
            // nothing, and acting on it could put `before` over the copy that
            // just arrived. Re-judge what is there now.
            if Instant::now() >= end {
                return;
            }
            thread::sleep(Duration::from_millis(25));
            continue;
        }
        // An image or file copy may carry an empty text format beside it, so empty text
        // alone does not say the clipboard is ours or a manager mid-rewrite: with an image
        // format and no files, it is a new image copy of the user's and is protected
        // whatever was expected except a Picture (this capture's own copy): the None case
        // below is not the only shape an image arrives in. Empty text with a file format
        // where a text was expected is the same shape for files and is protected likewise;
        // where files were expected, that clipboard is this capture's own file copy and the
        // restore below still puts `before` back.
        if current.as_deref() == Some("")
            && (clipboard_holds_image_only()
                || (matches!(expected, RestoreExpected::Text(_)) && holds_file_format()))
            && !matches!(expected, RestoreExpected::Picture)
        {
            return;
        }
        // A picture was expected and files are there instead: the user's own file copy,
        // protected like a new image copy where a text was expected.
        if matches!(expected, RestoreExpected::Picture) && holds_file_format() {
            return;
        }
        let still_ours = match (&expected, &current) {
            // The same text, up to the second round's trailing whitespace,
            // and no file format arrived beside it: files there are a file
            // copy of the user's (a text selection copy carries none), and
            // are protected even where the path text matches the candidate.
            // A picture beside the same text is not protected the same way:
            // a browser copy of selected rich content carries one in its
            // second round, and refusing there would leave the selection on
            // the clipboard in a common case.
            (RestoreExpected::Text(expected), Some(current)) => {
                same_copy_text(expected, current) && !holds_file_format()
            }
            // A text was copied and now there is none: an image or files there is a new copy of
            // the user's, protected; nothing there at all, or a clipboard too held to tell,
            // is a manager mid-rewrite, retried below.
            (RestoreExpected::Text(_), None) => {
                if clipboard_holds_image_or_files() == Some(true) {
                    return;
                }
                false
            }
            // Files were copied: files still there, whatever text rides along
            // (the paths), are ours to put back over; an image with no files
            // is a new copy of the user's, protected: the formats tell it
            // apart, unlike a manual file copy. Neither there is a manager
            // between formats, retried below, and a text that arrived with
            // no file format is protected by the non-empty check below.
            (RestoreExpected::Files, None) => {
                if clipboard_holds_image_only() {
                    return;
                }
                holds_file_format()
            }
            (RestoreExpected::Files, Some(_)) => holds_file_format(),
            // A picture was copied: a picture still there (with no text, or the empty text
            // format some apps put beside it) is this capture's to put back over; a text
            // that arrived meanwhile is the user's and is protected; nothing there at all
            // is a manager between formats, retried below.
            (RestoreExpected::Picture, None) => clipboard_holds_image_only(),
            (RestoreExpected::Picture, Some(current)) => current.is_empty() && clipboard_holds_image_only(),
            // Judged by size above; never reaches here.
            (RestoreExpected::Oversize { .. }, _) => false,
        };
        if crate::vault::secret_on_clipboard() {
            return;
        }
        if still_ours {
            if crate::vault::copy_private_at_seq(before.unwrap_or(""), seq) {
                return;
            }
            // Held, or the sequence moved since the judgement: what is there
            // now is re-judged, never overwritten on the old judgement.
        } else if current.as_deref().is_some_and(|text| !text.is_empty()) {
            return;
        } else if Instant::now() >= end {
            // The window ends on an empty or unreadable clipboard with no
            // image or files: a manager mid-rewrite that never finished.
            // Restored rather than left cleared, but only where the content
            // is known restorable and still at the judged sequence: an
            // unknown or unrestorable clipboard is left as it stands.
            if clipboard_holds_unrestorable() == Some(false) {
                let _ = crate::vault::copy_private_at_seq(before.unwrap_or(""), seq);
            }
            return;
        }
        if Instant::now() >= end {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
}

/// Put `before` back where the capture's copy left nothing readable: an empty
/// clipboard is not a copy to protect, and leaving it empty loses what was
/// there before. Judged and written at one sequence, retried briefly while
/// the clipboard is held: readable text, an image or files, unrestorable
/// content or the Vault's secret there is a copy to protect, and nothing is
/// written over it, whenever it arrived.
#[cfg(windows)]
pub(super) fn restore_over_nothing(before: Option<&str>) {
    let Some(before) = before.filter(|before| !before.is_empty()) else {
        return;
    };
    let end = Instant::now() + Duration::from_millis(300);
    loop {
        if crate::vault::secret_on_clipboard() {
            return;
        }
        let seq = unsafe { GetClipboardSequenceNumber() };
        match (clipboard_text_bytes(), clipboard_holds_image_or_files(), clipboard_holds_unrestorable()) {
            (TextSize::NoText, Some(false), Some(false))
            | (TextSize::Bytes(0..=2), Some(false), Some(false)) => {
                if unsafe { GetClipboardSequenceNumber() } == seq
                    && crate::vault::copy_private_at_seq(before, seq)
                {
                    return;
                }
                // The sequence moved, or the clipboard is held: re-judge what
                // is there now instead of writing over it blind.
            }
            (TextSize::Bytes(bytes), _, _) if bytes > 2 => return,
            (_, Some(true), _) | (_, _, Some(true)) => return,
            // Held, or a mark that cannot be told yet: retry inside the window.
            _ => {}
        }
        if Instant::now() >= end {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
}

/// Whether the clipboard's current content carries a private mark
/// (clipboard.rs PrivateFormats): a password manager's entry is marked "don't
/// record", and the marks are the app's own statement about the content.
/// `None` is a clipboard that stayed held through the retries, or marks that
/// cannot be checked: the caller refuses as busy rather than guessing either
/// way. The caller binds the answer to a sequence where it must belong to a
/// particular content.
#[cfg(windows)]
pub(super) fn clipboard_marked_private() -> Option<bool> {
    let formats = crate::clipboard::PrivateFormats::register();
    for attempt in 0..10 {
        if let Some(private) = formats.is_private() {
            return Some(private);
        }
        if attempt < 9 {
            thread::sleep(Duration::from_millis(20));
        }
    }
    None
}

/// The private-mark judgement on a fixed candidate text.
#[cfg(windows)]
pub(super) enum PrivateCheck {
    /// The candidate is still the clipboard's content and carries a mark.
    Private,
    /// The candidate is still the clipboard's content and carries no mark.
    Clear,
    /// The clipboard no longer holds the candidate, so its marks say nothing
    /// about it; the bool is whether what is there now is marked. The
    /// candidate is refused either way: its marks can no longer be told, and
    /// sending what may be a marked secret is not recoverable.
    Replaced(bool),
    /// The clipboard stayed held, or kept changing, through the retries.
    Busy,
}

/// Whether the candidate copy carries a private mark, bound to the candidate
/// content: text and marks are read at one sequence, and the marks are only
/// believed while the text is still the candidate (up to a second round's
/// trailing whitespace). Reading the marks of whatever is there now would
/// clear a marked candidate the user has already copied over with ordinary
/// text, and refuse an ordinary candidate copied over with a marked secret;
/// the first is the leak, the second only a refusal, and both are avoided by
/// judging the content the marks belong to.
#[cfg(windows)]
pub(super) fn candidate_private(candidate: &str) -> PrivateCheck {
    let formats = crate::clipboard::PrivateFormats::register();
    for attempt in 0..10 {
        let seq = unsafe { GetClipboardSequenceNumber() };
        let current = arboard::Clipboard::new().and_then(|mut c| c.get_text());
        let private = formats.is_private();
        if unsafe { GetClipboardSequenceNumber() } == seq {
            match (current, private) {
                (Ok(text), Some(private)) if same_copy_text(candidate, &text) => {
                    return if private { PrivateCheck::Private } else { PrivateCheck::Clear };
                }
                (Ok(_), Some(private)) => return PrivateCheck::Replaced(private),
                (Err(arboard::Error::ContentNotAvailable), Some(private)) => {
                    return PrivateCheck::Replaced(private);
                }
                // Held, or the marks cannot be told: retry.
                _ => {}
            }
        }
        if attempt < 9 {
            thread::sleep(Duration::from_millis(20));
        }
    }
    PrivateCheck::Busy
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminals_are_told_by_exact_class_and_program_names() {
        assert!(is_terminal_class("CASCADIA_HOSTING_WINDOW_CLASS"));
        assert!(is_terminal_class("ConsoleWindowClass"));
        assert!(is_terminal_class("mintty"));
        assert!(!is_terminal_class("Chrome_WidgetWin_1"));
        assert!(!is_terminal_class("ConsoleWindowClassExtra"));
        assert!(is_terminal_process(r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal\WindowsTerminal.exe"));
        assert!(is_terminal_process(r"C:\Windows\System32\cmd.exe"));
        assert!(is_terminal_process("/usr/bin/pwsh.exe"));
        assert!(is_terminal_process(r"C:\Users\dash\AppData\Local\Programs\Warp\warp.exe"));
        assert!(is_terminal_process(r"C:\Program Files\Termius\Termius.exe"));
        assert!(is_terminal_process(r"C:\Program Files\electerm\electerm.exe"));
        assert!(!is_terminal_process(r"C:\Program Files\Microsoft VS Code\Code.exe"));
        assert!(!is_terminal_process(r"C:\Tools\cmd-helper.exe"));
        assert!(!is_terminal_process(""));
    }

    #[test]
    fn a_second_round_differs_only_in_trailing_whitespace() {
        assert!(same_copy_text("abc", "abc"));
        assert!(same_copy_text("abc", "abc\n"));
        assert!(same_copy_text("abc\r\n", "abc"));
        assert!(same_copy_text("abc", "abc  \t"));
        assert!(!same_copy_text("abc", "abcd"));
        assert!(!same_copy_text("abc", "abc def"));
        assert!(!same_copy_text("abc", " abc"));
        assert!(!same_copy_text(" \n", "  "));
        assert!(!same_copy_text("abc", ""));
    }
}
