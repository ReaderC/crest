//! More monitors (Settings, Display, Monitor): "Follow the cursor" and "All monitors".
//!
//! There is still one notch window with the whole app. A thread here reads which monitor the pointer is on, ten times a
//! second while either mode is on, and tells the frontend (`notch://cursor-monitor`):
//! - follow: the monitor the pointer has stayed on for `DWELL`, so crossing a screen edge does not move the notch;
//! - all: the monitor whose mirror the pointer is over, None elsewhere.
//!
//! The frontend moves the notch there while it is closed and nothing holds it (src/notch/monitor.ts) by sending that
//! monitor to `display_apply`, so the placement keeps one source.
//!
//! With "all", every other monitor gets a mirror: a click-through window (`mirror-<n>`, page mirror.html) that draws a
//! copy of the closed notch. The notch window sends that copy (`mirror_picture_set`, src/notch/mirror.ts) while it is
//! closed; it is kept here for mirrors that start later and passed on as `mirror://picture`. Hovering a mirror moves the
//! notch onto it, where it opens as usual, and the mirror moves to the monitor the notch left. The mirrors hide with the
//! hide hotkey, each one on its own where a window on its monitor calls for a hiding or line rule, and (when "Same"
//! behaviour is chosen) also whenever the notch's own monitor does.
//!
//! The thread also notices monitors being added, removed, rescaled or getting another taskbar (once a second): it places
//! the notch and Crest's bars again, emits `notch://monitors`, which makes the frontend read them again, then gives every
//! monitor its bar (taskbar/screens.rs). Once such changes have been quiet for `SCREENS_SETTLE` it compares the monitors with
//! the ones before and tells each that came or went (`status://display`, the status alert).

use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Devices::Display::{
    DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, DISPLAYCONFIG_MODE_INFO,
    DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_TARGET_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
};
use windows::Win32::Foundation::{ERROR_SUCCESS, HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow, GetWindowRect};

use crate::display::{self, DisplayState, Spot};
use crate::hit_test::HitRect;

/// How long the pointer stays on another monitor before the notch follows it.
const DWELL: Duration = Duration::from_millis(350);
/// The pointer is read this often while a mode is on; otherwise only the monitors are checked, once a second.
const TICK: Duration = Duration::from_millis(100);
const IDLE: Duration = Duration::from_secs(1);
/// A dock or a cable changes the monitors in a burst: they are compared once nothing has changed for this long.
const SCREENS_SETTLE: Duration = Duration::from_secs(2);
/// Template of the mirror windows in tauri.conf.json (never created itself; each mirror is `mirror-<n>`).
const TEMPLATE: &str = "mirror";

/// The closed notch as the notch window draws it: its markup, the page's theme variables and the images it shows.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    html: String,
    root: String,
    theme: String,
    /// The page's style, `crest` or `material` (its `data-design`); a notch from before the Style setting sends none.
    #[serde(default)]
    design: String,
    /// The page's `lang` and `dir`, which pick the CJK glyphs and the direction of what is drawn.
    lang: String,
    dir: String,
    /// The pictures' `data:` sources by index; None = as last sent.
    images: Option<Vec<String>>,
}

#[derive(Default)]
pub struct MirrorState {
    picture: Mutex<Picture>,
    /// The closed notch's hit zone in the window, CSS px: over this spot on a mirror, the notch moves there.
    rect: Mutex<HitRect>,
    /// What the frontend was last told, for its start.
    cursor: Mutex<Option<String>>,
    wake: Mutex<Option<Sender<()>>>,
    /// The mirror windows' handles in their order, for `monitors`.
    hwnds: Mutex<Vec<isize>>,
}

#[tauri::command]
pub fn mirror_picture_set(picture: Picture, rect: HitRect, app: AppHandle, state: State<'_, MirrorState>) {
    *state.rect.lock().unwrap() = rect;
    {
        let mut kept = state.picture.lock().unwrap();
        let images = picture.images.clone().or_else(|| kept.images.take());
        *kept = Picture { images, ..picture.clone() };
    }
    // Only the mirror pages listen for it.
    let _ = app.emit("mirror://picture", picture);
}

/// The latest picture with its images, for a mirror page that has just loaded.
#[tauri::command]
pub fn mirror_picture(state: State<'_, MirrorState>) -> Picture {
    state.picture.lock().unwrap().clone()
}

#[tauri::command]
pub fn display_cursor_monitor(state: State<'_, MirrorState>) -> Option<String> {
    state.cursor.lock().unwrap().clone()
}

/// Something the mirrors depend on changed (display_apply, the hotkey, a rule): sync them now instead of on the next tick.
pub fn wake(app: &AppHandle) {
    if let Some(tx) = app.state::<MirrorState>().wake.lock().unwrap().as_ref() {
        let _ = tx.send(());
    }
}

/// The monitor (HMONITOR) of every mirror window, shown or not. The display poll asks on every pass: from the kept handles, as
/// Tauri's `hwnd()` would wait for the main thread each time.
pub fn monitors(app: &AppHandle) -> Vec<isize> {
    let state = app.state::<MirrorState>();
    let hwnds = state.hwnds.lock().unwrap();
    hwnds.iter().map(|&h| unsafe { MonitorFromWindow(HWND(h as _), MONITOR_DEFAULTTONEAREST) }.0 as isize).collect()
}

/// "Raise now" and a change of Behind: the shown mirrors go back on top of the topmost windows, or under every window (display.rs `stack`).
pub fn restack(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with("mirror-") && window.is_visible().unwrap_or(false) {
            display::stack(&window);
        }
    }
}

pub fn spawn(app: AppHandle) {
    let (tx, rx) = channel();
    *app.state::<MirrorState>().wake.lock().unwrap() = Some(tx);
    thread::spawn(move || run(app, rx));
}

/// A mirror window and what was last done to it.
struct Mirror {
    window: WebviewWindow,
    /// Taken as the window is made: the ticks never ask the main thread for it (`over_spot`).
    hwnd: isize,
    monitor: String,
    shown: bool,
    zoom: f64,
}

fn run(app: AppHandle, rx: Receiver<()>) {
    let mut mirrors: Vec<Mirror> = Vec::new();
    let mut dwell = Dwell::default();
    let mut over: Option<String> = None;
    let mut screens = Vec::new();
    let mut checked = Instant::now();
    let mut foreground = 0isize;
    let mut dirty = false;
    // The monitors the status alert compares with, and since when the last change waits to settle.
    let mut known = screens_now();
    let mut settle: Option<Instant> = None;
    loop {
        let mode = app.state::<DisplayState>().config.lock().unwrap().mode.clone();
        let active = mode == "follow" || mode == "all";
        match rx.recv_timeout(if active { TICK } else { IDLE }) {
            Ok(()) => dirty = true,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        while rx.try_recv().is_ok() {}
        // Screen off or suspending (standby.rs): no monitor, window or pointer reads until it is back; a change that came meanwhile waits.
        if crate::standby::asleep() {
            continue;
        }

        if checked.elapsed() >= IDLE || screens.is_empty() {
            checked = Instant::now();
            // Read on this thread, once a second for the whole session: Tauri's list would wait for the main thread each time.
            let now = crate::notch_strip::monitors();
            // No monitor at all is Windows not answering, not every monitor gone: it changes nothing, and the next reading is
            // compared with the last good one.
            if !screens.is_empty() && !now.is_empty() && now != screens {
                if let Some(window) = app.get_webview_window("notch") {
                    let _ = display::place(&window, &app.state::<DisplayState>());
                }
                crate::taskbar::bar::place(&app);
                let _ = app.emit("notch://monitors", ());
                // After the emit: building a bar, or waiting while an Off holds SYNC, can take seconds the notch need not wait.
                crate::taskbar::screens::sync(&app);
                dirty = true;
                settle = Some(Instant::now());
            }
            if !now.is_empty() {
                screens = now;
            }
        }
        if settle.is_some_and(|t| t.elapsed() >= SCREENS_SETTLE) {
            settle = None;
            // No monitor at all is Windows not answering, not every monitor gone.
            if let Some(now) = screens_now().filter(|s| !s.is_empty()) {
                for change in known.as_deref().map(|before| screen_changes(before, &now)).unwrap_or_default() {
                    let _ = app.emit("status://display", change);
                }
                known = Some(now);
            }
        }
        // Another app came to the front: the mirrors go back on top, like the notch (display.rs), or stay under with Behind on.
        let front = unsafe { GetForegroundWindow() }.0 as isize;
        if front != foreground {
            foreground = front;
            for m in mirrors.iter().filter(|m| m.shown) {
                display::stack(&m.window);
            }
        }
        if std::mem::take(&mut dirty) {
            sync(&app, &mut mirrors);
        }

        let told = match mode.as_str() {
            "follow" => cursor().and_then(|(name, _)| dwell.step(Some(name), Instant::now())).map(Some),
            "all" => {
                let rect = *app.state::<MirrorState>().rect.lock().unwrap();
                let zoom = app.state::<DisplayState>().config.lock().unwrap().zoom;
                let now = cursor().and_then(|(_, at)| mirrors.iter().find(|m| m.shown && over_spot(m.hwnd, at, &rect, zoom)).map(|m| m.monitor.clone()));
                (now != over).then(|| {
                    over = now.clone();
                    now
                })
            }
            _ => None,
        };
        if mode != "follow" {
            dwell = Dwell::default();
        }
        if mode != "all" {
            over = None;
        }
        if let Some(name) = told {
            *app.state::<MirrorState>().cursor.lock().unwrap() = name.clone();
            let _ = app.emit("notch://cursor-monitor", name);
        }
    }
}

/// Makes the mirror windows match the settings: one on every monitor but the notch's, placed, scaled and shown or hidden.
fn sync(app: &AppHandle, mirrors: &mut Vec<Mirror>) {
    let display = app.state::<DisplayState>();
    let config = display.config();
    let available = app.available_monitors().unwrap_or_default();
    let present: Vec<String> = available.iter().filter_map(|m| m.name().cloned()).collect();
    let primary = app.primary_monitor().ok().flatten().and_then(|m| m.name().cloned());
    let spots: Vec<Spot> = if config.mode == "all" { mirrored(&config.spots, config.monitor.as_deref(), primary.as_deref(), &present) } else { Vec::new() };
    while mirrors.len() > spots.len() {
        if let Some(m) = mirrors.pop() {
            app.state::<MirrorState>().hwnds.lock().unwrap().pop();
            let _ = m.window.destroy();
        }
    }
    let hidden = display::user_hidden(app);
    let blocked = display.mirror_block.lock().unwrap().clone();
    for (i, spot) in spots.iter().enumerate() {
        if i == mirrors.len() {
            match create(app, &format!("{TEMPLATE}-{i}")) {
                Ok(window) => {
                    let hwnd = window.hwnd().map_or(0, |h| h.0 as isize);
                    app.state::<MirrorState>().hwnds.lock().unwrap().push(hwnd);
                    mirrors.push(Mirror { window, hwnd, monitor: String::new(), shown: false, zoom: 1.0 });
                }
                Err(e) => {
                    eprintln!("mirror window: {e}");
                    return;
                }
            }
        }
        let m = &mut mirrors[i];
        if m.zoom != config.zoom {
            let _ = m.window.set_zoom(config.zoom);
            m.zoom = config.zoom;
        }
        m.monitor = spot.monitor.clone();
        let _ = display::put(&m.window, Some(&spot.monitor), &config, spot.line, spot.y);
        // Not the kept handle: `hwnd()` waits for the main thread, and so for the move `put` has just asked it for.
        let on = m.window.hwnd().map(|h| unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) }.0 as isize).unwrap_or(0);
        let show = !hidden && !blocked.contains(&on);
        if show != m.shown {
            m.shown = show;
            if show {
                display::show_unfocused(&m.window);
                display::stack(&m.window);
                // Only after show(): it fails on a window that was never shown. Clicks always go through; hover is read here.
                let _ = m.window.set_ignore_cursor_events(true);
            } else {
                let _ = m.window.hide();
            }
        }
    }
}

fn create(app: &AppHandle, label: &str) -> tauri::Result<WebviewWindow> {
    let mut config = app.config().app.windows.iter().find(|w| w.label == TEMPLATE).cloned().ok_or(tauri::Error::WindowNotFound)?;
    config.label = label.to_string();
    // The same WebView2 folder and arguments as the notch, so the mirror joins its browser process (portable.rs).
    let mut builder = WebviewWindowBuilder::from_config(app, &config)?.on_navigation(crate::own_page);
    if let Some(dir) = crate::portable::data_dir() {
        builder = builder.data_directory(dir);
    }
    let window = builder.build()?;
    crate::capture::exclude_if_capturing(app);
    // Queued ahead of sync's show(), which comes from this same mirror thread.
    crate::display::keep_out_of_alt_tab(&window);
    Ok(window)
}

/// The monitors that get a mirror, in order: every present one with a spot, except the notch's (`placed`, else the primary).
fn mirrored(spots: &[Spot], placed: Option<&str>, primary: Option<&str>, present: &[String]) -> Vec<Spot> {
    let placed = placed.filter(|p| present.iter().any(|n| n == p)).or(primary);
    spots.iter().filter(|s| Some(s.monitor.as_str()) != placed && present.contains(&s.monitor)).cloned().collect()
}

/// Is the pointer (physical px) over the closed notch's hit zone on this mirror? The window is read as the hit test reads its own
/// (hit_test.rs `geometry`), never through the main thread.
fn over_spot(hwnd: isize, at: (i32, i32), rect: &HitRect, zoom: f64) -> bool {
    let hwnd = HWND(hwnd as _);
    let mut window = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut window) }.is_err() {
        return false;
    }
    let scale = unsafe { GetDpiForWindow(hwnd) } as f64 / 96.0;
    in_rect(at, (window.left, window.top), scale * zoom * crate::text_scale::get(), rect)
}

fn in_rect((x, y): (i32, i32), (ox, oy): (i32, i32), scale: f64, rect: &HitRect) -> bool {
    rect.contains((x - ox) as f64 / scale, (y - oy) as f64 / scale)
}

/// The monitor under the pointer ("\\.\DISPLAY2", as Tauri names it) and the pointer in physical px.
fn cursor() -> Option<(String, (i32, i32))> {
    let mut p = POINT::default();
    unsafe { GetCursorPos(&mut p) }.ok()?;
    let monitor = unsafe { MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFOEXW { monitorInfo: MONITORINFO { cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32, ..Default::default() }, ..Default::default() };
    if !unsafe { GetMonitorInfoW(monitor, &mut info.monitorInfo) }.as_bool() {
        return None;
    }
    let len = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
    Some((String::from_utf16_lossy(&info.szDevice[..len]), (p.x, p.y)))
}

/// A monitor for the status alert: its device path (the same monitor on the same port), the name it gives itself, its refresh rate,
/// and whether it is the laptop's own screen.
#[derive(Clone, PartialEq, Debug)]
struct Screen {
    id: String,
    name: String,
    hz: Option<u32>,
    builtin: bool,
}

/// One monitor that came, went or changed its refresh rate, for the page (status.ts displayAlert).
#[derive(Serialize, Clone, PartialEq, Debug)]
struct ScreenChange {
    name: String,
    hz: Option<u32>,
    connected: bool,
    builtin: bool,
}

/// The monitors on now; None when Windows could not tell.
fn screens_now() -> Option<Vec<Screen>> {
    let wide = |w: &[u16]| String::from_utf16_lossy(&w[..w.iter().position(|&c| c == 0).unwrap_or(w.len())]).trim().to_string();
    unsafe {
        let (mut path_count, mut mode_count) = (0u32, 0u32);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count) != ERROR_SUCCESS {
            return None;
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut path_count, paths.as_mut_ptr(), &mut mode_count, modes.as_mut_ptr(), None) != ERROR_SUCCESS {
            return None;
        }
        let mut screens: Vec<Screen> = Vec::new();
        for path in &paths[..path_count as usize] {
            let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            target.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
            target.header.size = std::mem::size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
            target.header.adapterId = path.targetInfo.adapterId;
            target.header.id = path.targetInfo.id;
            if DisplayConfigGetDeviceInfo(&mut target.header) != 0 {
                continue;
            }
            // A monitor duplicated onto two outputs is one monitor.
            let id = wide(&target.monitorDevicePath);
            if id.is_empty() || screens.iter().any(|s| s.id == id) {
                continue;
            }
            let rate = path.targetInfo.refreshRate;
            let hz = (rate.Denominator != 0).then(|| (f64::from(rate.Numerator) / f64::from(rate.Denominator)).round() as u32).filter(|&hz| hz > 0);
            screens.push(Screen { id, name: wide(&target.monitorFriendlyDeviceName), hz, builtin: crate::brightness::embedded(target.outputTechnology) });
        }
        Some(screens)
    }
}

/// What changed between two readings: the monitors that came (with their refresh rate), the ones that went, and the ones that stayed
/// at another refresh rate.
fn screen_changes(before: &[Screen], now: &[Screen]) -> Vec<ScreenChange> {
    let came = now.iter().filter(|s| before.iter().all(|b| b.id != s.id || (b.hz != s.hz && s.hz.is_some())));
    let went = before.iter().filter(|b| now.iter().all(|s| s.id != b.id));
    came.map(|s| ScreenChange { name: s.name.clone(), hz: s.hz, connected: true, builtin: s.builtin })
        .chain(went.map(|b| ScreenChange { name: b.name.clone(), hz: None, connected: false, builtin: b.builtin }))
        .collect()
}

/// The monitor the pointer has stayed on for `DWELL`, told once each time it changes.
#[derive(Default)]
struct Dwell {
    seen: Option<String>,
    since: Option<Instant>,
    told: Option<String>,
}

impl Dwell {
    fn step(&mut self, seen: Option<String>, now: Instant) -> Option<String> {
        if seen != self.seen || self.since.is_none() {
            self.seen = seen;
            self.since = Some(now);
        }
        let stayed = self.since.is_some_and(|t| now.duration_since(t) >= DWELL);
        if stayed && self.seen.is_some() && self.seen != self.told {
            self.told = self.seen.clone();
            return self.told.clone();
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(id: &str, hz: Option<u32>) -> Screen {
        Screen { id: id.into(), name: id.to_uppercase(), hz, builtin: id == "panel" }
    }

    #[test]
    fn screens_that_came_went_or_changed_their_rate() {
        let before = [screen("panel", Some(120)), screen("dell", Some(60))];
        assert!(screen_changes(&before, &before).is_empty());
        let docked = [screen("panel", Some(120)), screen("dell", Some(60)), screen("lg", Some(144))];
        assert_eq!(screen_changes(&before, &docked), vec![ScreenChange { name: "LG".into(), hz: Some(144), connected: true, builtin: false }]);
        let lid_closed = [screen("dell", Some(60))];
        assert_eq!(screen_changes(&before, &lid_closed), vec![ScreenChange { name: "PANEL".into(), hz: None, connected: false, builtin: true }]);
        // Another refresh rate on the same monitor is told; one Windows cannot read is not.
        assert_eq!(screen_changes(&before, &[screen("panel", Some(120)), screen("dell", Some(30))])[0].hz, Some(30));
        assert!(screen_changes(&before, &[screen("panel", Some(120)), screen("dell", None)]).is_empty());
    }

    fn spot(name: &str) -> Spot {
        Spot { monitor: name.into(), line: 0.0, y: 0.0 }
    }

    #[test]
    fn the_notch_follows_only_once_the_pointer_has_stayed() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut d = Dwell::default();
        assert_eq!(d.step(Some("A".into()), at(0)), None);
        assert_eq!(d.step(Some("A".into()), at(350)), Some("A".into()));
        // Told once.
        assert_eq!(d.step(Some("A".into()), at(500)), None);
        // Crossing B on the way back to A moves nothing.
        assert_eq!(d.step(Some("B".into()), at(600)), None);
        assert_eq!(d.step(Some("B".into()), at(900)), None);
        assert_eq!(d.step(Some("A".into()), at(1000)), None);
        assert_eq!(d.step(Some("A".into()), at(1400)), None);
        // Staying on B does.
        assert_eq!(d.step(Some("B".into()), at(1500)), None);
        assert_eq!(d.step(Some("B".into()), at(1849)), None);
        assert_eq!(d.step(Some("B".into()), at(1850)), Some("B".into()));
        // No monitor read: nothing to tell.
        assert_eq!(d.step(None, at(3000)), None);
        assert_eq!(d.step(None, at(4000)), None);
    }

    #[test]
    fn every_present_monitor_but_the_notchs_gets_a_mirror() {
        let spots = [spot("A"), spot("B"), spot("C")];
        let present: Vec<String> = ["A", "B", "C"].map(String::from).to_vec();
        let names = |v: Vec<Spot>| v.into_iter().map(|s| s.monitor).collect::<Vec<_>>();
        assert_eq!(names(mirrored(&spots, Some("B"), Some("A"), &present)), ["A", "C"]);
        // None = the primary.
        assert_eq!(names(mirrored(&spots, None, Some("A"), &present)), ["B", "C"]);
        // C unplugged: no mirror there; the notch's monitor unplugged: the notch is on the primary, which gets none.
        let two: Vec<String> = ["A", "B"].map(String::from).to_vec();
        assert_eq!(names(mirrored(&spots, Some("C"), Some("A"), &two)), ["B"]);
        // A new monitor without a spot yet waits for the frontend's.
        assert_eq!(names(mirrored(&spots[..1], Some("B"), Some("A"), &present)), ["A"]);
        assert!(mirrored(&[], Some("B"), Some("A"), &present).is_empty());
    }

    #[test]
    fn a_picture_without_a_design_still_reads() {
        // As a notch from before the Style setting sends it; the mirror page draws an empty design as Crest.
        let picture: Picture = serde_json::from_str(r#"{"html":"<div></div>","root":"","theme":"dark","lang":"en","dir":"ltr","images":null}"#).unwrap();
        assert_eq!(picture.design, "");
    }

    #[test]
    fn the_hit_zone_scales_with_each_mirrors_monitor() {
        let rect: HitRect = serde_json::from_str(r#"{"x":300,"y":0,"w":160,"h":40}"#).unwrap();
        // A mirror at (1920, 0) on a 150 % monitor at panel scale 1: CSS (300..460, 0..40) is physical 2370..2610, 0..60.
        assert!(in_rect((2400, 30), (1920, 0), 1.5, &rect));
        assert!(!in_rect((2400, 70), (1920, 0), 1.5, &rect));
        assert!(!in_rect((2300, 30), (1920, 0), 1.5, &rect));
        // A monitor left of the primary has negative coordinates.
        assert!(in_rect((-2560 + 450, 10), (-2560, 0), 1.0, &rect));
    }

    /// The window belongs to this thread, which answers no message meanwhile, as a busy main thread would not.
    #[test]
    fn a_mirror_is_read_without_its_own_thread() {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WS_EX_TOOLWINDOW, WS_POPUP};
        let window = unsafe { CreateWindowExW(WS_EX_TOOLWINDOW, w!("STATIC"), w!("Crest mirror test"), WS_POPUP, 100, 50, 760, 560, None, None, None, None) }.unwrap();
        let hwnd = window.0 as isize;
        // A panel scale of 125 %, and the Text size of the PC the test runs on.
        let scale = unsafe { GetDpiForWindow(window) } as f64 / 96.0 * 1.25 * crate::text_scale::get();
        let rect: HitRect = serde_json::from_str(r#"{"x":300,"y":0,"w":160,"h":40}"#).unwrap();
        // The zone's centre, and the window's own corner.
        let centre = (100 + (380.0 * scale) as i32, 50 + (20.0 * scale) as i32);
        let (tx, rx) = channel();
        thread::spawn(move || tx.send([centre, (100, 50)].map(|at| over_spot(hwnd, at, &rect, 1.25))));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok([true, false]));
        unsafe { DestroyWindow(window) }.unwrap();
        assert!(!over_spot(hwnd, centre, &rect, 1.25), "gone");
    }
}
