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
    /// Translating the selected text (selection.rs `capture_selection`).
    translate_selection: Option<Shortcut>,
    /// Whether the selection is read through UI Automation before copying (selection.rs).
    translate_uia: bool,
    /// Whether a hidden notch still answers the selection shortcut with a card: the notch
    /// is off and its alerts are wanted, and no hide rule is in force (the page judges
    /// both, as only it holds the settings). Without it a hidden notch reads nothing.
    translate_alerts: bool,
    /// Whether presentation mode is on: the selection shortcut then reads nothing,
    /// decided before anything is read, as Find does (the menu mask key is still sent,
    /// so the swallowed shortcut does not open the foreground app's menu on Alt release).
    /// The page judges it, as only it holds the settings and the screen-sharing state.
    /// The three translate flags are written before any shortcut is re-registered, so a
    /// flag change takes effect at once and never waits out a registration round.
    translate_presenting: bool,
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
    /// Optional like `mic`: translate the selection, apart from the Translate tool. Unset by
    /// default; the frontend sends a combination only once the user has set one (#280).
    #[serde(default)]
    translate_selection: String,
    /// Read the selection through UI Automation first (selection.rs); on unless switched off.
    #[serde(default = "yes")]
    translate_uia: bool,
    /// A hidden notch answers with a card (see Bound::translate_alerts).
    #[serde(default)]
    translate_alerts: bool,
    /// Presentation mode is on (see Bound::translate_presenting).
    #[serde(default)]
    translate_presenting: bool,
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
    /// Open, hide and mic are the desktop's (the page shows that instead of a key recorder).
    by_desktop: bool,
    open: &'static str,
    hide: &'static str,
    resize: &'static str,
    find: &'static str,
    mic: &'static str,
    search: &'static str,
    todo_done: &'static str,
    translate_selection: &'static str,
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

/// Whether a slot already holds exactly the shortcut `text` names (both empty counts).
fn same_binding(slot: &Option<Shortcut>, text: &str) -> bool {
    match (slot, parse(text)) {
        (None, None) => true,
        (Some(held), Some(wanted)) => held.id() == wanted.id(),
        _ => false,
    }
}

/// Whether every binding in `config` is already registered as sent, so applying it again
/// would only unregister and re-register the same keys. A key another program holds, or
/// one the launcher took, is not in its slot and so never counts as unchanged: applying
/// retries it, as before.
fn bindings_unchanged(b: &Bound, config: &HotkeyConfig) -> bool {
    let resize_same = match config.resize.strip_suffix("+Arrows") {
        Some(mods) => {
            b.resize.len() == ARROWS.len()
                && ARROWS.iter().zip(&b.resize).all(|((code, dir), (held, held_dir))| *dir == *held_dir && parse(&format!("{mods}+{code}")).is_some_and(|wanted| wanted.id() == held.id()))
        }
        None => b.resize.is_empty(),
    };
    let tools_same = b.tools.len() == config.tools.len()
        && b.tools.iter().zip(&config.tools).all(|((held, id), tool)| id == &tool.id && parse(&tool.keys).is_some_and(|wanted| wanted.id() == held.id()));
    same_binding(&b.open, &config.open)
        && same_binding(&b.hide, &config.hide)
        && resize_same
        && same_binding(&b.find, &config.find)
        && same_binding(&b.mic, &config.mic)
        && same_binding(&b.search, &config.search)
        && same_binding(&b.todo_done, &config.todo_done)
        // Windows-only: elsewhere the key is never taken, so its text cannot differ.
        && (!cfg!(windows) || same_binding(&b.translate_selection, &config.translate_selection))
        && tools_same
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
    // The translate flags land first, before any key is touched: presentation mode starting
    // must stop the selection shortcut at once, not after a whole unregister/register round,
    // and the handler reads the flags from here while the old bindings are still live. When
    // no binding changed (a flag-only change, which presenting and recording toggles are),
    // registration is skipped altogether, so no press falls into the gap where the keys are
    // unregistered, swallowed by the foreground app without the menu mask. On Linux the
    // desktop portal holds open, hide and mic outside these slots, so it always applies.
    // The tray item's text is set after the lock drops, in both paths below:
    // set_text can wait on the main thread, where the shortcut handler takes
    // this same lock, so calling it under the lock can stall both.
    let mut tray_label: Option<(MenuItem<Wry>, String)> = None;
    let skipped = {
        let mut b = state.0.lock().unwrap();
        b.translate_uia = config.translate_uia;
        b.translate_alerts = config.translate_alerts;
        b.translate_presenting = config.translate_presenting;
        if !cfg!(target_os = "linux") && bindings_unchanged(&b, &config) {
            b.open_label = if b.open.is_some() { config.open_label.clone() } else { String::new() };
            if let Some(item) = &b.tray_open {
                tray_label = Some((item.clone(), label_text(&b.open_text, &b.open_label)));
            }
            let status = |slot: &Option<Shortcut>, text: &str| if slot.is_some() { "active" } else if text.is_empty() { "unset" } else { "invalid" };
            Some(HotkeyStatus {
                by_desktop: false,
                open: status(&b.open, &config.open),
                hide: status(&b.hide, &config.hide),
                resize: if b.resize.is_empty() { status(&None, &config.resize) } else { "active" },
                find: status(&b.find, &config.find),
                mic: status(&b.mic, &config.mic),
                search: status(&b.search, &config.search),
                todo_done: status(&b.todo_done, &config.todo_done),
                translate_selection: status(&b.translate_selection, &config.translate_selection),
                tools: b.tools.iter().map(|(_, id)| (id.clone(), "active")).collect(),
            })
        } else {
            None
        }
    };
    if let Some((item, text)) = tray_label.take() {
        let _ = item.set_text(text);
    }
    if let Some(status) = skipped {
        return Ok(status);
    }
    // Not locked while registering: that waits for the main thread, where the shortcut handler locks too.
    // Only Crest's own keys are taken out; the launcher's stay as they are (`bind_launch`).
    let (open, hide, resize, find, mic, search, todo_done, translate_selection, tools) = {
        let mut b = state.0.lock().unwrap();
        (b.open.take(), b.hide.take(), std::mem::take(&mut b.resize), b.find.take(), b.mic.take(), b.search.take(), b.todo_done.take(), b.translate_selection.take(), std::mem::take(&mut b.tools))
    };
    let old = open.into_iter().chain(hide).chain(find).chain(mic).chain(search).chain(todo_done).chain(translate_selection).chain(resize.into_iter().map(|(s, _)| s)).chain(tools.into_iter().map(|(s, _)| s));
    for s in old {
        let _ = app.global_shortcut().unregister(s);
    }
    let (mut open, mut hide, mut resize, mut find, mut mic, mut search, mut todo_done, mut translate_selection) = (None, None, Vec::new(), None, None, None, None, None);
    // On a Wayland session the desktop's portal holds open, hide and mic (linux/shortcuts.rs), not the plugin.
    #[cfg(target_os = "linux")]
    let by_desktop = crate::linux::shortcuts::start(&app, [&config.open, &config.hide, &config.mic]);
    #[cfg(not(target_os = "linux"))]
    let by_desktop = false;
    let mut status = HotkeyStatus {
        by_desktop,
        open: if by_desktop { "active" } else { bind(&app, &config.open, &mut open) },
        hide: if by_desktop { "active" } else { bind(&app, &config.hide, &mut hide) },
        resize: bind_arrows(&app, &config.resize, &mut resize),
        find: bind(&app, &config.find, &mut find),
        mic: if by_desktop { "active" } else { bind(&app, &config.mic, &mut mic) },
        search: bind(&app, &config.search, &mut search),
        todo_done: bind(&app, &config.todo_done, &mut todo_done),
        // Windows-only: elsewhere the key is not taken at all, so it is not swallowed
        // system-wide for a handler that does nothing.
        translate_selection: if cfg!(windows) { bind(&app, &config.translate_selection, &mut translate_selection) } else { "unset" },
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
    let tray_label = {
        let mut b = state.0.lock().unwrap();
        b.open_label = if open.is_some() { config.open_label } else { String::new() };
        let tray_label = b.tray_open.as_ref().map(|item| (item.clone(), label_text(&b.open_text, &b.open_label)));
        (b.open, b.hide, b.resize, b.find, b.mic, b.search, b.todo_done, b.translate_selection, b.tools) = (open, hide, resize, find, mic, search, todo_done, translate_selection, tools);
        b.translate_uia = config.translate_uia;
        b.translate_alerts = config.translate_alerts;
        b.translate_presenting = config.translate_presenting;
        tray_label
    };
    if let Some((item, text)) = tray_label {
        let _ = item.set_text(text);
    }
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

/// What a shortcut does. The plugin's handler finds it by the key that was pressed (`on_shortcut`); on Linux the desktop's own shortcut
/// portal names it by an id (linux/shortcuts.rs). Both then run it here.
pub enum Action {
    Open,
    Hide,
    Resize(&'static str),
    Find,
    Mic,
    Search,
    /// Translate the selection: whether it may be read directly (selection.rs), whether
    /// a hidden notch still answers with a card, and whether presentation mode stops it
    /// reading anything at all.
    TranslateSelection { uia: bool, alerts: bool, presenting: bool },
    TodoDone,
    Tool(String),
    Launch(String),
    Bar(String),
}

/// Whether the selection may be read at all. The menu mask key is not gated by this: it
/// reads nothing, and a swallowed shortcut must not open the foreground app's menu.
/// One selection capture at a time: holding the key down must not pile up threads behind
/// a hung app's UI Automation, each answering out of order when it finally returns. The
/// guard clears the gate on drop, so a panic in the capture, in the emit after it, or in
/// spawning the thread cannot leave the shortcut dead.
/// The capture gate and the remembered press as one state, so no press can
/// fall between "capturing" clearing and "pending" being read: 0 idle,
/// 1 capturing, 2 capturing with a press remembered (direct read off),
/// 3 capturing with a press remembered (direct read on). A press that
/// arrives while a capture runs is remembered, not dropped, so the selection
/// the user just made is the one answered; further presses only refresh the
/// direct-read setting, as one pending press is all a changed selection
/// needs. Every transition is a compare-exchange on this one word: a press
/// either starts the capture thread (0 to 1) or is folded into the pending
/// state, and the thread either takes the pending press (2/3 to 1) or goes
/// idle (1 to 0), retrying when a press landed in between. Split across
/// separate flags, a press in the gap was remembered by nobody and then
/// answered a press later, or answered twice.
static SELECTION_STATE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

struct SelectionGate;

impl Drop for SelectionGate {
    fn drop(&mut self) {
        // The thread's loop leaves the state idle itself; this is the panic
        // path, where a remembered press is dropped rather than answered by
        // a thread that no longer exists.
        SELECTION_STATE.store(0, std::sync::atomic::Ordering::SeqCst);
    }
}

fn selection_allowed(app: &AppHandle, alerts: bool, presenting: bool) -> bool {
    !presenting && (!display::is_hidden(app) || (alerts && !display::is_rule_hidden(app)))
}

/// For the global-shortcut plugin's handler.
pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    // Translating the selection starts when the keys come up, not when they go down:
    // the capture lifts the modifiers for its Ctrl+C, and a letter still held then
    // repeats into the app in front as plain typing over the selection. Every other
    // shortcut acts on the press, as before. On the press the selection shortcut only
    // sends the menu mask key, while Alt is still held (selection.rs mask_alt).
    let pressed = event.state() == ShortcutState::Pressed;
    if pressed {
        note_foreground(app);
    }
    let id = shortcut.id();
    let action = {
        let b = app.state::<Hotkeys>();
        let b = b.0.lock().unwrap();
        // The first that matches, in this order.
        b.taskbar.iter().find(|(s, _)| s.id() == id).map(|(_, name)| Action::Bar(name.clone()))
            .or_else(|| b.launch.iter().find(|(s, _)| s.id() == id).map(|(_, app_id)| Action::Launch(app_id.clone())))
            .or_else(|| b.open.is_some_and(|s| s.id() == id).then_some(Action::Open))
            .or_else(|| b.hide.is_some_and(|s| s.id() == id).then_some(Action::Hide))
            .or_else(|| b.resize.iter().find(|(s, _)| s.id() == id).map(|(_, d)| Action::Resize(d)))
            .or_else(|| b.find.is_some_and(|s| s.id() == id).then_some(Action::Find))
            .or_else(|| b.mic.is_some_and(|s| s.id() == id).then_some(Action::Mic))
            .or_else(|| b.search.is_some_and(|s| s.id() == id).then_some(Action::Search))
            .or_else(|| b.translate_selection.is_some_and(|s| s.id() == id).then_some(Action::TranslateSelection { uia: b.translate_uia, alerts: b.translate_alerts, presenting: b.translate_presenting }))
            .or_else(|| b.todo_done.is_some_and(|s| s.id() == id).then_some(Action::TodoDone))
            .or_else(|| b.tools.iter().find(|(s, _)| s.id() == id).map(|(_, tool)| Action::Tool(tool.clone())))
    };
    match action {
        Some(Action::TranslateSelection { .. }) if pressed => {
            // The mask goes out whether or not the selection may be read: the shortcut is
            // swallowed either way, so without it the foreground app sees Alt alone and
            // opens its menu on release, presentation mode included. It reads nothing.
            #[cfg(windows)]
            crate::selection::mask_alt();
        }
        Some(action) if pressed || matches!(action, Action::TranslateSelection { .. }) => run(app, action),
        _ => {}
    }
}

/// Shown, the window takes the keyboard before the page asks for it: the app in front is noted now, for the close and for a paste.
fn note_foreground(app: &AppHandle) {
    if display::is_hidden(app) {
        if let Some(notch) = app.get_webview_window("notch") {
            crate::remember_foreground(&notch, None);
        }
    }
}

/// A shortcut the desktop's portal reported pressed (linux/shortcuts.rs): the same as one the plugin heard.
#[cfg(target_os = "linux")]
pub fn run_pressed(app: &AppHandle, action: Action) {
    note_foreground(app);
    run(app, action);
}

/// Does what a shortcut stands for.
pub fn run(app: &AppHandle, action: Action) {
    match action {
        Action::Bar(name) => {
            // Only the bar binds these, and it is Windows-only.
            #[cfg(windows)]
            crate::taskbar::keys::pressed(app, &name);
            #[cfg(not(windows))]
            let _ = name;
        }
        Action::Launch(app_id) => {
            // Only the launcher binds these, and it is Windows-only.
            #[cfg(windows)]
            crate::launcher::launch_from_key(app, app_id);
            #[cfg(not(windows))]
            let _ = app_id;
        }
        Action::Open if display::is_hidden(app) => {
            // As from the tray: a page its pin left open while hidden would only close as it comes back.
            self::open(app, None);
        }
        Action::Open => {
            if !app.state::<display::DisplayState>().kept_under() {
                display::unhide(app);
            }
            let _ = app.emit("notch://shortcut", ());
        }
        Action::Hide => display::toggle_user_hidden(app),
        Action::Resize(dir) => {
            // Kept open under the windows it is resized there: it takes no keyboard, so nothing would send it back.
            if !app.state::<display::DisplayState>().kept_under() {
                display::unhide(app);
            }
            let _ = app.emit("notch://resize", dir);
        }
        Action::Find => {
            // The page reads the screens (capture/find.rs) once it is open.
            display::unhide(app);
            let _ = app.emit("notch://find", ());
        }
        Action::Mic => {
            // COM or a child process: not on the thread that handles the key.
            let app = app.clone();
            std::thread::spawn(move || crate::mic::toggle(&app));
        }
        Action::Search => {
            // A Crest hidden with its key comes back with its bar, but nothing opens: a "hide" rule keeps its say (`bring_back`).
            // The bar on the monitor in front opens its search.
            display::bring_back(app);
            #[cfg(windows)]
            crate::taskbar::keys::pressed(app, "search");
        }
        Action::TranslateSelection { uia, alerts, presenting } => {
            // The letter may come up while Alt is still held: the mask key again, so that
            // Alt release does not open the app in front's menu either (selection.rs). Sent
            // on the press already; harmless twice, and sent whether or not the selection
            // may be read, for the same reason as on the press.
            #[cfg(windows)]
            crate::selection::mask_alt();
            // A hidden notch does nothing, decided here before anything is read or
            // copied: the page dropping the result afterwards would still have read
            // the selection. The one exception is the notch switched off with its
            // alerts wanted, where the card comes out as an alert (`alerts`).
            // Presentation mode stops it the same way, before reading, as Find does.
            if !selection_allowed(app, alerts, presenting) {
                return;
            }
            // Copying the selection waits on the app in front: not on the thread that handles the key.
            // Windows-only; the frontend sends the shortcut only there.
            #[cfg(not(windows))]
            let _ = uia;
            #[cfg(windows)]
            {
                use std::sync::atomic::Ordering::SeqCst;
                // Fold this press into the state (SELECTION_STATE): idle starts
                // the capture thread, capturing remembers the press for it.
                let mut state = SELECTION_STATE.load(SeqCst);
                let started = loop {
                    let next = if state == 0 { 1 } else if uia { 3 } else { 2 };
                    match SELECTION_STATE.compare_exchange(state, next, SeqCst, SeqCst) {
                        Ok(_) => break state == 0,
                        Err(current) => state = current,
                    }
                };
                if started {
                    let gate = SelectionGate;
                    let app = app.clone();
                    std::thread::spawn(move || {
                        // The answer goes out before the next capture starts, so two
                        // presses cannot answer out of order; a panic anywhere here
                        // still drops the gate. A press remembered while this capture
                        // ran is answered next, in the same thread, so its answer
                        // cannot overtake this one either.
                        let _gate = gate;
                        let mut uia = uia;
                        loop {
                            let (text, password, error) = std::panic::catch_unwind(|| crate::selection::capture_selection(uia))
                                .unwrap_or_else(|_| (String::new(), false, Some("unconfirmed")));
                            let _ = app.emit_to("notch", "notch://translate-selection", serde_json::json!({ "text": text, "password": password, "error": error }));
                            // Take a remembered press, or go idle. A press landing
                            // between the answer and this exchange moves 1 to 2/3,
                            // the exchange from 1 fails, and the loop re-judges
                            // instead of going idle over it.
                            let mut state = SELECTION_STATE.load(SeqCst);
                            let next_uia = loop {
                                if state == 1 {
                                    match SELECTION_STATE.compare_exchange(1, 0, SeqCst, SeqCst) {
                                        Ok(_) => break None,
                                        Err(current) => state = current,
                                    }
                                } else {
                                    match SELECTION_STATE.compare_exchange(state, 1, SeqCst, SeqCst) {
                                        Ok(_) => break Some(state == 3),
                                        Err(current) => state = current,
                                    }
                                }
                            };
                            match next_uia {
                                Some(next) => uia = next,
                                None => break,
                            }
                        }
                    });
                }
            }
        }
        Action::TodoDone => {
            // Completes the bar's current Next to-do objective in the notch window without unhiding or opening anything.
            let _ = app.emit_to("notch", "notch://todo-done", ());
        }
        Action::Tool(tool) => {
            // Out of sight, it is asked to show the tool, not to close because it is on it already.
            let away = display::is_hidden(app) || app.state::<display::DisplayState>().kept_under();
            display::unhide(app);
            let _ = app.emit(if away { "notch://open" } else { "notch://tool" }, tool);
        }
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
    // set_text after the lock drops, as in hotkeys_apply.
    let tray_label = {
        let mut b = state.0.lock().unwrap();
        b.open_text = text;
        b.tray_open.as_ref().map(|item| (item.clone(), label_text(&b.open_text, &b.open_label)))
    };
    if let Some((item, text)) = tray_label {
        let _ = item.set_text(text);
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

/// Uncaught frontend errors (the page can't write files itself). Capped so a runaway message can't fill the disk.
#[tauri::command]
pub fn crash_log(text: String) {
    let text: String = text.chars().take(4000).collect();
    append(&format!("frontend: {text}"));
}

fn append(text: &str) {
    let Some(dir) = LOG_DIR.get() else { return };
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
