//! The guards around the simulated copy: what must not be copied over, what must
//! not be copied from, and putting the old clipboard text back afterwards.

#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::core::w;
#[cfg(windows)]
use windows::Win32::System::DataExchange::{
    CloseClipboard, CountClipboardFormats, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
};

/// Whether the clipboard holds an image or files (CF_BITMAP, CF_DIB, CF_DIBV5, CF_HDROP): the
/// simulated copy must not overwrite them, as only the old text could be put back. Checked as late
/// as the copy itself allows; a copy the user makes in the moment between is the one residue, and
/// it is theirs to have just made. Text beside an image (a browser copy carrying both) is refused
/// too: the image is the part that cannot be restored.
#[cfg(windows)]
pub(super) fn clipboard_holds_image_or_files() -> bool {
    unsafe {
        if OpenClipboard(None).is_err() {
            return true;
        }
        // The Win32 clipboard format numbers, as vault.rs spells CF_DIBV5 through the Ole constants.
        // CF_BITMAP, CF_TIFF, CF_DIB, CF_WAVE, CF_ENHMETAFILE, CF_HDROP, CF_DIBV5, and the
        // registered PNG format a screenshot copy may carry alone.
        let holds = [2u32, 6, 8, 12, 14, 15, 17].iter().any(|&format| IsClipboardFormatAvailable(format).is_ok())
            || IsClipboardFormatAvailable(RegisterClipboardFormatW(w!("PNG"))).is_ok();
        let _ = CloseClipboard();
        holds
    }
}

/// Whether the clipboard holds content in formats that are neither text, a picture nor
/// files: no text format at all, but something there. The fallback saves and restores text
/// only, so `before` would be None and the restore would empty the clipboard over content
/// it cannot put back. Text beside other formats is not this: the text is restored and
/// only the formatting is lost, as with any Ctrl+C, which the settings line states.
#[cfg(windows)]
pub(super) fn clipboard_holds_unrestorable() -> bool {
    unsafe {
        if OpenClipboard(None).is_err() {
            return true;
        }
        let holds = IsClipboardFormatAvailable(13).is_err() && CountClipboardFormats() != 0;
        let _ = CloseClipboard();
        holds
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
    )
}

/// The window in front is a terminal or console, by its class or its program. Either one telling
/// is enough: a renamed terminal program still shows its class, and a toolkit window still shows
/// its program. A window that answers neither is not treated as one.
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

/// What this capture's copy put on the clipboard, fixed at the snapshot: the text read from it, or
/// files with no text. The restore judges against this and nothing later: content that arrives
/// after the snapshot is never absorbed as the expected copy.
#[cfg(windows)]
pub(super) enum RestoreExpected {
    Text(String),
    Files,
    /// A picture with no text beside it: nothing to translate, but the old text still
    /// goes back over it, as over a file copy.
    Picture,
}

/// Whether the clipboard holds an image but no files: a new image copy, told apart from the file
/// copy this capture may have made (CF_HDROP) so the restore never puts the old text over it.
#[cfg(windows)]
fn clipboard_holds_image_only() -> bool {
    unsafe { IsClipboardFormatAvailable(15) }.is_err()
        && ([2u32, 6, 8, 12, 14, 17].iter().any(|&format| unsafe { IsClipboardFormatAvailable(format) }.is_ok())
            || unsafe { IsClipboardFormatAvailable(RegisterClipboardFormatW(w!("PNG"))) }.is_ok())
}

/// The copy's content as first seen, retried briefly while the clipboard is held or its text is
/// not written yet: the first non-empty text, or files or a picture with no text. Fixed at
/// first sight, so a copy arriving later is a different content, never absorbed as this capture's.
#[cfg(windows)]
pub(super) fn first_seen_copy(window: Duration) -> Option<RestoreExpected> {
    let end = Instant::now() + window;
    loop {
        match arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
            Ok(text) if !text.is_empty() => return Some(RestoreExpected::Text(text)),
            _ if unsafe { IsClipboardFormatAvailable(15) }.is_ok() => return Some(RestoreExpected::Files),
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
/// the window ends, then restored rather than left cleared.
#[cfg(windows)]
pub(super) fn restore_before(before: Option<&str>, expected: RestoreExpected) {
    let end = Instant::now() + Duration::from_millis(300);
    loop {
        if crate::vault::secret_on_clipboard() {
            return;
        }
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
        // An image or file copy may carry an empty text format beside it, so empty text
        // alone does not say the clipboard is ours or a manager mid-rewrite: with an image
        // format and no files, it is a new image copy of the user's and is protected
        // whatever was expected except a Picture (this capture's own copy): the None case
        // below is not the only shape an image arrives in. Empty text with CF_HDROP where a
        // text was expected is the same shape for files and is protected likewise; where
        // files were expected, that clipboard is this capture's own file copy and the
        // restore below still puts `before` back.
        if current.as_deref() == Some("")
            && (clipboard_holds_image_only()
                || (matches!(expected, RestoreExpected::Text(_))
                    && unsafe { IsClipboardFormatAvailable(15) }.is_ok()))
            && !matches!(expected, RestoreExpected::Picture)
        {
            return;
        }
        // A picture was expected and files are there instead: the user's own file copy,
        // protected like a new image copy where a text was expected.
        if matches!(expected, RestoreExpected::Picture)
            && unsafe { IsClipboardFormatAvailable(15) }.is_ok()
        {
            return;
        }
        let still_ours = match (&expected, &current) {
            (RestoreExpected::Text(expected), Some(current)) => expected == current,
            // A text was copied and now there is none: an image or files there is a new copy of
            // the user's, protected; nothing there at all is a manager mid-rewrite, retried below.
            (RestoreExpected::Text(_), None) => {
                if clipboard_holds_image_or_files() {
                    return;
                }
                false
            }
            // Files were copied: files still there (CF_HDROP, whatever else rides along) are ours
            // to put back over; an image with no files is a new copy of the user's, protected:
            // the formats tell it apart, unlike a manual file copy. Neither there is a manager
            // between formats, retried below. A text that arrived meanwhile is protected too.
            (RestoreExpected::Files, None) => {
                if clipboard_holds_image_only() {
                    return;
                }
                unsafe { IsClipboardFormatAvailable(15) }.is_ok()
            }
            (RestoreExpected::Files, Some(current)) => current.is_empty(),
            // A picture was copied: a picture still there (with no text, or the empty text
            // format some apps put beside it) is this capture's to put back over; a text
            // that arrived meanwhile is the user's and is protected; nothing there at all
            // is a manager between formats, retried below.
            (RestoreExpected::Picture, None) => clipboard_holds_image_only(),
            (RestoreExpected::Picture, Some(current)) => current.is_empty() && clipboard_holds_image_only(),
        };
        if crate::vault::secret_on_clipboard() {
            return;
        }
        if !still_ours {
            if current.as_deref().is_some_and(|text| !text.is_empty()) {
                return;
            }
            if Instant::now() >= end {
                if !clipboard_holds_unrestorable() {
                    let _ = crate::vault::copy_private(before.unwrap_or(""), false);
                }
                return;
            }
        } else if crate::vault::copy_private(before.unwrap_or(""), false).is_ok() {
            return;
        }
        if Instant::now() >= end {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
}

/// Whether what the copy just put on the clipboard carries a private mark (is_private):
/// a password manager's entry copied by Ctrl+C is marked "don't record", and such a copy
/// is never used, however the focus check judged the field: the marks are the app's own
/// statement about the content. A clipboard that stays held through the retries cannot be
/// told either way and answers private: refusing a translation is recoverable, sending a
/// marked secret to a provider is not.
#[cfg(windows)]
pub(super) fn copied_is_private() -> bool {
    let formats = crate::clipboard::PrivateFormats::register();
    for attempt in 0..10 {
        match formats.is_private() {
            Some(private) => return private,
            None if attempt < 9 => thread::sleep(Duration::from_millis(20)),
            None => return true,
        }
    }
    true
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
        assert!(!is_terminal_process(r"C:\Program Files\Microsoft VS Code\Code.exe"));
        assert!(!is_terminal_process(r"C:\Tools\cmd-helper.exe"));
        assert!(!is_terminal_process(""));
    }
}
