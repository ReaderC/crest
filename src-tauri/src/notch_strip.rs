//! Keep room for the notch (#63, Windows only): with the option on, each monitor that keeps a strip has one on the notch's edge,
//! as deep as the closed notch reaches in, so maximized windows start beside it. An appbar takes the whole width of its edge, so the
//! strip runs across the monitor. The strips are appbars as the docked bars' are (taskbar/reserve.rs `Appbars`: the same
//! registration, burst guard and record), kept on a thread of their own, since they are wanted with Crest's bar off too.
//!
//! The page says which monitors keep one and how far the closed surface reaches in from the edge, in its CSS px (src/notch/room.ts);
//! here that becomes physical px at each monitor's DPI with the panel scale and Text size (`wants`). Windows puts the strip past the
//! appbars already on that edge (Windows' taskbar), and it ends where the notch ends (reserve.rs `edge_band`); where those already
//! reach as far, no strip is kept, never an empty one. Where one of Crest's bars stands on the same edge of a monitor (only the
//! capsule floats on the bar's edge) the notch keeps no strip there, whether the bar reserves or floats: two appbars on one edge
//! stack in the order they registered and answer each other, and a floating bar hangs from the work area's edge, so it would drop
//! below the notch's strip.
//! The page reads its monitors with these strips given back (`with_own`), so the notch keeps hanging from the edge it had.
//!
//! An appbar never keeps a full-screen window off: games and F11 cover the strip, and ABN_FULLSCREENAPP is left alone. Turning the
//! option off and Crest's exit remove the strips. After a crash the space may stay taken until Explorer notices the appbar's window is
//! gone; Crest's next start removes what the record `notch-appbars` lists (explorer.rs `give_back_notch`), as do the bar's guard
//! (while it runs) and the uninstaller.

use std::cell::Cell;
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

use crate::taskbar::reserve::{self, Appbars, Want, ASK, FORCE, RENEW};
use crate::taskbar::{bar, explorer};

/// The strips, on this module's thread; Windows' answers count from the monitor's edge.
static NOTCH: Appbars = Appbars::new(true, moved);
/// What the page asked for last (`wish`).
static WISH: Mutex<Wish> = Mutex::new(Wish { strips: Vec::new(), zoom: 1.0, top: true });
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
}

#[derive(Clone, PartialEq)]
struct Wish {
    /// Monitor name ("\\.\DISPLAY1") and how far the closed notch reaches in from its edge there, CSS px.
    strips: Vec<(String, f64)>,
    /// The panel scale.
    zoom: f64,
    /// The notch's edge is the top one, else the bottom.
    top: bool,
}

/// The page sent its display settings (display.rs `display_apply`): the monitors that keep a strip, how far the notch reaches in on
/// each (CSS px), the panel scale and the edge. Empty with the option off. Only a change reaches the thread.
pub(crate) fn wish(strips: Vec<(String, f64)>, zoom: f64, top: bool) {
    // Held to what a strip can be: a broken number keeps nothing, and no strip takes more than a few hundred px.
    let strips = strips.into_iter().filter(|(_, r)| r.is_finite() && *r > 0.0).map(|(m, r)| (m, r.min(1000.0))).collect();
    let new = Wish { strips, zoom, top };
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
    WISH.lock().unwrap_or_else(|e| e.into_inner()).strips.clear();
    explorer::give_back_notch();
    NOTCH.clear();
}

/// A monitor's work area (physical px) with the notch's own strips on that monitor given back, for the page (display.rs
/// `display_monitors`).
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
    explorer::try_locked(|_| {
        let reachable = explorer::appbar_reachable();
        if reachable && !CLEANED.replace(true) {
            explorer::give_back_notch_locked();
        }
        let wish = WISH.lock().unwrap_or_else(|e| e.into_inner()).clone();
        // Every bar on the notch's edge, reserving or not: one floating there is placed from the work area's edge, so it would
        // drop below the notch's strip.
        let bars = if bar::top() == wish.top { reserve::bar_monitors() } else { Vec::new() };
        let wanted = wants(&wish.strips, &monitors(), wish.zoom * crate::text_scale::get(), wish.top, &bars, &NOTCH.strips());
        NOTCH.keep(explorer::notch_appbars_path().as_deref(), &wanted, wish.top, flags, reachable);
    })
    .is_some()
}

/// A monitor as the strips read it: its name, rect, work area and DPI. Two readings that differ are a change of monitors (mirror.rs).
#[derive(PartialEq)]
pub(crate) struct Screen {
    name: String,
    monitor: RECT,
    work: RECT,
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
            Some(Screen { name: m.name, monitor, work, dpi: dpi.0 })
        })
        .collect()
}

/// The strips wanted: one per monitor of `wish` that is `present`, its reach (CSS px) times `zoom` (panel scale and Text size) at that
/// monitor's DPI. None on a monitor with one of Crest's bars on the same edge (`bar_monitors`, already of that edge only), nor where
/// what already stands on the edge (Windows' taskbar, another appbar; the work area with the notch's `own` strips given back) reaches
/// as far as the notch: Windows would leave an empty strip.
pub(crate) fn wants(wish: &[(String, f64)], present: &[Screen], zoom: f64, top: bool, bar_monitors: &[RECT], own: &[RECT]) -> Vec<Want> {
    wish.iter()
        .filter_map(|(name, reach)| {
            let s = present.iter().find(|s| s.name == *name)?;
            let band = reserve::band_px(reach * zoom, s.dpi);
            let work = give_back(s.monitor, s.work, own);
            let taken = if top { work.top - s.monitor.top } else { s.monitor.bottom - work.bottom };
            let shared = bar_monitors.contains(&s.monitor);
            (band > taken && !shared).then(|| Want { key: name.clone(), monitor: s.monitor, band })
        })
        .collect()
}

/// `work` with every strip inside `monitor` that borders it on its top or bottom edge given back.
pub(crate) fn give_back(monitor: RECT, mut work: RECT, strips: &[RECT]) -> RECT {
    for s in strips {
        let inside = s.left >= monitor.left && s.right <= monitor.right && s.top >= monitor.top && s.bottom <= monitor.bottom;
        if !inside || s.left >= work.right || s.right <= work.left {
            continue;
        }
        if s.bottom == work.top {
            work.top = s.top;
        } else if s.top == work.bottom {
            work.bottom = s.bottom;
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
        Screen { name: name.to_owned(), monitor, work, dpi }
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
        assert!(present() != present()[..1], "unplugged");
    }

    #[test]
    fn each_monitor_keeps_the_notchs_reach_at_its_own_dpi() {
        let wish = asked(&[(r"\\.\DISPLAY1", 30.0), (r"\\.\DISPLAY2", 30.0)]);
        let wanted = wants(&wish, &present(), 1.0, true, &[], &[]);
        assert_eq!(bands(&wanted), vec![(r"\\.\DISPLAY1", 60), (r"\\.\DISPLAY2", 30)]); // 200 % and 100 %
        assert_eq!(wanted[1].monitor, RIGHT);
        // the panel scale and Text size grow the notch, and the strip with it
        assert_eq!(bands(&wants(&wish[..1], &present(), 1.25, true, &[], &[])), vec![(r"\\.\DISPLAY1", 75)]);
    }

    #[test]
    fn a_monitor_not_present_or_a_notch_reaching_nowhere_keeps_nothing() {
        let wish = asked(&[(r"\\.\DISPLAY3", 30.0), (r"\\.\DISPLAY2", 0.2)]);
        assert!(wants(&wish, &present(), 1.0, true, &[], &[]).is_empty()); // unplugged; and 0.2 px rounds to nothing
    }

    #[test]
    fn a_monitor_with_crests_bar_on_the_notchs_edge_keeps_no_notch_strip_whether_the_bar_reserves_or_not() {
        let wish = asked(&[(r"\\.\DISPLAY1", 35.0), (r"\\.\DISPLAY2", 35.0)]);
        // the right monitor's bar on top, docked or floating: its monitor counts, not its strip
        assert_eq!(bands(&wants(&wish, &present(), 1.0, true, &[RIGHT], &[])), vec![(r"\\.\DISPLAY1", 70)]);
    }

    #[test]
    fn no_strip_where_windows_taskbar_already_reaches_past_the_notch() {
        // a notch hanging from the screen's edge over a 96 px bottom taskbar, reaching 40 px (80 at 200 %) up
        let wish = asked(&[(r"\\.\DISPLAY1", 40.0)]);
        assert!(wants(&wish, &present(), 1.0, false, &[], &[]).is_empty());
        // reaching past it, it keeps its strip
        assert_eq!(bands(&wants(&wish, &present(), 1.5, false, &[], &[])), vec![(r"\\.\DISPLAY1", 120)]);
        // its own strip does not count as already taken
        let own = [r(0, 0, 3840, 60)];
        let held = [screen(r"\\.\DISPLAY1", PRIMARY, r(0, 60, 3840, 2064), 192)];
        assert_eq!(bands(&wants(&asked(&[(r"\\.\DISPLAY1", 30.0)]), &held, 1.0, true, &[], &own)), vec![(r"\\.\DISPLAY1", 60)]);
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
