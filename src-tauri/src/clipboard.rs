//! Clipboard history.
//!
//! A thread polls `GetClipboardSequenceNumber` (cheap, no window needed; on a Mac the pasteboard's change count) and
//! reads the content on every change. Password manager content is skipped.
//! History lives in memory only and is empty after a restart (privacy).

use std::future::Future;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use arboard::{Clipboard, ImageData};
use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
#[cfg(windows)]
use windows::core::w;
#[cfg(windows)]
use windows::Win32::Foundation::HGLOBAL;
#[cfg(windows)]
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW,
};
#[cfg(windows)]
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_C, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT, VK_V,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::now_ms;

// The Win32 name on a Mac too, so the call sites below are the same on both.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[allow(non_snake_case)]
unsafe fn GetClipboardSequenceNumber() -> u32 {
    crate::native::pasteboard_change_count()
}

const MAX_ITEMS: usize = 40;
/// Only the newest images are kept (stored as PNG, a screenshot is roughly 0.5–3 MB).
const MAX_IMAGES: usize = 8;
/// Texts above this (a whole log file) are not kept: 40 of them would sit in memory for days.
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const THUMB_SIZE: u32 = 240;
const PREVIEW_CHARS: usize = 400;
const POLL: Duration = Duration::from_millis(300);
/// Larger image files are not loaded for a preview.
const MAX_THUMB_FILE_BYTES: u64 = 40 * 1024 * 1024;
/// Larger images (in pixels) are not kept: their RGBA copy and PNG encoding would take hundreds of MB.
const MAX_IMAGE_PIXELS: usize = 64_000_000;

#[derive(Clone)]
enum Content {
    Text(String),
    Image(StoredImage),
    Files(Vec<PathBuf>),
}

/// A copied image, kept as PNG: raw RGBA held a 4K screenshot at 33 MB, so a few
/// screenshots in the history took hundreds of MB.
#[derive(Clone)]
struct StoredImage {
    width: u32,
    height: u32,
    png: Vec<u8>,
    thumbnail: String,
}

impl StoredImage {
    fn new(img: ImageData<'_>) -> Option<Self> {
        if img.width.saturating_mul(img.height) > MAX_IMAGE_PIXELS {
            return None;
        }
        let rgba = image::RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned())?;
        let thumbnail = thumbnail(&rgba)?;
        let mut png = Vec::new();
        // Fast compression: a 4K screenshot takes well under a second on the poll thread.
        let encoder = image::codecs::png::PngEncoder::new_with_quality(
            &mut png,
            image::codecs::png::CompressionType::Fast,
            image::codecs::png::FilterType::Adaptive,
        );
        rgba.write_with_encoder(encoder).ok()?;
        Some(Self { width: rgba.width(), height: rgba.height(), png, thumbnail })
    }

    fn rgba(&self) -> Option<image::RgbaImage> {
        Some(image::load_from_memory_with_format(&self.png, image::ImageFormat::Png).ok()?.into_rgba8())
    }
}

struct Entry {
    id: u64,
    content: Content,
    item: ClipItem,
}

/// What the frontend sees, without the full data.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipItem {
    id: u64,
    /// "text" | "link" | "image" | "files"
    kind: &'static str,
    text: String,
    /// PNG preview as a data URL (images and copied image files).
    thumbnail: Option<String>,
    /// Files: how many entries are folders (for the icon).
    folders: usize,
    /// Unix time in ms.
    copied_at: u64,
}

#[derive(Default)]
pub struct ClipboardState {
    entries: Mutex<Vec<Entry>>,
    /// Last seen sequence number. Updated on our own copies so copying an entry back
    /// doesn't create a duplicate.
    last_seq: Mutex<u32>,
    next_id: Mutex<u64>,
    /// What gets recorded, see `Mode`. Set by the frontend from the enabled tools.
    mode: AtomicU8,
    /// Held by the copy or paste under way (`in_turn`).
    turn: tokio::sync::Mutex<()>,
}

/// Recording modes. `ALL` is the default, so nothing is missed before the frontend reports.
/// Clipboard tool on: everything. Only Ask on (its quick actions use the latest text):
/// text only, so screenshots are never encoded. Both off: nothing is read.
const MODE_ALL: u8 = 0;
const MODE_TEXT: u8 = 1;
const MODE_OFF: u8 = 2;

#[tauri::command]
pub fn clipboard_list(state: State<'_, ClipboardState>) -> Vec<ClipItem> {
    items(&state)
}

/// `mode`: "all" | "text" | "off". Drops entries the new mode doesn't keep (frees the images).
#[tauri::command]
pub fn clipboard_mode(mode: &str, app: AppHandle, state: State<'_, ClipboardState>) {
    let mode = match mode {
        "off" => MODE_OFF,
        "text" => MODE_TEXT,
        _ => MODE_ALL,
    };
    if state.mode.swap(mode, Ordering::Relaxed) == mode {
        return;
    }
    let before = state.entries.lock().unwrap().len();
    state.entries.lock().unwrap().retain(|e| match mode {
        MODE_OFF => false,
        MODE_TEXT => matches!(e.content, Content::Text(_)),
        _ => true,
    });
    if state.entries.lock().unwrap().len() != before {
        emit(&app, &state);
    }
}

#[tauri::command]
pub async fn clipboard_copy(id: u64, app: AppHandle, state: State<'_, ClipboardState>) -> Result<(), String> {
    in_turn(&state, copy(id, &app, &state)).await
}

/// Copies and pastes run one at a time, in the order of the clicks, as they did on the main thread: a text would otherwise reach the
/// clipboard before the 4K screenshot clicked ahead of it, which then replaces it.
async fn in_turn<T>(state: &ClipboardState, work: impl Future<Output = T>) -> T {
    let _turn = state.turn.lock().await;
    work.await
}

/// Puts entry `id` back on the clipboard and moves it to the top. The decode and the write run on a blocking thread, outside the
/// lock: for a 4K screenshot they take a good part of a second, which held every Crest window on the main thread.
async fn copy(id: u64, app: &AppHandle, state: &ClipboardState) -> Result<(), String> {
    let content = state.entries.lock().unwrap().iter().find(|e| e.id == id).map(|e| e.content.clone()).ok_or("Entry not found")?;
    let own = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        put(&content)?;
        // Right after the write, so the poll does not record Crest's own copy.
        *own.state::<ClipboardState>().last_seq.lock().unwrap() = unsafe { GetClipboardSequenceNumber() };
        Ok::<_, String>(())
    })
    .await
    .map_err(|e| e.to_string())??;
    {
        // Move to the top with a fresh timestamp, unless it was deleted meanwhile.
        let mut entries = state.entries.lock().unwrap();
        if let Some(index) = entries.iter().position(|e| e.id == id) {
            let mut entry = entries.remove(index);
            entry.item.copied_at = now_ms();
            entries.insert(0, entry);
        }
    }
    emit(app, state);
    Ok(())
}

fn put(content: &Content) -> Result<(), String> {
    match content {
        Content::Image(img) => return set_image(img),
        Content::Text(t) => Clipboard::new().and_then(|mut c| c.set_text(t.clone())),
        Content::Files(files) => Clipboard::new().and_then(|mut c| c.set().file_list(files)),
    }
    .map_err(|e| e.to_string())
}

/// The stored PNG as it is under the registered "PNG" format, then a DIB of its pixels for apps that read only that, in one
/// clipboard session. arboard's set_image would encode the pixels into a second PNG first.
#[cfg(windows)]
fn set_image(img: &StoredImage) -> Result<(), String> {
    let dib = dibv5(&img.rgba().ok_or("Cannot read image")?);
    crate::vault::write_clipboard(|| unsafe {
        EmptyClipboard()?;
        // PNG first, as arboard puts it: some apps take the first format they know.
        crate::vault::set_data(RegisterClipboardFormatW(w!("PNG")), &img.png)?;
        crate::vault::set_data(u32::from(windows::Win32::System::Ole::CF_DIBV5.0), &dib)
    })
}

#[cfg(not(windows))]
fn set_image(img: &StoredImage) -> Result<(), String> {
    let rgba = img.rgba().ok_or("Cannot read image")?;
    Clipboard::new()
        .and_then(|mut c| c.set_image(ImageData { width: img.width as usize, height: img.height as usize, bytes: rgba.into_raw().into() }))
        .map_err(|e| e.to_string())
}

/// A CF_DIBV5 of `rgba`, laid out as arboard writes it: the header, then the rows bottom-up as BGRA with straight alpha (Word and
/// WordPad cannot paste a top-down one). Pure.
#[cfg(windows)]
fn dibv5(rgba: &image::RgbaImage) -> Vec<u8> {
    use windows::Win32::Graphics::Gdi::{BITMAPV5HEADER, BI_BITFIELDS, LCS_GM_IMAGES};
    let (width, height) = rgba.dimensions();
    let header = BITMAPV5HEADER {
        bV5Size: size_of::<BITMAPV5HEADER>() as u32,
        bV5Width: width as i32,
        bV5Height: height as i32,
        bV5Planes: 1,
        bV5BitCount: 32,
        bV5Compression: BI_BITFIELDS,
        bV5SizeImage: 4 * width * height,
        bV5RedMask: 0x00ff_0000,
        bV5GreenMask: 0x0000_ff00,
        bV5BlueMask: 0x0000_00ff,
        bV5AlphaMask: 0xff00_0000,
        bV5CSType: 0x7352_4742, // LCS_sRGB, "sRGB"
        bV5Intent: LCS_GM_IMAGES as u32,
        ..Default::default()
    };
    let mut out = Vec::with_capacity(size_of::<BITMAPV5HEADER>() + rgba.as_raw().len());
    out.extend_from_slice(unsafe { std::slice::from_raw_parts((&header as *const BITMAPV5HEADER).cast::<u8>(), size_of::<BITMAPV5HEADER>()) });
    for row in rgba.as_raw().chunks_exact(width as usize * 4).rev() {
        let start = out.len();
        out.extend_from_slice(row);
        out[start..].chunks_exact_mut(4).for_each(|p| p.swap(0, 2));
    }
    out
}

/// Like `clipboard_copy`, then pastes the entry into the app that had the keyboard before the notch opened, as Win+V does; from a
/// bar's panel, into the app its Esc gives the keyboard back to (taskbar/tasks.rs `release`), as the notch notes only its own.
/// False when there is no such app, or a Mac has not allowed Crest to press keys: the entry is then only copied. `again`: a double
/// click's second click, by then on another entry, which took the keyboard once more. It only gives it back.
#[tauri::command]
pub async fn clipboard_paste(id: u64, again: bool, app: AppHandle, window: WebviewWindow, state: State<'_, ClipboardState>) -> Result<bool, String> {
    let target = in_turn(&state, async {
        let noted = crate::noted_app(&app);
        if !again {
            copy(id, &app, &state).await?;
        }
        // The keyboard goes back from the main thread, where it went before the copy moved off it.
        let (sent, back) = tokio::sync::oneshot::channel();
        let main = app.clone();
        app.run_on_main_thread(move || {
            let _ = sent.send(give_back(&main, &window, noted));
        })
        .map_err(|e| e.to_string())?;
        Ok::<_, String>(back.await.ok().flatten())
    })
    .await?;
    let Some(target) = target.filter(|_| !again) else { return Ok(false) };
    // Off the main thread: a Mac brings the app forward only once that thread runs again.
    thread::spawn(move || {
        #[cfg(windows)]
        let front = || unsafe { GetForegroundWindow() }.0 as isize;
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let front = || crate::native::frontmost_pid() as isize;
        // Pressed only once the app is in front, or the keys would land in whatever is.
        if wait_for(Duration::from_millis(500), || front() == target) {
            press_paste();
        }
    });
    Ok(true)
}

/// Gives the keyboard back to the app a paste goes to: the one the notch noted, or from a bar's panel the one its Esc gives it to.
/// `noted` is the notch's note from before the copy. None when there is no such app, or a Mac has not allowed Crest to press keys.
fn give_back(app: &AppHandle, window: &WebviewWindow, noted: isize) -> Option<isize> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if !crate::native::may_press_keys() {
        return None;
    }
    #[cfg(windows)]
    if crate::taskbar::bar::is_bar_label(window.label()) {
        return crate::taskbar::tasks::release();
    }
    // A Mac has no bar.
    #[cfg(not(windows))]
    let _ = window;
    given_back(noted, crate::noted_app(app)).or_else(|| crate::return_keyboard(app))
}

/// The app that has the keyboard back already: the notch closed during the copy, which gives it back and empties the note. Pure.
fn given_back(noted: isize, note: isize) -> Option<isize> {
    (noted != 0 && note == 0).then_some(noted)
}

/// Polls `ready` every 10 ms for up to `limit`: whether it held in time.
pub(crate) fn wait_for(limit: Duration, mut ready: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + limit;
    loop {
        if ready() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(windows)]
fn press_paste() {
    unsafe { SendInput(&ctrl_v(), std::mem::size_of::<INPUT>() as i32) };
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::native::press_paste;

/// Ctrl+V as four key events. Virtual keys, so the keyboard layout doesn't matter.
#[cfg(windows)]
fn ctrl_v() -> [INPUT; 4] {
    let key = |vk, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: flags, ..Default::default() } },
    };
    [key(VK_CONTROL, Default::default()), key(VK_V, Default::default()), key(VK_V, KEYEVENTF_KEYUP), key(VK_CONTROL, KEYEVENTF_KEYUP)]
}

/// One capture at a time: a repeated shortcut must not interleave two save-copy-restore rounds, whose
/// "old text" would then be the first round's selection, left on the clipboard at the end.
#[cfg(windows)]
static CAPTURE_LOCK: Mutex<()> = Mutex::new(());
/// While a capture's simulated copy is on the clipboard, Crest's own history poll (spawn) records nothing:
/// the selection is not a copy the user made. Other histories (Win+V, cloud) may still take it — only the
/// app in front decides what its copy carries, and no private mark can be added to it from here.
static CAPTURING: AtomicBool = AtomicBool::new(false);

/// The selected text in the app in front, for translating it (shell.rs), whether it sits in a password
/// field, and why it was refused when that could not be told apart. First UI Automation reads the
/// selection directly, leaving the clipboard alone; apps that expose none (self-drawn ones like WeChat)
/// fall back to Ctrl+C, read, put the old text back. "" when nothing was selected or the app would not
/// copy. A password field is refused either way — read or copied, never — and so is a field whose
/// password state UI Automation cannot confirm (a timeout, a failed query): refusing a translation is
/// recoverable, sending a password to a provider is not. Only text is saved and restored on the
/// fallback: an image, files or rich-text formatting on the clipboard are lost to the copy, as with any
/// Ctrl+C. The restore is marked private (vault.rs), so histories do not record it; the selection itself
/// may still land in one (not Crest's own, see CAPTURING).
#[cfg(windows)]
pub fn capture_selection(uia: bool) -> (String, bool, Option<&'static str>) {
    let _guard = CAPTURE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let front = unsafe { GetForegroundWindow() };
    match uia_selection(uia) {
        Uia::Text(text) => (text, false, None),
        // UI Automation positively said nothing is selected: answer at once instead of simulating a
        // copy and waiting out its timeout (twice, with the retry) to learn the same thing.
        Uia::Empty => (String::new(), false, None),
        Uia::Password => (String::new(), true, None),
        Uia::Unconfirmed => (String::new(), false, Some("unconfirmed")),
        // The copy goes to the window the check just cleared: if the foreground changed meanwhile, the
        // check says nothing about the new window, so nothing is copied there.
        Uia::Copy => {
            if unsafe { GetForegroundWindow() } != front {
                (String::new(), false, Some("unconfirmed"))
            } else {
                (copy_selection(), false, None)
            }
        }
    }
}

/// What UI Automation could establish about the focused element.
#[cfg(windows)]
enum Uia {
    /// The selection, read directly, from a field confirmed not to be a password field.
    Text(String),
    /// Confirmed not a password field, and UI Automation positively reports no selection (the text
    /// pattern supports selection and every range it returns is degenerate, or it returns none).
    /// Only then is the simulated copy skipped; anything less certain is `Copy`.
    Empty,
    /// A password field: refused.
    Password,
    /// The password state could not be confirmed (timeout, failed query): refused, fail-closed.
    Unconfirmed,
    /// Confirmed not a password field, but no readable selection: the caller copies instead.
    Copy,
}

/// The selection through UI Automation's TextPattern, on its own thread with a short wait: a hung app
/// must not hold the shortcut (the thread is left to finish on its own then). A timeout is Unconfirmed,
/// never a licence to copy. The password check runs even with direct reading switched off (`read`
/// false): copying a password field's selection is no better.
#[cfg(windows)]
fn uia_selection(read: bool) -> Uia {
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(uia_read(read));
    });
    rx.recv_timeout(Duration::from_millis(300)).unwrap_or(Uia::Unconfirmed)
}

/// Whether the focused element is a password field, for the double Ctrl+C path: the copy already
/// happened by the user's own hand, but sending it on is ours to refuse. Same fail-closed rule.
#[cfg(windows)]
fn password_state() -> Uia {
    uia_selection(false)
}

#[cfg(windows)]
fn uia_read(read: bool) -> Uia {
    use windows::core::Interface;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::System::Variant::{VariantClear, VariantToBoolean, VariantToString};
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTextPattern, IUIAutomationTreeWalker, SupportedTextSelection_None, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, UIA_AriaPropertiesPropertyId, UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId, UIA_EditControlTypeId, UIA_FullDescriptionPropertyId, UIA_HelpTextPropertyId, UIA_IsPasswordPropertyId, UIA_LegacyIAccessibleNamePropertyId, UIA_NamePropertyId, UIA_TextControlTypeId, UIA_TextPatternId, UIA_PROPERTY_ID};
    #[derive(PartialEq)]
    enum Pw {
        Yes,
        No,
        Unknown,
    }
    // The element or one of its parents is a password field: in a browser the focused element is often a
    // wrapper around the input, and the selection's enclosing element can sit inside it either way.
    // No only when some element in the chain answered the property with a readable false; a chain that
    // never answers is Unknown, not No.
    unsafe fn is_password(automation: &IUIAutomation, element: &IUIAutomationElement) -> Pw {
        unsafe {
            let mut answered = false;
            let mut current = element.clone();
            for _ in 0..16 {
                if let Ok(mut value) = current.GetCurrentPropertyValue(UIA_IsPasswordPropertyId) {
                    if let Ok(b) = VariantToBoolean(&value) {
                        answered = true;
                        if b.as_bool() {
                            let _ = VariantClear(&mut value);
                            return Pw::Yes;
                        }
                    }
                    let _ = VariantClear(&mut value);
                }
                let Ok(walker) = automation.ControlViewWalker() else { break };
                let Ok(parent) = walker.GetParentElement(&current) else { break };
                current = parent;
            }
            if answered { Pw::No } else { Pw::Unknown }
        }
    }

    // A revealed password field loses its mark: the eye toggle on a login form swaps type=password for
    // type=text, IsPassword goes false, and the plain text sits there selectable. What still names it a
    // password is the field itself (name, help text, automation id, class — "password", "pwd", 密码 …)
    // or the label beside it. autocomplete is not exposed through UI Automation, so it cannot help.
    // Only an edit field is judged this way, and a label or a named wrapper only counts when the field
    // is the sole edit in that wrapper, so the account field of the same form, or a search box on a
    // page that merely mentions passwords, stays usable. A fully custom field with no mark at all
    // cannot be told from a normal one; that residue is documented rather than papered over.
    fn says_password(text: &str, loose: bool) -> bool {
        let lower = text.to_lowercase();
        const WORDS: &[&str] = &["密码", "密碼", "パスワード", "비밀번호", "пароль", "mot de passe", "contraseña", "senha", "wachtwoord", "hasło", "heslo", "jelszó", "şifre", "รหัสผ่าน"];
        if WORDS.iter().any(|w| lower.contains(w)) {
            return true;
        }
        // Tokens split on punctuation and camel humps, so "loginPasswordInput" and "pwd-box" both tell.
        let mut token = String::new();
        let mut prev_lower = false;
        let mut check = |token: &str| matches!(token, "password" | "passwd" | "pwd" | "passwort" | "passcode") || (loose && token == "pass");
        for c in text.chars() {
            if c.is_alphanumeric() {
                if c.is_uppercase() && prev_lower && check(&token.to_lowercase()) {
                    return true;
                }
                if c.is_uppercase() && prev_lower {
                    token.clear();
                }
                prev_lower = c.is_lowercase() || c.is_numeric();
                token.push(c);
            } else {
                if check(&token.to_lowercase()) {
                    return true;
                }
                token.clear();
                prev_lower = false;
            }
        }
        check(&token.to_lowercase())
    }
    unsafe fn prop_text(element: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> String {
        unsafe {
            let Ok(mut value) = element.GetCurrentPropertyValue(id) else { return String::new() };
            let mut buf = [0u16; 512];
            let text = if VariantToString(&value, &mut buf).is_ok() {
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                String::from_utf16_lossy(&buf[..end])
            } else {
                String::new()
            };
            let _ = VariantClear(&mut value);
            text
        }
    }
    unsafe fn control_type(element: &IUIAutomationElement) -> i32 {
        unsafe { element.CurrentControlType().map_or(0, |t| t.0) }
    }
    // The field names itself: its accessible name, help, description or legacy name says password, or
    // its automation id / class does (looser there: "pass-input" is a password field, not a search).
    unsafe fn names_itself(element: &IUIAutomationElement) -> bool {
        unsafe {
            for id in [UIA_NamePropertyId, UIA_HelpTextPropertyId, UIA_FullDescriptionPropertyId, UIA_LegacyIAccessibleNamePropertyId, UIA_AriaPropertiesPropertyId] {
                if says_password(&prop_text(element, id), false) {
                    return true;
                }
            }
            for id in [UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId] {
                if says_password(&prop_text(element, id), true) {
                    return true;
                }
            }
            if let Ok(label) = element.CurrentLabeledBy() {
                if says_password(&prop_text(&label, UIA_NamePropertyId), false) {
                    return true;
                }
            }
            false
        }
    }
    // One wrapper around the field: how many edit fields it holds (stopping past one, which already
    // disqualifies it) and whether a text label inside it says password.
    unsafe fn wrapper(walker: &IUIAutomationTreeWalker, root: &IUIAutomationElement) -> (usize, bool) {
        unsafe {
            let mut edits = 0;
            let mut labelled = false;
            let mut stack = vec![(root.clone(), 0usize)];
            let mut seen = 0;
            while let Some((element, depth)) = stack.pop() {
                seen += 1;
                if seen > 64 {
                    break;
                }
                match control_type(&element) {
                    t if t == UIA_EditControlTypeId.0 => {
                        edits += 1;
                        if edits > 1 {
                            return (edits, labelled);
                        }
                    }
                    t if t == UIA_TextControlTypeId.0 => {
                        if says_password(&prop_text(&element, UIA_NamePropertyId), false) {
                            labelled = true;
                        }
                    }
                    _ => {}
                }
                if depth < 3 {
                    if let Ok(mut child) = walker.GetFirstChildElement(&element) {
                        loop {
                            stack.push((child.clone(), depth + 1));
                            match walker.GetNextSiblingElement(&child) {
                                Ok(next) => child = next,
                                Err(_) => break,
                            }
                        }
                    }
                }
            }
            (edits, labelled)
        }
    }
    unsafe fn looks_like_password(automation: &IUIAutomation, element: &IUIAutomationElement) -> bool {
        unsafe {
            if control_type(element) != UIA_EditControlTypeId.0 {
                return false;
            }
            if names_itself(element) {
                return true;
            }
            let Ok(walker) = automation.ControlViewWalker() else { return false };
            let mut current = element.clone();
            for _ in 0..3 {
                let Ok(parent) = walker.GetParentElement(&current) else { break };
                let (edits, labelled) = wrapper(&walker, &parent);
                if edits == 1 && (labelled || names_itself(&parent)) {
                    return true;
                }
                current = parent;
            }
            false
        }
    }
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(automation) = CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) else {
            return Uia::Unconfirmed;
        };
        let Ok(focused) = automation.GetFocusedElement() else {
            return Uia::Unconfirmed;
        };
        match is_password(&automation, &focused) {
            Pw::Yes => return Uia::Password,
            Pw::Unknown => return Uia::Unconfirmed,
            Pw::No => {}
        }
        if looks_like_password(&automation, &focused) {
            return Uia::Password;
        }
        if !read {
            return Uia::Copy;
        }
        let Ok(pattern) = focused.GetCurrentPattern(UIA_TextPatternId).and_then(|p| p.cast::<IUIAutomationTextPattern>()) else {
            return Uia::Copy;
        };
        // A control that does not support text selection cannot say there is none: its empty answer
        // would be a guess, and the copy fallback is what reads such apps. Only a pattern that
        // claims selection support (single or multiple) may report Empty below; reading actual
        // selected text goes on either way, as before.
        let supports_selection = matches!(pattern.SupportedTextSelection(), Ok(supported) if supported != SupportedTextSelection_None);
        let Ok(ranges) = pattern.GetSelection() else {
            return Uia::Copy;
        };
        let Ok(count) = ranges.Length() else {
            return Uia::Copy;
        };
        if count < 1 {
            // The provider answered with no ranges at all: no selection, said plainly — when it
            // claims to support selection in the first place.
            return if supports_selection { Uia::Empty } else { Uia::Copy };
        }
        if let Ok(enclosing) = ranges.GetElement(0).and_then(|range| range.GetEnclosingElement()) {
            match is_password(&automation, &enclosing) {
                Pw::Yes => return Uia::Password,
                Pw::Unknown => return Uia::Unconfirmed,
                Pw::No => {}
            }
            if looks_like_password(&automation, &enclosing) {
                return Uia::Password;
            }
        }
        // With nothing selected, GetSelection returns the degenerate range at the insertion point:
        // start and end at the same place. Every range degenerate is a positive "nothing selected",
        // answered at once; a range that will not compare, or one with extent (whitespace, an
        // embedded object), is left to the copy fallback as before. The cap keeps a pathological
        // provider from making the shortcut walk ranges forever — past it, copy decides.
        // A degenerate range is a positive answer whatever SupportedTextSelection claims
        // (Chrome's document reports None yet returns the caret range): trust the range.
        let mut degenerate = count <= 16;
        for index in 0..count.min(16) {
            match ranges.GetElement(index).and_then(|range| range.CompareEndpoints(TextPatternRangeEndpoint_Start, &range, TextPatternRangeEndpoint_End)) {
                Ok(0) => {}
                _ => {
                    degenerate = false;
                    break;
                }
            }
        }
        if degenerate {
            return Uia::Empty;
        }
        // One past the tool's 5,000-character limit, so an over-long selection still reads as over-long
        // there without hauling the whole of it through first.
        match ranges.GetElement(0).and_then(|range| range.GetText(5001)) {
            Ok(text) if !text.to_string().trim().is_empty() => Uia::Text(text.to_string()),
            _ => Uia::Copy,
        }
    }
}

#[cfg(windows)]
fn copy_selection() -> String {
    let before = arboard::Clipboard::new().and_then(|mut c| c.get_text()).ok();
    let seq = unsafe { GetClipboardSequenceNumber() };
    // As an integer: the late-copy watcher below takes it to another thread, and HWND is not Send.
    let front = unsafe { GetForegroundWindow() }.0 as isize;
    CAPTURING.store(true, Ordering::Relaxed);
    // The shortcut's own keys are often still physically held when this runs, and a synthetic chord
    // sent into that state can be swallowed by the app in front (a browser selection then reads as
    // "nothing selected"). One retry with a clean chord covers it; a second copy of the same
    // selection is harmless.
    let mut landed = false;
    for attempt in 0..2 {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(100));
        }
        let sent = unsafe { SendInput(&ctrl_c(), std::mem::size_of::<INPUT>() as i32) };
        if sent < 11 {
            // Blocked (UIPI, a higher-integrity window in front): nothing was pressed, nothing to wait for.
            CAPTURING.store(false, Ordering::Relaxed);
            return String::new();
        }
        if wait_for(Duration::from_millis(400), || unsafe { GetClipboardSequenceNumber() } != seq) {
            landed = true;
            break;
        }
    }
    if !landed {
        // A slow app may still deliver the copy after this. Watch briefly off-thread: only a
        // single sequence step within that window, with the same window in front, is taken for
        // ours and put back. Anything later or larger cannot be told from the user's own copy,
        // and overwriting that would be worse than leaving a late selection behind.
        thread::spawn(move || {
            let landed = wait_for(Duration::from_millis(600), || unsafe { GetClipboardSequenceNumber() } != seq);
            if landed && unsafe { GetForegroundWindow() }.0 as isize == front && unsafe { GetClipboardSequenceNumber() } == seq.wrapping_add(1) {
                let _ = crate::vault::copy_private(before.as_deref().unwrap_or(""), false);
            }
            CAPTURING.store(false, Ordering::Relaxed);
        });
        return String::new();
    }
    let copied = unsafe { GetClipboardSequenceNumber() };
    // The sequence moves before the text is always readable; a held clipboard must not read as empty.
    let mut text = String::new();
    for _ in 0..5 {
        text = arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default();
        if !text.is_empty() {
            break;
        }
        thread::sleep(Duration::from_millis(30));
    }
    // Back what was there before ("" clears it when there was no text) — but only while the clipboard still
    // holds this capture's copy: a newer copy by the user or another app is theirs, not ours to overwrite.
    // One retry, so a momentarily held clipboard does not leave the selection behind to be pasted later.
    if unsafe { GetClipboardSequenceNumber() } == copied
        && crate::vault::copy_private(before.as_deref().unwrap_or(""), false).is_err()
    {
        thread::sleep(Duration::from_millis(50));
        if unsafe { GetClipboardSequenceNumber() } == copied {
            let _ = crate::vault::copy_private(before.as_deref().unwrap_or(""), false);
        }
    }
    CAPTURING.store(false, Ordering::Relaxed);
    text
}

/// A harmless key (VK 0xE8, unassigned; AutoHotkey's menu mask) pressed and let go while Alt may
/// still be held. Windows activates the menu bar when Alt is released with nothing else pressed in
/// between, which in a browser steals focus from the page and drops the selection before the copy
/// lands; the mask key counts as that something else, so neither the synthetic Alt release below
/// nor the user's physical one afterwards opens a menu.
#[cfg(windows)]
pub fn mask_alt() {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), dwFlags: flags, ..Default::default() } },
    };
    unsafe { SendInput(&[key(Default::default()), key(KEYEVENTF_KEYUP)], std::mem::size_of::<INPUT>() as i32) };
}

/// Ctrl+C, with every modifier let go first — Ctrl included — so the chord is clean even while the
/// shortcut's keys are still physically held: held Alt or Shift would turn it into another
/// combination in the app in front. The mask key goes first so letting Alt go does not activate
/// the menu bar of the app in front (see mask_alt); their physical release afterwards is harmless.
#[cfg(windows)]
fn ctrl_c() -> [INPUT; 11] {
    let key = |vk: VIRTUAL_KEY, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: flags, ..Default::default() } },
    };
    [
        key(VIRTUAL_KEY(0xE8), Default::default()),
        key(VIRTUAL_KEY(0xE8), KEYEVENTF_KEYUP),
        key(VK_MENU, KEYEVENTF_KEYUP),
        key(VK_SHIFT, KEYEVENTF_KEYUP),
        key(VK_LWIN, KEYEVENTF_KEYUP),
        key(VK_RWIN, KEYEVENTF_KEYUP),
        key(VK_CONTROL, KEYEVENTF_KEYUP),
        key(VK_CONTROL, Default::default()),
        key(VK_C, Default::default()),
        key(VK_C, KEYEVENTF_KEYUP),
        key(VK_CONTROL, KEYEVENTF_KEYUP),
    ]
}

/// Translating by double Ctrl+C: a low-level keyboard hook watches for two real Ctrl+C presses close
/// together (Crest's own simulated copy is injected and never counts), then the copied text is sent to
/// the notch like the shortcut's. The hook lives only while switched on: switching off unhooks it, so a
/// disabled feature leaves no keyboard hook behind, and a failed install can be retried.
#[cfg(windows)]
static DOUBLE_COPY: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static DOUBLE_COPY_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
/// The hook's state, under one lock: switching on claims the slot before spawning (so a fast
/// off cannot slip in before the thread records itself, and on-off-on cannot install two
/// hooks), the generation tells a thread that was superseded while installing to unhook and
/// end instead of staying, and switching off posts WM_QUIT to the recorded thread.
#[cfg(windows)]
struct HookState {
    generation: u64,
    /// The hook thread's id once installed, 0 while starting or off.
    tid: u32,
    starting: bool,
}
#[cfg(windows)]
static HOOK: Mutex<HookState> = Mutex::new(HookState { generation: 0, tid: 0, starting: false });
/// The first press of a possible double: when (ms since start), the clipboard sequence before it, and
/// the foreground window it was pressed in. Atomics only — the hook callback takes no lock.
#[cfg(windows)]
static LAST_COPY_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
#[cfg(windows)]
static LAST_COPY_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
#[cfg(windows)]
static LAST_COPY_FRONT: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
#[cfg(windows)]
static HOOK_START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

/// Whether a copy landed since `before`: the clipboard sequence number moved. For double Ctrl+C the
/// baseline is taken before the first press, not the second: the first press is the one that copies the
/// selection, and the second copy of the same selection does not move the number in apps that no-op a
/// copy that changes nothing, so a baseline before the second press would turn those away. A baseline
/// before the first press still proves a copy landed during the gesture — a stale clipboard from before
/// it (a password copied earlier, a copy that failed) keeps its number and is never sent on. The
/// foreground window must also be the same at both presses (the hook checks), so a copy another app
/// made in between is not mistaken for the selection.
#[cfg_attr(not(windows), allow(dead_code))]
fn copy_landed(before: u32, now: u32) -> bool {
    before != now
}

#[cfg(windows)]
pub fn set_double_copy(app: &AppHandle, on: bool) {
    DOUBLE_COPY.store(on, Ordering::Relaxed);
    if on {
        let _ = DOUBLE_COPY_APP.set(app.clone());
        let generation = {
            let mut hook = HOOK.lock().unwrap_or_else(|e| e.into_inner());
            if hook.tid != 0 || hook.starting {
                return;
            }
            hook.starting = true;
            hook.generation += 1;
            hook.generation
        };
        thread::spawn(move || unsafe {
            use windows::Win32::System::Threading::GetCurrentThreadId;
            use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, SetWindowsHookExW, UnhookWindowsHookEx, MSG, WH_KEYBOARD_LL, WM_QUIT};
            let installed = SetWindowsHookExW(WH_KEYBOARD_LL, Some(double_copy_proc), None, 0);
            let still_wanted = {
                let mut hook = HOOK.lock().unwrap_or_else(|e| e.into_inner());
                hook.starting = false;
                // Superseded while installing (switched off, or off and on again): this hook
                // goes away again instead of staying beside its replacement.
                let wanted = hook.generation == generation && DOUBLE_COPY.load(Ordering::Relaxed);
                if wanted && installed.is_ok() {
                    hook.tid = GetCurrentThreadId();
                }
                wanted
            };
            let Ok(hook) = installed else {
                // Nothing recorded, so the next switch-on tries again instead of staying dead.
                return;
            };
            if still_wanted {
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    if msg.message == WM_QUIT {
                        break;
                    }
                }
            }
            let _ = UnhookWindowsHookEx(hook);
            let mut state = HOOK.lock().unwrap_or_else(|e| e.into_inner());
            if state.generation == generation {
                state.tid = 0;
            }
        });
    } else {
        LAST_COPY_MS.store(0, Ordering::Relaxed);
        let tid = {
            let mut hook = HOOK.lock().unwrap_or_else(|e| e.into_inner());
            hook.generation += 1;
            std::mem::take(&mut hook.tid)
        };
        if tid != 0 {
            use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
            // A failed post means the thread is already gone; its exit clears the slot.
            let _ = unsafe { PostThreadMessageW(tid, WM_QUIT, Default::default(), Default::default()) };
        }
    }
}

#[cfg(windows)]
unsafe extern "system" fn double_copy_proc(code: i32, wparam: windows::Win32::Foundation::WPARAM, lparam: windows::Win32::Foundation::LPARAM) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_C, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
    use windows::Win32::UI::WindowsAndMessaging::{CallNextHookEx, KBDLLHOOKSTRUCT, LLKHF_INJECTED, WM_KEYDOWN, WM_KEYUP};
    // Holding Ctrl+C down repeats keydown with no keyup between: only a press after a release counts, so a
    // held copy (a terminal's, say) never adds up to a double. Ctrl+Shift+C and friends are other commands,
    // not copies, and do not count either. The release is noted even while switched off, so a key let go
    // then is not swallowed by the next press after switching on.
    static C_DOWN: AtomicBool = AtomicBool::new(false);
    if code >= 0 {
        let key = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        if key.vkCode == VK_C.0 as u32 && wparam.0 as u32 == WM_KEYUP {
            C_DOWN.store(false, Ordering::Relaxed);
        }
        if DOUBLE_COPY.load(Ordering::Relaxed) {
            let down = |vk: VIRTUAL_KEY| GetAsyncKeyState(vk.0 as i32) < 0;
            let plain_copy = down(VK_CONTROL) && !down(VK_MENU) && !down(VK_SHIFT) && !down(VK_LWIN) && !down(VK_RWIN);
            if wparam.0 as u32 == WM_KEYDOWN && key.vkCode == VK_C.0 as u32 && plain_copy && !C_DOWN.swap(true, Ordering::Relaxed) && !key.flags.contains(LLKHF_INJECTED) && !own_window_in_front() {
                let start = *HOOK_START.get_or_init(Instant::now);
                let now_ms = start.elapsed().as_millis() as u64;
                let front = unsafe { GetForegroundWindow() }.0 as isize;
                let last_ms = LAST_COPY_MS.load(Ordering::Relaxed);
                let same_window = LAST_COPY_FRONT.load(Ordering::Relaxed) == front;
                if last_ms != 0 && now_ms.saturating_sub(last_ms) < 500 && same_window {
                    let before = LAST_COPY_SEQ.load(Ordering::Relaxed);
                    LAST_COPY_MS.store(0, Ordering::Relaxed);
                    // Off the hook at once: a low-level hook that dawdles is silently removed by Windows.
                    thread::spawn(move || double_copy_landed(before));
                } else {
                    LAST_COPY_SEQ.store(unsafe { GetClipboardSequenceNumber() }, Ordering::Relaxed);
                    LAST_COPY_FRONT.store(front, Ordering::Relaxed);
                    LAST_COPY_MS.store(now_ms.max(1), Ordering::Relaxed);
                }
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// The second Ctrl+C landed: wait for the copy, refuse a password field (or one that cannot be
/// confirmed), and send what was copied to the notch.
#[cfg(windows)]
fn double_copy_landed(before: u32) {
    // The copy lands a moment later (a slow app may only deliver the first one now): wait for the
    // sequence number to move, as the shortcut's copy does. Unmoved means nothing was selected, the
    // copy failed, or the field refused it — what is on the clipboard is not the selection either
    // way, so the stale text is never sent on.
    let landed = wait_for(Duration::from_millis(600), || copy_landed(before, unsafe { GetClipboardSequenceNumber() }));
    // The password check runs whether or not a copy landed: in a password field the app refuses
    // the copy itself, so the sequence never moves and "nothing selected" would be a lie over a
    // selection the user can see. Unconfirmed only refuses when a copy actually landed — with
    // nothing copied there is nothing to protect, and a stray double press in an app UI
    // Automation cannot read (WeChat) still just says nothing was selected.
    let (text, password, error) = match password_state() {
        Uia::Password => (String::new(), true, None),
        Uia::Unconfirmed if landed => (String::new(), false, Some("unconfirmed")),
        _ if landed => (arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default(), false, None),
        _ => (String::new(), false, None),
    };
    if let Some(app) = DOUBLE_COPY_APP.get() {
        let _ = app.emit_to("notch", "notch://translate-selection", serde_json::json!({ "text": text, "password": password, "error": error }));
    }
}

/// Copying inside Crest itself (the tool's fields) is not a selection to translate.
#[cfg(windows)]
fn own_window_in_front() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
    pid == std::process::id()
}

#[tauri::command]
pub fn clipboard_delete(id: u64, app: AppHandle, state: State<'_, ClipboardState>) {
    state.entries.lock().unwrap().retain(|e| e.id != id);
    emit(&app, &state);
}

#[tauri::command]
pub fn clipboard_clear(app: AppHandle, state: State<'_, ClipboardState>) {
    state.entries.lock().unwrap().clear();
    emit(&app, &state);
}

/// Large preview of an image entry (copied image or first image file).
#[derive(Serialize)]
pub struct Preview {
    src: String,
    width: u32,
    height: u32,
}

const PREVIEW_SIZE: u32 = 1400;

/// An entry's picture: a copied image's PNG, or the first image among copied files.
enum Picture {
    Png(Vec<u8>),
    File(PathBuf),
}

impl Picture {
    /// Copied out of the history, so the lock goes before the slow decode. None for text, an entry that is gone, files without an image.
    fn of(state: &ClipboardState, id: u64) -> Option<Self> {
        let entries = state.entries.lock().unwrap();
        match &entries.iter().find(|e| e.id == id)?.content {
            Content::Image(img) => Some(Self::Png(img.png.clone())),
            Content::Files(files) => files.iter().find(|p| is_image_file(p)).cloned().map(Self::File),
            Content::Text(_) => None,
        }
    }

    fn rgba(self) -> Option<image::RgbaImage> {
        Some(match self {
            Self::Png(png) => image::load_from_memory_with_format(&png, image::ImageFormat::Png).ok()?.to_rgba8(),
            Self::File(path) => image::open(path).ok()?.to_rgba8(),
        })
    }
}

#[tauri::command]
pub async fn clipboard_preview(id: u64, state: State<'_, ClipboardState>) -> Result<Option<Preview>, String> {
    let Some(source) = Picture::of(&state, id) else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || {
        let rgba = source.rgba()?;
        let (width, height) = rgba.dimensions();
        let scale = (PREVIEW_SIZE as f32 / width.max(height) as f32).min(1.0);
        let (w, h) = (((width as f32 * scale) as u32).max(1), ((height as f32 * scale) as u32).max(1));
        let small = image::imageops::resize(&rgba, w, h, image::imageops::FilterType::Triangle);
        let mut png = Vec::new();
        small.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
        Some(Preview { src: format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)), width, height })
    })
    .await
    .map_err(|e| e.to_string())
}

/// What an image entry says in words: `what` "text" reads it with Windows' OCR, a line to a line; "qr" is the first QR code in it.
/// None for an entry without a picture, or nothing of that kind in it. Errors: "unsupported" (OCR off Windows), "no-ocr",
/// "failed", "unknown".
#[tauri::command]
pub async fn clipboard_read(id: u64, what: String, state: State<'_, ClipboardState>) -> Result<Option<String>, String> {
    let Some(picture) = Picture::of(&state, id) else { return Ok(None) };
    match what.as_str() {
        "qr" => tauri::async_runtime::spawn_blocking(move || picture.rgba().and_then(|img| qr_in(&img))).await.map_err(|e| e.to_string()),
        "text" => ocr_text(picture).await,
        _ => Err("unknown".into()),
    }
}

fn qr_in(img: &image::RgbaImage) -> Option<String> {
    crate::qr::decode(img.width() as usize, img.height() as usize, &crate::qr::luma_over_white(img.as_raw()))
}

#[cfg(windows)]
async fn ocr_text(picture: Picture) -> Result<Option<String>, String> {
    let read = move || picture.rgba().ok_or_else(|| "failed".to_string()).and_then(|img| crate::capture::find::read_picture(&img));
    let (text, _) = tauri::async_runtime::spawn_blocking(read).await.map_err(|e| e.to_string())??;
    Ok((!text.trim().is_empty()).then_some(text))
}

#[cfg(not(windows))]
async fn ocr_text(_: Picture) -> Result<Option<String>, String> {
    Err("unsupported".into())
}

/// Opens an image entry's QR code in the browser when it is a web link (`web_link`), read again here: the page never names the
/// address that opens. Errors: "no-qr", "not-a-link".
#[tauri::command]
pub async fn clipboard_open_qr(id: u64, state: State<'_, ClipboardState>) -> Result<(), String> {
    let picture = Picture::of(&state, id).ok_or("no-qr")?;
    let text = tauri::async_runtime::spawn_blocking(move || picture.rgba().and_then(|img| qr_in(&img))).await.map_err(|e| e.to_string())?.ok_or("no-qr")?;
    let url = web_link(&text).ok_or("not-a-link")?;
    crate::open_url(url.as_str())
}

/// A QR code's text that opens: an http or https address with a host and no name or password before it (`user@` can pass
/// one site off as another). Anything else (a Wi-Fi network, a sign-in secret, another scheme) never opens.
fn web_link(text: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(text.trim()).ok()?;
    let fine = matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(|h| !h.is_empty()) && url.username().is_empty() && url.password().is_none();
    fine.then_some(url)
}

/// Texts above this are not handed out for decoding (src/features/clipboard/decode.ts looks at 100 KB at most).
const MAX_DECODE_BYTES: usize = 100_000;

/// The whole text of a text or link entry, for the decode chips: the list only carries the first `PREVIEW_CHARS`
/// characters. None for other entries, entries that are gone and texts over `MAX_DECODE_BYTES`.
#[tauri::command]
pub fn clipboard_text(id: u64, state: State<'_, ClipboardState>) -> Option<String> {
    let entries = state.entries.lock().unwrap();
    match &entries.iter().find(|e| e.id == id)?.content {
        Content::Text(t) if t.len() <= MAX_DECODE_BYTES => Some(t.trim().to_string()),
        _ => None,
    }
}

/// Ctrl+V in Shelf/Converter: files from the clipboard as paths. A copied image
/// (screenshot) is saved as PNG under Pictures/Crest and that path is returned.
#[tauri::command]
pub async fn clipboard_paste_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    // The Pictures known folder: moved by the user or by OneDrive backup, it is not always ~/Pictures.
    let pictures = tauri::Manager::path(&app).picture_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut clipboard = Clipboard::new().map_err(|e| e.to_string())?;
        if let Ok(files) = clipboard.get().file_list() {
            // The Shelf takes files only, so a copied folder counts as nothing to paste (and not as a silent success).
            let files: Vec<_> = files.iter().filter(|p| p.is_file()).collect();
            if !files.is_empty() {
                return Ok(files.iter().map(|p| p.display().to_string()).collect());
            }
        }
        // Like the history: Office adds an image of the cells to text, so copied text wins and becomes a text card.
        if clipboard.get_text().is_ok_and(|t| !t.trim().is_empty() && !is_url(t.trim())) {
            return Ok(vec![]);
        }
        let Ok(img) = clipboard.get_image() else { return Ok(vec![]) };
        let rgba = image::RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned()).ok_or("Cannot read image")?;
        let dir = pictures.join("Crest");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let stamp = local_stamp();
        let mut path = dir.join(format!("Pasted {stamp}.png"));
        for n in 2.. {
            if !path.exists() {
                break;
            }
            path = dir.join(format!("Pasted {stamp} ({n}).png"));
        }
        rgba.save(&path).map_err(|e| e.to_string())?;
        Ok(vec![path.display().to_string()])
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "2026-10-04 22-41-03" in local time (for file names).
#[cfg(windows)]
fn local_stamp() -> String {
    use windows::Win32::System::SystemInformation::GetLocalTime;
    let t = unsafe { GetLocalTime() };
    format!("{:04}-{:02}-{:02} {:02}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond)
}

#[cfg(not(windows))]
fn local_stamp() -> String {
    jiff::Zoned::now().strftime("%Y-%m-%d %H-%M-%S").to_string()
}

pub fn spawn(app: AppHandle) {
    thread::spawn(move || {
        let formats = PrivateFormats::register();
        let state = app.state::<ClipboardState>();
        // Ignore whatever is already in the clipboard at startup.
        *state.last_seq.lock().unwrap() = unsafe { GetClipboardSequenceNumber() };

        loop {
            thread::sleep(POLL);
            let seq = unsafe { GetClipboardSequenceNumber() };
            if seq == *state.last_seq.lock().unwrap() {
                continue;
            }
            // A selection capture's simulated copy is not the user's copy (CAPTURING): step over it.
            if CAPTURING.load(Ordering::Relaxed) {
                *state.last_seq.lock().unwrap() = seq;
                continue;
            }

            let mode = state.mode.load(Ordering::Relaxed);
            // Another app may hold the clipboard briefly; try again next round.
            let private = if mode == MODE_OFF { Some(true) } else { formats.is_private() };
            let content = match private {
                None => None,
                Some(true) => Some(None),
                Some(false) if mode == MODE_TEXT => read_text(),
                Some(false) => read_content(),
            };
            let Some(content) = content else { continue };
            *state.last_seq.lock().unwrap() = seq;

            if let Some(content) = content {
                add(&state, content);
                emit(&app, &state);
            }
        }
    });
}

/// Formats password managers (KeePass, 1Password, Bitwarden …) use to mark content
/// as "don't record".
#[cfg(windows)]
struct PrivateFormats {
    /// Presence alone means: don't record.
    exclude: [u32; 2],
    /// Only a DWORD value of 0 means: keep out of history.
    can_include: u32,
}

#[cfg(windows)]
impl PrivateFormats {
    fn register() -> Self {
        unsafe {
            Self {
                exclude: [
                    RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")),
                    RegisterClipboardFormatW(w!("Clipboard Viewer Ignore")),
                ],
                can_include: RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory")),
            }
        }
    }

    /// `None` = the clipboard is held by another app right now (retry).
    fn is_private(&self) -> Option<bool> {
        let available = |f: u32| f != 0 && unsafe { IsClipboardFormatAvailable(f) }.is_ok();
        if self.exclude.iter().any(|&f| available(f)) {
            return Some(true);
        }
        if !available(self.can_include) {
            return Some(false);
        }
        Some(read_dword(self.can_include)? == Some(0))
    }
}

/// On a Mac the marks are pasteboard types, read on each change (macos/mod.rs).
#[cfg(any(target_os = "macos", target_os = "linux"))]
struct PrivateFormats;

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl PrivateFormats {
    fn register() -> Self {
        PrivateFormats
    }

    fn is_private(&self) -> Option<bool> {
        Some(crate::native::pasteboard_is_private())
    }
}

/// `None` = the clipboard could not be opened; `Some(None)` = the format holds no DWORD.
#[cfg(windows)]
fn read_dword(format: u32) -> Option<Option<u32>> {
    unsafe {
        OpenClipboard(None).ok()?;
        let value = GetClipboardData(format).ok().and_then(|handle| {
            let global = HGLOBAL(handle.0);
            let ptr = GlobalLock(global) as *const u32;
            let value = (!ptr.is_null() && GlobalSize(global) >= 4).then(|| *ptr);
            let _ = GlobalUnlock(global);
            value
        });
        let _ = CloseClipboard();
        Some(value)
    }
}

/// `None` = not readable right now (retry), `Some(None)` = nothing useful.
fn read_content() -> Option<Option<Content>> {
    let mut clipboard = Clipboard::new().ok()?;
    if let Ok(files) = clipboard.get().file_list() {
        if !files.is_empty() {
            return Some(Some(Content::Files(files)));
        }
    }
    let text = clipboard.get_text().ok().filter(|t| !t.trim().is_empty());
    if text.as_ref().is_some_and(|t| t.len() > MAX_TEXT_BYTES) {
        return Some(None);
    }
    // Browsers often add the image URL as text on "Copy image", so the image wins.
    // Office adds an image of the cells to text, so text wins there, and that image is not even decoded.
    let image = match &text {
        Some(t) if !is_url(t.trim()) => None,
        _ => clipboard.get_image().ok(),
    };

    Some(match (text, image) {
        (Some(_), Some(img)) => StoredImage::new(img).map(Content::Image),
        (Some(t), None) => Some(Content::Text(t)),
        (None, Some(img)) => StoredImage::new(img).map(Content::Image),
        (None, None) => None,
    })
}

/// Text only (no files, no image is read or encoded).
fn read_text() -> Option<Option<Content>> {
    let mut clipboard = Clipboard::new().ok()?;
    Some(clipboard.get_text().ok().filter(|t| !t.trim().is_empty() && t.len() <= MAX_TEXT_BYTES).map(Content::Text))
}

fn is_url(text: &str) -> bool {
    !text.contains(char::is_whitespace)
        && (text.starts_with("http://") || text.starts_with("https://") || text.starts_with("www."))
}

/// The same text, or the same picture: copying an entry back from the history must not add it a second time. Pictures are
/// compared by size and PNG bytes, which is exact because the encoder gives the same bytes for the same pixels.
fn same(a: &Content, b: &Content) -> bool {
    match (a, b) {
        (Content::Text(a), Content::Text(b)) => a == b,
        (Content::Image(a), Content::Image(b)) => a.width == b.width && a.height == b.height && a.png == b.png,
        _ => false,
    }
}

fn add(state: &ClipboardState, content: Content) {
    // Same text or picture copied again: move the existing entry to the top.
    if matches!(content, Content::Text(_) | Content::Image(_)) {
        let mut entries = state.entries.lock().unwrap();
        if let Some(i) = entries.iter().position(|e| same(&e.content, &content)) {
            let mut entry = entries.remove(i);
            entry.item.copied_at = now_ms();
            entries.insert(0, entry);
            return;
        }
    }

    let id = {
        let mut next = state.next_id.lock().unwrap();
        *next += 1;
        *next
    };
    // Outside the lock: a file thumbnail decodes an image and would block the history commands.
    let Some(item) = describe(id, &content) else { return };
    let mut entries = state.entries.lock().unwrap();
    entries.insert(0, Entry { id, content, item });

    let mut images = 0;
    entries.retain(|e| {
        if matches!(e.content, Content::Image(_)) {
            images += 1;
            images <= MAX_IMAGES
        } else {
            true
        }
    });
    entries.truncate(MAX_ITEMS);
}

fn describe(id: u64, content: &Content) -> Option<ClipItem> {
    let copied_at = now_ms();
    Some(match content {
        Content::Text(t) => {
            let trimmed = t.trim();
            ClipItem {
                id,
                kind: if is_url(trimmed) { "link" } else { "text" },
                text: trimmed.chars().take(PREVIEW_CHARS).collect(),
                thumbnail: None,
                folders: 0,
                copied_at,
            }
        }
        Content::Image(img) => {
            ClipItem {
                id,
                kind: "image",
                text: format!("{} × {}", img.width, img.height),
                thumbnail: Some(img.thumbnail.clone()),
                folders: 0,
                copied_at,
            }
        }
        Content::Files(files) => {
            let names: Vec<String> = files
                .iter()
                .map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.display().to_string()))
                .collect();
            // First image file as preview, so copied photos look like photos.
            let thumbnail = files.iter().find(|p| is_image_file(p)).and_then(|p| file_thumbnail(p));
            let folders = files.iter().filter(|p| p.is_dir()).count();
            ClipItem { id, kind: "files", text: names.join("\n"), thumbnail, folders, copied_at }
        }
    })
}

pub fn is_image_file(path: &Path) -> bool {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .is_some_and(|e| crate::convert::IMAGE_IN.contains(&e.as_str()))
}

pub fn file_thumbnail(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > MAX_THUMB_FILE_BYTES {
        return None;
    }
    // Decoding a cloud-only file would download it.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const OFFLINE: u32 = 0x1000;
        const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        if meta.file_attributes() & (OFFLINE | RECALL_ON_DATA_ACCESS) != 0 {
            return None;
        }
    }
    thumbnail(&image::open(path).ok()?.to_rgba8())
}

pub(crate) fn thumbnail(rgba: &image::RgbaImage) -> Option<String> {
    let scale = (THUMB_SIZE as f32 / rgba.width().max(rgba.height()) as f32).min(1.0);
    let (w, h) = (((rgba.width() as f32 * scale) as u32).max(1), ((rgba.height() as f32 * scale) as u32).max(1));
    let small = image::imageops::thumbnail(rgba, w, h);
    let mut png = Vec::new();
    small.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
}

fn items(state: &ClipboardState) -> Vec<ClipItem> {
    state.entries.lock().unwrap().iter().map(|e| e.item.clone()).collect()
}

fn emit(app: &AppHandle, state: &ClipboardState) {
    let _ = app.emit("clipboard://update", items(state));
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_web_link_in_a_qr_code_opens() {
        let opens = |t: &str| super::web_link(t).map(|u| u.to_string());
        assert_eq!(opens(" https://example.com/menu?table=12 ").as_deref(), Some("https://example.com/menu?table=12"));
        assert_eq!(opens("http://192.168.1.20:8080/").as_deref(), Some("http://192.168.1.20:8080/"));
        for no in [
            "javascript:alert(1)",
            "file:///C:/Windows/System32/cmd.exe",
            "ms-settings:privacy",
            "otpauth://totp/Crest:me?secret=JBSWY3DPEHPK3PXP",
            "WIFI:S:Home;T:WPA;P:secret;;",
            "https://google.com@evil.example/",
            "https://user:pass@example.com/",
            "example.com",
            "",
        ] {
            assert!(opens(no).is_none(), "{no}");
        }
    }

    /// Windows' OCR on a real screenshot from the docs, light text on dark. Ignored by default: it needs an OCR language on the PC
    /// (`cargo test --lib ocr_reads -- --ignored`).
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn ocr_reads_a_screenshot_line_by_line() {
        let img = image::open(concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/media/features/clipboard.png")).unwrap().to_rgba8();
        let (text, _) = crate::capture::find::read_picture(&img).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert!(lines.contains(&"Clipboard") && lines.contains(&"Nothing copied yet"), "{text}");
    }

    #[test]
    fn the_same_text_or_picture_is_one_entry() {
        let image = |png: &[u8]| Content::Image(StoredImage { width: 2, height: 1, png: png.to_vec(), thumbnail: String::new() });
        assert!(same(&image(b"a"), &image(b"a")));
        assert!(!same(&image(b"a"), &image(b"b")), "other pixels");
        assert!(!same(&image(b"a"), &Content::Text("a".into())));
        assert!(same(&Content::Text("x".into()), &Content::Text("x".into())));
        let other_size = Content::Image(StoredImage { width: 1, height: 2, png: b"a".to_vec(), thumbnail: String::new() });
        assert!(!same(&image(b"a"), &other_size));
    }

    use super::*;

    /// A UI-like tile: flat panels with rows of pseudo-random "glyphs" (fixed seed), like a window of text.
    fn ui_tile() -> image::RgbaImage {
        let mut seed = 0x2545_f491u32;
        let mut next = move || { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; seed };
        let glyphs: Vec<u32> = (0..64 * 40).map(|_| next()).collect();
        image::RgbaImage::from_fn(512, 320, |x, y| {
            let panel = if x < 140 { [32, 33, 38, 255] } else { [24, 24, 28, 255] };
            let (col, row) = (x / 8, y / 8);
            let ink = y % 8 < 6 && x % 8 < 6 && glyphs[(row * 64 + col) as usize % glyphs.len()] % 3 != 0;
            image::Rgba(if ink && y > 24 { [220, 222, 228, 255] } else { panel })
        })
    }

    /// A 4K "screenshot" tiled from a UI-like tile: round trip is lossless and far smaller than RGBA.
    #[test]
    fn stored_image_is_lossless_and_compact() {
        let tile = ui_tile();
        let (w, h) = (3840, 2160);
        let shot = image::RgbaImage::from_fn(w, h, |x, y| *tile.get_pixel(x % tile.width(), y % tile.height()));
        let raw = shot.as_raw().len();

        let started = std::time::Instant::now();
        let stored = StoredImage::new(ImageData { width: w as usize, height: h as usize, bytes: shot.as_raw().clone().into() }).unwrap();
        let encode = started.elapsed();
        let started = std::time::Instant::now();
        let back = stored.rgba().unwrap();
        let decode = started.elapsed();

        println!("raw {} MB → png {:.2} MB, encode {encode:?}, decode {decode:?}", raw / 1_048_576, stored.png.len() as f64 / 1_048_576.0);
        assert_eq!((stored.width, stored.height), (w, h));
        assert!(back == shot, "pixels changed");
        assert!(stored.png.len() * 5 < raw, "not compressed enough");
        assert!(stored.thumbnail.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn wait_for_stops_once_ready() {
        let mut polls = 0;
        assert!(wait_for(Duration::from_secs(5), || {
            polls += 1;
            polls == 3
        }));
        assert_eq!(polls, 3);
    }

    #[test]
    fn a_copy_counts_only_once_the_sequence_number_moves() {
        // Nothing copied during the gesture: what is on the clipboard is stale and must not be sent on.
        assert!(!copy_landed(41, 41));
        // The first press copied the selection; the second may no-op, so one move is enough.
        assert!(copy_landed(41, 42));
        assert!(copy_landed(41, 43));
    }

    #[test]
    fn wait_for_gives_up_after_the_limit() {
        let started = std::time::Instant::now();
        assert!(!wait_for(Duration::from_millis(60), || false));
        assert!(started.elapsed() >= Duration::from_millis(60));
    }

    /// A text clicked after a large picture reaches the clipboard after it, however long the picture takes.
    #[test]
    fn copies_land_in_the_order_of_the_clicks() {
        let state = ClipboardState::default();
        let landed = Mutex::new(Vec::new());
        let copy = |what: &'static str, takes: u64| {
            let landed = &landed;
            in_turn(&state, async move {
                tokio::time::sleep(Duration::from_millis(takes)).await;
                landed.lock().unwrap().push(what);
            })
        };
        tauri::async_runtime::block_on(async { tokio::join!(copy("picture", 80), copy("text", 0)) });
        assert_eq!(*landed.lock().unwrap(), ["picture", "text"]);
    }

    /// The notch closes while a large picture is still being copied: the paste goes to the app that has the keyboard back.
    #[test]
    fn a_paste_follows_the_keyboard_the_closing_notch_gave_back() {
        assert_eq!(given_back(7, 0), Some(7));
        // Still open, or another app noted since: the paste gives the keyboard back itself.
        assert_eq!(given_back(7, 7), None);
        assert_eq!(given_back(7, 9), None);
        // No app had the keyboard: the entry is only copied.
        assert_eq!(given_back(0, 0), None);
    }

    /// The DIB holds the header Windows reads, then the rows bottom-up as BGRA, alpha kept.
    #[cfg(windows)]
    #[test]
    fn dib_is_bottom_up_bgra_after_its_header() {
        let img = image::RgbaImage::from_raw(2, 2, vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 255]).unwrap();
        let dib = dibv5(&img);
        let word = |at: usize| u32::from_le_bytes(dib[at..at + 4].try_into().unwrap());
        assert_eq!((word(0), word(4), word(8)), (124, 2, 2), "size, width, height");
        assert_eq!(u16::from_le_bytes([dib[14], dib[15]]), 32, "bits per pixel");
        assert_eq!((word(16), word(20)), (3, 16), "BI_BITFIELDS, image bytes");
        assert_eq!((word(40), word(44), word(48), word(52)), (0x00ff_0000, 0x0000_ff00, 0x0000_00ff, 0xff00_0000), "masks");
        assert_eq!(dib.len(), 124 + 16);
        assert_eq!(&dib[124..], [11, 10, 9, 12, 15, 14, 13, 255, 3, 2, 1, 4, 7, 6, 5, 8]);
    }

    /// V let go before Ctrl: the other way round the app sees a plain "v" typed.
    #[cfg(windows)]
    #[test]
    fn ctrl_v_lets_go_of_v_before_ctrl() {
        let keys: Vec<_> = ctrl_v().iter().map(|i| unsafe { (i.Anonymous.ki.wVk, i.Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP)) }).collect();
        assert_eq!(keys, [(VK_CONTROL, false), (VK_V, false), (VK_V, true), (VK_CONTROL, true)]);
    }
}
