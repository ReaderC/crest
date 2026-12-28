//! App launcher: the Start menu's app list, icons, launching, and Alt+1..6.
//!
//! - List: `shell:AppsFolder` (the Start menu's "All apps": desktop shortcuts and Store
//!   packages alike). An entry's id is `shell:AppsFolder\<parsing name>`, which the shell
//!   opens directly. App Paths in the registry add exe paths (the frontend uses them only to
//!   find AI apps missing from the Start menu).
//! - Icons: `IShellItemImageFactory` for both kinds, as PNG data URLs, cached per id and kept across
//!   starts in `icons-cache.bin` (`kept_icon`), so a start shows them before the Start list is read;
//!   those it showed are drawn again a little later (`recheck`).
//! - Launch: only ids from the list or Rust's own pins (taskbar/ownpins.rs: apps added from their file, on the bar or here), so
//!   the WebView cannot start an arbitrary command.
//! - Shortcuts: Alt+1..6, registered and dispatched by shell.rs with Crest's other shortcuts.
//! - The taskbar finds an open app's entries here (`entries_for`): a Start shortcut that starts an exe with no arguments
//!   keeps that exe.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
use tokio::sync::Semaphore;
use windows::core::{Interface, GUID, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{GetLastError, ERROR_CANCELLED, ERROR_MORE_DATA, ERROR_SUCCESS, HANDLE, PROPERTYKEY, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, MonitorFromWindow, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    HBITMAP, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, IShellItem2, IShellItemImageFactory, SHCreateItemFromParsingName,
    SHGetKnownFolderItem, ShellExecuteExW, ShellExecuteW, KF_FLAG_DEFAULT, SEE_MASK_HMONITOR, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, SHELLEXECUTEINFOW_0,
    SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SIIGBF_ICONONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY, SW_SHOWNORMAL};

pub(crate) const APPS_PREFIX: &str = r"shell:AppsFolder\";
/// Icon edge in device pixels: 32 CSS px tiles on a 200 % screen.
const ICON_PX: i32 = 64;
const DIGITS: [Code; 6] = [Code::Digit1, Code::Digit2, Code::Digit3, Code::Digit4, Code::Digit5, Code::Digit6];
/// System.Link.TargetParsingPath and System.Link.Arguments of a Start entry's shortcut, defined here so two keys do not need the
/// EnhancedStorage feature.
const LINK_TARGET: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xb9b4b3fc_2b51_4a42_b5d8_324146afcf25), pid: 2 };
pub(crate) const LINK_ARGUMENTS: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0x436f2667_14e2_4feb_b30a_146c53b5b674), pid: 100 };

#[derive(Clone, Serialize)]
pub struct App {
    pub(crate) id: String,
    pub(crate) name: String,
    /// "start", "apppaths" or "pinned" (the bar's own pins, taskbar/ownpins.rs).
    source: &'static str,
    /// The exe the entry starts with no arguments, which an open window of that exe matches (`entries_for`).
    #[serde(skip)]
    exe: Option<String>,
}

impl App {
    pub(crate) fn exe(&self) -> Option<&str> {
        self.exe.as_deref()
    }
}

/// One of the bar's own pins as an entry: the notch's launcher shows none of this source (apps.ts `mergeApps`).
pub(crate) fn pinned_app(id: String, name: String) -> App {
    App { id, name, source: "pinned", exe: None }
}

/// A Start entry of this id that starts `exe`, for other modules' tests.
#[cfg(test)]
pub(crate) fn fixture(id: &str, exe: Option<&str>) -> App {
    App { id: id.into(), name: id.into(), source: "start", exe: exe.map(Into::into) }
}

/// An unknown id reads the list again at most this often.
const RESCAN_GAP: Duration = Duration::from_secs(60);

/// The calls that draw icons at once, over all windows: shell extensions take a few threads side by side, not many.
const DRAWING: usize = 4;
/// The seconds before kept icons are drawn again, out of the way of a start, then after each read of the Start list that failed
/// (`recheck`).
pub(crate) const RECHECK_AFTER: [u64; 3] = [5, 20, 60];

/// The icons kept across starts, in Crest's local data folder, which does not roam (`IconFile`, as JSON through zlib).
const ICON_FILE: &str = "icons-cache.bin";
/// A file of another version is not read: raised when icons are drawn another way (`ICON_PX`, `item_png`).
const ICON_VERSION: u32 = 1;
/// The most icons the file keeps; those needed last longest ago go first.
const ICONS_KEPT: usize = 400;
/// The file is written this long after a change, once for all the changes of a start.
const SAVE_DELAY: Duration = Duration::from_secs(3);

/// Icons by id, as PNG data URLs; None is an app without one.
pub(crate) type Icons = HashMap<String, Option<String>>;

#[derive(Default, Serialize, Deserialize)]
struct IconFile {
    version: u32,
    /// By id: an entry's, or the file itself for an app of the bar without entries (`file_icon`).
    entries: HashMap<String, Kept>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Kept {
    /// What it was drawn from, as it was then (`source_key`).
    key: String,
    png: String,
    /// The day it was last needed (`today`).
    used: u64,
}

#[derive(Default)]
pub struct LauncherState {
    apps: Mutex<Option<Vec<App>>>,
    /// When the list was last read.
    scanned: Mutex<Option<Instant>>,
    /// Held across a read of the list, so callers that come meanwhile share it (`read_apps`): when the last one ended, and its error.
    reading: Mutex<Option<(Instant, Option<String>)>>,
    icons: Mutex<Icons>,
    /// The icon file and where it is, read on first use (`with_kept`).
    kept: Mutex<Option<(Option<PathBuf>, IconFile)>>,
    /// A write of the icon file is waiting (`save_soon`).
    saving: AtomicBool,
    /// Kept icons shown this session and not drawn again yet (`recheck`). A set: several bars ask for the same ones at once.
    unchecked: Mutex<HashSet<String>>,
}

/// Runs COM work on its own STA thread: shell extensions expect one, and the async runtime's
/// threads are initialised as MTA elsewhere in the app.
pub(crate) fn on_sta<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    std::thread::spawn(move || unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
        let out = f();
        if init {
            CoUninitialize();
        }
        out
    })
    .join()
    .ok()
}

/// The Start list failing (or coming back empty) is an error: an empty list must not look like
/// "nothing installed", or the first-run seeding would pin nothing for good.
fn list_apps() -> Result<Vec<App>, String> {
    let mut apps = start_apps().map_err(|e| e.message())?;
    if apps.is_empty() {
        return Err("empty".into());
    }
    apps.extend(app_paths());
    Ok(apps)
}

pub(crate) unsafe fn display_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    let p: PWSTR = item.GetDisplayName(kind).ok()?;
    let s = p.to_string().ok();
    CoTaskMemFree(Some(p.0 as *const _));
    s
}

fn start_apps() -> windows::core::Result<Vec<App>> {
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
        let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        let mut out = Vec::new();
        loop {
            let mut batch: [Option<IShellItem>; 32] = Default::default();
            let mut fetched = 0u32;
            let _ = items.Next(&mut batch, Some(&mut fetched));
            if fetched == 0 {
                break;
            }
            for item in batch.iter().take(fetched as usize).flatten() {
                let (Some(name), Some(id)) = (display_name(item, SIGDN_NORMALDISPLAY), display_name(item, SIGDN_PARENTRELATIVEPARSING)) else { continue };
                if !name.trim().is_empty() && !id.is_empty() {
                    out.push(App { id: format!("{APPS_PREFIX}{id}"), name, source: "start", exe: shortcut_exe(item) });
                }
            }
        }
        Ok(out)
    }
}

/// The exe a Start entry's shortcut starts with no arguments (`plain_exe`); None for Store apps and everything else.
pub(crate) unsafe fn shortcut_exe(item: &IShellItem) -> Option<String> {
    let item = item.cast::<IShellItem2>().ok()?;
    let read = |key: &PROPERTYKEY| item.GetString(key).ok().and_then(|p| crate::controls::take(p));
    plain_exe(read(&LINK_TARGET).as_deref(), read(&LINK_ARGUMENTS).as_deref())
}

/// An exe target with blank or no arguments: a shortcut that passes arguments (cmd.exe /k VsDevCmd.bat, a browser profile)
/// starts something other than the exe alone.
fn plain_exe(target: Option<&str>, args: Option<&str>) -> Option<String> {
    let target = target?;
    let exe = std::path::Path::new(target).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
    (exe && args.is_none_or(|a| a.trim().is_empty())).then(|| target.to_string())
}

/// The Start entries of an open app, for the taskbar. With an AppUserModelID only the entry of that id, never one found by
/// the exe (a web app's window must not light up its browser); without one, the Start entries that start this exe, then its
/// App Paths entry (`list_apps` keeps the Start entries first). Both ASCII case-insensitive, as Windows compares them.
pub(crate) fn entries_for(apps: &[App], aumid: Option<&str>, exe: &str) -> Vec<App> {
    apps.iter()
        .filter(|a| match aumid {
            Some(aumid) => a.id.strip_prefix(APPS_PREFIX).is_some_and(|id| id.eq_ignore_ascii_case(aumid)),
            None => a.exe.as_deref().is_some_and(|e| e.eq_ignore_ascii_case(exe)),
        })
        .cloned()
        .collect()
}

/// `App Paths\<name>.exe` default values: the exe paths Windows finds by name (Win+R). Existing files only.
fn app_paths() -> Vec<App> {
    const KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths";
    let mut out: Vec<App> = Vec::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut key = HKEY::default();
        if unsafe { RegOpenKeyExW(root, &HSTRING::from(KEY), Some(0), KEY_READ, &mut key) } != ERROR_SUCCESS {
            continue;
        }
        for i in 0.. {
            let mut buf = [0u16; 260];
            let mut len = buf.len() as u32;
            match unsafe { RegEnumKeyExW(key, i, Some(PWSTR(buf.as_mut_ptr())), &mut len, None, None, None, None) } {
                ERROR_SUCCESS => {}
                // A name longer than the buffer only skips that key.
                ERROR_MORE_DATA => continue,
                _ => break,
            }
            let sub = HSTRING::from_wide(&buf[..len as usize]);
            let mut value = [0u16; 1024];
            let mut size = (value.len() * 2) as u32;
            let ok = unsafe {
                RegGetValueW(key, &sub, PCWSTR::null(), RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, None, Some(value.as_mut_ptr().cast()), Some(&mut size))
            } == ERROR_SUCCESS;
            if !ok {
                continue;
            }
            let chars = (size as usize / 2).min(value.len());
            let path = String::from_utf16_lossy(&value[..chars]).trim_end_matches('\0').trim().trim_matches('"').to_string();
            if path.is_empty() || !std::path::Path::new(&path).is_file() || out.iter().any(|a| a.id.eq_ignore_ascii_case(&path)) {
                continue;
            }
            out.push(App { name: crate::mixer::display_name(&path), id: path.clone(), source: "apppaths", exe: Some(path) });
        }
        let _ = unsafe { RegCloseKey(key) };
    }
    out
}

/// The cached list, read once if empty. A failed read is not cached.
pub(crate) fn apps(state: &LauncherState, refresh: bool) -> Result<Vec<App>, String> {
    read_apps(state, refresh, || on_sta(list_apps).unwrap_or_else(|| Err("failed".into())))
}

/// `apps` with the read given. One read at a time: a caller that comes during a read waits for it and takes its answer, a failure
/// too, unless it asks for a fresh list (`refresh`) and that read began before it asked. At a bar's start several come at once.
fn read_apps(state: &LauncherState, refresh: bool, read: impl FnOnce() -> Result<Vec<App>, String>) -> Result<Vec<App>, String> {
    let asked = Instant::now();
    if !refresh {
        if let Some(apps) = state.apps.lock().unwrap().clone() {
            return Ok(apps);
        }
    }
    let mut last = state.reading.lock().unwrap_or_else(|e| e.into_inner());
    let began = *state.scanned.lock().unwrap();
    let shared = last.as_ref().filter(|(ended, _)| *ended >= asked && (!refresh || began >= Some(asked)));
    match (state.apps.lock().unwrap().clone(), shared) {
        (Some(apps), _) if !refresh => return Ok(apps),
        (_, Some((_, Some(error)))) => return Err(error.clone()),
        (Some(apps), Some(_)) => return Ok(apps),
        _ => {}
    }
    // Stamped on the attempt, so a failing list is not read again on every Alt+N press.
    *state.scanned.lock().unwrap() = Some(Instant::now());
    let read = read();
    if let Ok(apps) = &read {
        *state.apps.lock().unwrap() = Some(apps.clone());
    }
    *last = Some((Instant::now(), read.as_ref().err().cloned()));
    read
}

/// Runs `f` on the list as last read, empty if it was never read, without reading it: the taskbar's thread must not wait on
/// the shell.
pub(crate) fn cached<T>(state: &LauncherState, f: impl FnOnce(&[App]) -> T) -> T {
    f(state.apps.lock().unwrap_or_else(|e| e.into_inner()).as_deref().unwrap_or_default())
}

/// The list was read, or tried, less than `RESCAN_GAP` ago: it is not read again yet for an id or an app it may lack.
pub(crate) fn read_lately(state: &LauncherState) -> bool {
    state.scanned.lock().unwrap().is_some_and(|t| t.elapsed() < RESCAN_GAP)
}

/// In the Start list as last read.
fn listed(state: &LauncherState, id: &str) -> bool {
    state.apps.lock().unwrap().as_ref().is_some_and(|apps| apps.iter().any(|a| a.id == id))
}

/// In the Start list, or one of the bar's own pins.
fn is_known(state: &LauncherState, id: &str) -> bool {
    listed(state, id) || crate::taskbar::ownpins::known(id)
}

/// Blocking work (the list takes a moment, a few hundred entries) off the async runtime.
async fn blocking<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&LauncherState) -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<LauncherState>())).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn launcher_apps(refresh: bool, app: AppHandle) -> Result<Vec<App>, String> {
    blocking(app, move |state| apps(state, refresh)).await?
}

/// Icons only for ids from the list, or kept from an earlier start that knew them, so no other path (a UNC share, say) reaches the
/// shell. With `at_hand`, only those in memory or kept, at once: a page's first ask, which must not wait for the list. It asks for the
/// others in groups, so the slowest icon holds back only its own group.
#[tauri::command]
pub async fn launcher_icons(ids: Vec<String>, at_hand: Option<bool>, app: AppHandle) -> Result<Icons, String> {
    let handle = app.clone();
    blocking(app, move |state| {
        let (mut icons, kept, missing) = icons_at_hand(state, ids, |id, source| kept_icon(&handle, id, source));
        recheck(&handle, kept);
        if at_hand == Some(true) || missing.is_empty() {
            return Ok(icons);
        }
        // An own pin needs no list.
        if missing.iter().any(|id| !crate::taskbar::ownpins::known(id)) {
            apps(state, false)?;
        }
        icons.extend(in_turn(|| draw_missing(state, missing, |sources| draw(&handle, sources))));
        Ok(icons)
    })
    .await?
}

/// The icons of those of `ids` that are known, drawn and left in memory. Called once the turn has come (`in_turn`): those that another bar's
/// call drew meanwhile are there already, but one that did not draw then is tried again.
fn draw_missing(state: &LauncherState, ids: Vec<String>, draw: impl FnOnce(Vec<(Option<String>, String)>) -> Vec<(String, Option<String>)>) -> Icons {
    let (mut icons, _, mut missing) = icons_at_hand(state, ids, |_, _| None);
    missing.extend(icons.extract_if(|_, icon| icon.is_none()).map(|(id, _)| id));
    let sources = missing.into_iter().filter(|id| is_known(state, id)).map(|id| (icon_source(state, &id), id)).collect();
    for (id, png) in draw(sources) {
        state.icons.lock().unwrap().insert(id.clone(), png.clone());
        icons.insert(id, png);
    }
    icons
}

/// Of `ids`: the icons in memory or kept (`kept`, given an id and what it is drawn from), the ids whose kept icon was taken, and those
/// without one. Once the list is read, an app it lacks has none.
fn icons_at_hand(state: &LauncherState, ids: Vec<String>, kept: impl Fn(&str, &str) -> Option<String>) -> (Icons, Vec<String>, Vec<String>) {
    let read = state.apps.lock().unwrap().is_some();
    let (mut icons, mut taken, mut missing) = (HashMap::new(), Vec::new(), Vec::new());
    for id in ids {
        if read && !is_known(state, &id) {
            missing.push(id);
            continue;
        }
        let known = state.icons.lock().unwrap().get(&id).cloned();
        if let Some(icon) = known {
            icons.insert(id, icon);
            continue;
        }
        let source = crate::taskbar::ownpins::icon_source(&id).unwrap_or_else(|| id.clone());
        match kept(&id, &source) {
            Some(png) => {
                state.icons.lock().unwrap().insert(id.clone(), Some(png.clone()));
                icons.insert(id.clone(), Some(png));
                taken.push(id);
            }
            None => missing.push(id),
        }
    }
    (icons, taken, missing)
}

/// What an entry's icon is drawn from: an own pin's exe or shortcut (`ownpins::icon_source`), a listed entry's id; None for
/// anything else.
fn icon_source(state: &LauncherState, id: &str) -> Option<String> {
    crate::taskbar::ownpins::icon_source(id).or_else(|| listed(state, id).then(|| id.to_string()))
}

/// Draws these icons, (source, id), one after the other on an STA thread of their own and keeps them: (id, icon). Call it `in_turn`.
fn draw(app: &AppHandle, sources: Vec<(Option<String>, String)>) -> Vec<(String, Option<String>)> {
    if sources.is_empty() {
        return Vec::new();
    }
    // The key first: a file replaced while its icon is drawn does not match it at the next start.
    let each = |(source, id): (Option<String>, String)| (source.as_deref().and_then(source_key), source.as_deref().and_then(icon_png), id);
    let drawn = on_sta(move || sources.into_iter().map(each).collect::<Vec<_>>()).unwrap_or_default();
    drawn
        .into_iter()
        .map(|(key, png, id)| {
            if let (Some(key), Some(png)) = (key, &png) {
                keep_icon(app, &id, key, png);
            }
            (id, png)
        })
        .collect()
}

/// Runs `f` once fewer than `DRAWING` others run, first come first served, or after ten seconds anyway: a shell extension that hangs
/// must not hold back every other icon. It waits, so never on an async worker.
fn in_turn<T>(f: impl FnOnce() -> T) -> T {
    static TURNS: Semaphore = Semaphore::const_new(DRAWING);
    let _turn = tauri::async_runtime::block_on(async { tokio::time::timeout(Duration::from_secs(10), TURNS.acquire()).await });
    f()
}

/// The icon of `file`, an app of the bar without entries (tasks.rs `taskbar_icons`), and whether it is the one kept while the file is
/// unchanged, which tasks.rs has drawn again (`draw_file`).
pub(crate) fn file_icon(app: &AppHandle, file: &str) -> (Option<String>, bool) {
    match kept_icon(app, file, file) {
        Some(png) => (Some(png), true),
        None => (draw_file(app, file), false),
    }
}

/// Draws the icon of `file` and keeps it.
pub(crate) fn draw_file(app: &AppHandle, file: &str) -> Option<String> {
    in_turn(|| draw(app, vec![(Some(file.into()), file.into())])).pop()?.1
}

/// Draws the kept icons shown this session again, once, a few seconds later and with the Start list read (`RECHECK_AFTER`): an app
/// that changed its icon with no file to tell it (a Store app) shows the new one, and an app gone loses its icon. The pages get the
/// changes on `launcher://icons`, null for an icon gone.
fn recheck(app: &AppHandle, ids: Vec<String>) {
    {
        let state = app.state::<LauncherState>();
        let mut unchecked = state.unchecked.lock().unwrap_or_else(|e| e.into_inner());
        // Those already waiting have a thread, which takes these too.
        let first = unchecked.is_empty() && !ids.is_empty();
        unchecked.extend(ids);
        if !first {
            return;
        }
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<LauncherState>();
        let read = RECHECK_AFTER.into_iter().any(|secs| {
            std::thread::sleep(Duration::from_secs(secs));
            apps(&state, false).is_ok()
        });
        let ids = std::mem::take(&mut *state.unchecked.lock().unwrap_or_else(|e| e.into_inner())).into_iter().collect();
        // Without the list nothing tells an app gone from one not read yet: they stay as shown.
        if !read {
            return;
        }
        let changed = redrawn(&state, ids, |sources| in_turn(|| draw(&app, sources)));
        for (id, _) in changed.iter().filter(|(_, icon)| icon.is_none()) {
            forget_icon(&app, id);
        }
        if !changed.is_empty() {
            let _ = app.emit("launcher://icons", changed);
        }
    });
}

/// These shown icons drawn again (`draw`): the new one of each that changed, None for an id no longer known (`is_known`).
fn redrawn(state: &LauncherState, ids: Vec<String>, draw: impl FnOnce(Vec<(Option<String>, String)>) -> Vec<(String, Option<String>)>) -> Icons {
    let (known, gone): (Vec<String>, Vec<String>) = ids.into_iter().partition(|id| is_known(state, id));
    let drawn = draw(known.into_iter().map(|id| (icon_source(state, &id), id)).collect());
    let mut icons = state.icons.lock().unwrap();
    let mut changed = replace_changed(&mut icons, drawn);
    for id in gone {
        icons.remove(&id);
        changed.insert(id, None);
    }
    changed
}

/// Puts icons drawn again in the place of those shown, and gives the ones that changed. One that does not draw now stays as it is, so a
/// busy shell blanks nothing.
pub(crate) fn replace_changed(icons: &mut Icons, drawn: Vec<(String, Option<String>)>) -> Icons {
    let mut changed = Icons::new();
    for (id, png) in drawn {
        if png.is_some() && icons.get(&id) != Some(&png) {
            icons.insert(id.clone(), png.clone());
            changed.insert(id, png);
        }
    }
    changed
}

/// Days since 1970.
fn today() -> u64 {
    crate::now_ms() / 86_400_000
}

/// What a kept icon is checked against: a Start entry's id as it is (it has no file to look at; `recheck` covers it), else the file's
/// path, size and last change, so an app updated since is drawn anew. None when the file cannot be read.
fn source_key(source: &str) -> Option<String> {
    if source.starts_with(APPS_PREFIX) {
        return Some(source.to_string());
    }
    let meta = std::fs::metadata(source).ok()?;
    let changed = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{source}|{}|{changed}", meta.len()))
}

/// The icon file at `path`; empty when it is missing, unreadable, of another version or not of this shape.
fn read_icon_file(path: &Path) -> IconFile {
    let read = || {
        let mut json = Vec::new();
        flate2::read::ZlibDecoder::new(std::fs::File::open(path).ok()?).read_to_end(&mut json).ok()?;
        serde_json::from_slice::<IconFile>(&json).ok()
    };
    read().filter(|f| f.version == ICON_VERSION).unwrap_or_default()
}

/// The icon file's JSON, with at most `ICONS_KEPT` entries.
fn icon_file_json(file: &mut IconFile) -> Option<Vec<u8>> {
    file.version = ICON_VERSION;
    evict(&mut file.entries, ICONS_KEPT);
    serde_json::to_vec(file).ok()
}

/// Writes the icon file, packed: at the first open after a write an antivirus looks into every picture it finds in a file, 2 to 5 ms each
/// with Windows' own, and the icons would wait for it.
fn write_icon_file(path: &Path, json: &[u8]) -> std::io::Result<()> {
    let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    packed.write_all(json)?;
    crate::write_atomic(path, &packed.finish()?)
}

/// Keeps the `max` entries needed last.
fn evict(entries: &mut HashMap<String, Kept>, max: usize) {
    let over = entries.len().saturating_sub(max);
    let mut by_use: Vec<(u64, String)> = entries.iter().map(|(id, k)| (k.used, id.clone())).collect();
    by_use.sort_unstable();
    for (_, id) in &by_use[..over] {
        entries.remove(id);
    }
}

/// Runs `f` on the kept icons, read from the file on first use (`read_icons_ahead`).
fn with_kept<T>(app: &AppHandle, f: impl FnOnce(&mut HashMap<String, Kept>) -> T) -> T {
    let state = app.state::<LauncherState>();
    let mut kept = state.kept.lock().unwrap_or_else(|e| e.into_inner());
    let (_, file) = kept.get_or_insert_with(|| {
        let path = crate::portable::local_data_dir(app).ok().map(|dir| dir.join(ICON_FILE));
        let file = path.as_deref().map(read_icon_file).unwrap_or_default();
        (path, file)
    });
    f(&mut file.entries)
}

/// Reads the icon file at Crest's start, off the main thread and before a page asks: the first read takes 10 to 20 ms with Windows' own
/// antivirus, and the bar's icons would wait for it.
pub(crate) fn read_icons_ahead(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || with_kept(&app, |_| ()));
}

/// The icon kept for `id`, when `source` has not changed since it was drawn (`source_key`).
fn kept_icon(app: &AppHandle, id: &str, source: &str) -> Option<String> {
    // Looked up first: only a kept id's source is ever looked at on disk, never a path the page names.
    let key = with_kept(app, |entries| entries.get(id).map(|k| k.key.clone()))?;
    if source_key(source)? != key {
        return None;
    }
    let today = today();
    let (png, used) = with_kept(app, |entries| entries.get_mut(id).map(|k| (k.png.clone(), std::mem::replace(&mut k.used, today))))?;
    if used != today {
        save_soon(app);
    }
    Some(png)
}

/// Keeps `png` as `id`'s icon, for as long as what it was drawn from has this `key` (`source_key`).
fn keep_icon(app: &AppHandle, id: &str, key: String, png: &str) {
    let now = Kept { key, png: png.to_string(), used: today() };
    let changed = with_kept(app, |entries| {
        let changed = entries.get(id) != Some(&now);
        entries.insert(id.to_string(), now);
        changed
    });
    if changed {
        save_soon(app);
    }
}

fn forget_icon(app: &AppHandle, id: &str) {
    if with_kept(app, |entries| entries.remove(id).is_some()) {
        save_soon(app);
    }
}

/// Writes the icon file `SAVE_DELAY` after a change, once for all the changes made meanwhile. A failed write leaves the file as it was.
fn save_soon(app: &AppHandle) {
    if app.state::<LauncherState>().saving.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // One write at a time: a change during a slow write waits for it here.
        static WRITE: Mutex<()> = Mutex::new(());
        std::thread::sleep(SAVE_DELAY);
        let _write = WRITE.lock().unwrap_or_else(|e| e.into_inner());
        let state = app.state::<LauncherState>();
        // Cleared first: a change after the copy below is written by the next save.
        state.saving.store(false, Ordering::SeqCst);
        let copy = {
            let mut kept = state.kept.lock().unwrap_or_else(|e| e.into_inner());
            kept.as_mut().and_then(|(path, file)| Some((path.clone()?, icon_file_json(file)?)))
        };
        if let Some((path, json)) = copy {
            let _ = path.parent().map(std::fs::create_dir_all);
            let _ = write_icon_file(&path, &json);
        }
    });
}

/// From a bar, the app opens on the bar's monitor; from the notch, where Windows puts it. With `admin`, as administrator after
/// Windows asks. With `reuse` (the Launcher's tiles), an app already open comes forward instead (`open`); the bar asks for a new
/// copy here, its buttons bring open windows forward themselves. Errors: not-found, cancelled (the prompt was declined), failed.
#[tauri::command]
pub async fn launcher_open(id: String, admin: Option<bool>, reuse: Option<bool>, window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let monitor = launch_monitor(&window);
    // From a bar: its first window grows out of the pin's button (taskbar/genie/triggers.rs), when the option is on.
    #[cfg(windows)]
    if let Some(m) = crate::taskbar::genie::triggers::expects_from(monitor, reuse == Some(true)) {
        crate::taskbar::genie::triggers::expect_launch(&id, m);
    }
    blocking(app, move |state| open(state, id, admin == Some(true), reuse == Some(true), monitor)).await?
}

/// Where a launch from `window` opens: a bar's monitor, or None from the notch, where Windows puts it.
pub(crate) fn launch_monitor(window: &WebviewWindow) -> Option<isize> {
    on_its_monitor(window.label())
        .then(|| window.hwnd().ok())
        .flatten()
        .map(|hwnd| unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) }.0 as isize)
}

/// The windows whose launches open on their own monitor: the bars, `taskbar` and `taskbar-<n>`.
fn on_its_monitor(label: &str) -> bool {
    label == "taskbar" || label.starts_with("taskbar-")
}

/// Starts one of the bar's own pins as it is (`ownpins::launch_spec`), else a listed app, on `monitor` when one is given (a bar's
/// launch, from the shortcut pinned on Windows' taskbar when that has its own arguments: `pins::shortcut_of`); an app
/// that keeps its own place keeps it. With `reuse` and not `admin`, an app already open comes forward instead, as Win+number does
/// on Windows' taskbar (#64). With `admin`, verb `runas`: on the entry's exe when it has one, else on the id itself (a Store app
/// has no `runas`, and nothing starts, as on Windows' taskbar).
fn open(state: &LauncherState, id: String, admin: bool, reuse: bool, monitor: Option<isize>) -> Result<(), String> {
    let verb = admin.then_some("runas");
    // Read once, before the lookup, so an app open before the Launcher was ever used is still found by its Start entry.
    let list = (reuse && !admin).then(|| apps(state, false));
    if let Some(list) = &list {
        if bring_forward(&id, list.clone().unwrap_or_default()) {
            return Ok(());
        }
    }
    if let Some((file, params)) = crate::taskbar::ownpins::launch_spec(&id) {
        return execute(&file, params.as_deref(), verb, monitor);
    }
    if let Some(link) = (monitor.is_some() && !reuse).then(|| crate::taskbar::pins::shortcut_of(&id)).flatten() {
        return execute(&link, None, verb, monitor);
    }
    list.unwrap_or_else(|| apps(state, false))?;
    // Not in the cached list: it may be new since. Read the list again, at most once a minute.
    if !listed(state, &id) {
        if read_lately(state) || apps(state, true).is_err() || !listed(state, &id) {
            return Err("not-found".into());
        }
    }
    let exe = admin.then(|| cached(state, |apps| apps.iter().find(|a| a.id == id).and_then(|a| a.exe.clone()))).flatten();
    execute(exe.as_deref().unwrap_or(&id), None, verb, monitor)
}

/// Whether app `id` has a window open (`tasks::open_window`), which is then brought forward. A window that Windows does not let
/// come forward still counts: a second copy would not help.
fn bring_forward(id: &str, apps: Vec<App>) -> bool {
    let id = id.to_string();
    on_sta(move || match crate::taskbar::tasks::open_window(&apps, &id) {
        Some(hwnd) => {
            let _ = crate::taskbar::tasks::activate(hwnd);
            true
        }
        None => false,
    })
    .unwrap_or(false)
}

/// Runs `file` with `params` and `verb` through the shell, on `monitor` when one is given. Errors: cancelled (a declined
/// administrator prompt), failed.
pub(crate) fn execute(file: &str, params: Option<&str>, verb: Option<&str>, monitor: Option<isize>) -> Result<(), String> {
    // Refresh Crest's environment block so launched apps see user/system variable changes made after Crest started (#222).
    crate::terminal::refresh_process_environment();
    let (file, params, verb) = (HSTRING::from(file), params.map(HSTRING::from), verb.map(HSTRING::from));
    let ok = on_sta(move || unsafe {
        // Lets an already running single-instance app (which only gets a message) take the foreground.
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let text = |s: &Option<HSTRING>| s.as_ref().map_or(PCWSTR::null(), |s| PCWSTR(s.as_ptr()));
        let ok = match monitor {
            None => ShellExecuteW(None, text(&verb), &file, text(&params), PCWSTR::null(), SW_SHOWNORMAL).0 as isize > 32,
            Some(monitor) => {
                let mut info = SHELLEXECUTEINFOW {
                    cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                    // NOASYNC: this thread ends right after, so the launch finishes before the call returns.
                    fMask: SEE_MASK_NOASYNC | SEE_MASK_HMONITOR,
                    lpVerb: text(&verb),
                    lpFile: PCWSTR(file.as_ptr()),
                    lpParameters: text(&params),
                    nShow: SW_SHOWNORMAL.0,
                    Anonymous: SHELLEXECUTEINFOW_0 { hMonitor: HANDLE(monitor as _) },
                    ..Default::default()
                };
                ShellExecuteExW(&mut info).is_ok()
            }
        };
        // Read at once, before another call can set it again.
        ok.then_some(()).ok_or_else(|| GetLastError() == ERROR_CANCELLED)
    })
    .unwrap_or(Err(false));
    ok.map_err(|cancelled| if cancelled { "cancelled" } else { "failed" }.into())
}

/// Registers Alt+1.. for these ids (slot = index, at most six) through the shell's shortcut registry,
/// which frees the keys held before. Returns per slot whether Windows gave the key (false = another app holds it).
/// Not async: it runs on the main thread, where the plugin's hotkey window lives.
#[tauri::command]
pub fn launcher_shortcuts(ids: Vec<String>, app: AppHandle) -> Vec<bool> {
    crate::shell::bind_launch(&app, ids.into_iter().zip(DIGITS).map(|(id, code)| (Shortcut::new(Some(Modifiers::ALT), code), id)).collect())
}

/// An Alt+N key was pressed (dispatched by `shell::on_shortcut`).
pub fn launch_from_key(app: &AppHandle, id: String) {
    let app = app.clone();
    // Off the main thread: the first launch may have to read the app list.
    std::thread::spawn(move || {
        if let Err(code) = open(&app.state::<LauncherState>(), id.clone(), false, true, None) {
            // The frontend names the app; open the notch so the message is seen.
            let _ = app.emit("launcher://missing", serde_json::json!({ "id": id, "code": code }));
            crate::shell::open(&app, Some("launcher"));
        }
    });
}

/// Whether the Start menu's app list (`shell:AppsFolder`) has this AppUserModelID. Needs COM: run it through `on_sta`.
pub(crate) fn in_apps_folder(app_id: &str) -> bool {
    let item: windows::core::Result<IShellItem> = unsafe { SHCreateItemFromParsingName(&HSTRING::from(format!("{APPS_PREFIX}{app_id}")), None) };
    item.is_ok()
}

/// The entry's icon as a PNG data URL (works for `shell:AppsFolder\…` ids and exe paths).
pub(crate) fn icon_png(id: &str) -> Option<String> {
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(&HSTRING::from(id), None) }.ok()?;
    item_png(&item)
}

/// A shell item's icon as a PNG data URL.
pub(crate) fn item_png(item: &IShellItem) -> Option<String> {
    unsafe {
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let bitmap = factory.GetImage(SIZE { cx: ICON_PX, cy: ICON_PX }, SIIGBF_ICONONLY).ok()?;
        let png = bitmap_to_png(bitmap);
        let _ = DeleteObject(bitmap.into());
        Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png?)))
    }
}

/// 32-bit bitmap with premultiplied alpha (what the shell hands out) to a straight-alpha PNG.
pub(crate) unsafe fn bitmap_to_png(bitmap: HBITMAP) -> Option<Vec<u8>> {
    let mut bm = BITMAP::default();
    if GetObjectW(bitmap.into(), std::mem::size_of::<BITMAP>() as i32, Some((&mut bm as *mut BITMAP).cast())) == 0 {
        return None;
    }
    let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: w,
        biHeight: -h, // top-down
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };
    let mut px = vec![0u8; (w * h * 4) as usize];
    let dc = CreateCompatibleDC(None);
    let lines = GetDIBits(dc, bitmap, 0, h as u32, Some(px.as_mut_ptr().cast()), &mut bmi, DIB_RGB_COLORS);
    let _ = DeleteDC(dc);
    if lines == 0 {
        return None;
    }
    let no_alpha = px.chunks(4).all(|p| p[3] == 0);
    for p in px.chunks_mut(4) {
        p.swap(0, 2); // BGRA → RGBA
        if no_alpha {
            p[3] = 255;
        } else if p[3] > 0 && p[3] < 255 {
            let a = p[3] as u32;
            for c in &mut p[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    let img = image::RgbaImage::from_raw(w as u32, h as u32, px)?;
    let mut png = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
    Some(png)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apps_folder_has_listed_ids_not_made_up_ones() {
        // A machine whose Start list cannot be read (a service account) has nothing to check.
        let Some(Ok(listed)) = on_sta(start_apps) else { return };
        let ids: Vec<String> = listed.iter().take(10).filter_map(|a| a.id.strip_prefix(APPS_PREFIX).map(str::to_string)).collect();
        if !ids.is_empty() {
            assert_eq!(on_sta(move || ids.iter().any(|id| in_apps_folder(id))), Some(true));
        }
        // Explorer opens Documents for an id like this one (issue #50), so notices must not hand it over.
        assert_eq!(on_sta(|| in_apps_folder("Crest.Test.NotAnApp")), Some(false));
    }

    #[test]
    fn a_shortcut_matches_by_exe_only_without_arguments() {
        assert_eq!(plain_exe(Some(r"C:\Users\u\Code.exe"), None), Some(r"C:\Users\u\Code.exe".into()));
        assert_eq!(plain_exe(Some(r"C:\Windows\System32\cmd.exe"), Some("/k VsDevCmd.bat")), None);
        assert_eq!(plain_exe(Some("::{52205FD8-5DFB-447D-801A-D0B52F2E83E1}"), None), None);
        assert_eq!(plain_exe(Some(r"C:\Windows\System32\compmgmt.msc"), Some(" ")), None);
    }

    #[test]
    fn open_apps_find_their_start_entries() {
        let app = |id: &str, source: &'static str, exe: Option<&str>| App { id: id.into(), name: id.into(), source, exe: exe.map(Into::into) };
        let apps = [
            app("shell:AppsFolder\\Chrome", "start", None), // its shortcut has arguments
            app("shell:AppsFolder\\VSCode", "start", Some(r"C:\Users\u\Code.exe")),
            app("shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", "start", None),
            app(r"C:\Users\u\Code.exe", "apppaths", Some(r"C:\Users\u\Code.exe")),
        ];
        let ids = |v: Vec<App>| v.into_iter().map(|a| a.id).collect::<Vec<_>>();
        assert_eq!(ids(entries_for(&apps, Some("chrome"), "")), ["shell:AppsFolder\\Chrome"]);
        assert!(entries_for(&apps, Some("Chrome._crx_x"), r"C:\Program Files\Google\Chrome\chrome.exe").is_empty()); // a PWA never lights up its browser
        assert_eq!(ids(entries_for(&apps, None, r"c:\users\u\code.exe")), ["shell:AppsFolder\\VSCode", r"C:\Users\u\Code.exe"]);
        assert_eq!(ids(entries_for(&apps, Some("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"), "")), ["shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"]);
        assert!(entries_for(&apps, None, r"C:\tools\portable.exe").is_empty());
    }

    #[test]
    fn only_listed_ids_and_own_pins_launch() {
        let state = LauncherState::default();
        let here = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        let gone = r"C:\Crest\Test\gone.exe";
        let pin = |path: &str| serde_json::json!({ "id": path, "name": "Pin", "kind": "exe", "path": path });
        crate::taskbar::ownpins::with_saved(&serde_json::json!([pin(&here), pin(gone)]).to_string(), || {
            assert!(is_known(&state, &here) && is_known(&state, gone));
            assert_eq!(crate::taskbar::ownpins::launch_spec(&here), Some((here.clone(), None)));
            // A pin whose exe is gone falls through to the Start list, which does not have it.
            assert_eq!(crate::taskbar::ownpins::launch_spec(gone), None);
            assert!(open(&state, gone.into(), false, false, None).is_err());
            // No window answers to it either, so asking to reuse one changes nothing.
            assert!(open(&state, gone.into(), false, true, None).is_err());
            // Neither list knows it.
            assert!(!is_known(&state, r"C:\Crest\Test\other.exe"));
            assert!(open(&state, r"C:\Crest\Test\other.exe".into(), false, false, None).is_err());
        });
    }

    #[test]
    fn callers_during_a_read_share_it() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (reads, others) = (AtomicUsize::new(0), AtomicUsize::new(0));
        // A read that goes on until the two other callers have come, however late their threads start, and a moment longer.
        let read = |ok: bool| {
            let (reads, others) = (&reads, &others);
            move || {
                reads.fetch_add(1, Ordering::SeqCst);
                while others.load(Ordering::SeqCst) < 2 {
                    std::thread::sleep(Duration::from_millis(1));
                }
                std::thread::sleep(Duration::from_millis(100));
                if ok { Ok(vec![fixture(r"shell:AppsFolder\A", None)]) } else { Err("empty".to_string()) }
            }
        };
        // Runs `first`, then `other` twice once its read is under way: how many reads they took.
        let during = |first: &(dyn Fn() + Sync), other: &(dyn Fn() + Sync)| {
            reads.store(0, Ordering::SeqCst);
            others.store(0, Ordering::SeqCst);
            std::thread::scope(|s| {
                s.spawn(first);
                while reads.load(Ordering::SeqCst) == 0 {
                    std::thread::sleep(Duration::from_millis(1));
                }
                for _ in 0..2 {
                    s.spawn(|| {
                        others.fetch_add(1, Ordering::SeqCst);
                        other();
                    });
                }
            });
            reads.load(Ordering::SeqCst)
        };
        let state = LauncherState::default();
        // A bar's start: one read for all.
        let ask = || assert_eq!(read_apps(&state, false, read(true)).unwrap().len(), 1);
        assert_eq!(during(&ask, &ask), 1);
        // A fresh list is read even with one cached; two callers that ask for one during a read that began before share the next.
        let fresh = || assert!(read_apps(&state, true, read(true)).is_ok());
        assert_eq!(during(&fresh, &fresh), 2);
        // The cached list stays when a fresh read fails, and is what the others get.
        let failing = || assert!(read_apps(&state, true, read(false)).is_err());
        assert_eq!(during(&failing, &ask), 1);
        // A failed read answers those that waited for it, is not cached, and the next caller reads again.
        let state = LauncherState::default();
        let failing = || assert!(read_apps(&state, false, read(false)).is_err());
        assert_eq!(during(&failing, &failing), 1);
        assert!(read_lately(&state) && read_apps(&state, false, read(true)).is_ok());
    }

    #[test]
    fn four_calls_at_most_draw_at_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (now, most, four) = (AtomicUsize::new(0), AtomicUsize::new(0), std::sync::Barrier::new(DRAWING));
        std::thread::scope(|s| {
            for _ in 0..3 * DRAWING {
                s.spawn(|| {
                    in_turn(|| {
                        most.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                        // None goes on before four are in.
                        four.wait();
                        std::thread::sleep(Duration::from_millis(30));
                        now.fetch_sub(1, Ordering::SeqCst);
                    })
                });
            }
        });
        assert_eq!(most.load(Ordering::SeqCst), DRAWING);
    }

    #[test]
    fn kept_icons_come_before_the_list_is_read() {
        let id = |name: &str| format!("{APPS_PREFIX}{name}");
        let ids = |names: &[&str]| names.iter().map(|n| id(n)).collect::<Vec<_>>();
        let state = LauncherState::default();
        let kept = |id: &str, source: &str| {
            assert_eq!(id, source);
            (!id.ends_with("New")).then(|| format!("png of {id}"))
        };
        let (icons, taken, missing) = icons_at_hand(&state, ids(&["A", "New"]), kept);
        assert_eq!(icons, HashMap::from([(id("A"), Some(format!("png of {}", id("A"))))]));
        assert_eq!((taken, missing), (ids(&["A"]), ids(&["New"])));
        // Asked again it is in memory, and not taken from the file a second time.
        let (icons, taken, _) = icons_at_hand(&state, ids(&["A"]), |_, _| None);
        assert!(icons.contains_key(&id("A")) && taken.is_empty());
        // Once the list is read, an app it lacks (uninstalled) has no icon, neither a kept one nor the one in memory (A).
        read_apps(&state, false, || Ok(vec![fixture(&id("Here"), None)])).unwrap();
        let (icons, taken, missing) = icons_at_hand(&state, ids(&["Here", "Gone", "A"]), kept);
        assert_eq!((icons.len(), taken, missing), (1, ids(&["Here"]), ids(&["Gone", "A"])));
    }

    #[test]
    fn an_icon_drawn_by_another_bar_meanwhile_is_not_drawn_again() {
        let id = |name: &str| format!("{APPS_PREFIX}{name}");
        let some = |png: &str| Some(png.to_string());
        let state = LauncherState::default();
        read_apps(&state, false, || Ok(["A", "B", "C"].map(|n| fixture(&id(n), None)).into())).unwrap();
        // This call found all three missing; while it waited for its turn A came, and C did not draw.
        state.icons.lock().unwrap().extend([(id("A"), some("a")), (id("C"), None)]);
        let icons = draw_missing(&state, ["A", "B", "C", "Gone"].map(id).into(), |sources| {
            assert_eq!(sources, ["B", "C"].map(|n| (Some(id(n)), id(n))));
            sources.into_iter().map(|(_, id)| (id, some("drawn"))).collect()
        });
        assert_eq!(icons, HashMap::from([(id("A"), some("a")), (id("B"), some("drawn")), (id("C"), some("drawn"))]));
        // The next call finds them all.
        assert_eq!(draw_missing(&state, ["A", "B", "C"].map(id).into(), |sources| sources.into_iter().map(|(_, id)| (id, None)).collect()), icons);
    }

    #[test]
    fn kept_icons_drawn_again_tell_only_what_changed() {
        let id = |name: &str| format!("{APPS_PREFIX}{name}");
        let state = LauncherState::default();
        read_apps(&state, false, || Ok(["Same", "New", "Busy"].map(|n| fixture(&id(n), None)).into())).unwrap();
        let shown = ["Same", "New", "Busy", "Gone"].map(id);
        state.icons.lock().unwrap().extend(shown.iter().map(|id| (id.clone(), Some("old".to_string()))));
        let changed = redrawn(&state, shown.into(), |sources| {
            // An app gone is not drawn, the others from their id.
            let drawn: Vec<_> = sources.into_iter().map(|(source, id)| (source.unwrap(), id)).collect();
            assert_eq!(drawn, ["Same", "New", "Busy"].map(|n| (id(n), id(n))));
            vec![(id("Same"), Some("old".into())), (id("New"), Some("new".into())), (id("Busy"), None)]
        });
        assert_eq!(changed, HashMap::from([(id("New"), Some("new".to_string())), (id("Gone"), None)]));
        let icons = state.icons.lock().unwrap();
        assert_eq!(icons.get(&id("Busy")), Some(&Some("old".to_string())));
        assert_eq!(icons.get(&id("New")), Some(&Some("new".to_string())));
        assert!(!icons.contains_key(&id("Gone")));
    }

    #[test]
    fn a_kept_icon_follows_its_file() {
        let dir = std::env::temp_dir().join(format!("crest-icon-key-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("app.exe");
        std::fs::write(&exe, b"one").unwrap();
        let exe = exe.to_string_lossy().into_owned();
        let before = source_key(&exe).unwrap();
        assert_eq!(source_key(&exe), Some(before.clone()));
        // An update changes its size or time.
        std::fs::write(&exe, b"two, longer").unwrap();
        assert_ne!(source_key(&exe), Some(before));
        // A Start entry is its id; a file gone has none.
        let entry = r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
        assert_eq!(source_key(entry).as_deref(), Some(entry));
        assert_eq!(source_key(&dir.join("gone.exe").to_string_lossy()), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_icon_file_reads_back_and_a_bad_one_is_empty() {
        let dir = std::env::temp_dir().join(format!("crest-icon-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(ICON_FILE);
        let kept = Kept { key: "k".into(), png: "data:image/png;base64,AA==".into(), used: 5 };
        let mut file = IconFile { version: 0, entries: HashMap::from([("a".to_string(), kept.clone())]) };
        write_icon_file(&path, &icon_file_json(&mut file).unwrap()).unwrap();
        assert_eq!(read_icon_file(&path).entries, HashMap::from([("a".to_string(), kept)]));
        // Packed: an antivirus finds no picture in it to look into.
        let whole = std::fs::read(&path).unwrap();
        assert!(!whole.windows(5).any(|bytes| bytes == b"data:"));
        // Missing, cut short, not packed, of another shape or version: no icons, and nothing fails.
        assert!(read_icon_file(&dir.join("none.bin")).entries.is_empty());
        for bad in [&whole[..whole.len() / 2], b"{\"version\":1,\"entries\":{}}"] {
            std::fs::write(&path, bad).unwrap();
            assert!(read_icon_file(&path).entries.is_empty(), "{bad:?}");
        }
        for bad in ["{\"version\":1,\"entries\":{\"a\":", "[]", "{\"version\":2,\"entries\":{\"a\":{\"key\":\"k\",\"png\":\"p\",\"used\":1}}}"] {
            write_icon_file(&path, bad.as_bytes()).unwrap();
            assert!(read_icon_file(&path).entries.is_empty(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_icon_file_keeps_the_icons_needed_last() {
        let kept = |used: usize| (format!("id{used}"), Kept { key: String::new(), png: String::new(), used: used as u64 });
        let mut file = IconFile { version: 0, entries: (0..ICONS_KEPT).map(kept).collect() };
        icon_file_json(&mut file).unwrap();
        assert_eq!(file.entries.len(), ICONS_KEPT);
        file.entries.extend((ICONS_KEPT..ICONS_KEPT + 5).map(kept));
        icon_file_json(&mut file).unwrap();
        assert_eq!(file.entries.len(), ICONS_KEPT);
        assert!((0..5).all(|i| !file.entries.contains_key(&format!("id{i}"))) && file.entries.contains_key("id5"));
    }

    #[test]
    fn only_a_bar_launches_on_its_own_monitor() {
        assert!(on_its_monitor("taskbar") && on_its_monitor("taskbar-2"));
        assert!(!on_its_monitor("notch") && !on_its_monitor("settings") && !on_its_monitor("taskbarx"));
    }
}
