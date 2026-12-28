//! Keep room for the notch (#63, Windows only) and outer screen-edge padding (#263, Windows only): with either option on, each
//! monitor keeps appbar strips so maximized windows stop inside them. An appbar takes the whole length of its edge. Both share
//! `Appbars` (taskbar/reserve.rs: the same registration, burst guard and `notch-appbars` record) on a thread of their own, since
//! they are wanted with Crest's bar off too.
//!
//! For the notch, the page says which monitors keep one and how far the closed surface reaches in from the edge, in its CSS px
//! (src/notch/room.ts); here that becomes physical px at each monitor's DPI with the panel scale and Text size (`wants`). Outer
//! padding keeps 0 to 24 px (scaled by each monitor's DPI only) on all four edges, on the notch's the deeper of the two.
//! Windows puts each strip past the appbars already on that edge (Windows' taskbar), and it ends where the notch or padding ends
//! (reserve.rs `edge_band`); where those already reach as far, no strip is kept, never an empty one. Where one of Crest's bars
//! stands on an edge of a monitor, the notch keeps no strip there. The padding stays under a bar that only floats, and leaves the
//! edge to one that reserves it or has Auto-hide on (reserve.rs `keeps_edge`): two appbars on one edge stack in the order they
//! registered and answer each other, and a hidden bar gives windows the whole edge.
//! The page and non-reserving bars read monitors with these strips given back (`with_own`), so neither shifts inward.
//!
//! An appbar never keeps a full-screen window off: games and F11 cover the strip, and ABN_FULLSCREENAPP is left alone. Turning the
//! options off and Crest's exit remove the strips. After a crash the space may stay taken until Explorer notices the appbar's window
//! is gone; Crest's next start removes what the record `notch-appbars` lists (explorer.rs `give_back_notch`), as do the bar's guard
//! (while it runs) and the uninstaller.

use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::Mutex;

use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer, PostMessageW, RegisterClassW, RegisterWindowMessageW, SetTimer,
    MSG, WM_APP, WM_CLOSE, WM_DISPLAYCHANGE, WM_SETTINGCHANGE, WM_TIMER, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

use crate::taskbar::reserve::{self, Appbars, Edge, Want, ASK, FORCE, RENEW};
use crate::taskbar::{bar, explorer};

/// Outer screen-edge padding maximum, in CSS px (#263).
const MAX_PADDING: f64 = 24.0;
/// The strips, on this module's thread; Windows' answers count from the monitor's edge.
static NOTCH: Appbars = Appbars::new(true, moved);
/// What the page asked for last (`wish`).
static WISH: Mutex<Wish> = Mutex::new(Wish { strips: Vec::new(), zoom: 1.0, top: true, padding: 0.0 });
/// Crest is quitting: no strip is wanted any more (`shutdown`).
static STOPPED: AtomicBool = AtomicBool::new(false);
/// The thread's window, 0 until it exists.
static WINDOW: AtomicIsize = AtomicIsize::new(0);
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);
/// Posted with reserve.rs' flags as the wparam: the strips are brought in line (`reconcile`).
const REFRESH: u32 = WM_APP + 1;
/// What found explorer's lock taken is done again this often (`retry`).
const RETRY_TIMER: usize = 1;
const RETRY_MS: u32 = 50;

thread_local! {
    /// Flags still to reconcile while explorer's lock was taken.
    static PENDING: Cell<usize> = const { Cell::new(0) };
    /// What a run that ended without removing its strips left is removed, once, before any of this run's.
    static CLEANED: Cell<bool> = const { Cell::new(false) };
    /// Side strips temporarily omitted while waiting for Crest's taskbar strips to reposition ahead of them.
    static YIELD: RefCell<YieldState> = RefCell::new(YieldState::default());
}

#[derive(Default)]
struct YieldState {
    /// `(reserve::revision, keys)` while side strips stay removed until the taskbar thread runs a reconcile pass.
    waiting: Option<(u64, Vec<String>)>,
    /// Narrowed bar rects we already yielded for, so an unmovable or burst-paused bar never triggers a loop.
    tried: Vec<RECT>,
}

/// Decides which side strips stay omitted for this reconcile pass and whether to ask the taskbar thread to reposition.
fn yield_step(state: &mut YieldState, own: &[(String, RECT)], bar_strips: &[RECT], rev: u64, bars_active: bool) -> (Vec<String>, bool) {
    if let Some((wait_rev, keys)) = &state.waiting {
        if bars_active && rev == *wait_rev {
            return (keys.clone(), false);
        }
        state.waiting = None;
    }
    state.tried.retain(|r| bar_strips.contains(r));
    let fresh_bars: Vec<RECT> = bar_strips.iter().copied().filter(|r| !state.tried.contains(r)).collect();
    let keys = yield_keys(own, &fresh_bars);
    if keys.is_empty() {
        return (Vec::new(), false);
    }
    state.tried.extend(fresh_bars);
    state.waiting = Some((rev, keys.clone()));
    (keys, true)
}

#[derive(Clone, PartialEq)]
struct Wish {
    /// Monitor name ("\\.\DISPLAY1") and how far the closed notch reaches in from its edge there, CSS px.
    strips: Vec<(String, f64)>,
    /// The panel scale.
    zoom: f64,
    /// The notch's edge is the top one, else the bottom.
    top: bool,
    /// Outer padding on all four edges (0 to 24), CSS px at each monitor's DPI (#263).
    padding: f64,
}

/// The page sent its display settings (display.rs `display_apply`): the monitors that keep a strip, how far the notch reaches in on
/// each (CSS px), the panel scale, the notch's edge and outer screen-edge padding. Only a change reaches the thread.
pub(crate) fn wish(strips: Vec<(String, f64)>, zoom: f64, top: bool, padding: f64) {
    // Held to what a strip can be: a broken number keeps nothing, and no strip takes more than a few hundred px.
    let strips = strips.into_iter().filter(|(_, r)| r.is_finite() && *r > 0.0).map(|(m, r)| (m, r.min(1000.0))).collect();
    let padding = if padding.is_finite() { padding.round().clamp(0.0, MAX_PADDING) } else { 0.0 };
    let new = Wish { strips, zoom, top, padding };
    {
        let mut wish = WISH.lock().unwrap_or_else(|e| e.into_inner());
        if STOPPED.load(Ordering::SeqCst) || *wish == new {
            return;
        }
        *wish = new;
    }
    refresh();
}

/// Something the strips depend on changed (the Text size, Crest's bar's strips): the thread looks again. Any thread: it only posts.
pub(crate) fn refresh() {
    post(ASK);
}

fn moved() {
    post(ASK | FORCE);
}

fn post(flags: usize) {
    let window = WINDOW.load(Ordering::SeqCst);
    if window != 0 {
        let _ = unsafe { PostMessageW(Some(HWND(window as _)), REFRESH, WPARAM(flags), LPARAM(0)) };
    }
}

/// Starts the thread, at Crest's start: its first round removes what a crashed run left, whether the option is on or not.
pub(crate) fn start() {
    std::thread::spawn(|| unsafe { run() });
}

/// Crest quits: every strip goes, from the record, and none is registered again.
pub(crate) fn shutdown() {
    STOPPED.store(true, Ordering::SeqCst);
    {
        let mut wish = WISH.lock().unwrap_or_else(|e| e.into_inner());
        wish.strips.clear();
        wish.padding = 0.0;
    }
    explorer::give_back_notch();
    NOTCH.clear();
}

/// A monitor's work area (physical px) with the notch's own strips on that monitor given back, for the page (display.rs
/// `display_monitors`) and the bars (bar.rs `put`, front.rs `monitors`).
pub(crate) fn with_own(monitor: RECT, work: RECT) -> RECT {
    give_back(monitor, work, &NOTCH.strips())
}

unsafe fn run() {
    unsafe {
        TASKBAR_CREATED.store(RegisterWindowMessageW(w!("TaskbarCreated")), Ordering::SeqCst);
        let Ok(instance) = GetModuleHandleW(None) else { return };
        let class = WNDCLASSW { lpfnWndProc: Some(wndproc), hInstance: instance.into(), lpszClassName: w!("CrestNotchStrip"), ..Default::default() };
        RegisterClassW(&class);
        // Top-level and hidden, for the broadcasts (TaskbarCreated, display and work area changes); never shown or activated.
        let style = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        let Ok(window) = CreateWindowExW(style, w!("CrestNotchStrip"), w!(""), WS_POPUP, 0, 0, 0, 0, None, None, Some(instance.into()), None)
        else {
            eprintln!("notch strip: window failed, no strip kept");
            return;
        };
        WINDOW.store(window.0 as isize, Ordering::SeqCst);
        post(ASK);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            DispatchMessageW(&msg);
        }
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        REFRESH => reappbar(hwnd, wparam.0),
        WM_TIMER if wparam.0 == RETRY_TIMER => {
            let _ = unsafe { KillTimer(Some(hwnd), RETRY_TIMER) };
            reappbar(hwnd, PENDING.take());
        }
        // A monitor came, went or changed its scale, an appbar moved the work area: posted, never run here, since a broadcast can come
        // while this thread waits inside an appbar call.
        WM_DISPLAYCHANGE | WM_SETTINGCHANGE => post(ASK),
        // A restarted Explorer knows no appbar: each kept one registers again.
        m if m != 0 && m == TASKBAR_CREATED.load(Ordering::SeqCst) => post(ASK | RENEW),
        // The thread's window stays while Crest runs.
        WM_CLOSE => {}
        _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
    LRESULT(0)
}

/// Brings the strips in line, or keeps `flags` for the timer while explorer's lock is taken: the thread never waits for it, as its
/// holder may be waiting on Explorer, which may be sending to this thread's windows.
fn reappbar(window: HWND, flags: usize) {
    if flags != 0 && !reconcile(flags) {
        PENDING.set(PENDING.get() | flags);
        let _ = unsafe { SetTimer(Some(window), RETRY_TIMER, RETRY_MS, None) };
    }
}

fn reconcile(flags: usize) -> bool {
    if STOPPED.load(Ordering::SeqCst) {
        return true;
    }
    let mut yield_bars = false;
    let ran = explorer::try_locked(|_| {
        let reachable = explorer::appbar_reachable();
        if reachable && !CLEANED.replace(true) {
            explorer::give_back_notch_locked();
        }
        let wish = WISH.lock().unwrap_or_else(|e| e.into_inner()).clone();
        // Every bar on its edge, reserving or not: the notch's strip steps aside for each, the padding for some (`keeps_edge`).
        let bar_edge = if bar::top() { Edge::Top } else { Edge::Bottom };
        let bars = reserve::bar_monitors();
        let own_keyed = NOTCH.keyed_strips();
        let own: Vec<RECT> = own_keyed.iter().map(|&(_, r)| r).collect();
        let mut wanted = wants(&wish.strips, &monitors(), wish.zoom * crate::text_scale::get(), wish.top, wish.padding, bar_edge, reserve::keeps_edge(), &bars, &own);
        if reachable {
            let bar_strips = reserve::strips();
            let (omit, reposition) =
                YIELD.with_borrow_mut(|state| yield_step(state, &own_keyed, &bar_strips, reserve::revision(), reserve::active()));
            wanted.retain(|w| !omit.iter().any(|k| k == &w.key));
            yield_bars = reposition;
        }
        NOTCH.keep(explorer::notch_appbars_path().as_deref(), &wanted, flags, reachable);
    })
    .is_some();
    if yield_bars && !reserve::reposition() {
        YIELD.with_borrow_mut(|state| state.waiting = None);
        post(ASK);
    }
    ran
}

/// A monitor as the strips read it: its name, rect, work area and DPI. Two readings that differ are a change of monitors (mirror.rs).
#[derive(PartialEq)]
pub(crate) struct Screen {
    name: String,
    monitor: RECT,
    work: RECT,
    /// `work` with the strips given back (`with_own`), which places the notch and the bars: a strip can change and leave `work` as it is.
    own_off: RECT,
    dpi: u32,
}

/// Every monitor Windows can read.
pub(crate) fn monitors() -> Vec<Screen> {
    crate::capture::monitors()
        .into_iter()
        .filter_map(|m| {
            let (monitor, work) = crate::display::monitor_rect(m.handle)?;
            let mut dpi = (96, 96);
            let _ = unsafe { GetDpiForMonitor(m.handle, MDT_EFFECTIVE_DPI, &mut dpi.0, &mut dpi.1) };
            Some(Screen { name: m.name, monitor, work, own_off: with_own(monitor, work), dpi: dpi.0 })
        })
        .collect()
}

fn strip_key(monitor: &str, edge: Edge) -> String {
    let side = match edge {
        Edge::Left => "left",
        Edge::Top => "top",
        Edge::Right => "right",
        Edge::Bottom => "bottom",
    };
    format!("{monitor}:{side}")
}

/// Own left/right strips that currently narrow one of Crest's reserving bars: removing and re-registering them places them after
/// the bar in Explorer's appbar list, so the bar spans the full monitor width and the padding sits between top/bottom bars.
pub(crate) fn yield_keys(own: &[(String, RECT)], bar_strips: &[RECT]) -> Vec<String> {
    own.iter()
        .filter(|(key, s)| {
            bar_strips.iter().any(|b| {
                s.top < b.bottom
                    && s.bottom > b.top
                    && ((key.ends_with(":left") && b.left == s.right) || (key.ends_with(":right") && b.right == s.left))
            })
        })
        .map(|(key, _)| key.clone())
        .collect()
}

/// The strips wanted across `present`: top and bottom before left and right so horizontal strips register ahead of side strips.
/// An edge with one of Crest's bars (`bar_edge` on `bar_monitors`) gets no notch strip, and no padding either while the bars keep
/// it (`bar_keeps`). The other edges use `padding`, scaled by each monitor's DPI only, and the notch's edge one strip as deep as the
/// deeper of the two (the notch's reach with `zoom`: panel scale and Text size). No strip is kept where existing appbars (work area
/// with `own` strips given back) already reach as far.
pub(crate) fn wants(
    wish: &[(String, f64)],
    present: &[Screen],
    zoom: f64,
    top: bool,
    padding: f64,
    bar_edge: Edge,
    bar_keeps: bool,
    bar_monitors: &[RECT],
    own: &[RECT],
) -> Vec<Want> {
    let notch_edge = if top { Edge::Top } else { Edge::Bottom };
    let mut out = Vec::new();
    for s in present {
        let work = give_back(s.monitor, s.work, own);
        let has_bar = bar_monitors.contains(&s.monitor);
        for edge in [Edge::Top, Edge::Bottom, Edge::Left, Edge::Right] {
            let on_bar = edge == bar_edge && has_bar;
            if on_bar && bar_keeps {
                continue;
            }
            let notch_band = if edge == notch_edge && !on_bar {
                wish.iter().find(|(name, _)| *name == s.name).map_or(0, |(_, reach)| reserve::band_px(reach * zoom, s.dpi))
            } else {
                0
            };
            let band = notch_band.max(if padding > 0.0 { reserve::band_px(padding, s.dpi) } else { 0 });
            let taken = match edge {
                Edge::Left => work.left - s.monitor.left,
                Edge::Top => work.top - s.monitor.top,
                Edge::Right => s.monitor.right - work.right,
                Edge::Bottom => s.monitor.bottom - work.bottom,
            }
            .max(0);
            if band > taken {
                // Without padding a monitor keeps one strip, under one key on either edge: the notch moving to the opposite edge
                // takes its registration along (reserve.rs `keep`), so maximized windows resize once.
                let key = strip_key(&s.name, if padding > 0.0 { edge } else { Edge::Top });
                out.push(Want { key, monitor: s.monitor, band, edge });
            }
        }
    }
    out
}

/// `work` with every strip inside `monitor` that borders it on any of its four edges given back.
pub(crate) fn give_back(monitor: RECT, mut work: RECT, strips: &[RECT]) -> RECT {
    for s in strips {
        if s.right <= s.left || s.bottom <= s.top {
            continue;
        }
        let inside = s.left >= monitor.left && s.right <= monitor.right && s.top >= monitor.top && s.bottom <= monitor.bottom;
        if !inside {
            continue;
        }
        if s.left < work.right && s.right > work.left {
            if s.bottom == work.top {
                work.top = s.top;
            } else if s.top == work.bottom {
                work.bottom = s.bottom;
            }
        } else if s.top < work.bottom && s.bottom > work.top {
            if s.right == work.left {
                work.left = s.left;
            } else if s.left == work.right {
                work.right = s.right;
            }
        }
    }
    work
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn r(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }

    const PRIMARY: RECT = r(0, 0, 3840, 2160);
    const RIGHT: RECT = r(3840, 0, 5760, 1080);
    /// A monitor stacked under the primary.
    const BELOW: RECT = r(0, 2160, 1920, 3240);

    fn screen(name: &str, monitor: RECT, work: RECT, dpi: u32) -> Screen {
        Screen { name: name.to_owned(), monitor, work, own_off: work, dpi }
    }

    /// Windows' taskbar at the bottom of each.
    fn present() -> Vec<Screen> {
        vec![
            screen(r"\\.\DISPLAY1", PRIMARY, r(0, 0, 3840, 2064), 192),
            screen(r"\\.\DISPLAY2", RIGHT, r(3840, 0, 5760, 1032), 96),
        ]
    }

    fn bands(wanted: &[Want]) -> Vec<(&str, i32)> {
        wanted.iter().map(|w| (w.key.as_str(), w.band)).collect()
    }

    fn edges_and_bands(wanted: &[Want]) -> Vec<(&str, Edge, i32)> {
        wanted.iter().map(|w| (w.key.as_str(), w.edge, w.band)).collect()
    }

    fn asked(names: &[(&str, f64)]) -> Vec<(String, f64)> {
        names.iter().map(|&(n, r)| (n.to_owned(), r)).collect()
    }

    /// The mirror thread compares two readings: each of these is a change it places the notch and the bars again for.
    #[test]
    fn a_monitor_moved_resized_rescaled_or_with_another_work_area_is_a_change() {
        let changed = |second| present() != vec![present().swap_remove(0), second];
        let work = r(3840, 0, 5760, 1032);
        assert!(!changed(screen(r"\\.\DISPLAY2", RIGHT, work, 96)), "the same");
        assert!(changed(screen(r"\\.\DISPLAY3", RIGHT, work, 96)), "another monitor there");
        assert!(changed(screen(r"\\.\DISPLAY2", BELOW, work, 96)), "moved");
        assert!(changed(screen(r"\\.\DISPLAY2", r(3840, 0, 6400, 1440), work, 96)), "another resolution");
        assert!(changed(screen(r"\\.\DISPLAY2", RIGHT, RIGHT, 96)), "its taskbar went");
        assert!(changed(screen(r"\\.\DISPLAY2", RIGHT, work, 144)), "rescaled");
        assert!(changed(Screen { own_off: RIGHT, ..screen(r"\\.\DISPLAY2", RIGHT, work, 96) }), "one of Crest's strips changed under the same work area");
        assert!(present() != present()[..1], "unplugged");
    }

    #[test]
    fn each_monitor_keeps_the_notchs_reach_at_its_own_dpi() {
        let wish = asked(&[(r"\\.\DISPLAY1", 30.0), (r"\\.\DISPLAY2", 30.0)]);
        let wanted = wants(&wish, &present(), 1.0, true, 0.0, Edge::Bottom, true, &[], &[]);
        assert_eq!(bands(&wanted), vec![(r"\\.\DISPLAY1:top", 60), (r"\\.\DISPLAY2:top", 30)]); // 200 % and 100 %
        assert_eq!(wanted[1].monitor, RIGHT);
        // the panel scale and Text size grow the notch, and the strip with it
        assert_eq!(bands(&wants(&wish[..1], &present(), 1.25, true, 0.0, Edge::Bottom, true, &[], &[])), vec![(r"\\.\DISPLAY1:top", 75)]);
    }

    #[test]
    fn a_monitor_not_present_or_a_notch_reaching_nowhere_keeps_nothing() {
        let wish = asked(&[(r"\\.\DISPLAY3", 30.0), (r"\\.\DISPLAY2", 0.2)]);
        assert!(wants(&wish, &present(), 1.0, true, 0.0, Edge::Bottom, true, &[], &[]).is_empty()); // unplugged; and 0.2 px rounds to nothing
    }

    #[test]
    fn a_monitor_with_crests_bar_on_the_notchs_edge_keeps_no_notch_strip_whether_the_bar_reserves_or_not() {
        let wish = asked(&[(r"\\.\DISPLAY1", 35.0), (r"\\.\DISPLAY2", 35.0)]);
        // the right monitor's bar on top, docked or floating: its monitor counts, not its strip
        for keeps in [true, false] {
            assert_eq!(bands(&wants(&wish, &present(), 1.0, true, 0.0, Edge::Top, keeps, &[RIGHT], &[])), vec![(r"\\.\DISPLAY1:top", 70)]);
        }
    }

    #[test]
    fn no_strip_where_windows_taskbar_already_reaches_past_the_notch() {
        // a notch hanging from the screen's edge over a 96 px bottom taskbar, reaching 40 px (80 at 200 %) up
        let wish = asked(&[(r"\\.\DISPLAY1", 40.0)]);
        assert!(wants(&wish, &present(), 1.0, false, 0.0, Edge::Top, true, &[], &[]).is_empty());
        // reaching past it, it keeps its strip
        assert_eq!(edges_and_bands(&wants(&wish, &present(), 1.5, false, 0.0, Edge::Top, true, &[], &[])), vec![(r"\\.\DISPLAY1:top", Edge::Bottom, 120)]);
        // its own strip does not count as already taken
        let own = [r(0, 0, 3840, 60)];
        let held = [screen(r"\\.\DISPLAY1", PRIMARY, r(0, 60, 3840, 2064), 192)];
        assert_eq!(bands(&wants(&asked(&[(r"\\.\DISPLAY1", 30.0)]), &held, 1.0, true, 0.0, Edge::Bottom, true, &[], &own)), vec![(r"\\.\DISPLAY1:top", 60)]);
    }

    #[test]
    fn padding_scales_per_monitor_and_skips_windows_visible_taskbar() {
        // Windows taskbar visible at bottom: top, left and right padded (200 % on DISPLAY1, 100 % on DISPLAY2).
        let wanted = wants(&[], &present(), 1.5, true, 12.0, Edge::Bottom, true, &[], &[]);
        assert_eq!(
            edges_and_bands(&wanted),
            vec![
                (r"\\.\DISPLAY1:top", Edge::Top, 24),
                (r"\\.\DISPLAY1:left", Edge::Left, 24),
                (r"\\.\DISPLAY1:right", Edge::Right, 24),
                (r"\\.\DISPLAY2:top", Edge::Top, 12),
                (r"\\.\DISPLAY2:left", Edge::Left, 12),
                (r"\\.\DISPLAY2:right", Edge::Right, 12),
            ]
        );
        // Auto-hidden Windows taskbar: all four edges padded, top and bottom ahead of left and right.
        let bare = [screen(r"\\.\DISPLAY2", RIGHT, RIGHT, 96)];
        assert_eq!(
            edges_and_bands(&wants(&[], &bare, 1.0, true, 10.0, Edge::Bottom, true, &[], &[])),
            vec![
                (r"\\.\DISPLAY2:top", Edge::Top, 10),
                (r"\\.\DISPLAY2:bottom", Edge::Bottom, 10),
                (r"\\.\DISPLAY2:left", Edge::Left, 10),
                (r"\\.\DISPLAY2:right", Edge::Right, 10),
            ]
        );
    }

    #[test]
    fn padding_skips_crest_bar_edge_and_keeps_only_the_notch_strip_on_the_notch_edge() {
        let screens = [screen(r"\\.\DISPLAY1", PRIMARY, PRIMARY, 192), screen(r"\\.\DISPLAY2", RIGHT, RIGHT, 96)];
        let wish = asked(&[(r"\\.\DISPLAY1", 30.0)]);
        // Bar only on PRIMARY bottom: PRIMARY skips bottom and keeps notch strip (60 px) on top; DISPLAY2 gets all 4 edges.
        let wanted = wants(&wish, &screens, 1.0, true, 12.0, Edge::Bottom, true, &[PRIMARY], &[]);
        assert_eq!(
            edges_and_bands(&wanted),
            vec![
                (r"\\.\DISPLAY1:top", Edge::Top, 60),
                (r"\\.\DISPLAY1:left", Edge::Left, 24),
                (r"\\.\DISPLAY1:right", Edge::Right, 24),
                (r"\\.\DISPLAY2:top", Edge::Top, 12),
                (r"\\.\DISPLAY2:bottom", Edge::Bottom, 12),
                (r"\\.\DISPLAY2:left", Edge::Left, 12),
                (r"\\.\DISPLAY2:right", Edge::Right, 12),
            ]
        );
    }

    #[test]
    fn padding_goes_under_a_bar_that_only_floats() {
        let screens = [screen(r"\\.\DISPLAY1", PRIMARY, PRIMARY, 192)];
        let wish = asked(&[(r"\\.\DISPLAY1", 30.0)]);
        // The bar at the bottom reserves nothing there: without the padding, windows would reach that edge alone.
        let wanted = wants(&wish, &screens, 1.0, true, 12.0, Edge::Bottom, false, &[PRIMARY], &[]);
        assert_eq!(
            edges_and_bands(&wanted),
            vec![
                (r"\\.\DISPLAY1:top", Edge::Top, 60),
                (r"\\.\DISPLAY1:bottom", Edge::Bottom, 24),
                (r"\\.\DISPLAY1:left", Edge::Left, 24),
                (r"\\.\DISPLAY1:right", Edge::Right, 24),
            ]
        );
        // On the notch's edge: no notch strip beside the bar, as without padding, but the padding.
        let wanted = wants(&wish, &screens, 1.0, true, 12.0, Edge::Top, false, &[PRIMARY], &[]);
        assert_eq!(edges_and_bands(&wanted)[0], (r"\\.\DISPLAY1:top", Edge::Top, 24));
    }

    #[test]
    fn a_notch_that_reaches_less_far_than_the_padding_does_not_shrink_it() {
        let screens = [screen(r"\\.\DISPLAY1", PRIMARY, PRIMARY, 96)];
        // The line's own reach is 5 px.
        let top = |reach| wants(&asked(&[(r"\\.\DISPLAY1", reach)]), &screens, 1.0, true, 24.0, Edge::Bottom, true, &[], &[])[0].band;
        assert_eq!((top(5.0), top(30.0)), (24, 30));
    }

    #[test]
    fn the_notchs_strip_keeps_its_registration_on_the_opposite_edge_and_as_padding_comes() {
        let screens = [screen(r"\\.\DISPLAY2", RIGHT, RIGHT, 96)];
        let wish = asked(&[(r"\\.\DISPLAY2", 40.0)]);
        let on = |top, padding| wants(&wish, &screens, 1.0, top, padding, Edge::Bottom, true, &[], &[]);
        let (top, bottom) = (on(true, 0.0), on(false, 0.0));
        assert_eq!((top[0].edge, bottom[0].edge), (Edge::Top, Edge::Bottom));
        // The key is the registration (reserve.rs `keep`): another one would take the strip away and register it again.
        assert_eq!(top[0].key, bottom[0].key);
        assert_eq!(top[0].key, on(true, 12.0)[0].key);
    }

    #[test]
    fn the_page_reads_the_work_area_with_the_notchs_own_strips_given_back() {
        let work = r(0, 60, 3840, 2064); // a 60 px strip on top, Windows' taskbar at the bottom
        assert_eq!(give_back(PRIMARY, work, &[r(0, 0, 3840, 60)]), r(0, 0, 3840, 2064));
        assert_eq!(give_back(PRIMARY, r(0, 0, 3840, 1980), &[r(0, 1980, 3840, 2064)]), r(0, 0, 3840, 2064)); // a bottom strip over the taskbar
        assert_eq!(give_back(PRIMARY, work, &[r(3840, 0, 5760, 60)]), work); // another monitor's strip
        assert_eq!(give_back(PRIMARY, work, &[r(0, 0, 3840, 48)]), work); // not touching the work area: Windows' taskbar under it
        assert_eq!(give_back(PRIMARY, work, &[]), work);
    }

    #[test]
    fn give_back_restores_all_four_edges_without_leaking_between_side_by_side_monitors() {
        let left_strip = r(0, 12, 12, 1068);
        let right_strip = r(3828, 12, 3840, 1068);
        let top_strip = r(0, 0, 3840, 12);
        let bottom_strip = r(0, 1068, 3840, 1080);
        let mon = r(0, 0, 3840, 1080);
        let work = r(12, 12, 3828, 1068);
        assert_eq!(give_back(mon, work, &[left_strip, right_strip, top_strip, bottom_strip]), mon);
        // Side-by-side neighbor: PRIMARY's right strip borders RIGHT's left edge and must not leak across.
        let right_work = r(3840, 0, 5760, 1080);
        assert_eq!(give_back(RIGHT, right_work, &[r(3828, 0, 3840, 1080)]), right_work);
        assert_eq!(give_back(mon, r(0, 0, 3828, 1080), &[r(3840, 0, 3852, 1080)]), r(0, 0, 3828, 1080));
        // Empty rect is ignored.
        assert_eq!(give_back(mon, work, &[r(12, 12, 12, 1068)]), work);
    }

    #[test]
    fn side_strips_yield_only_when_they_narrow_a_crest_bar_strip() {
        let own = vec![
            (r"\\.\DISPLAY1:left".to_owned(), r(0, 0, 16, 1080)),
            (r"\\.\DISPLAY1:right".to_owned(), r(1904, 0, 1920, 1080)),
            (r"\\.\DISPLAY1:top".to_owned(), r(16, 0, 1904, 16)),
        ];
        let narrowed_bar = [r(16, 1036, 1904, 1080)];
        assert_eq!(yield_keys(&own, &narrowed_bar), vec![r"\\.\DISPLAY1:left", r"\\.\DISPLAY1:right"]);
        // Full-width bar or bar narrowed by a third-party appbar: nothing reordered.
        assert!(yield_keys(&own, &[r(0, 1036, 1920, 1080)]).is_empty());
        assert!(yield_keys(&own, &[r(48, 1036, 1872, 1080)]).is_empty());
        assert!(yield_keys(&own, &[]).is_empty());
        // Adjacent side-by-side monitor's full-width bar must not match the neighbor's opposite-edge strip.
        let left_mon_right_strip = [(r"\\.\DISPLAY2:right".to_owned(), r(-16, 0, 0, 1080))];
        assert!(yield_keys(&left_mon_right_strip, &[r(0, 1036, 1920, 1080)]).is_empty());
        let right_mon_left_strip = [(r"\\.\DISPLAY1:left".to_owned(), r(0, 0, 16, 1080))];
        assert!(yield_keys(&right_mon_left_strip, &[r(-1920, 1036, 0, 1080)]).is_empty());
    }

    #[test]
    fn yield_step_waits_for_bar_revision_and_never_loops_on_stuck_bar() {
        let own = vec![
            (r"\\.\DISPLAY1:left".to_owned(), r(0, 0, 16, 1080)),
            (r"\\.\DISPLAY1:right".to_owned(), r(1904, 0, 1920, 1080)),
        ];
        let narrowed = [r(16, 1036, 1904, 1080)];
        let widened = [r(0, 1036, 1920, 1080)];
        let expected = vec![r"\\.\DISPLAY1:left".to_owned(), r"\\.\DISPLAY1:right".to_owned()];

        // First pass yields and asks the taskbar thread to reposition.
        let mut state = YieldState::default();
        assert_eq!(yield_step(&mut state, &own, &narrowed, 1, true), (expected.clone(), true));
        // Re-entering before revision advances keeps side strips omitted without re-posting.
        assert_eq!(yield_step(&mut state, &own, &narrowed, 1, true), (expected.clone(), false));

        // Once revision advances and bar widens, wait clears and re-registered side strips are left alone.
        assert_eq!(yield_step(&mut state, &[], &widened, 2, true), (Vec::new(), false));
        assert_eq!(yield_step(&mut state, &own, &widened, 2, true), (Vec::new(), false));

        // Once revision advances and bar stays narrowed, wait clears and tried prevents yielding again.
        let mut stuck = YieldState::default();
        assert_eq!(yield_step(&mut stuck, &own, &narrowed, 1, true), (expected.clone(), true));
        assert_eq!(yield_step(&mut stuck, &own, &narrowed, 2, true), (Vec::new(), false));
        assert_eq!(yield_step(&mut stuck, &own, &narrowed, 3, true), (Vec::new(), false));

        // If bars become inactive while waiting, wait clears immediately so side strips return.
        let mut off = YieldState::default();
        assert_eq!(yield_step(&mut off, &own, &narrowed, 1, true), (expected, true));
        assert_eq!(yield_step(&mut off, &[], &[], 1, false), (Vec::new(), false));
    }

    #[test]
    fn a_strip_of_the_monitor_below_is_never_given_to_the_one_above() {
        // All monitors on top: the lower monitor's strip starts where the upper monitor's work area ends
        let upper = r(0, 60, 3840, 2160);
        let strips = [r(0, 0, 3840, 60), r(0, 2160, 1920, 2190)];
        assert_eq!(give_back(PRIMARY, upper, &strips), r(0, 0, 3840, 2160));
        assert_eq!(give_back(BELOW, r(0, 2190, 1920, 3192), &strips), r(0, 2160, 1920, 3192));
        // on the bottom edge: the upper monitor's strip ends where the lower monitor's work area starts
        let strips = [r(0, 2100, 3840, 2160), r(0, 3180, 1920, 3240)];
        assert_eq!(give_back(BELOW, r(0, 2160, 1920, 3180), &strips), r(0, 2160, 1920, 3240));
    }
}
