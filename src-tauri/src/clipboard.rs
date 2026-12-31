//! Clipboard history.
//!
//! A thread polls `GetClipboardSequenceNumber` (cheap, no window needed; on a Mac the pasteboard's change count) and
//! reads the content on every change. Password manager content is skipped.
//! History lives in memory only and is empty after a restart (privacy). Only a picture dragged out gets a file,
//! for as long as its entry stays in the history (clip_drag.rs).

use std::future::Future;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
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
    CloseClipboard, CountClipboardFormats, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW,
};
#[cfg(windows)]
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_C, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_V,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::{clip_drag, now_ms};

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
static CAPTURE_LOCK: CaptureLock = CaptureLock::new();

/// The capture lock, hand-rolled over a flag and a condvar instead of a plain `Mutex<()>`: the
/// late-copy watcher has to keep the lock on its own thread (copy_selection), and a std
/// `MutexGuard` is not `Send`, so it cannot move into that thread. This guard holds only a
/// `&'static` reference to the lock, which is `Send`, and dropping it — on the capture thread,
/// on the watcher thread, or while unwinding a panic — frees the lock and wakes the next press.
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
/// the selection is not a copy the user made. Other histories (Win+V, cloud) may still take it — only the
/// app in front decides what its copy carries, and no private mark can be added to it from here. The value
/// is the generation of the capture that owns the flag, 0 when idle: its owner may clear only its own
/// generation, never a newer capture's flag, and a newer capture takes the flag over at its start so a
/// panicked owner cannot leave it set (which would silence the history poll for good). A late-copy
/// watcher keeps CAPTURE_LOCK until it is done (copy_selection), so no newer capture can start inside
/// its window and supersede it: the next press waits out the watcher's 200 ms at most, and then reads
/// a clipboard the watcher has already put back.
static CAPTURING: AtomicU64 = AtomicU64::new(0);
/// Which capture owns CAPTURING: only that generation's guard may clear the flag.
#[cfg(windows)]
static CAPTURE_GEN: AtomicU64 = AtomicU64::new(0);

/// Owns CAPTURING for one generation: dropping it clears the flag only while that generation still owns
/// it, so every exit — landed, blocked, aborted, a panic unwinding through the copy, the watcher being
/// superseded — leaves the flag as it should be without a clear at each return.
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
/// on key input — the mask key itself would erase the very selection the direct read is about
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
/// copy. A password field is refused either way — read or copied, never — and so is a field whose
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
        // what the user marked — and the copy fallback is refused there anyway. The card then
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

/// What UI Automation could establish about the focused element.
#[cfg(windows)]
enum Uia {
    /// The selection, read directly, from a field confirmed not to be a password field.
    Text(String),
    /// Nothing is selected, so nothing is read or copied and the simulated copy is skipped: UI
    /// Automation positively reports no selection (the text pattern supports selection and every
    /// range it returns is degenerate, with no pattern on the focused chain unable to answer, and
    /// the focus is not a document — a focused document's degenerate empty range is not trusted,
    /// see document_focus),
    /// the selection it returns is whitespace
    /// alone, or the focus holds no text selection at all (a menu, the desktop's icon list). An empty
    /// selection carries no password state worth confirming — there is nothing to refuse — so this
    /// says nothing about the field; a selection that exists but cannot be confirmed is `Unconfirmed`.
    Empty,
    /// A password field: refused.
    Password,
    /// The password state could not be confirmed (timeout, failed query): refused, fail-closed.
    Unconfirmed,
    /// Confirmed not a password field — by the enclosing element itself when a selection was found
    /// with direct reading off, by the focused element itself when no pattern answered — but no
    /// text was read: the caller copies instead.
    Copy,
}

/// The selection through UI Automation's TextPattern, on its own thread with a short wait: a hung app
/// must not hold the shortcut (the thread is left to finish on its own then). A timeout is Unconfirmed,
/// never a licence to copy. The password check runs even with direct reading switched off (`read`
/// false): copying a password field's selection is no better, so the ancestor walk below then only
/// establishes the enclosing element's password state and reads no text.
#[cfg(windows)]
fn uia_selection(read: bool) -> Uia {
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(uia_read(read));
    });
    rx.recv_timeout(Duration::from_millis(300)).unwrap_or(Uia::Unconfirmed)
}

#[cfg(windows)]
#[derive(PartialEq)]
enum Pw {
    Yes,
    No,
    Unknown,
}

// A revealed password field loses its mark: the eye toggle on a login form swaps type=password for
// type=text, IsPassword goes false, and the plain text sits there selectable. What still names it a
// password is the field itself (name, help text, automation id, class — "password", "pwd", 密码 …)
// or the label beside it. A one-time-code field is the same case: a password manager shows
// its TOTP in a plain text field labelled 验证码 (TOTP), IsPassword false, and the code is as
// sendable as a password once read, so its names count here too. autocomplete is not exposed through UI Automation, so it cannot help.
// Only an edit field is judged this way, and a label or a named wrapper only counts when the field
// is the sole edit in that wrapper, so the account field of the same form, or a search box on a
// page that merely mentions passwords, stays usable. A fully custom field with no mark at all
// cannot be told from a normal one; that residue is documented rather than papered over.
// The wrapper side is kept narrow on purpose: a chat composer's ancestors are the conversation
// itself within a level or two, so an unbounded label scan finds the word password in a message,
// a conversation title, a login area elsewhere on the page, or the field's own typed content,
// and refuses a plain chat box. Only the two nearest plain containers, scanned to their end,
// holding a bare short label outside any other control, count (see wrapper). IsPassword
// answering false cannot veto any of this: a revealed field answers false too, and that is
// exactly the case this heuristic exists for. The string judgements are pure and ungated, so
// their tests run off Windows too; only gathering the strings needs UI Automation.
#[cfg_attr(not(windows), allow(dead_code))]
fn says_password(text: &str, loose: bool) -> bool {
    says_password_mode(text, if loose { 1 } else { 0 })
}

/// Mode 0: a name or label, judged strictly. Mode 1: a field's own automation id / class,
/// where a bare "pass" token also tells. Mode 2: a wrapper's automation id / class, where
/// neither does. The "otp" token counts only in mode 0: a hashed CSS class such as
/// GitHub's `___uyOtp` splits into an "otp" token, and an identifier carrying one says
/// nothing about the field. "totp" is specific enough to count in the field's own
/// automation id or class (mode 1) — Bitwarden's field carries it there and no label
/// at all — but not in a wrapper's (mode 2), which names the panel, not the field.
fn says_password_mode(text: &str, mode: u8) -> bool {
    let lower = text.to_lowercase();
    const WORDS: &[&str] = &["密码", "密碼", "验证码", "驗證碼", "認証コード", "인증번호", "パスワード", "비밀번호", "пароль", "mot de passe", "contraseña", "senha", "wachtwoord", "hasło", "heslo", "jelszó", "şifre", "รหัสผ่าน"];
    if WORDS.iter().any(|w| lower.contains(w)) {
        return true;
    }
    // Tokens split on punctuation and camel humps, so "loginPasswordInput" and "pwd-box" both tell.
    let mut token = String::new();
    let mut prev_lower = false;
    let check = |token: &str| matches!(token, "password" | "passwd" | "pwd" | "passwort" | "passcode") || (mode <= 1 && token == "totp") || (mode == 0 && token == "otp") || (mode == 1 && token == "pass");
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

/// A label naming the field a password: short, because a sentence mentioning passwords is prose,
/// not a label. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn label_says_password(text: &str) -> bool {
    text.trim().chars().count() <= 48 && says_password(text, false)
}

/// The field's own strings naming it a password: name, help, description, legacy name, aria text
/// and its label by reference strictly, automation id and class loosely ("pass-input" is a password
/// field, not a search). Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn field_says_password(strict: &[&str], loose: &[&str]) -> bool {
    strict.iter().any(|text| says_password(text, false)) || loose.iter().any(|text| says_password(text, true))
}

/// A wrapper around the field naming it a password, judged more strictly than the field itself:
/// only a short name saying password outright counts — a long container name is page prose as often
/// as it is a mark on this field — or its automation id / class, which are identifiers at any
/// length, still never the loose "pass" token, and never help, description or aria text. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn container_says_password(name: &str, automation_id: &str, class_name: &str) -> bool {
    label_says_password(name) || says_password_mode(automation_id, 2) || says_password_mode(class_name, 2)
}

/// Whether an IsPassword variant is an answer at all: only VT_BOOL (11) is. VT_EMPTY (the Ex query
/// ignoring the default for a provider that does not support the property), VT_NULL and VT_ERROR
/// are no answer — VariantToBoolean converts VT_EMPTY to false with S_OK, so converting first would
/// read "never answered" as the element's own No and defeat the fail-closed Unknown. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn password_variant_answer(vt: u16, value: bool) -> Option<bool> {
    (vt == 11).then_some(value)
}

/// A focused document's empty answer is not trusted the way another control's is. A browser
/// document reports the positive form — a degenerate caret range from a pattern claiming to
/// track selection, with no text — even over a visible selection it cannot see: one inside
/// an aria-hidden region, or spanning the animated word spans a heading is built from, is
/// excluded from its text provider while the user sees it marked and Ctrl+C copies it. No
/// range evidence separates that from a truly empty selection: the endpoints compare equal,
/// the text is empty, the enclosing element is the document itself, and expanding the range
/// finds the neighbouring word either way. So a focused document's degenerate empty range,
/// once its ranges are confirmed not to be a password field's, clears one copy fallback
/// instead of answering empty. The compromise is stated rather than hidden: a truly empty
/// selection in a focused document also copies once — Ctrl+C with nothing selected changes
/// nothing on the clipboard, and the card still answers nothing selected, just slower (the
/// copy waits out its landing window, about a second with the retry). That is a deliberate
/// widening of the copy fallback past a positive empty report, confined to a focused
/// document; every other control's positive empty answer still skips the copy. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn document_focus(control_type: i32) -> bool {
    control_type == 50030 // Document
}

#[cfg(windows)]
fn uia_read(read: bool) -> Uia {
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::System::Variant::{VariantClear, VariantToBoolean, VariantToString, VT_BOOL};
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker, UIA_AriaPropertiesPropertyId, UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId, UIA_CustomControlTypeId, UIA_EditControlTypeId, UIA_FullDescriptionPropertyId, UIA_GroupControlTypeId, UIA_HelpTextPropertyId, UIA_IsPasswordPropertyId, UIA_LegacyIAccessibleNamePropertyId, UIA_NamePropertyId, UIA_PaneControlTypeId, UIA_TextControlTypeId, UIA_PROPERTY_ID};
    // The element or one of its parents is a password field: in a browser the focused element is often a
    // wrapper around the input, and the selection's enclosing element can sit inside it either way.
    // A parent answering true therefore vetoes at any depth, but a parent answering false confirms
    // nothing about the element itself — a document or a form around a password field answers false
    // too — so No is only the element's own readable false, and an element that never answers is
    // Unknown, not No, however its parents answered. The Ex query with the default ignored is what
    // makes that distinction: the plain query answers the property's default (false) for an element
    // whose provider does not support IsPassword at all, which would read as its own No; ignored, it
    // answers VT_EMPTY instead. The variant's type is checked before converting, because
    // VariantToBoolean turns VT_EMPTY into false with S_OK: converted blindly, "never answered"
    // would read as the element's own No. Only a VT_BOOL is an answer (password_variant_answer);
    // anything else leaves the element Unknown. The price is refusing a copy from a text field
    // whose provider never answers — a chat box in a browser answers false itself, so it is
    // unaffected — and that is the fail-closed side to err on. A window/pane frame that never
    // answers is refused the same way: an embedded terminal or a remote desktop looks exactly
    // like a self-drawn chat client there, and Ctrl+C in one of those stops a command.
    unsafe fn is_password(automation: &IUIAutomation, element: &IUIAutomationElement) -> Pw {
        unsafe {
            let mut own_no = false;
            let mut current = element.clone();
            let walker = automation.ControlViewWalker().ok();
            for depth in 0..16 {
                if let Ok(mut value) = current.GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true) {
                    let answered = value.Anonymous.Anonymous.vt == VT_BOOL;
                    if answered {
                        if let Ok(b) = VariantToBoolean(&value) {
                            if password_variant_answer(value.Anonymous.Anonymous.vt.0, b.as_bool()) == Some(true) {
                                let _ = VariantClear(&mut value);
                                return Pw::Yes;
                            }
                            if depth == 0 {
                                own_no = true;
                            }
                        }
                    }
                    let _ = VariantClear(&mut value);
                }
                let Some(walker) = &walker else { break };
                let Ok(parent) = walker.GetParentElement(&current) else { break };
                current = parent;
            }
            if own_no { Pw::No } else { Pw::Unknown }
        }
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
    // The strings judged are gathered here; what they say is the pure field_says_password /
    // container_says_password above.
    unsafe fn names_itself(element: &IUIAutomationElement, container: bool) -> bool {
        unsafe {
            if container {
                return container_says_password(
                    &prop_text(element, UIA_NamePropertyId),
                    &prop_text(element, UIA_AutomationIdPropertyId),
                    &prop_text(element, UIA_ClassNamePropertyId),
                );
            }
            // Gathered one at a time, as before, so a field that names itself at once costs one
            // property read, not seven.
            for id in [UIA_NamePropertyId, UIA_HelpTextPropertyId, UIA_FullDescriptionPropertyId, UIA_LegacyIAccessibleNamePropertyId, UIA_AriaPropertiesPropertyId] {
                if field_says_password(&[&prop_text(element, id)], &[]) {
                    return true;
                }
            }
            for id in [UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId] {
                if field_says_password(&[], &[&prop_text(element, id)]) {
                    return true;
                }
            }
            if let Ok(label) = element.CurrentLabeledBy() {
                if field_says_password(&[&prop_text(&label, UIA_NamePropertyId)], &[]) {
                    return true;
                }
            }
            false
        }
    }
    // One wrapper around the field: how many edit fields it holds (stopping past one, which already
    // disqualifies it) and whether a bare text label inside it says password. Bare means the text
    // sits under plain containers only: text inside the field itself is its typed content, inside a
    // button, link or list item a caption or a title, and none of those labels this field. A label
    // is short, too; a sentence mentioning passwords is prose. The scan must also finish: a wrapper
    // too large to scan whole is a page region, not a field wrapper, and a truncated count cannot
    // prove this is its sole edit — nor that the one edit seen is this field — so it disqualifies
    // itself however the part seen looked. A label, an input wrap, an eye toggle and a hint fit
    // well inside the cap; a conversation, a sidebar or a login area elsewhere on the page do not.
    unsafe fn wrapper(automation: &IUIAutomation, walker: &IUIAutomationTreeWalker, root: &IUIAutomationElement, field: &IUIAutomationElement) -> (usize, bool) {
        unsafe {
            let mut edits = 0;
            let mut own = false;
            let mut labelled = false;
            // (element, depth, bare)
            let mut stack = vec![(root.clone(), 0usize, true)];
            let mut seen = 0;
            while let Some((element, depth, bare)) = stack.pop() {
                seen += 1;
                if seen > 24 {
                    return (2, false);
                }
                let kind = control_type(&element);
                match kind {
                    t if t == UIA_EditControlTypeId.0 => {
                        edits += 1;
                        if edits > 1 {
                            return (edits, labelled);
                        }
                        own = automation.CompareElements(&element, field).is_ok_and(|same| same.as_bool());
                    }
                    t if t == UIA_TextControlTypeId.0 && bare => {
                        if label_says_password(&prop_text(&element, UIA_NamePropertyId)) {
                            labelled = true;
                        }
                    }
                    _ => {}
                }
                if depth < 3 {
                    let bare = bare && matches!(kind, t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0);
                    if let Ok(mut child) = walker.GetFirstChildElement(&element) {
                        loop {
                            stack.push((child.clone(), depth + 1, bare));
                            // Disqualify as soon as the queued elements alone pass the cap, instead
                            // of enumerating every sibling of a page region first: seen plus queued
                            // is a floor on the finished scan, so the verdict is already (2, false).
                            if seen + stack.len() > 24 {
                                return (2, false);
                            }
                            match walker.GetNextSiblingElement(&child) {
                                Ok(next) => child = next,
                                Err(_) => break,
                            }
                        }
                    }
                }
            }
            // The sole edit seen must be this field: a wrapper whose one visible edit is some other
            // field, with this one below the scanned depth, labels that field, not this one.
            (if own { edits } else { 2 }, labelled)
        }
    }
    unsafe fn looks_like_password(automation: &IUIAutomation, element: &IUIAutomationElement) -> bool {
        unsafe {
            if control_type(element) != UIA_EditControlTypeId.0 {
                return false;
            }
            if names_itself(element, false) {
                return true;
            }
            let Ok(walker) = automation.ControlViewWalker() else { return false };
            let mut current = element.clone();
            // Two levels: a label beside the field, or beside the wrap around it. Higher than that
            // is the form, the page region or the conversation, whose text says nothing about
            // this field; a field marked only from that far out still names itself or is labelled
            // by reference, both checked above.
            for _ in 0..2 {
                let Ok(parent) = walker.GetParentElement(&current) else { break };
                // Only a plain container can be a field wrapper: a document or window naming
                // itself is the page talking, not this field.
                if matches!(control_type(&parent), t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0) {
                    let (edits, labelled) = wrapper(automation, &walker, &parent, element);
                    if edits == 1 && (labelled || names_itself(&parent, true)) {
                        return true;
                    }
                }
                current = parent;
            }
            false
        }
    }
/// What one element's text pattern could say about the selection.
#[cfg(windows)]
enum Sel {
    /// The selection, read only after every range's enclosing element confirmed it is no
    /// password field. No other element's answer substitutes for a range's own: the focused
    /// element is often a wrapper around the field, and its false says nothing about the
    /// field a range came from.
    Text(String),
    /// Direct reading is off: a selection exists, no text was read, and every range's
    /// enclosing element confirmed it is no password field, so the copy may go ahead.
    Selection,
    Empty,
    Password,
    /// A selection exists but some range's password state could not be confirmed (its
    /// enclosing element could not be reached, or would not answer): no text was read and
    /// no copy is cleared on this element's word. The caller remembers it and refuses
    /// unless a farther element confirms the same selection (fail-closed).
    Unconfirmed,
    /// A pattern is there but cannot answer about the selection: no ranges at all, ranges
    /// with extent but no readable text, a caret range from a pattern that does not claim
    /// to track selection, or a provider that throws. A selection may exist where this
    /// pattern cannot see it (spanning elements, aria-hidden), so on the focused chain
    /// this vetoes another element's Empty: that Empty may be a wrapper's caret, not the
    /// selection's absence. The copy fallback then decides, under its usual gates.
    Unseen,
    /// No pattern: try the next ancestor.
    None,
}

#[cfg(windows)]
fn read_selection(automation: &windows::Win32::UI::Accessibility::IUIAutomation, element: &windows::Win32::UI::Accessibility::IUIAutomationElement, read: bool, document_empty_copies: bool) -> Sel {
    use windows::core::Interface;
    use windows::Win32::UI::Accessibility::{IUIAutomationTextPattern, SupportedTextSelection_None, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, UIA_TextPatternId};
    unsafe {
        let Ok(pattern) = element.GetCurrentPattern(UIA_TextPatternId).and_then(|p| p.cast::<IUIAutomationTextPattern>()) else {
            return Sel::None;
        };
        // A control that does not support text selection cannot say there is none: its empty answer
        // would be a guess, and the copy fallback is what reads such apps. Only a pattern that
        // claims selection support (single or multiple) may report Empty below; reading actual
        // selected text goes on either way, as before.
        let supports_selection = matches!(pattern.SupportedTextSelection(), Ok(supported) if supported != SupportedTextSelection_None);
        // A provider may throw on the first GetSelection while its selection settles (a
        // terminal's does); one immediate retry costs nothing next to the walk.
        // A pattern that cannot answer may still be a password field's: its owner answering
        // password refuses before the unseen verdict below can clear a copy fallback.
        macro_rules! unseen {
            () => {
                if is_password(&automation, element) == Pw::Yes || looks_like_password(&automation, element) {
                    Sel::Password
                } else {
                    Sel::Unseen
                }
            };
        }
        let ranges = match pattern.GetSelection().or_else(|_| pattern.GetSelection()) {
            Ok(ranges) => ranges,
            Err(_) => return unseen!(),
        };
        let Ok(count) = ranges.Length() else {
            return unseen!();
        };
        if count < 1 {
            // No ranges at all is not a positive "nothing selected": Chromium's text
            // provider returns an empty array both for no selection and for a selection
            // spanning multiple elements (a heading built from animated word spans,
            // aria-hidden under an aria-label, is exactly that), and the two cannot be
            // told apart here. Answering Empty would trust a guess and kill the copy
            // fallback that reads such a selection; answering Unseen lets the walk and
            // the descendant scan look for a pattern that can answer, and the copy
            // decide where none can. A truly empty selection still answers Empty from
            // the degenerate caret range below, which is the positive form — but only
            // where no pattern on the focused chain answered Unseen: a wrapper above
            // this document can report its own degenerate caret while the selection
            // sits in the part this pattern cannot see, and that Empty must not win.
            return unseen!();
        }
        // With nothing selected, GetSelection returns the degenerate range at the insertion point:
        // start and end at the same place. Every range degenerate is a positive "nothing selected",
        // answered at once; a range that will not compare, or one with extent (whitespace, an
        // embedded object), is left to the copy fallback as before. The cap keeps a pathological
        // provider from making the shortcut walk ranges forever — past it, copy decides.
        // A degenerate range is a positive answer only from a pattern that claims to support
        // selection. One reporting SupportedTextSelection_None (a terminal's text pattern does)
        // returns the caret range even while text is visibly selected, so trusting its degenerate
        // range would answer "nothing selected" over a real selection and never reach the direct
        // read the terminal does expose. Such a pattern says nothing here; the walk goes on, and
        // the copy fallback (refused in a terminal, with its own card) decides where it may.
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
        if degenerate && !read && !document_empty_copies {
            // With direct reading off there is no text evidence to consult, and a degenerate
            // range is taken as nothing selected even from a pattern reporting
            // SupportedTextSelection_None (a browser document does, over a caret range):
            // answering None there fell through to a simulated copy of an empty selection.
            // A terminal is not hurt by this: its Empty is turned into the manual-copy card
            // by the terminal gate in capture_selection, never into a copy. A focused
            // document is the exception (document_focus): its degenerate range may sit over
            // a selection it cannot see, so it goes through the password confirmation below
            // and clears the copy fallback like a selection that exists.
            return Sel::Empty;
        }
        // With reading on, a degenerate verdict is not taken on the endpoint comparison alone:
        // some providers (a terminal's) compare equal over a real selection, and the range's own
        // text is the evidence. The password check below still runs before any text is read; a
        // range whose text is empty or whitespace then answers Empty as before.
        // A selection exists: only now does its password state matter, and an empty one above
        // is answered as empty whatever the field is. Every range that will be read or copied
        // is confirmed on its own enclosing element first — a multi-range selection can span
        // controls, and the first range's answer says nothing about the rest. A positive
        // password answer refuses; an enclosing element that cannot be reached, or will not
        // answer, leaves the selection unconfirmed and no text is read at all: another
        // element's false (the focus, a wrapper, the pattern's owner) must not clear a range
        // whose own field could not be asked. The pattern's owner answering password itself
        // refuses too, whatever its ranges' enclosing elements say.
        if is_password(&automation, element) == Pw::Yes || looks_like_password(&automation, element) {
            return Sel::Password;
        }
        let mut checked = Vec::new();
        for index in 0..count.min(16) {
            let Ok(range) = ranges.GetElement(index) else {
                return Sel::Unconfirmed;
            };
            let Ok(enclosing) = range.GetEnclosingElement() else {
                return Sel::Unconfirmed;
            };
            match is_password(&automation, &enclosing) {
                Pw::Yes => return Sel::Password,
                Pw::No => {}
                Pw::Unknown => return Sel::Unconfirmed,
            }
            if looks_like_password(&automation, &enclosing) {
                return Sel::Password;
            }
            checked.push(range);
        }
        if !read {
            return Sel::Selection;
        }
        // One past the tool's 5,000-character limit, so an over-long selection still reads as over-long
        // there without hauling the whole of it through first. Whitespace alone is no selection
        // to translate, answered as empty rather than copied.
        // Some providers (Windows Terminal's TermControl) throw on GetText(5001) or on the first
        // range while the selection is perfectly readable another way: try every range, an
        // unbounded GetText(-1) truncated here, and a cloned range, before giving up. Every
        // range here was confirmed above, so these retries read no unchecked field.
        let mut read_any = false;
        let mut collected = String::new();
        for range in &checked {
            let text = range
                .GetText(5001)
                .or_else(|_| range.GetText(-1))
                .or_else(|_| range.Clone().and_then(|clone| clone.GetText(-1)));
            if let Ok(text) = text {
                read_any = true;
                if !collected.is_empty() {
                    collected.push('\n');
                }
                collected.push_str(&text.to_string());
                if collected.chars().count() > 5001 {
                    break;
                }
            }
        }
        if collected.trim().is_empty() {
            // Empty is a positive answer only from a degenerate range: start and end
            // at the same place, with no text. A non-degenerate range with no readable
            // text is a selection the direct read cannot get the text of — a browser
            // heading built from split or animated spans reports ranges with extent
            // whose GetText comes back empty, while ordinary menu text on the same
            // page reads fine — so that empty text must not kill the copy fallback,
            // which reads the selection the pattern could not. It answers Unseen and
            // lets the walk, then the copy, decide; every range was password-checked
            // above, and a terminal's copy is refused by its gate either way. A
            // degenerate range on a pattern reporting SupportedTextSelection_None is
            // likewise no positive answer — that pattern does not claim to track the
            // selection at all, so its caret range says nothing about a selection in
            // a part of the page it cannot see — and answers Unseen for the same reason.
            // A focused document's degenerate empty range is the remaining shape, and it
            // is not trusted either (document_focus): the same positive form covers a
            // selection inside an aria-hidden region or spanning animated word spans,
            // which the document's provider excludes while Ctrl+C copies it, and no
            // range evidence tells that from a truly empty selection. Every range was
            // confirmed above, so it clears the copy fallback directly; a truly empty
            // selection copies nothing and still answers empty, just slower.
            if read_any && degenerate && supports_selection && document_empty_copies {
                Sel::Selection
            } else if read_any && degenerate && supports_selection {
                Sel::Empty
            } else {
                Sel::Unseen
            }
        } else {
            Sel::Text(collected.chars().take(5001).collect())
        }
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
        let focused_pw = is_password(&automation, &focused);
        if focused_pw == Pw::Yes || looks_like_password(&automation, &focused) {
            return Uia::Password;
        }
        // Focus that holds no text selection: the desktop's icon list (a simulated copy there
        // would take files, not text), a menu (Alt alone opened it), and a list, tree or data
        // item. An item is not a text selection: in a password manager Ctrl+C on an entry
        // copies its password, in a file manager it copies files, and neither may reach the
        // card or a translation service. With no readable selection on any ancestor these
        // answer "nothing selected", not a copy and not a password refusal; the copy gates
        // below never see them. A real text selection inside such an item (renaming, an
        // editor in a cell) is still read directly by the walk below when direct reading is on — only
        // the simulated copy is refused, and with direct reading off the answer is empty
        // at once rather than a copy that cannot be told from the entry itself.
        let window_pane_focus = matches!(control_type(&focused), 50032 | 50033);
        let no_text_focus = prop_text(&focused, UIA_ClassNamePropertyId) == "SysListView32"
            || matches!(control_type(&focused), 50007 | 50008 | 50009..=50011 | 50023 | 50024 | 50028 | 50029);
        // ListItem, List, Menu, MenuBar, MenuItem, Tree, TreeItem, DataGrid, DataItem
        if !read && no_text_focus {
            return Uia::Empty;
        }
        // The focused element often exposes no text pattern of its own (a browser's document
        // wrapper, a pane around the text): the selection lives on an ancestor. Walk up looking
        // for one that can answer, so a readable selection is read directly and never reaches
        // the simulated-copy gates (terminal, image clipboard) below. The walk runs with direct
        // reading off too, reading no text then: the focused element alone cannot clear the copy,
        // because it is often a wrapper around the field and the selection's enclosing element is
        // the field itself, whose own answer is the one that counts.
        let walker = automation.ControlViewWalker().ok();
        let mut current = focused.clone();
        let mut saw_empty = false;
        let mut saw_unseen = false;
        let mut saw_unconfirmed = false;
        // Whether any text pattern on the focused chain answered at all, and whether
        // the focused element itself, an edit field, reported a degenerate range:
        // both decide the verdict below.
        let mut pattern_answered = false;
        let mut focused_edit_empty = false;
        // A self-drawn editor (a canvas) reports no selection of its own; an ancestor document's
        // degenerate range must not then kill the copy fallback that reads it. A focused
        // document's own degenerate empty range is not trusted either (document_focus): it
        // is the same shape over a selection the document cannot see.
        let focused_document = document_focus(control_type(&focused));
        let empty_trusted = control_type(&focused) != 50025 && !focused_document; // Custom
        let started = std::time::Instant::now();
        for step in 0..16 {
            // The caller's wait is 300 ms: an empty answer already in hand beats timing out
            // into a password refusal while walking further ancestors — unless a pattern on
            // the chain already answered Unseen, which vetoes that Empty below and makes
            // the rest of the walk worth finishing.
            if saw_empty && !saw_unseen && started.elapsed() > Duration::from_millis(200) {
                break;
            }
            // Only the focused element itself, when it is a document, gets its degenerate
            // empty range turned into a copy clearance; an ancestor document's empty answer
            // over a focused edit stays an empty answer, so an empty input does not copy.
            let answer = read_selection(&automation, &current, read, focused_document && step == 0);
            // Only an Empty counts as a pattern answering here (Text and Selection return
            // below): Unseen is a pattern that cannot answer about the selection, which is
            // the shape a terminal-type pattern reports, so it does not clear a window/pane
            // frame for the copy fallback.
            if matches!(answer, Sel::Empty) {
                pattern_answered = true;
            }
            if step == 0 && control_type(&focused) == 50004 && matches!(answer, Sel::Empty) {
                focused_edit_empty = true;
            }
            match answer {
                // Every range was confirmed by its own enclosing element before any text
                // was read (see read_selection); nothing here needs the focused element's
                // answer, and an unconfirmed selection is never cleared by it.
                Sel::Text(text) => return Uia::Text(text),
                Sel::Selection => return Uia::Copy,
                Sel::Unconfirmed => saw_unconfirmed = true,
                Sel::Password => return Uia::Password,
                Sel::Empty => saw_empty = empty_trusted,
                Sel::Unseen => saw_unseen = true,
                Sel::None => {}
            }
            let Some(walker) = &walker else { break };
            let Ok(parent) = walker.GetParentElement(&current) else { break };
            current = parent;
        }
        // The selection may live below the focus, not on it or an ancestor: a terminal window's
        // frame holds the terminal control as a child, and that child's text pattern is the one
        // exposing the selection. Before answering Empty or falling to the copy, scan a bounded
        // descendant set (breadth-first, depth 8, 128 elements, inside the caller's 300 ms) for
        // a text pattern with a real selection — even after an ancestor answered empty or
        // unconfirmed, as that answer may be a wrapper's, not the control holding the selection.
        // A password answer there refuses as anywhere; an unconfirmed selection is remembered,
        // not read.
        {
            if let Some(walker) = &walker {
                // Breadth-first, so a shallow terminal control is reached before a deep tab strip
                // eats the budget; a window frame's control tree (tabs, panes, the terminal) is
                // deeper and wider than 3 levels / 32 elements. The cap is 128, not more: every
                // element costs cross-process UIA calls while the capture lock is held, and the
                // common terminal case needs no scan at all — Windows Terminal focuses the
                // TermControl itself, which the ancestor walk above already read. This scan is
                // only for a frame focus, where the control sits a few levels down.
                let mut queue = std::collections::VecDeque::from([(focused.clone(), 0usize)]);
                let mut seen = 0;
                while let Some((element, depth)) = queue.pop_front() {
                    seen += 1;
                    if seen > 128 || started.elapsed() > Duration::from_millis(200) {
                        break;
                    }
                    if depth > 0 {
                        match read_selection(&automation, &element, read, false) {
                            // A descendant's selection stands on its own ranges'
                            // confirmation alone: the focused frame's answer, whatever
                            // it was, does not clear a field below it, and a descendant
                            // answering password itself was refused in read_selection.
                            Sel::Text(text) => return Uia::Text(text),
                            // A descendant's selection does not clear the copy
                            // where the verdict below would refuse it: window/pane
                            // focus with no pattern on the focused chain answering
                            // is the embedded-terminal shape, and the descendant
                            // holding the selection may be that terminal. Reading
                            // it directly above is still fine; only the copy is not.
                            Sel::Selection if !(window_pane_focus && !pattern_answered) => return Uia::Copy,
                            Sel::Selection => {}
                            Sel::Unconfirmed => saw_unconfirmed = true,
                            Sel::Password => return Uia::Password,
                            // Unseen is not tracked here: only the focused chain's
                            // patterns veto an Empty. A page is full of descendant
                            // patterns that cannot answer, and counting them would
                            // distrust every empty answer and copy on every press.
                            Sel::Empty | Sel::Unseen | Sel::None => {}
                        }
                    }
                    if depth < 8 {
                        if let Ok(mut child) = walker.GetFirstChildElement(&element) {
                            loop {
                                queue.push_back((child.clone(), depth + 1));
                                if seen + queue.len() > 128 {
                                    break;
                                }
                                match walker.GetNextSiblingElement(&child) {
                                    Ok(next) => child = next,
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                }
            }
        }
        // No pattern answered at all (a self-drawn app): the focused element's own confirmation is
        // the only one there is, and without it the copy is refused rather than guessed at. A
        // window/pane frame with no pattern answering is refused whatever IsPassword says:
        // Windows answers false for any window with no accessibility of its own, so a terminal
        // inside an IDE, PuTTY inside another program and a remote desktop all report that
        // shape with a plain "no", and
        // there Ctrl+C stops the running command. The same shape a self-drawn chat client
        // reports is therefore refused too until an opt-in switch for such apps exists. An
        // ancestor answering Yes, or a name saying password, has already refused above either way.
        // An Empty from the chain is trusted only where no pattern on it answered
        // Unseen: the document that cannot see a cross-element or aria-hidden
        // selection and a wrapper above it reporting its own degenerate caret are
        // both on that chain, and the wrapper's Empty is not evidence about the
        // selection the document could not see. With the veto, the copy fallback
        // decides under its gates (password confirmed above, terminal and
        // image/files refused in capture_selection); a truly empty selection there
        // copies nothing, leaves the clipboard as it was, and still answers empty,
        // just slower. The one exception is the focused element itself being an
        // edit field that reported a degenerate range: that is its own "nothing
        // selected", and the page around an iframe answering Unseen does not
        // overrule it, or a web terminal in an iframe gets the Ctrl+C. no_text_focus
        // is not vetoed: a menu or the desktop list holds no selection for a pattern to miss.
        return if saw_unconfirmed {
            Uia::Unconfirmed
        } else if (saw_empty && (!saw_unseen || focused_edit_empty)) || no_text_focus {
            Uia::Empty
        } else if focused_pw == Pw::Unknown
            || (window_pane_focus && !pattern_answered)
        {
            Uia::Unconfirmed
        } else {
            Uia::Copy
        };
    }
}

/// Whether the clipboard holds an image or files (CF_BITMAP, CF_DIB, CF_DIBV5, CF_HDROP): the
/// simulated copy must not overwrite them, as only the old text could be put back. Checked as late
/// as the copy itself allows; a copy the user makes in the moment between is the one residue, and
/// it is theirs to have just made. Text beside an image (a browser copy carrying both) is refused
/// too — the image is the part that cannot be restored.
#[cfg(windows)]
fn clipboard_holds_image_or_files() -> bool {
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
fn clipboard_holds_unrestorable() -> bool {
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
/// is bounded — an unrelated program that happens to share one of these names loses only the
/// simulated copy, never a direct UI Automation read, and the card says to copy by hand — while a
/// missed terminal can have its running command interrupted, so the list errs on including.
/// Shells inside an IDE (VS Code, JetBrains) are not listed: the program is the editor, whose own
/// selection must keep working, and there the empty-selection answer above usually refuses first.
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
fn terminal_in_front(front: windows::Win32::Foundation::HWND) -> bool {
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
fn settle_sequence(limit: Duration) -> (u32, bool) {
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
/// files with no text. The restore judges against this and nothing later — content that arrives
/// after the snapshot is never absorbed as the expected copy.
#[cfg(windows)]
enum RestoreExpected {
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
fn first_seen_copy(window: Duration) -> Option<RestoreExpected> {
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
/// just took — a file copy especially — moving the sequence again after the copy settled, or may
/// hold the clipboard open while it reads, so a restore checked against one sequence value and
/// tried once is skipped and the selection (or the files) is left as the clipboard's content.
/// For a short window the restore is retried while the clipboard still holds this capture's copy,
/// as the snapshot fixed it. A different new text is the user's own copy and is not overwritten,
/// and neither is a new image or file copy where a text was expected: no text plus an image or
/// files format is that copy, not a manager mid-rewrite, and the restore gives up at once. Where
/// files were expected, files still there are this capture's (a manual file copy inside the
/// window cannot be told from them and is put back over — the accepted residue); an empty or
/// unreadable clipboard with no image/files format is a manager mid-rewrite and is retried until
/// the window ends, then restored rather than left cleared.
#[cfg(windows)]
fn restore_before(before: Option<&str>, expected: RestoreExpected) {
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
        // whatever was expected except a Picture (this capture's own copy) — the None case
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
            // to put back over; an image with no files is a new copy of the user's, protected —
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
/// is never used, however the focus check judged the field — the marks are the app's own
/// statement about the content. A clipboard that stays held through the retries cannot be
/// told either way and answers private: refusing a translation is recoverable, sending a
/// marked secret to a provider is not.
#[cfg(windows)]
fn copied_is_private() -> bool {
    let formats = PrivateFormats::register();
    for attempt in 0..10 {
        match formats.is_private() {
            Some(private) => return private,
            None if attempt < 9 => thread::sleep(Duration::from_millis(20)),
            None => return true,
        }
    }
    true
}

#[cfg(windows)]
fn copy_selection(front: isize, generation: u64, lock: CaptureLockGuard) -> (String, bool, Option<&'static str>) {
    // What was on the clipboard before, to put back after. Only a clipboard with no text on it may
    // be restored as empty: a clipboard another process is holding (a manager, Excel) answers
    // ClipboardOccupied, and treating that as "no text" would clear the user's text on the restore.
    // Occupied, or a text that cannot be converted, gives the capture up before anything is sent —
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
            // same window — onto a password field the first chord never threatened. The password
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
        if wait_for(Duration::from_millis(400), || unsafe { GetClipboardSequenceNumber() } != seq) {
            // Any increase is taken for this capture's copy, however many steps: some apps write
            // the clipboard in two rounds (text, then rich formats — WeChat does), and the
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
        // back once the sequence settles — however many steps it moved, as an app writing in
        // two rounds moves it twice for one copy. Anything later cannot be told from the user's
        // own copy, and overwriting that would be worse than leaving a late selection behind.
        // The window is 200 ms, kept that short because every millisecond of it is a span in
        // which the user's own manual copy is indistinguishable from the late one and would be
        // put back over — inside 200 ms that residue remains and is accepted. The watcher keeps
        // the capture lock (and the CAPTURING guard) until it finishes, so the next press cannot
        // start a round whose `before` is this round's selection, nor clear this round's flag:
        // it waits out the window (and the short settle after a move) instead, on its own thread.
        thread::spawn(move || {
            let _lock = lock;
            let _guard = guard;
            let landed = wait_for(Duration::from_millis(200), || unsafe { GetClipboardSequenceNumber() } != seq);
            if landed && unsafe { GetForegroundWindow() }.0 as isize == front {
                // The expected copy is fixed from what is there as the change is first seen, not
                // from whatever a long settle ends on: a copy the user makes during the settle is
                // then a different content and the restore leaves it alone. The settle itself is
                // short — only the second round of a two-round copy is waited for — so the span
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
    // the settle is then a different content — neither translated (the candidate stands) nor put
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
        // made during the settle refuses the translation too — recoverable, unlike sending
        // a marked secret — and the restore below leaves that copy alone either way.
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
        // it — the exact absorption the first-seen snapshot exists to prevent. The capture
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

/// Ctrl+C, with every modifier let go first — Ctrl included — so the chord is clean even while the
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

/// Drags entry `id` out into another app, as a shelf card (shelf.rs): files as they are, a text whole, a picture as a PNG
/// file (clip_drag.rs). Resolves once it is dropped or cancelled.
#[cfg(windows)]
#[tauri::command]
pub async fn clipboard_drag_out(id: u64, window: WebviewWindow, app: AppHandle, state: State<'_, ClipboardState>) -> Result<(), String> {
    use windows::Win32::System::Ole::{DROPEFFECT_COPY, DROPEFFECT_LINK};
    let content = state.entries.lock().unwrap().iter().find(|e| e.id == id).map(|e| e.content.clone()).ok_or("Entry not found")?;
    let (paths, text, effects) = match content {
        Content::Text(text) => (vec![], Some(text), DROPEFFECT_COPY | DROPEFFECT_LINK),
        Content::Files(files) => (files.iter().map(|p| p.display().to_string()).collect(), None, DROPEFFECT_COPY | DROPEFFECT_LINK),
        Content::Image(img) => {
            let path = tauri::async_runtime::spawn_blocking(move || clip_drag::write(&clip_drag::root(), id, &img.png))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            // Copy only: a link would point at a file that goes with the history.
            (vec![path.display().to_string()], None, DROPEFFECT_COPY)
        }
    };
    crate::shelf::drag_out(paths, text, effects, window, app).await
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
            Self::Png(png) => image::load_from_memory_with_format(&png, image::ImageFormat::Png).ok()?.into_rgba8(),
            Self::File(path) => image::open(path).ok()?.into_rgba8(),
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
/// "failed", "timeout", "unknown".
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
    let read = move || picture.rgba().ok_or_else(|| "failed".to_string()).and_then(crate::capture::find::read_picture);
    // As in Find, a timed-out worker finishes on its own without holding the panel open.
    let text = tokio::time::timeout(crate::capture::find::TIMEOUT, tauri::async_runtime::spawn_blocking(read))
        .await
        .map_err(|_| "timeout")?
        .map_err(|e| e.to_string())??;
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
        let path = clip_drag::free_path(&dir, &format!("Pasted {}", local_stamp()));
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
        // What a crash left behind.
        #[cfg(windows)]
        clip_drag::prune(&clip_drag::root(), |_| false);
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
            if CAPTURING.load(Ordering::Relaxed) != 0 {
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
        unsafe {
            OpenClipboard(None).ok()?;
            let result = if self.exclude.iter().any(|&f| f != 0 && IsClipboardFormatAvailable(f).is_ok()) {
                true
            } else if self.can_include == 0 || IsClipboardFormatAvailable(self.can_include).is_err() {
                false
            } else {
                read_dword_open(self.can_include) == Some(0)
            };
            let _ = CloseClipboard();
            Some(result)
        }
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

/// Reads a DWORD format from a clipboard already opened by the caller; `None` = holds no DWORD.
#[cfg(windows)]
unsafe fn read_dword_open(format: u32) -> Option<u32> {
    unsafe {
        GetClipboardData(format).ok().and_then(|handle| {
            let global = HGLOBAL(handle.0);
            let ptr = GlobalLock(global) as *const u32;
            let value = (!ptr.is_null() && GlobalSize(global) >= 4).then(|| *ptr);
            let _ = GlobalUnlock(global);
            value
        })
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

/// Runs after every change of the history.
fn emit(app: &AppHandle, state: &ClipboardState) {
    #[cfg(windows)]
    {
        let ids: Vec<u64> = state.entries.lock().unwrap().iter().map(|e| e.id).collect();
        clip_drag::prune(&clip_drag::root(), |id| ids.contains(&id));
    }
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
        let text = crate::capture::find::read_picture(img).unwrap();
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

    /// The revealed-password heuristic on strings alone: a field or label naming itself a password
    /// is caught, a chat composer or a search box is not, and prose that merely mentions passwords
    /// does not label the field beside it.
    #[test]
    fn password_names_are_told_from_chat_and_search_boxes() {
        for yes in ["Password", "loginPasswordInput", "pwd-box", "current-password", "请输入密码", "パスワード", "验证码 (TOTP)", "totp-code", "otpInput"] {
            assert!(says_password(yes, false), "{yes}");
        }
        // Loose only for a field's automation id / class, never for its name or a wrapper's.
        assert!(says_password("pass-input", true));
        assert!(!says_password("pass-input", false));
        for no in ["给 DeepSeek 发送消息", "发消息或输入 / 选择技能", "Message DeepSeek", "Search", "搜索", "passage", "passport number", "compass"] {
            assert!(!says_password(no, true), "{no}");
        }

        assert!(label_says_password("密码："));
        assert!(label_says_password("验证码 (TOTP)"));
        assert!(label_says_password("Password:"));
        assert!(!label_says_password("If you forgot your password, use the link below to reset it and sign in again"), "a sentence is prose, not a label");
        assert!(!label_says_password("给 DeepSeek 发送消息"));

        assert!(field_says_password(&["密码"], &[]));
        assert!(field_says_password(&[""], &["pass-input"]));
        assert!(!field_says_password(&["给 DeepSeek 发送消息"], &["chat-input", "composer"]));
        assert!(!field_says_password(&["Search"], &["search-box"]));
        assert!(!field_says_password(&["账号"], &["username"]));

        assert!(container_says_password("密码", "", ""));
        assert!(container_says_password("password-field", "", ""));
        assert!(container_says_password("", "loginPasswordWrap", ""));
        assert!(!container_says_password("This page explains how to choose a strong password and keep your account safe", "", ""), "a long container name is page prose");
        assert!(container_says_password("This page explains how to choose a strong password and keep your account safe", "password-wrap", ""), "an identifier still tells");
        assert!(!container_says_password("", "pass-wrap", ""), "no loose token on a wrapper");
        // A hashed CSS class splitting into an "otp" token names nothing (GitHub's heading).
        assert!(!says_password("Primer_Brand__Heading--5___uyOtp", true));
        assert!(!container_says_password("", "", "Primer_Brand__Heading--5___uyOtp"));
        assert!(!container_says_password("聊天记录", "", ""));
        // Bitwarden's field: no label, automation id "totp" — the field's own identifier
        // counts, a wrapper's does not.
        assert!(field_says_password(&[""], &["totp"]));
        assert!(!container_says_password("", "", "totp-wrap"));
    }

    /// Only a VT_BOOL IsPassword variant is an answer: VT_EMPTY (0, a provider that does not
    /// support the property), VT_NULL (1) and VT_ERROR (10) are no answer, never a false No.
    /// No focus shape may copy on no answer: a window/pane frame is refused like an edit
    /// (50004) or document (50030) that never answers.
    #[test]
    fn an_unanswered_is_password_is_not_a_no() {
        assert_eq!(password_variant_answer(11, true), Some(true));
        assert_eq!(password_variant_answer(11, false), Some(false));
        for vt in [0, 1, 10, 8] {
            assert_eq!(password_variant_answer(vt, false), None, "vt {vt}");
            assert_eq!(password_variant_answer(vt, true), None, "vt {vt}");
        }
        // Only a focused document's degenerate empty range clears a copy fallback; an
        // edit, a frame or a custom control keeps its positive empty answer.
        assert!(document_focus(50030)); // Document, as a browser page reports it
        for control in [50004, 50032, 50033, 50025, 0] {
            assert!(!document_focus(control), "control {control}");
        }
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
