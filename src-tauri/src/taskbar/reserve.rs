//! When a docked bar reserves its strip at the bottom (or top) of its monitor, as Windows' taskbar does, and how big that strip is.
//!
//! A bar reserves only when its shape is docked (or another shape with Keep room for the bar on, its gaps included: bar.rs `strip`),
//! "hide automatically" is off, and its appbar calls reach Explorer: Explorer or
//! Crest's own tray spy is first. With another program's `Shell_TrayWnd` first (lumabar, say) the calls would reach that
//! program, so nothing is registered and nothing is removed. Each reserving bar asks Windows for its strip in physical px
//! (`strip_for`) and stands where Windows answers (`settle`); the notch then reads Windows' work area as it is.
//!
//! Every registration is recorded, one window handle per line, in `taskbar-appbars` beside the record of Windows' hidden
//! taskbar (`format_hwnds`, `parse_hwnds`), so the guard, the next start and the uninstaller remove them first.
//!
//! The appbar of each reserving bar is a hidden helper window on the taskbar thread (mod.rs), never the bar's own window.
//! `reconcile` runs there on a posted `REAPPBAR` only, under explorer's lock taken without waiting: it removes, registers and
//! places the helpers, and asks Windows for a strip only when one is new, Windows says the appbars moved, Explorer restarted,
//! or a bar's monitor, height or edge changed. An answer equal to the one last set is not set again, whatever rect Windows set
//! for it, so maximized windows resize once, and a strip set too often in a short time is set no more for 60 s or until its bar
//! changes (`Held`).
//!
//! The same appbars keep the notch's strips (notch_strip.rs, #63) on a thread of their own: `Appbars::keep` is what both share, each
//! thread with its own registrations.

use std::cell::RefCell;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, Once};
use std::time::{Duration, Instant};

use tauri::AppHandle;
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{
    SHAppBarMessage, ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE, ABM_SETPOS, ABN_POSCHANGED, ABN_STATECHANGE,
    APPBARDATA,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetWindowLongPtrW, KillTimer, RegisterClassW, SetTimer, SetWindowLongPtrW, SetWindowPos,
    GWLP_USERDATA, SWP_NOACTIVATE, SWP_NOZORDER, WM_APP, WM_CLOSE, WM_TIMER, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

use super::{bar, explorer, front, screens, tasks};
use crate::display;

/// `REAPPBAR`'s flags. `ASK`: look again; `RENEW`: Explorer restarted, every kept appbar registers again; `FORCE`: Windows
/// moved the appbars, every strip is asked for again.
pub(crate) const ASK: usize = 1;
pub(crate) const RENEW: usize = 2;
pub(crate) const FORCE: usize = 4;
/// A bar's strip set this many times within `BURST` is set no more for `PAUSE` or until the bar changes (`Held`). Its
/// registration and each appbar coming or going on its edge set it once, seconds apart, and a new monitor, height or edge
/// counts from zero again; appbars answering each other set it many times a second, and the fifth is not set.
const BURST_SETS: usize = 4;
const BURST: Duration = Duration::from_secs(10);
/// A stopped bar is asked for its strip again this long after: what set it again and again may be gone, and an appbar that
/// came or went meanwhile is followed.
const PAUSE: Duration = Duration::from_secs(60);
/// The helper's timer that ends the pause (`helper_proc`).
const PAUSE_TIMER: usize = 1;
/// The helpers' callback message (`helper_proc`).
const CALLBACK: u32 = WM_APP + 1;
/// The helpers' window class, registered once.
static CLASS: Once = Once::new();
/// What the notch last applied: the bar is docked, its height in CSS px, and it stands on the top edge.
static WISH: Mutex<(bool, f64, bool)> = Mutex::new((false, 0.0, false));

/// The reserving bars' appbars, on the taskbar thread.
static BARS: Appbars = Appbars::new(false, bars_moved);
/// Incremented after each reconcile pass (or `clear`) so `notch_strip` knows a yield reposition has run.
static REVISION: AtomicU64 = AtomicU64::new(0);
/// Set when `reposition` asks the taskbar thread to re-query strips so `notch_strip` wakes after that pass.
static WAKE_NOTCH: AtomicBool = AtomicBool::new(false);

fn bars_moved() {
    super::post_to_thread(super::REAPPBAR, ASK | FORCE);
}

/// The strip `label`'s bar reserves, if it reserves one.
pub(crate) fn strip(label: &str) -> Option<RECT> {
    BARS.lock().iter().find(|(l, _)| l == label).map(|&(_, r)| r)
}

/// Every reserved strip.
pub(crate) fn strips() -> Vec<RECT> {
    BARS.strips()
}

/// Whether any bar reserves its strip.
pub(crate) fn active() -> bool {
    !BARS.lock().is_empty()
}

/// No strip is reserved any more: the taskbar thread has ended (mod.rs `stop`), and its helpers with it.
pub(super) fn clear() {
    BARS.clear();
    WAKE_NOTCH.store(false, Ordering::SeqCst);
    REVISION.fetch_add(1, Ordering::SeqCst);
}

/// Which edge of its monitor an appbar stands on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Edge {
    Left,
    Top,
    Right,
    Bottom,
}

impl Edge {
    fn abe(self) -> u32 {
        match self {
            Edge::Left => ABE_LEFT,
            Edge::Top => ABE_TOP,
            Edge::Right => ABE_RIGHT,
            Edge::Bottom => ABE_BOTTOM,
        }
    }
}

/// One appbar a set wants: its key (a bar's label, a monitor and edge for the notch or padding), its monitor, its band in
/// physical px, and its edge.
pub(crate) struct Want {
    pub(crate) key: String,
    pub(crate) monitor: RECT,
    pub(crate) band: i32,
    pub(crate) edge: Edge,
}

/// A set of appbars: the reserving bars' (here) or the notch's strips (notch_strip.rs). Each set lives on one thread, which keeps its
/// registrations (`REGS`), so one never sees the other's.
pub(crate) struct Appbars {
    /// The strip each appbar stands on, by key, physical px. Held only to read or write.
    strips: Mutex<Vec<(String, RECT)>>,
    /// The band counts from the monitor's edge (`edge_band`), else from where Windows puts the appbar.
    from_edge: bool,
    /// Windows moved the appbars or a stopped strip's pause is over (`helper_proc`): posts a reconcile to the set's thread.
    moved: fn(),
}

impl Appbars {
    pub(crate) const fn new(from_edge: bool, moved: fn()) -> Self {
        Appbars { strips: Mutex::new(Vec::new()), from_edge, moved }
    }

    fn lock(&self) -> MutexGuard<'_, Vec<(String, RECT)>> {
        self.strips.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Every strip the set stands on.
    pub(crate) fn strips(&self) -> Vec<RECT> {
        self.lock().iter().map(|&(_, r)| r).collect()
    }

    /// Every strip with its registration key.
    pub(crate) fn keyed_strips(&self) -> Vec<(String, RECT)> {
        self.lock().clone()
    }

    pub(crate) fn clear(&self) {
        self.lock().clear();
    }

    /// `key`'s strip, or none, published before the appbar call that moves the work area: a place or a notch refresh while
    /// the call is in progress (its broadcast can come inside it) then reads the strip with the new work area, not the old one.
    fn publish(&self, key: &str, strip: Option<RECT>) {
        let mut strips = self.lock();
        // The notch's set keeps the strip before it too until `keep` ends: a bar placed before Windows has moved the work area is
        // given back the one it still ends at (notch_strip.rs `give_back`), instead of standing that strip off its edge.
        if !self.from_edge {
            strips.retain(|(l, _)| l != key);
        }
        strips.extend(strip.map(|s| (key.to_owned(), s)));
    }
}

/// The notch applied the bar (bar.rs `taskbar_apply`): whether it keeps a strip (`docked`: docked, or Keep room for the bar on), the
/// strip's height in CSS px, and its edge. The appbars follow.
pub(crate) fn wish(docked: bool, band_css: f64, top: bool) {
    *WISH.lock().unwrap_or_else(|e| e.into_inner()) = (docked, band_css, top);
    refresh();
}

/// The appbars are brought in line on the taskbar thread, if it runs. Any thread: it only posts.
pub(crate) fn refresh() {
    super::post_to_thread(super::REAPPBAR, ASK);
    // The bars came, went, moved edge or grew: a notch strip on a bar's edge steps aside or comes back (notch_strip.rs).
    crate::notch_strip::refresh();
}

/// How many reconcile passes (or clears) the taskbar's appbars have completed.
pub(crate) fn revision() -> u64 {
    REVISION.load(Ordering::SeqCst)
}

/// Asks the taskbar's appbars to re-query their strips and wake `notch_strip` once that pass finishes. False while the taskbar thread is off.
pub(crate) fn reposition() -> bool {
    WAKE_NOTCH.store(true, Ordering::SeqCst);
    if super::post_to_thread(super::REAPPBAR, ASK | FORCE) {
        true
    } else {
        WAKE_NOTCH.store(false, Ordering::SeqCst);
        false
    }
}

/// The monitor of every bar there is, whether it reserves a strip or not.
pub(crate) fn bar_monitors() -> Vec<RECT> {
    screens::all().into_iter().filter_map(|(_, hwnd)| display::monitor_rect(HMONITOR(tasks::monitor_of(HWND(hwnd as _)) as _)).map(|(m, _)| m)).collect()
}

/// Whether the bars keep the padding off their edge (notch_strip.rs `wants`): they reserve a strip there (docked, or Keep room for
/// the bar on), or have Auto-hide on, which leaves the whole edge to the windows.
pub(crate) fn keeps_edge() -> bool {
    WISH.lock().unwrap_or_else(|e| e.into_inner()).0 || front::auto_hide()
}

/// The flags a reconcile runs with: `flags` and what an earlier one still `owed`. And what it owes after: an Explorer restart's
/// RENEW that found the calls not reaching Explorer yet, while it holds registrations to renew, waits for a reconcile that reaches it.
pub(crate) fn with_owed(flags: usize, owed: usize, reachable: bool, held: bool) -> (usize, usize) {
    let flags = flags | owed;
    (flags, if flags & RENEW != 0 && !reachable && held { RENEW } else { 0 })
}

thread_local! {
    /// The RENEW still owed on this thread (`with_owed`).
    static OWED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    /// The registered helpers, on the taskbar thread. Taken out while `reconcile` works, never borrowed across an appbar call.
    static REGS: RefCell<Vec<Reg>> = const { RefCell::new(Vec::new()) };
}

/// One appbar's registration.
struct Reg {
    key: String,
    helper: HWND,
    /// Its monitor, band in px and edge when its strip was last asked for.
    monitor: RECT,
    band: i32,
    edge: Edge,
    held: Held,
}

/// A bar's strip as last asked of Windows and as Windows set it, and when it was set lately.
#[derive(Default)]
struct Held {
    /// The settled answer last passed to `ABM_SETPOS`; none on a new or renewed registration.
    asked: Option<RECT>,
    /// What Windows set (`ABM_SETPOS`): the strip published and stood on.
    strip: RECT,
    /// When the strip was set within the last `BURST`, since the bar last changed.
    sets: Vec<Instant>,
    /// When it was set `BURST_SETS` times within `BURST`: set no more for `PAUSE` or until the bar changes.
    stopped: Option<Instant>,
}

impl Held {
    /// Sets `settled`, Windows' answer settled to the bar's height, with `set` (`ABM_SETPOS`, which gives back what Windows
    /// set), unless it equals the answer last set. Never compared with what Windows set: when Windows sets another rect than the
    /// one it is given (Windows 10 may), every notification would set the strip again and move the work area. True when this
    /// call stopped the bar.
    fn place(&mut self, settled: RECT, now: Instant, set: impl FnOnce(RECT) -> RECT) -> bool {
        if self.asked == Some(settled) || self.stopped.is_some_and(|at| now.duration_since(at) < PAUSE) {
            return false;
        }
        self.stopped = None;
        self.sets.retain(|&t| now.duration_since(t) < BURST);
        if self.sets.len() >= BURST_SETS {
            self.stopped = Some(now);
            return true;
        }
        self.sets.push(now);
        self.asked = Some(settled);
        self.strip = set(settled);
        false
    }

    /// The bar's monitor, height or edge changed: its strip may be set again. Any other settings change removes the
    /// registration, and Explorer's restart renews it: both start afresh (`Held::default`).
    fn changed(&mut self) {
        self.sets.clear();
        self.stopped = None;
    }
}

/// Brings the appbars in line with the bars, their settings and Explorer, with `REAPPBAR`'s `flags`. The taskbar thread only;
/// false when explorer's lock is taken, and nothing was done.
pub(super) fn reconcile(app: &AppHandle, flags: usize) -> bool {
    explorer::try_locked(|hiding| reconcile_locked(app, flags, hiding)).is_some()
}

fn reconcile_locked(app: &AppHandle, flags: usize, hiding: bool) {
    let reachable = explorer::appbar_reachable();
    let (docked, band_css, top) = *WISH.lock().unwrap_or_else(|e| e.into_inner());
    let wanted = reserves(docked, front::auto_hide(), reachable) && hiding;
    let mut bars: Vec<(String, RECT, i32)> = screens::all()
        .into_iter()
        .filter_map(|(label, hwnd)| {
            let hwnd = HWND(hwnd as _);
            let (monitor, _) = display::monitor_rect(HMONITOR(tasks::monitor_of(hwnd) as _))?;
            // The band as drawn: Windows' Text size makes the page's px bigger too (text_scale.rs).
            Some((label, monitor, band_px(band_css * crate::text_scale::get(), unsafe { GetDpiForWindow(hwnd) })))
        })
        .collect();
    one_per_monitor(&mut bars);
    let edge = if top { Edge::Top } else { Edge::Bottom };
    // Not wanted: no bar keeps its registration.
    let wants: Vec<Want> = bars.into_iter().filter(|_| wanted).map(|(key, monitor, band)| Want { key, monitor, band, edge }).collect();
    // The bars stand on their strips, and the notch reads the monitors again; a notch strip on the bar's edge steps aside or back.
    let changed = BARS.keep(explorer::appbars_path().as_deref(), &wants, flags, reachable);
    REVISION.fetch_add(1, Ordering::SeqCst);
    let wake = WAKE_NOTCH.swap(false, Ordering::SeqCst);
    if changed {
        bar::work_area_changed(app);
    }
    if changed || wake {
        crate::notch_strip::refresh();
    }
}

impl Appbars {
    /// Brings this thread's registrations in line with `wanted`, with `REAPPBAR`'s `flags`, under explorer's lock. `record` lists
    /// every registration, written before each one. `reachable`: the calls reach Explorer; while they do not, nothing is registered
    /// or removed. True when a strip changed.
    pub(crate) fn keep(&self, record: Option<&Path>, wanted: &[Want], flags: usize, reachable: bool) -> bool {
        // A record gone while helpers are held was removed by a restore (another process's, or this one's Off), with them.
        let listed = record.is_some_and(Path::exists);
        let before = self.lock().clone();
        let mut regs = REGS.take();
        let held = regs.len();
        let (flags, owed) = with_owed(flags, OWED.take(), reachable, held > 0);
        OWED.set(owed);
        regs.retain(|reg| {
            let present = wanted.iter().any(|w| w.key == reg.key);
            let remove = !listed || step(present, true, reachable) == Step::Remove;
            if remove {
                // Never while another program's Shell_TrayWnd is first: the removal would reach it.
                if reachable {
                    self.publish(&reg.key, None);
                    call(reg.helper, ABM_REMOVE, RECT::default(), reg.edge);
                }
                let _ = unsafe { DestroyWindow(reg.helper) };
            }
            !remove
        });
        let mut dirty = regs.len() != held;
        let mut fresh: Vec<Reg> = Vec::new();
        for w in wanted {
            if regs.iter().any(|r| r.key == w.key) || step(true, false, reachable) != Step::Register {
                continue;
            }
            if let Some(helper) = helper(strip_for(w.monitor, w.band, w.edge), self.moved) {
                fresh.push(Reg { key: w.key.clone(), helper, monitor: w.monitor, band: w.band, edge: w.edge, held: Held::default() });
            }
        }
        // The record first, with every helper, so no registration is ever missing from it.
        if !fresh.is_empty() {
            let all: Vec<isize> = regs.iter().chain(&fresh).map(|r| r.helper.0 as isize).collect();
            let written = match record {
                Some(p) => crate::write_atomic(p, format_hwnds(&all).as_bytes()).map_err(|e| e.to_string()),
                None => Err("no folder for it".to_owned()),
            };
            if let Err(e) = written {
                eprintln!("appbar: record not written, no strip reserved: {e}");
                for reg in fresh.drain(..) {
                    let _ = unsafe { DestroyWindow(reg.helper) };
                }
            }
        }
        fresh.retain(|reg| {
            let registered = call(reg.helper, ABM_NEW, RECT::default(), reg.edge).0 != 0;
            if !registered {
                let _ = unsafe { DestroyWindow(reg.helper) };
                dirty = true;
            }
            registered
        });
        let kept = regs.len();
        regs.extend(fresh);
        // Registrations Windows leaves no room for (`edge_band` 0): removed below, never set to an empty strip.
        let mut empty: Vec<usize> = Vec::new();
        for (i, reg) in regs.iter_mut().enumerate() {
            let Some(&Want { monitor, band, edge, .. }) = wanted.iter().find(|w| w.key == reg.key) else { continue };
            // A restarted Explorer registers a kept helper again; FALSE means it was still registered. TRUE: it has no strip
            // there yet, so it is set as a new one.
            let renewed = flags & RENEW != 0 && reachable && i < kept && call(reg.helper, ABM_NEW, RECT::default(), edge).0 != 0;
            let new = i >= kept || renewed;
            let moved = reg.monitor != monitor || reg.band != band || reg.edge != edge;
            // Renewed, Explorer knows no strip for it: set as a new one's.
            if renewed {
                reg.held = Held::default();
            } else if moved {
                reg.held.changed();
            }
            // A new edge is asked for on the kept registration: Windows moves an appbar to the edge its ABM_SETPOS names.
            if !reachable || !(new || moved || flags & (FORCE | RENEW) != 0) {
                continue;
            }
            let answer = call(reg.helper, ABM_QUERYPOS, strip_for(monitor, band, edge), edge).1;
            let height = if self.from_edge { edge_band(answer, monitor, band, edge) } else { band };
            if height <= 0 {
                empty.push(i);
                continue;
            }
            let strip = settle(answer, height, edge);
            let (key, helper) = (&reg.key, reg.helper);
            let stopped = reg.held.place(strip, Instant::now(), |strip| {
                self.publish(key, Some(strip));
                let s = call(helper, ABM_SETPOS, strip, edge).1;
                let _ = unsafe { SetWindowPos(helper, None, s.left, s.top, s.right - s.left, s.bottom - s.top, SWP_NOZORDER | SWP_NOACTIVATE) };
                s
            });
            if stopped {
                // A second past the pause, so the timer never lands inside it. DestroyWindow on the helper kills it.
                let _ = unsafe { SetTimer(Some(reg.helper), PAUSE_TIMER, (PAUSE + Duration::from_secs(1)).as_millis() as u32, None) };
                let (secs, pause, asked, set) = (BURST.as_secs(), PAUSE.as_secs(), reg.held.asked.unwrap_or_default(), reg.held.strip);
                eprintln!(
                    "appbar: {key}'s strip set {BURST_SETS} times in {secs} s, no more for {pause} s or until it changes: \
                     ABM_QUERYPOS {answer:?}, settled {strip:?}, the last ABM_SETPOS of {asked:?} set {set:?}"
                );
            }
            reg.monitor = monitor;
            reg.band = band;
            reg.edge = edge;
        }
        for i in empty.into_iter().rev() {
            let reg = regs.remove(i);
            self.publish(&reg.key, None);
            call(reg.helper, ABM_REMOVE, RECT::default(), reg.edge);
            let _ = unsafe { DestroyWindow(reg.helper) };
            dirty = true;
        }
        // After removals the record holds the helpers left, or goes with the last.
        if let (true, Some(p)) = (dirty, record) {
            let left: Vec<isize> = regs.iter().map(|r| r.helper.0 as isize).collect();
            let _ = if left.is_empty() { std::fs::remove_file(p) } else { crate::write_atomic(p, format_hwnds(&left).as_bytes()) };
        }
        let now: Vec<(String, RECT)> = regs.iter().map(|r| (r.key.clone(), r.held.strip)).collect();
        REGS.set(regs);
        // Against the strips at the start, so the writes `publish` made above still count as a change.
        let changed = before != now;
        *self.lock() = now;
        changed
    }
}

/// `SHAppBarMessage` for a helper on `edge` with `rc`: the answer, and the rect Windows gives back.
fn call(helper: HWND, message: u32, rc: RECT, edge: Edge) -> (usize, RECT) {
    let mut data = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: helper,
        uCallbackMessage: CALLBACK,
        uEdge: edge.abe(),
        rc,
        ..Default::default()
    };
    let answer = unsafe { SHAppBarMessage(message, &mut data) };
    (answer, data.rc)
}

/// A helper window at `strip`: never shown, no taskbar button, never activated. A hidden window reserves (the C1 probe).
/// `moved` is its set's (`helper_proc`).
fn helper(strip: RECT, moved: fn()) -> Option<HWND> {
    unsafe {
        let instance = GetModuleHandleW(None).ok()?;
        CLASS.call_once(|| {
            let class = WNDCLASSW { lpfnWndProc: Some(helper_proc), hInstance: instance.into(), lpszClassName: w!("CrestAppbar"), ..Default::default() };
            if RegisterClassW(&class) == 0 {
                eprintln!("taskbar: appbar class failed: {}", windows::core::Error::from_thread());
            }
        });
        let (width, height) = (strip.right - strip.left, strip.bottom - strip.top);
        let style = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        let hwnd = CreateWindowExW(style, w!("CrestAppbar"), w!(""), WS_POPUP, strip.left, strip.top, width, height, None, None, Some(instance.into()), None)
            .inspect_err(|e| eprintln!("taskbar: appbar window failed: {e}"))
            .ok()?;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, moved as usize as isize);
        Some(hwnd)
    }
}

/// Runs the `moved` of the helper's set, which posts to that set's thread.
fn moved(hwnd: HWND) {
    let f = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) };
    if f != 0 {
        // Only `helper` writes it, with a `fn()`.
        unsafe { std::mem::transmute::<isize, fn()>(f)() };
    }
}

/// Windows moved the appbars or changed its taskbar's state, or a stopped bar's pause is over: every strip is asked for again,
/// posted to the helper's own thread. A full-screen app (ABN_FULLSCREENAPP) is ignored: it covers every appbar anyway, front.rs
/// already hides a bar over one, and the notch has its own rules for it (display.rs).
unsafe extern "system" fn helper_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    // Only `Appbars::keep` destroys a helper (via DestroyWindow, after ABM_REMOVE); ignore external WM_CLOSE (e.g. taskkill).
    if msg == WM_CLOSE {
        return LRESULT(0);
    }
    if msg == WM_TIMER && wparam.0 == PAUSE_TIMER {
        let _ = unsafe { KillTimer(Some(hwnd), PAUSE_TIMER) };
        moved(hwnd);
        return LRESULT(0);
    }
    if msg == CALLBACK {
        if matches!(wparam.0 as u32, ABN_POSCHANGED | ABN_STATECHANGE) {
            moved(hwnd);
        }
        return LRESULT(0);
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// Whether a bar with these settings reserves its strip. `reachable`: appbar calls reach Explorer.
pub(crate) fn reserves(docked: bool, auto_hide: bool, reachable: bool) -> bool {
    docked && !auto_hide && reachable
}

/// What to do with a bar's registration.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Step {
    Register,
    Remove,
    Keep,
    Leave,
}

/// The step from what is wanted to what is registered. While the calls would reach another program nothing changes: a
/// registration is kept (and stays in the record), and none is made.
pub(crate) fn step(wanted: bool, registered: bool, reachable: bool) -> Step {
    match (reachable, wanted, registered) {
        (false, _, true) | (true, true, true) => Step::Keep,
        (false, _, false) | (true, false, false) => Step::Leave,
        (true, true, false) => Step::Register,
        (true, false, true) => Step::Remove,
    }
}

/// Keeps the first bar of each monitor (`screens::all` lists the primary first). An unplugged monitor's bar sits on the monitor
/// Windows moved its window to until `screens` takes it down: it counts as gone, so it never stacks a second strip there.
pub(crate) fn one_per_monitor(bars: &mut Vec<(String, RECT, i32)>) {
    let mut seen = Vec::new();
    bars.retain(|(_, monitor, _)| {
        let first = !seen.contains(monitor);
        seen.push(*monitor);
        first
    });
}

/// The bar's height in physical px on a monitor of this dpi.
pub(crate) fn band_px(height_css: f64, dpi: u32) -> i32 {
    (height_css * dpi as f64 / 96.0).round() as i32
}

/// The strip asked of Windows: `band` px in from `edge` across the whole monitor.
pub(crate) fn strip_for(monitor: RECT, band: i32, edge: Edge) -> RECT {
    match edge {
        Edge::Left => RECT { right: monitor.left + band, ..monitor },
        Edge::Top => RECT { bottom: monitor.top + band, ..monitor },
        Edge::Right => RECT { left: monitor.right - band, ..monitor },
        Edge::Bottom => RECT { top: monitor.bottom - band, ..monitor },
    }
}

/// The strip taken from Windows' answer: its outer edge and cross span (narrowed by perpendicular appbars, moved in past
/// another one on the same edge), with the strip's own thickness.
pub(crate) fn settle(answer: RECT, band: i32, edge: Edge) -> RECT {
    match edge {
        Edge::Left => RECT { right: answer.left + band, ..answer },
        Edge::Top => RECT { bottom: answer.top + band, ..answer },
        Edge::Right => RECT { left: answer.right - band, ..answer },
        Edge::Bottom => RECT { top: answer.bottom - band, ..answer },
    }
}

/// The thickness left of a strip reaching `band` px in from `edge` once Windows has moved it in past the appbars already
/// there (Windows' taskbar): it ends where it would have ended, and is empty when they reach as far.
pub(crate) fn edge_band(answer: RECT, monitor: RECT, band: i32, edge: Edge) -> i32 {
    match edge {
        Edge::Left => monitor.left + band - answer.left,
        Edge::Top => monitor.top + band - answer.top,
        Edge::Right => answer.right - (monitor.right - band),
        Edge::Bottom => answer.bottom - (monitor.bottom - band),
    }
    .max(0)
}

/// The record's text: one decimal handle per line.
pub(crate) fn format_hwnds(hwnds: &[isize]) -> String {
    hwnds.iter().map(|h| format!("{h}\n")).collect()
}

/// The record's handles; blank, unreadable and null lines are skipped.
pub(crate) fn parse_hwnds(text: &str) -> Vec<isize> {
    text.lines().filter_map(|l| l.trim().parse::<isize>().ok()).filter(|&h| h != 0).collect()
}

/// Whether a docked bar can reserve its strip now: another program's `Shell_TrayWnd` first keeps it floating. The settings only;
/// window lookups, never a wait.
#[tauri::command]
pub fn taskbar_reserve_reachable() -> bool {
    explorer::appbar_reachable()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notch_strip;

    #[test]
    fn only_a_docked_bar_without_auto_hide_reserves_and_only_through_explorer() {
        assert!(reserves(true, false, true));
        assert!(!reserves(true, true, true)); // an auto-hide bar reserves nothing, as in Windows
        assert!(!reserves(false, false, true)); // floating, capsule and tiles float over the windows
        assert!(!reserves(true, false, false)); // another program's Shell_TrayWnd first (lumabar)
    }

    #[test]
    fn a_registration_changes_only_while_explorer_hears_it() {
        assert_eq!(step(true, false, true), Step::Register);
        assert_eq!(step(true, true, true), Step::Keep);
        assert_eq!(step(false, true, true), Step::Remove);
        assert_eq!(step(false, false, true), Step::Leave);
        assert_eq!(step(false, true, false), Step::Keep); // a removal would reach another program: kept, and in the record
        assert_eq!(step(true, false, false), Step::Leave);
    }

    #[test]
    fn the_strip_is_the_bars_height_at_the_monitors_bottom_in_physical_px() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        assert_eq!(band_px(44.0, 96), 44);
        assert_eq!(band_px(44.0, 192), 88);
        assert_eq!(band_px(44.0, 144), 66);
        assert_eq!(band_px(40.0, 120), 50);
        assert_eq!(strip_for(r(0, 0, 3840, 2160), 88, Edge::Bottom), r(0, 2072, 3840, 2160));
        assert_eq!(strip_for(r(-1920, 0, 0, 1080), 44, Edge::Bottom), r(-1920, 1036, 0, 1080)); // a monitor left of the primary
        assert_eq!(settle(r(64, 1036, 1920, 1080), 44, Edge::Bottom), r(64, 1036, 1920, 1080)); // narrowed by a side appbar
        assert_eq!(settle(r(0, 900, 1920, 1036), 44, Edge::Bottom), r(0, 992, 1920, 1036)); // above another bottom appbar: Windows' bottom, the bar's height
    }

    #[test]
    fn a_strip_counted_from_the_edge_ends_where_it_would_without_the_taskbar() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let monitor = r(0, 0, 1920, 1080);
        assert_eq!(edge_band(r(0, 0, 1920, 78), monitor, 78, Edge::Top), 78); // nothing on the top edge yet
        assert_eq!(edge_band(r(0, 48, 1920, 126), monitor, 78, Edge::Top), 30); // under a 48 px taskbar: the rest down to 78
        assert_eq!(settle(r(0, 48, 1920, 126), 30, Edge::Top), r(0, 48, 1920, 78));
        assert_eq!(edge_band(r(0, 100, 1920, 178), monitor, 78, Edge::Top), 0); // other appbars reach further: nothing left to keep
        assert_eq!(edge_band(r(0, 954, 1920, 1032), monitor, 78, Edge::Bottom), 30); // over a 48 px taskbar at the bottom
        assert_eq!(edge_band(r(0, 1080, 1920, 1140), r(0, 1080, 1920, 2160), 60, Edge::Top), 60); // a monitor below the primary
    }

    #[test]
    fn side_strips_measure_and_settle_from_the_left_and_right_edges() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let monitor = r(-1920, 0, 0, 1080);
        assert_eq!(strip_for(monitor, 16, Edge::Left), r(-1920, 0, -1904, 1080));
        assert_eq!(strip_for(monitor, 16, Edge::Right), r(-16, 0, 0, 1080));
        assert_eq!(settle(r(-1920, 20, -1800, 1032), 16, Edge::Left), r(-1920, 20, -1904, 1032));
        assert_eq!(settle(r(-100, 20, 0, 1032), 16, Edge::Right), r(-16, 20, 0, 1032));
        // An external 10 px left appbar leaves 6 px; a 24 px one leaves nothing.
        assert_eq!(edge_band(r(-1910, 0, -1894, 1080), monitor, 16, Edge::Left), 6);
        assert_eq!(edge_band(r(-1896, 0, -1880, 1080), monitor, 16, Edge::Left), 0);
        assert_eq!(edge_band(r(-26, 0, -10, 1080), monitor, 16, Edge::Right), 6);
        assert_eq!(edge_band(r(-40, 0, -24, 1080), monitor, 16, Edge::Right), 0);
    }

    #[test]
    fn an_explorer_restart_heard_before_explorer_answers_renews_once_it_does() {
        // TaskbarCreated while the calls do not reach Explorer yet: the renew waits, with registrations to renew.
        assert_eq!(with_owed(ASK | RENEW, 0, false, true), (ASK | RENEW, RENEW));
        // the next reconcile, for whatever reason, renews
        assert_eq!(with_owed(ASK, RENEW, false, true), (ASK | RENEW, RENEW)); // still not reachable: still owed
        assert_eq!(with_owed(ASK, RENEW, true, true), (ASK | RENEW, 0));
        assert_eq!(with_owed(ASK | RENEW, 0, false, false), (ASK | RENEW, 0)); // nothing registered, nothing to renew
        assert_eq!(with_owed(ASK, 0, false, true), (ASK, 0));
    }

    #[test]
    fn a_top_strip_is_the_bars_height_at_the_monitors_top() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        assert_eq!(strip_for(r(0, 0, 1920, 1080), 44, Edge::Top), r(0, 0, 1920, 44));
        assert_eq!(strip_for(r(0, -1080, 1920, 0), 44, Edge::Top), r(0, -1080, 1920, -1036)); // a monitor above the primary
        assert_eq!(settle(r(64, 0, 1920, 44), 44, Edge::Top), r(64, 0, 1920, 44)); // narrowed by a side appbar
        assert_eq!(settle(r(0, 48, 1920, 200), 44, Edge::Top), r(0, 48, 1920, 92)); // under another top appbar: Windows' top, the bar's height
    }

    #[test]
    fn a_notch_strip_that_changes_is_given_back_where_it_was_and_where_it_goes() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let monitor = r(0, 0, 1920, 1080);
        let (old, new) = (r(0, 1068, 1920, 1080), r(0, 1060, 1920, 1080)); // the padding from 12 to 20 px, under a floating bar
        let notch = Appbars::new(true, || {});
        notch.publish("bottom", Some(old));
        notch.publish("bottom", Some(new));
        // A bar placed now, before or after Windows moves the work area, stands on the screen's edge either way.
        assert_eq!(notch_strip::give_back(monitor, r(0, 0, 1920, 1068), &notch.strips()), monitor);
        assert_eq!(notch_strip::give_back(monitor, r(0, 0, 1920, 1060), &notch.strips()), monitor);
        // The same while it goes for good.
        notch.publish("bottom", None);
        assert_eq!(notch_strip::give_back(monitor, r(0, 0, 1920, 1060), &notch.strips()), monitor);
        // A reserving bar stands on one strip, the last.
        let bars = Appbars::new(false, || {});
        bars.publish("taskbar", Some(old));
        bars.publish("taskbar", Some(new));
        assert_eq!(bars.strips(), vec![new]);
    }

    /// `Held::place` with a Windows that sets `windows(asked)`: whether `ABM_SETPOS` was called, and whether the bar stopped.
    fn place(held: &mut Held, settled: RECT, at: Instant, windows: fn(RECT) -> RECT) -> (bool, bool) {
        let mut set = false;
        let stopped = held.place(settled, at, |s| {
            set = true;
            windows(s)
        });
        (set, stopped)
    }

    #[test]
    fn an_answer_equal_to_the_strip_last_asked_for_is_not_set_again_whatever_windows_set() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let t = Instant::now();
        let moved_down = |s: RECT| RECT { top: s.top + 1, ..s }; // a Windows that sets a rect other than the one it is given
        let mut held = Held::default();
        let answer = settle(r(0, 1036, 1920, 1080), 44, Edge::Bottom);
        assert_eq!(place(&mut held, answer, t, moved_down), (true, false)); // a new registration is set
        assert_eq!(held.strip, r(0, 1037, 1920, 1080)); // what Windows set is the strip held
        // ABN_POSCHANGED, and ABM_QUERYPOS repeats its first answer: not set again, the work area stays
        assert_eq!(place(&mut held, answer, t + Duration::from_secs(1), moved_down), (false, false));
        assert_eq!(place(&mut held, answer, t + Duration::from_secs(2), moved_down), (false, false));
        assert_eq!(held.strip, r(0, 1037, 1920, 1080));
        // another appbar came on the bottom edge: the new answer is set
        assert_eq!(place(&mut held, r(0, 992, 1920, 1036), t + Duration::from_secs(3), moved_down), (true, false));
        assert_eq!(held.strip, r(0, 993, 1920, 1036));
    }

    #[test]
    fn a_strip_set_again_and_again_is_set_no_more_until_the_bar_changes() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let same = |s: RECT| s;
        let t = Instant::now();
        let ms = |n: u64| t + Duration::from_millis(n);
        let (a, b) = (r(0, 1036, 1920, 1080), r(0, 1035, 1920, 1079)); // two appbars answering each other
        let mut held = Held::default();
        for i in 0..BURST_SETS as u64 {
            assert_eq!(place(&mut held, if i % 2 == 0 { a } else { b }, ms(100 * i), same), (true, false));
        }
        assert_eq!(held.strip, b);
        assert_eq!(place(&mut held, a, ms(500), same), (false, true)); // one more within BURST: stopped, and told once
        assert_eq!(place(&mut held, b, ms(600), same), (false, false));
        assert_eq!(place(&mut held, a, ms(60_000), same), (false, false)); // 59.5 s after, still stopped
        assert_eq!(held.strip, b); // the bar stays on the last strip Windows set
        held.changed(); // its monitor, height or edge changed
        assert_eq!(place(&mut held, a, ms(61_000), same), (true, false));
        // A new or renewed registration starts afresh
        let mut held = Held::default();
        assert_eq!(place(&mut held, a, ms(61_000), same), (true, false));
    }

    #[test]
    fn a_stopped_strip_is_set_again_once_the_pause_is_over() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let same = |s: RECT| s;
        let t = Instant::now();
        let (a, b) = (r(0, 1036, 1920, 1080), r(0, 1035, 1920, 1079)); // two appbars answering each other
        let mut held = Held::default();
        for i in 0..BURST_SETS as u32 {
            assert_eq!(place(&mut held, if i % 2 == 0 { a } else { b }, t + Duration::from_millis(100) * i, same), (true, false));
        }
        let stop = t + Duration::from_millis(500);
        assert_eq!(place(&mut held, a, stop, same), (false, true));
        assert_eq!(place(&mut held, a, stop + PAUSE - Duration::from_millis(1), same), (false, false)); // still paused
        // the pause is over: what set it again and again may be gone, and the strip is asked for once more
        assert_eq!(place(&mut held, a, stop + PAUSE, same), (true, false));
        assert_eq!(held.strip, a);
    }

    #[test]
    fn strips_set_seconds_apart_are_never_stopped() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let same = |s: RECT| s;
        let t = Instant::now();
        let (a, b) = (r(0, 1036, 1920, 1080), r(0, 992, 1920, 1036)); // an appbar coming and going on the same edge
        let mut held = Held::default();
        for i in 0..12u64 {
            assert_eq!(place(&mut held, if i % 2 == 0 { a } else { b }, t + Duration::from_secs(3 * i), same), (true, false));
        }
    }

    #[test]
    fn the_registrations_record_round_trips_and_skips_what_it_cannot_read() {
        assert_eq!(format_hwnds(&[4660, 22136]), "4660\n22136\n");
        assert_eq!(parse_hwnds(&format_hwnds(&[4660, 22136])), vec![4660, 22136]);
        assert_eq!(parse_hwnds("12\n\nx\n0\n 7 \n"), vec![12, 7]); // blank, text and null lines skipped
        assert!(parse_hwnds("").is_empty());
    }

    #[test]
    fn a_bar_on_a_monitor_already_listed_counts_as_gone() {
        let primary = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };
        let right = RECT { left: 1920, top: 0, right: 3840, bottom: 1080 };
        let mut bars = vec![("taskbar".to_owned(), primary, 44), ("taskbar-1".to_owned(), right, 44)];
        one_per_monitor(&mut bars);
        assert_eq!(bars.len(), 2);
        bars[1].1 = primary; // its monitor unplugged: Windows moved the window onto the primary
        one_per_monitor(&mut bars);
        assert_eq!(bars, vec![("taskbar".to_owned(), primary, 44)]); // the primary's own bar, listed first, keeps the strip
    }
}
