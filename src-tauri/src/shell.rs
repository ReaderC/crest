//! Shell: the global shortcuts (Crest's own, the tools' own, the launcher's Alt+N and the bar's Windows keys from
//! taskbar/keys.rs, all in one registry), a
//! second launch, and the crash log.
//!
//! Shortcuts arrive from the settings as "Ctrl+Alt+Shift+Win+<KeyboardEvent.code>"; the resize
//! shortcut as "<modifiers>+Arrows", registered as four shortcuts. The frontend checks the
//! combinations and duplicates (src/features/window/hotkeys.ts); here a failed registration
//! means another program holds the combination. The microphone mute (mic.rs) is one more of them, unset until the user records it.
//! A tool's own shortcut opens the notch on that tool (`notch://tool`); the page closes it when that tool already shows. Hidden, or kept
//! open under the windows, it comes in front on that tool instead (`notch://open`).
//!
//! Crash log: panics and uncaught frontend errors are appended to crash.log in the app's log folder
//! (%LOCALAPPDATA%\io.github.andrealo20.crest\logs, or data\logs in a portable copy), rolled to crash.old.log past 512 KB.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::menu::MenuItem;
use tauri::{App, AppHandle, Emitter, Manager, State, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};
#[cfg(windows)]
use windows::Win32::System::SystemInformation::GetLocalTime;

use crate::display;

/// Until the frontend sends the saved shortcuts.
const DEFAULT_OPEN: &str = "Ctrl+Alt+Space";
const ARROWS: [(&str, &str); 4] = [("ArrowLeft", "left"), ("ArrowRight", "right"), ("ArrowUp", "up"), ("ArrowDown", "down")];

#[derive(Default)]
pub struct Hotkeys(Mutex<Bound>);

#[derive(Default)]
struct Bound {
    open: Option<Shortcut>,
    hide: Option<Shortcut>,
    resize: Vec<(Shortcut, &'static str)>,
    find: Option<Shortcut>,
    /// The microphone mute (mic.rs).
    mic: Option<Shortcut>,
    /// The search of Crest's bar (taskbar/keys.rs `pressed`).
    search: Option<Shortcut>,
    /// Completing the bar's Next to-do objective without opening the notch.
    todo_done: Option<Shortcut>,
    /// Translating the selected text (clipboard.rs `capture_selection`).
    translate_selection: Option<Shortcut>,
    /// Translating the text in a screen region (capture `ocr_region`).
    translate_ocr: Option<Shortcut>,
    /// Recognising the text in a screen region, without translating it (capture `ocr_region`).
    ocr: Option<Shortcut>,
    /// Whether the selection is read through UI Automation before copying (clipboard.rs).
    translate_uia: bool,
    /// The tools' own shortcuts and the tool id each opens.
    tools: Vec<(Shortcut, String)>,
    /// The launcher's Alt+N keys and the app id each opens.
    launch: Vec<(Shortcut, String)>,
    /// The bar's Windows keys (taskbar/keys.rs) and the name of each.
    taskbar: Vec<(Shortcut, String)>,
    /// The tray's "Open Crest" item, which shows the open shortcut.
    tray_open: Option<MenuItem<Wry>>,
    /// Its text in the interface language ("" = English) and the shortcut shown after it.
    open_text: String,
    open_label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyConfig {
    open: String,
    hide: String,
    resize: String,
    find: String,
    /// Optional; older saved settings and frontends do not send it.
    #[serde(default)]
    mic: String,
    /// Optional like `mic`: the bar's search, sent only while the bar is on and no full-screen app is in front.
    #[serde(default)]
    search: String,
    /// Optional like `mic`: complete the bar's Next to-do objective, sent only while the bar and widget are on.
    #[serde(default)]
    todo_done: String,
    /// Optional like `mic`: translate the selection, apart from the Translate tool.
    #[serde(default)]
    translate_selection: String,
    /// Optional like `mic`: translate a screen region read with OCR, apart from the Translate tool.
    #[serde(default)]
    translate_ocr: String,
    /// Optional like `mic`: recognise a screen region read with OCR, without translating it; unbound until recorded.
    #[serde(default)]
    ocr: String,
    /// Read the selection through UI Automation first (clipboard.rs); on unless switched off.
    #[serde(default = "yes")]
    translate_uia: bool,
    /// Translate on a double Ctrl+C as well (clipboard.rs).
    #[serde(default)]
    translate_double_copy: bool,
    /// Optional like `mic`: the tools whose shortcut the frontend found free, in dock order.
    #[serde(default)]
    tools: Vec<ToolKey>,
    /// The open shortcut as the tray shows it ("Ctrl+Alt+Space").
    open_label: String,
}

#[derive(Deserialize)]
pub struct ToolKey {
    id: String,
    keys: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    open: &'static str,
    hide: &'static str,
    resize: &'static str,
    find: &'static str,
    mic: &'static str,
    search: &'static str,
    todo_done: &'static str,
    translate_selection: &'static str,
    translate_ocr: &'static str,
    ocr: &'static str,
    /// By tool id, for the tools sent.
    tools: HashMap<String, &'static str>,
}

/// The saved text in the plugin's spelling ("Win" is "Super" there); None for an unknown key.
fn parse(text: &str) -> Option<Shortcut> {
    let spelled: Vec<&str> = text.split('+').map(|p| if p.eq_ignore_ascii_case("win") { "Super" } else { p }).collect();
    Shortcut::from_str(&spelled.join("+")).ok()
}

fn yes() -> bool {
    true
}

fn label_text(text: &str, label: &str) -> String {
    let text = if text.is_empty() { "Open Crest" } else { text };
    if label.is_empty() { text.into() } else { format!("{text}\t{label}") }
}

/// Registers one shortcut: "unset", "active", "in-use" (another program holds it) or "invalid".
fn bind(app: &AppHandle, text: &str, slot: &mut Option<Shortcut>) -> &'static str {
    if text.is_empty() {
        return "unset";
    }
    let Some(shortcut) = parse(text) else { return "invalid" };
    if app.global_shortcut().register(shortcut).is_err() {
        return "in-use";
    }
    *slot = Some(shortcut);
    "active"
}

/// All four arrows or none: a resize shortcut with a missing direction would be confusing.
fn bind_arrows(app: &AppHandle, text: &str, slots: &mut Vec<(Shortcut, &'static str)>) -> &'static str {
    let Some(mods) = text.strip_suffix("+Arrows") else { return if text.is_empty() { "unset" } else { "invalid" } };
    for (code, dir) in ARROWS {
        let Some(shortcut) = parse(&format!("{mods}+{code}")) else { return "invalid" };
        if app.global_shortcut().register(shortcut).is_err() {
            for (s, _) in slots.drain(..) {
                let _ = app.global_shortcut().unregister(s);
            }
            return "in-use";
        }
        slots.push((shortcut, dir));
    }
    "active"
}

/// Replaces Crest's shortcuts with the saved ones. Async: registration waits for the main thread.
#[tauri::command]
pub async fn hotkeys_apply(config: HotkeyConfig, app: AppHandle, state: State<'_, Hotkeys>) -> Result<HotkeyStatus, String> {
    // Not locked while registering: that waits for the main thread, where the shortcut handler locks too.
    // Only Crest's own keys are taken out; the launcher's stay as they are (`bind_launch`).
    let (open, hide, resize, find, mic, search, todo_done, translate_selection, translate_ocr, ocr, tools) = {
        let mut b = state.0.lock().unwrap();
        (b.open.take(), b.hide.take(), std::mem::take(&mut b.resize), b.find.take(), b.mic.take(), b.search.take(), b.todo_done.take(), b.translate_selection.take(), b.translate_ocr.take(), b.ocr.take(), std::mem::take(&mut b.tools))
    };
    let old = open.into_iter().chain(hide).chain(find).chain(mic).chain(search).chain(todo_done).chain(translate_selection).chain(translate_ocr).chain(ocr).chain(resize.into_iter().map(|(s, _)| s)).chain(tools.into_iter().map(|(s, _)| s));
    for s in old {
        let _ = app.global_shortcut().unregister(s);
    }
    let (mut open, mut hide, mut resize, mut find, mut mic, mut search, mut todo_done, mut translate_selection, mut translate_ocr, mut ocr) = (None, None, Vec::new(), None, None, None, None, None, None, None);
    let mut status = HotkeyStatus {
        open: bind(&app, &config.open, &mut open),
        hide: bind(&app, &config.hide, &mut hide),
        resize: bind_arrows(&app, &config.resize, &mut resize),
        find: bind(&app, &config.find, &mut find),
        mic: bind(&app, &config.mic, &mut mic),
        search: bind(&app, &config.search, &mut search),
        todo_done: bind(&app, &config.todo_done, &mut todo_done),
        // Windows-only features: elsewhere the keys are not taken at all, so they are not
        // swallowed system-wide for a handler that does nothing.
        translate_selection: if cfg!(windows) { bind(&app, &config.translate_selection, &mut translate_selection) } else { "active" },
        translate_ocr: if cfg!(windows) { bind(&app, &config.translate_ocr, &mut translate_ocr) } else { "active" },
        ocr: if cfg!(windows) { bind(&app, &config.ocr, &mut ocr) } else { "active" },
        tools: HashMap::new(),
    };
    // After Crest's own, which the frontend never lets a tool take.
    let mut tools = Vec::new();
    for tool in config.tools {
        let mut slot = None;
        status.tools.insert(tool.id.clone(), bind(&app, &tool.keys, &mut slot));
        if let Some(shortcut) = slot {
            tools.push((shortcut, tool.id));
        }
    }
    let mut b = state.0.lock().unwrap();
    b.open_label = if open.is_some() { config.open_label } else { String::new() };
    if let Some(item) = &b.tray_open {
        let _ = item.set_text(label_text(&b.open_text, &b.open_label));
    }
    (b.open, b.hide, b.resize, b.find, b.mic, b.search, b.todo_done, b.translate_selection, b.translate_ocr, b.ocr, b.tools) = (open, hide, resize, find, mic, search, todo_done, translate_selection, translate_ocr, ocr, tools);
    b.translate_uia = config.translate_uia;
    drop(b);
    #[cfg(windows)]
    crate::clipboard::set_double_copy(&app, config.translate_double_copy);
    #[cfg(not(windows))]
    let _ = config.translate_double_copy;
    Ok(status)
}

/// The launcher's Alt+N keys (launcher.rs): frees the ones held before and registers these, each
/// opening its app id. Per key whether Windows gave it (false = another program, or a Crest shortcut, holds it).
pub fn bind_launch(app: &AppHandle, keys: Vec<(Shortcut, String)>) -> Vec<bool> {
    let state = app.state::<Hotkeys>();
    // A Crest shortcut on a launch key yields to it (hotkeys.ts does the same), even before `hotkeys_apply` runs.
    // The resize arrows can never be an Alt+digit key.
    let old: Vec<Shortcut> = {
        let mut b = state.0.lock().unwrap();
        let taken = |s: &mut Shortcut| keys.iter().any(|(k, _)| k.id() == s.id());
        let mut old: Vec<Shortcut> = std::mem::take(&mut b.launch).into_iter().map(|(s, _)| s).collect();
        old.extend(b.open.take_if(taken));
        old.extend(b.hide.take_if(taken));
        old.extend(b.find.take_if(taken));
        old.extend(b.mic.take_if(taken));
        old.extend(b.search.take_if(taken));
        old.extend(b.todo_done.take_if(taken));
        old.extend(b.translate_selection.take_if(taken));
        old.extend(b.translate_ocr.take_if(taken));
        old.extend(b.ocr.take_if(taken));
        let (lost, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut b.tools).into_iter().partition(|(s, _)| keys.iter().any(|(k, _)| k.id() == s.id()));
        b.tools = kept;
        old.extend(lost.into_iter().map(|(s, _)| s));
        old
    };
    let (held, ok) = register_all(app, old, keys);
    state.0.lock().unwrap().launch = held;
    ok
}

/// The bar's Windows keys (taskbar/keys.rs): frees the ones held before and registers these. Crest's own shortcuts do not yield:
/// one the user put on Win+T keeps it, and the bar's Win+T reports false.
pub fn bind_taskbar(app: &AppHandle, keys: Vec<(Shortcut, String)>) -> Vec<bool> {
    let state = app.state::<Hotkeys>();
    let old = std::mem::take(&mut state.0.lock().unwrap().taskbar).into_iter().map(|(s, _)| s).collect();
    let (held, ok) = register_all(app, old, keys);
    state.0.lock().unwrap().taskbar = held;
    ok
}

/// Unregisters `old`, then registers `keys`: those Windows gave, and per key whether it did.
fn register_all(app: &AppHandle, old: Vec<Shortcut>, keys: Vec<(Shortcut, String)>) -> (Vec<(Shortcut, String)>, Vec<bool>) {
    for s in old {
        let _ = app.global_shortcut().unregister(s);
    }
    let mut held = Vec::new();
    let ok = keys
        .into_iter()
        .map(|(shortcut, name)| {
            let ok = app.global_shortcut().register(shortcut).is_ok();
            if ok {
                held.push((shortcut, name));
            }
            ok
        })
        .collect();
    (held, ok)
}

/// For the global-shortcut plugin's handler.
pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    // Shown, the window takes the keyboard before the page asks for it: the app in front is noted now, for the close and for a paste.
    if display::is_hidden(app) {
        if let Some(notch) = app.get_webview_window("notch") {
            crate::remember_foreground(&notch, None);
        }
    }
    let id = shortcut.id();
    let (open, hide, resize, find, mic, search, todo_done, translate_selection, translate_ocr, ocr, translate_uia, tool, launch, bar_key) = {
        let b = app.state::<Hotkeys>();
        let b = b.0.lock().unwrap();
        (
            b.open.is_some_and(|s| s.id() == id),
            b.hide.is_some_and(|s| s.id() == id),
            b.resize.iter().find(|(s, _)| s.id() == id).map(|(_, d)| *d),
            b.find.is_some_and(|s| s.id() == id),
            b.mic.is_some_and(|s| s.id() == id),
            b.search.is_some_and(|s| s.id() == id),
            b.todo_done.is_some_and(|s| s.id() == id),
            b.translate_selection.is_some_and(|s| s.id() == id),
            b.translate_ocr.is_some_and(|s| s.id() == id),
            b.ocr.is_some_and(|s| s.id() == id),
            b.translate_uia,
            b.tools.iter().find(|(s, _)| s.id() == id).map(|(_, tool)| tool.clone()),
            b.launch.iter().find(|(s, _)| s.id() == id).map(|(_, app_id)| app_id.clone()),
            b.taskbar.iter().find(|(s, _)| s.id() == id).map(|(_, name)| name.clone()),
        )
    };
    if let Some(name) = bar_key {
        // Only the bar binds these, and it is Windows-only.
        #[cfg(windows)]
        crate::taskbar::keys::pressed(app, &name);
        #[cfg(not(windows))]
        let _ = name;
    } else if let Some(app_id) = launch {
        // Only the launcher binds these, and it is Windows-only.
        #[cfg(windows)]
        crate::launcher::launch_from_key(app, app_id);
        #[cfg(not(windows))]
        let _ = app_id;
    } else if open && display::is_hidden(app) {
        // As from the tray: a page its pin left open while hidden would only close as it comes back.
        self::open(app, None);
    } else if open {
        if !app.state::<display::DisplayState>().kept_under() {
            display::unhide(app);
        }
        let _ = app.emit("notch://shortcut", ());
    } else if hide {
        display::toggle_user_hidden(app);
    } else if let Some(dir) = resize {
        // Kept open under the windows it is resized there: it takes no keyboard, so nothing would send it back.
        if !app.state::<display::DisplayState>().kept_under() {
            display::unhide(app);
        }
        let _ = app.emit("notch://resize", dir);
    } else if find {
        // The page reads the screens (capture/find.rs) once it is open.
        display::unhide(app);
        let _ = app.emit("notch://find", ());
    } else if mic {
        // COM or a child process: not on the thread that handles the key.
        let app = app.clone();
        std::thread::spawn(move || crate::mic::toggle(&app));
    } else if search {
        // A Crest hidden with its key comes back with its bar, but nothing opens: a "hide" rule keeps its say (`bring_back`).
        // The bar on the monitor in front opens its search.
        display::bring_back(app);
        #[cfg(windows)]
        crate::taskbar::keys::pressed(app, "search");
    } else if translate_selection {
        // Copying the selection waits on the app in front: not on the thread that handles the key.
        // Windows-only; the frontend sends the shortcut only there.
        #[cfg(not(windows))]
        let _ = translate_uia;
        #[cfg(windows)]
        {
            // One capture at a time: holding the key down must not pile up threads behind a
            // hung app's UIA, each answering out of order when it finally returns.
            static CAPTURING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !CAPTURING.swap(true, std::sync::atomic::Ordering::SeqCst) {
                let app = app.clone();
                std::thread::spawn(move || {
                    let (text, password, error) = crate::clipboard::capture_selection(translate_uia);
                    CAPTURING.store(false, std::sync::atomic::Ordering::SeqCst);
                    let _ = app.emit_to("notch", "notch://translate-selection", serde_json::json!({ "text": text, "password": password, "error": error }));
                });
            }
        }
    } else if translate_ocr {
        // Picking a region and reading it waits on the user and on OCR: not on the thread that handles the key.
        // Windows-only; the frontend sends the shortcut only there. A cancelled pick says nothing.
        #[cfg(windows)]
        {
            let app = app.clone();
            std::thread::spawn(move || match crate::capture::ocr_region(&app, Some("notch://translate-ocr-reading")) {
                Ok(Some((text, read_by))) if !text.trim().is_empty() => {
                    let _ = app.emit_to("notch", "notch://translate-selection", serde_json::json!({ "text": text, "password": false, "ocrEngine": read_by.as_str() }));
                }
                Ok(Some((_, read_by))) => {
                    let _ = app.emit_to("notch", "notch://translate-selection", serde_json::json!({ "text": "", "password": false, "error": "no-text", "ocrEngine": read_by.as_str() }));
                }
                Ok(None) => {}
                Err(error) => {
                    let _ = app.emit_to("notch", "notch://translate-selection", serde_json::json!({ "text": "", "password": false, "error": error }));
                }
            });
        }
    } else if ocr {
        // As the OCR translate shortcut, but the text is recognised only: it goes to the text
        // recognition tool and its card, never to a translation engine. A cancelled pick says nothing.
        #[cfg(windows)]
        {
            let app = app.clone();
            std::thread::spawn(move || match crate::capture::ocr_region(&app, Some("notch://ocr-reading")) {
                Ok(Some((text, read_by))) if !text.trim().is_empty() => {
                    let _ = app.emit_to("notch", "notch://ocr-result", serde_json::json!({ "text": text, "ocrEngine": read_by.as_str() }));
                }
                Ok(Some((_, read_by))) => {
                    let _ = app.emit_to("notch", "notch://ocr-result", serde_json::json!({ "text": "", "error": "no-text", "ocrEngine": read_by.as_str() }));
                }
                Ok(None) => {}
                Err(error) => {
                    let _ = app.emit_to("notch", "notch://ocr-result", serde_json::json!({ "text": "", "error": error }));
                }
            });
        }
    } else if todo_done {
        // Completes the bar's current Next to-do objective in the notch window without unhiding or opening anything.
        let _ = app.emit_to("notch", "notch://todo-done", ());
    } else if let Some(tool) = tool {
        // Out of sight, it is asked to show the tool, not to close because it is on it already.
        let away = display::is_hidden(app) || app.state::<display::DisplayState>().kept_under();
        display::unhide(app);
        let _ = app.emit(if away { "notch://open" } else { "notch://tool" }, tool);
    }
}

/// Tray "Open": bring Crest back if hidden, then open (on `tab`).
pub fn open(app: &AppHandle, tab: Option<&str>) {
    display::unhide(app);
    let _ = app.emit("notch://open", tab);
}

/// Opens the notch from another window (on `tab`), as the tray does.
#[tauri::command]
pub fn notch_open(tab: Option<String>, app: AppHandle) {
    open(&app, tab.as_deref());
}

/// A second launch of Crest brings back a Crest hidden with the shortcut and opens the settings window. The notch does
/// not open, so a "hide" rule keeps hiding it (display::bring_back, not unhide).
pub fn second_launch(app: &AppHandle) {
    display::bring_back(app);
    crate::settings_window::open_settings(app, None);
}

/// Remembers the tray item that shows the open shortcut.
pub fn set_tray_open(app: &App, item: MenuItem<Wry>) {
    app.state::<Hotkeys>().0.lock().unwrap().tray_open = Some(item);
}

/// The "Open Crest" item in the interface language (lib.rs `tray_texts`).
pub fn set_open_text(app: &AppHandle, text: String) {
    let state = app.state::<Hotkeys>();
    let mut b = state.0.lock().unwrap();
    b.open_text = text;
    if let Some(item) = &b.tray_open {
        let _ = item.set_text(label_text(&b.open_text, &b.open_label));
    }
}

/// At start: credentials copied from the old prefix, crash log, the default open shortcut.
pub fn init(app: &App) {
    if let Ok(dir) = crate::portable::app_data_dir(app.handle()) {
        crate::secrets::migrate_legacy(&dir);
    }
    // A portable copy keeps its log in its own folder.
    if let Some(dir) = crate::portable::data_dir().map(|d| d.join("logs")).or_else(|| app.path().app_log_dir().ok()) {
        install_crash_log(dir);
    }
    // If another app owns the shortcut, Crest still runs, just without it.
    let mut open = None;
    let _ = bind(app.handle(), DEFAULT_OPEN, &mut open);
    let state = app.state::<Hotkeys>();
    let mut b = state.0.lock().unwrap();
    b.open = open;
    b.open_label = DEFAULT_OPEN.into();
}

/// The tray's "Open Crest" text before the frontend has sent the saved shortcut.
pub fn default_open_label() -> String {
    label_text("", DEFAULT_OPEN)
}

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
const LOG_MAX: u64 = 512 * 1024;

fn install_crash_log(dir: PathBuf) {
    let _ = LOG_DIR.set(dir);
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
        append(&format!("panic in thread '{thread}': {info}\n{}", std::backtrace::Backtrace::force_capture()));
        previous(info);
    }));
}

/// A line worth keeping beside the crashes (a fallback that must not be silent, say).
pub(crate) fn log_line(text: &str) {
    append(text);
}

/// Uncaught frontend errors (the page can't write files itself). Capped so a runaway message can't fill the disk.
#[tauri::command]
pub fn crash_log(text: String) {
    let text: String = text.chars().take(4000).collect();
    append(&format!("frontend: {text}"));
}

fn append(text: &str) {
    let Some(dir) = LOG_DIR.get() else { return };
    // One writer at a time: concurrent appends and the rotation must not interleave.
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let _ = write_entry(dir, text);
}

fn write_entry(dir: &Path, text: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join("crash.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_MAX) {
        std::fs::rename(&path, dir.join("crash.old.log"))?;
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    #[cfg(windows)]
    let t = unsafe { GetLocalTime() };
    #[cfg(windows)]
    let stamp = format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
    #[cfg(not(windows))]
    let stamp = jiff::Zoned::now().strftime("%Y-%m-%d %H:%M:%S").to_string();
    writeln!(file, "[{stamp}] Crest {} {}", env!("CARGO_PKG_VERSION"), text.trim_end())
}
