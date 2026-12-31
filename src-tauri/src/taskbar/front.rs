//! The window in front of each bar's monitor, read by the display poll every 400 ms (display.rs `spawn`).
//!
//! Only that window counts, never one behind it: the app in front when it is on that monitor (a dialog counts as its app); none
//! on the monitor where the pointer was when the desktop came to the front; otherwise the monitor's frontmost window that has a
//! button and is not minimized. Start, search, the quick settings, the notification centre, the calendar and Crest's own
//! windows have no button: while one of them is in front, the rule keeps the foreground that came before it (`Seen`), so it
//! leaves every bar as it was. The poll's foreground is never a bar, so a click on a bar never counts either.
//!
//! Each bar hides over a full-screen app in front of its own monitor (`screens::set_fullscreen`). While "hide when a window
//! touches it" is on (`taskbar_auto_hide`), each bar is also sent that window's frame in its CSS px when it changes
//! (`taskbar://front`): the page knows the bar's shape and decides whether the frame touches it. A bar the pointer could not
//! bring back is sent none, so it never slides away (`stays_up`): one whose work area ends above its monitor's bottom edge,
//! or with another monitor below it, and the same at the top for a bar there (every rect `flip`ped, so the rules read the top
//! edge as the bottom). Crest's own reserved strip (reserve.rs) is left out of that edge (`own_band_off`): it is
//! the bar's, and auto-hide turned on removes it. The settings say when a bar stays up (`taskbar_slide_blocked`). While the
//! option is on, each bar is also told when one of Windows' own surfaces holds it up (`taskbar://hold`, `held`): Start, Win+X,
//! the calendar, the notification centre, an app's tray menu.
//!
//! On the display poll's thread: Win32 reads only, and no lock held across `set_fullscreen` or an emit.

use std::cell::Cell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};

use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, MonitorFromPoint, HDC, HMONITOR, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, GetWindowRect, IsIconic, GA_ROOTOWNER};

use super::{input, reserve, screens, search, start, tasks};
use crate::display;

/// "Hide when a window touches it" is on. The notch applies it, as it does the bar's other settings (`taskbar_auto_hide`).
static AUTO_HIDE: AtomicBool = AtomicBool::new(false);
/// With it, "only on the screen in use": the other monitors' bars stay up (`may_slide`, #97).
static ACTIVE_ONLY: AtomicBool = AtomicBool::new(false);
/// Hidden whatever window is in front, while AUTO_HIDE is on (`slide_frame`, #185).
static ALWAYS: AtomicBool = AtomicBool::new(false);
/// What each bar was last sent, by label (`taskbar_front`). Held only to read or write it, never across an emit.
static SENT: LazyLock<Mutex<HashMap<String, Option<Rect>>>> = LazyLock::new(Mutex::default);
/// What the bars were last sent as `taskbar://hold`; false again once the option is off.
static HELD: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// What the rule keeps between polls (`Seen`), on the display poll's thread, the only one that polls.
    static SEEN: Cell<Seen> = const { Cell::new(Seen { fg: None, desktop_on: None }) };
}

/// A window's frame in a bar window's CSS px, from that window's top-left.
#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
pub struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// The foreground window as the rule sees it; Screen Time reads the app in front the same way (screentime.rs).
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Fg {
    /// The desktop (`display::is_desktop`), which spans every monitor.
    Desktop,
    /// The listed window it stands for: itself, or the app whose dialog it is.
    Listed(isize),
    /// Anything without a button: a Crest window, Start and the other shell flyouts, a tool window.
    Other,
}

impl Fg {
    pub(crate) fn of(hwnd: HWND, own: u32) -> Fg {
        if display::is_desktop(hwnd) {
            return Fg::Desktop;
        }
        if tasks::listable(hwnd, own) {
            return Fg::Listed(hwnd.0 as isize);
        }
        // A dialog stands for the app that has the button, as for the bars' mark of the window in front (tasks.rs `active_of`).
        let owner = unsafe { GetAncestor(hwnd, GA_ROOTOWNER) };
        if tasks::listable(owner, own) { Fg::Listed(owner.0 as isize) } else { Fg::Other }
    }
}

/// What the rule keeps between polls: the last foreground that was not `Other`, and the monitor the pointer was on when the
/// desktop came to the front.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
struct Seen {
    fg: Option<Fg>,
    desktop_on: Option<isize>,
}

impl Seen {
    /// After a poll that finds `now` in front with the pointer on `pointer`. A surface without a button keeps what came before
    /// it; the desktop takes the pointer's monitor as it comes to the front, and keeps it through such surfaces until an app
    /// comes to the front.
    fn next(self, now: Fg, pointer: Option<isize>) -> Seen {
        match now {
            Fg::Other => self,
            Fg::Desktop if self.fg == Some(Fg::Desktop) => self,
            Fg::Desktop => Seen { fg: Some(now), desktop_on: pointer },
            Fg::Listed(_) => Seen { fg: Some(now), desktop_on: None },
        }
    }
}

/// The window in front of a monitor for the foreground the rule keeps: the app when it is on this monitor (`fg_here`); none on
/// the monitor where the desktop came to the front (`desktop_here`), since the desktop spans them all; otherwise the first of
/// `stack`, this monitor's windows with a button and not minimized, front to back.
fn front(fg: Fg, fg_here: bool, desktop_here: bool, stack: &[isize]) -> Option<isize> {
    match fg {
        Fg::Listed(id) if fg_here => Some(id),
        Fg::Desktop if desktop_here => None,
        _ => stack.first().copied(),
    }
}

/// Whether a bar may slide away while a window touches it. With "only on the screen in use" on (`ACTIVE_ONLY`, #97), only the
/// bar of the monitor where the app in front is (`listed_here`); the other bars stay, and over a full-screen app each bar
/// still hides (`screens::set_fullscreen`).
fn may_slide(active_only: bool, fg: Fg, listed_here: bool) -> bool {
    !active_only || matches!(fg, Fg::Listed(_)) && listed_here
}

/// Windows' own surfaces hold the bars up, as their own menus do: Start while it shows, or a window in front with no button
/// (`other`) that is not Crest's, such as Win+X, the calendar, the notification centre or an app's tray menu.
fn held(start_open: bool, other: bool, crest: bool) -> bool {
    start_open || (other && !crest)
}

/// Whether a window in front with no button (`other`) holds the bars: not when it belongs to the app in front (`same_app`), whose
/// context menu it then is (#187: Telegram's lifted the bar), unless it came while the pointer was on a bar (`from_bar`), as that
/// app's tray menu does. Pure.
fn holds_other(other: bool, same_app: bool, from_bar: bool) -> bool {
    other && (!same_app || from_bar)
}

/// Whether the window with no button in front (`now`, None when there is none) came while the pointer was on a bar, as it was at
/// the first poll that saw it; `first` keeps that window and the answer between polls.
fn from_bar_at_first(first: &mut Option<(isize, bool)>, now: Option<isize>, pointer_on_bar: bool) -> bool {
    let Some(hwnd) = now else {
        *first = None;
        return false;
    };
    match *first {
        Some((seen, from)) if seen == hwnd => from,
        _ => {
            *first = Some((hwnd, pointer_on_bar));
            pointer_on_bar
        }
    }
}

/// The window with no button in front, and whether the pointer was on a bar when it came (`from_bar_at_first`).
static FIRST_OTHER: Mutex<Option<(isize, bool)>> = Mutex::new(None);

/// Prefer the known shell panel over a stale foreground or pointer during a Start transition.
fn start_monitor(open: bool, panel: impl FnOnce() -> Option<isize>, fallback: impl FnOnce() -> Option<isize>) -> Option<isize> {
    if open { panel().or_else(fallback) } else { None }
}

/// A bar hides over a full-screen app in front of its monitor, except while Start shows on that monitor (`start_on`): Start
/// brings Windows' taskbar up over a maximized window or a game, and the bar comes up with it. Once up it stays while it is
/// being used (`kept`), or a click on it, which closes Start, would hide it before the click lands (#131).
fn hides(full: bool, start_on: Option<isize>, monitor: isize, kept: bool) -> bool {
    full && start_on != Some(monitor) && !kept
}

/// A bar that is up over a full-screen app (`up`) stays while the pointer is on it or one of Crest's windows (its menus and
/// panels) is in front. One that was hidden is not brought back by the pointer alone, which reaches the bottom of a game too.
fn kept(up: bool, pointer_on: bool, crest_front: bool) -> bool {
    up && (pointer_on || crest_front)
}

/// The bars up over a full-screen app at the last poll, by label (`kept`).
static UP_OVER_FULL: LazyLock<Mutex<Vec<String>>> = LazyLock::new(|| Mutex::new(Vec::new()));

/// Whether the pointer is on this bar's window.
fn pointer_on(bar: HWND) -> bool {
    let (mut point, mut rect) = (POINT::default(), RECT::default());
    let read = unsafe { GetCursorPos(&mut point).is_ok() && GetWindowRect(bar, &mut rect).is_ok() };
    read && point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
}

/// Another monitor shares part of this one's bottom edge: there the pointer passes on to it instead of stopping at the edge,
/// so a bar that slid away could not be brought back.
fn below(monitor: RECT, all: &[RECT]) -> bool {
    all.iter().any(|o| o.top == monitor.bottom && o.left < monitor.right && o.right > monitor.left)
}

/// The pointer could not bring a bar on this monitor back, so it never slides away. The bar's window stands on the work
/// area's bottom: where that ends above the monitor's bottom edge (another appbar there, or a band Windows' taskbar still
/// keeps), the strip that brings it back floats above the edge, where the pointer does not stop; and with another monitor
/// below (`below`) the pointer passes on to it.
fn stays_up(monitor: RECT, work: RECT, all: &[RECT]) -> bool {
    work.bottom < monitor.bottom || below(monitor, all)
}

/// The work area with Crest's own reserved strip given back: the first of `strips` that starts at its bottom and overlaps it
/// sideways moves the bottom down to the strip's. Another program's band below Crest's still ends it above the edge.
fn own_band_off(work: RECT, strips: &[RECT]) -> RECT {
    match strips.iter().find(|s| s.top == work.bottom && s.left < work.right && s.right > work.left) {
        Some(s) => RECT { bottom: s.bottom, ..work },
        None => work,
    }
}

/// A rect mirrored top to bottom for a bar on the top edge, so the bottom edge's rules (`below`, `stays_up`, `own_band_off`)
/// read its top edge; as it is otherwise.
fn flip(top: bool, r: RECT) -> RECT {
    if top { RECT { top: -r.bottom, bottom: -r.top, ..r } } else { r }
}

/// How many of `monitors`, each bar's monitor and work area, keep their bar up (`stays_up`) among `all` the monitors.
fn blocked_count(monitors: &[(RECT, RECT)], all: &[RECT]) -> usize {
    monitors.iter().filter(|&&(monitor, work)| stays_up(monitor, work, all)).count()
}

/// A frame in physical px as the bar window's CSS px: from the window's top-left `origin`, at `scale` (its DPI / 96).
fn in_bar(frame: RECT, (x, y): (i32, i32), scale: f64) -> Rect {
    // From `a` to `b`, in CSS px.
    let css = |a: i32, b: i32| (f64::from(b) - f64::from(a)) / scale;
    Rect { x: css(x, frame.left), y: css(y, frame.top), w: css(frame.left, frame.right), h: css(frame.top, frame.bottom) }
}

/// Every bar's full screen and, while the option is on, the frame of the window in front of its monitor, from one read of the
/// windows (display.rs `spawn`, every 400 ms). `foreground` is the window in front as the notch's rules read it, never a bar;
/// `raw` is the one Windows says is in front, which may be a bar or null.
pub(crate) fn poll(app: &AppHandle, raw: HWND, foreground: HWND) {
    let bars = screens::all();
    if bars.is_empty() {
        // The bars are off: what came before them is forgotten, and the hold, so bars built later hear it on its next change.
        SEEN.set(Seen::default());
        HELD.store(false, Ordering::SeqCst);
        return;
    }
    input::poll(raw);
    let own = unsafe { GetCurrentProcessId() };
    let seen = SEEN.get().next(Fg::of(foreground, own), pointer_monitor());
    SEEN.set(seen);
    // Before any app or the desktop has been in front, `front` falls back to each monitor's top window.
    let fg = seen.fg.unwrap_or(Fg::Other);
    let fg_on = tasks::monitor_of(foreground);
    // The app a dialog stands for is in front on its own window's monitor, whose bar marks it as in front (tasks.rs `for_monitor`).
    let listed_on = match fg {
        Fg::Listed(id) => tasks::monitor_of(HWND(id as _)),
        _ => fg_on,
    };
    // Windows says it of the foreground only.
    let exclusive = unsafe { SHQueryUserNotificationState() }.is_ok_and(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN);
    let bars: Vec<(String, HWND, isize)> = bars.into_iter().map(|(label, hwnd)| (label, HWND(hwnd as _), tasks::monitor_of(HWND(hwnd as _)))).collect();
    // Each bar's monitor's windows with a button and not minimized, front to back, from one pass over the z-order.
    let mut stacks: HashMap<isize, Vec<isize>> = bars.iter().map(|&(_, _, m)| (m, Vec::new())).collect();
    for hwnd in display::top_windows() {
        if tasks::listable(hwnd, own) && !unsafe { IsIconic(hwnd) }.as_bool() {
            if let Some(stack) = stacks.get_mut(&tasks::monitor_of(hwnd)) {
                stack.push(hwnd.0 as isize);
            }
        }
    }
    let auto_hide = AUTO_HIDE.load(Ordering::SeqCst);
    let active_only = ACTIVE_ONLY.load(Ordering::SeqCst);
    let start_open = start::open();
    let hold = auto_hide && {
        // A null foreground (nothing active) holds nothing, or the bars would stay up as long as it lasts; Start is heard on its own.
        let other = !raw.is_invalid() && Fg::of(raw, own) == Fg::Other && !screens::is_bar(raw.0 as isize) && !display::switcher(raw);
        let same_app = matches!(fg, Fg::Listed(id) if display::window_pid(HWND(id as _)) == display::window_pid(raw));
        let pointer_on_bar = bars.iter().any(|&(_, bar, _)| pointer_on(bar));
        let from_bar = from_bar_at_first(&mut FIRST_OTHER.lock().unwrap_or_else(|e| e.into_inner()), other.then_some(raw.0 as isize), pointer_on_bar);
        held(start_open, holds_other(other, same_app, from_bar), display::window_pid(raw) == own)
    };
    // Each bar on a change, before the frames, so a bar under a surface never starts to slide; false once the option is off.
    if HELD.swap(hold, Ordering::SeqCst) != hold {
        for (label, _, _) in &bars {
            let _ = app.emit_to(label.as_str(), "taskbar://hold", hold);
        }
    }
    let monitors = if auto_hide { monitors() } else { Vec::new() };
    // While Start shows it is the window Windows calls the foreground, so its monitor is that window's; in the moment before
    // Windows gives it the front, the pointer's, where the Start button or the key opened it.
    let start_on = start_monitor(start_open, search::panel_monitor, || {
        if raw.is_invalid() { pointer_monitor() } else { Some(tasks::monitor_of(raw)) }
    });
    let mut rects = Vec::new();
    let crest_front = !raw.is_invalid() && display::window_pid(raw) == own;
    let mut up_over_full = UP_OVER_FULL.lock().unwrap();
    for (label, bar, m) in &bars {
        let ahead = front(fg, listed_on == *m, seen.desktop_on == Some(*m), &stacks[m]);
        let monitor = HMONITOR(*m as _);
        // The foreground counts with Windows' exclusive full screen, which speaks of it only; the window in front, if another, without.
        let full = (fg_on == *m && display::fills(foreground, monitor, exclusive))
            || ahead.is_some_and(|w| w != foreground.0 as isize && display::fills(HWND(w as _), monitor, false));
        let keep = kept(up_over_full.contains(label), pointer_on(*bar), crest_front);
        let hide = hides(full, start_on, *m, keep);
        up_over_full.retain(|l| l != label);
        if full && !hide {
            up_over_full.push(label.clone());
        }
        screens::set_fullscreen(app, label, hide);
        if auto_hide {
            let rect = may_slide(active_only, fg, listed_on == *m).then(|| rect_for(ahead, *bar, *m, &monitors)).flatten();
            rects.push((label.clone(), rect));
        }
    }
    if auto_hide {
        send(app, rects);
    }
}

/// The frame a bar slides away from: the window in front (`window`), or with "always" on the monitor itself, which touches the bar
/// whatever is in front (#185). Pure.
fn slide_frame(always: bool, monitor: RECT, window: Option<RECT>) -> Option<RECT> {
    if always { Some(monitor) } else { window }
}

/// What a bar is sent while the option is on: the frame of the window in front of its monitor (or the monitor, `slide_frame`), in
/// the bar's CSS px. None without one, and where the bar stays up (`stays_up`). The bar's place and scale are read as the pointer poll reads them
/// (hit_test.rs `geometry`), never from the main thread.
fn rect_for(ahead: Option<isize>, bar: HWND, monitor: isize, monitors: &[(isize, RECT, RECT)]) -> Option<Rect> {
    let &(_, here, work) = monitors.iter().find(|&&(m, _, _)| m == monitor)?;
    let frame = slide_frame(ALWAYS.load(Ordering::SeqCst), here, ahead.map(|w| display::frame_rect(HWND(w as _))))?;
    let f = |r| flip(super::bar::top(), r);
    let work = own_band_off(f(work), &reserve::strips().into_iter().map(f).collect::<Vec<_>>());
    if stays_up(f(here), work, &monitors.iter().map(|&(_, rect, _)| f(rect)).collect::<Vec<_>>()) {
        return None;
    }
    let mut origin = RECT::default();
    unsafe { GetWindowRect(bar, &mut origin) }.ok()?;
    let dpi = unsafe { GetDpiForWindow(bar) };
    // The bar's px are its DPI times Windows' Text size (text_scale.rs).
    (dpi > 0).then(|| in_bar(frame, (origin.left, origin.top), f64::from(dpi) / 96.0 * crate::text_scale::get()))
}

/// Sends each bar its rect when it differs from what it was last sent; the record keeps only the bars there are now. Nothing
/// if the option was turned off meanwhile, so the record stays as `taskbar_auto_hide` left it: empty.
fn send(app: &AppHandle, rects: Vec<(String, Option<Rect>)>) {
    let changed: Vec<(String, Option<Rect>)> = {
        let mut sent = sent();
        if !AUTO_HIDE.load(Ordering::SeqCst) {
            return;
        }
        let changed = rects.iter().filter(|(label, rect)| sent.get(label) != Some(rect)).cloned().collect();
        *sent = rects.into_iter().collect();
        changed
    };
    for (label, rect) in changed {
        let _ = app.emit_to(label, "taskbar://front", rect);
    }
}

/// Every monitor's handle, rect and work area in physical px (`rcMonitor`, `rcWork`), the notch's strips and the padding given back
/// as for the bar's place (bar.rs `put`): the padding leaves a floating bar's edge only after auto-hide is on. One Windows cannot
/// read is left out, so its bar stays up.
fn monitors() -> Vec<(isize, RECT, RECT)> {
    unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        if let Some((rect, work)) = display::monitor_rect(monitor) {
            (*(list.0 as *mut Vec<(isize, RECT, RECT)>)).push((monitor.0 as isize, rect, crate::notch_strip::with_own(rect, work)));
        }
        true.into()
    }
    let mut list: Vec<(isize, RECT, RECT)> = Vec::new();
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut list as *mut Vec<(isize, RECT, RECT)> as isize)) };
    list
}

/// The monitor under the pointer; None while the pointer cannot be read (a secure desktop).
fn pointer_monitor() -> Option<isize> {
    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.ok()?;
    Some(unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST) }.0 as isize)
}

/// Whether "hide when a window touches it" is on: a bar that may slide away reserves no strip (reserve.rs).
pub(crate) fn auto_hide() -> bool {
    AUTO_HIDE.load(Ordering::SeqCst)
}

fn sent() -> MutexGuard<'static, HashMap<String, Option<Rect>>> {
    SENT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Turns "hide when a window touches it" on or off, and with it "only on the screen in use" (`active_only`): the notch only, as
/// it applies the bar's other settings. On a change of `on` the record is cleared, so the next poll sends every bar its rect
/// again; a change of `active_only` changes the rects themselves, which the next poll sends.
/// `always`: hidden whatever window is in front (`slide_frame`, #185); absent from an older page, off.
#[tauri::command]
pub fn taskbar_auto_hide(on: bool, active_only: bool, always: Option<bool>) {
    // Under the record's lock, so a poll that read the option before this never fills the record again after it.
    let mut sent = sent();
    ACTIVE_ONLY.store(active_only, Ordering::SeqCst);
    ALWAYS.store(always.unwrap_or(false), Ordering::SeqCst);
    if AUTO_HIDE.swap(on, Ordering::SeqCst) != on {
        sent.clear();
        // Only posts to the taskbar thread, so the record's lock is fine.
        super::reserve::refresh();
    }
}

/// How many bars could not slide away with "hide when a window touches it" on (`stays_up`), for the settings' note; 0 while
/// the bar is off. The monitors are read off the main thread.
#[tauri::command]
pub async fn taskbar_slide_blocked() -> usize {
    let count = || {
        let read = monitors();
        let f = |r| flip(super::bar::top(), r);
        let all: Vec<RECT> = read.iter().map(|&(_, rect, _)| f(rect)).collect();
        let strips: Vec<RECT> = reserve::strips().into_iter().map(f).collect();
        let bars: Vec<(RECT, RECT)> = screens::all()
            .into_iter()
            .filter_map(|(_, hwnd)| {
                let m = tasks::monitor_of(HWND(hwnd as _));
                read.iter().find(|&&(h, _, _)| h == m).map(|&(_, rect, work)| (f(rect), own_band_off(f(work), &strips)))
            })
            .collect();
        blocked_count(&bars, &all)
    };
    tauri::async_runtime::spawn_blocking(count).await.unwrap_or(0)
}

/// What the calling bar was last sent, for a page that has just loaded: None before the first poll and while the option is
/// off. `taskbar://front` brings each change.
#[tauri::command]
pub fn taskbar_front(window: WebviewWindow) -> Option<Rect> {
    sent().get(window.label()).copied().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_in_front_of_a_monitor() {
        let stack = [7, 8];
        assert_eq!(front(Fg::Listed(5), true, false, &stack), Some(5)); // the app in front, here
        assert_eq!(front(Fg::Listed(5), false, true, &stack), Some(7)); // in front on another monitor: this one's top window
        assert_eq!(front(Fg::Desktop, true, true, &stack), None); // the desktop clicked here
        assert_eq!(front(Fg::Desktop, false, false, &stack), Some(7)); // the desktop clicked on another monitor
        assert_eq!(front(Fg::Other, true, true, &stack), Some(7)); // Start, a flyout or the bar itself: as before it came
        assert_eq!(front(Fg::Other, true, true, &[]), None);
    }

    #[test]
    fn start_and_the_notch_leave_the_bars_as_they_were() {
        let (m1, m2) = (Some(1), Some(2));
        let app = Seen::default().next(Fg::Listed(5), m1);
        assert_eq!(app.next(Fg::Other, m2), app); // Start over an app: still the app
        let desktop = app.next(Fg::Desktop, m1);
        assert_eq!(desktop, Seen { fg: Some(Fg::Desktop), desktop_on: m1 }); // the desktop clicked on m1
        assert_eq!(desktop.next(Fg::Desktop, m2), desktop); // the pointer moved to m2: still m1
        assert_eq!(desktop.next(Fg::Other, m2), desktop); // then Start: still the desktop on m1
        assert_eq!(desktop.next(Fg::Listed(5), m1).next(Fg::Desktop, m2).desktop_on, m2); // an app, then the desktop from m2
        assert_eq!(Seen::default().next(Fg::Other, m1), Seen::default()); // nothing before: each monitor's top window
    }

    #[test]
    fn start_uses_the_visible_panel_even_when_focus_is_still_on_the_other_display() {
        let on = super::start_monitor(true, || Some(2), || Some(1));
        assert!(hides(true, on, 1, false));
        assert!(!hides(true, on, 2, false));
        assert_eq!(super::start_monitor(true, || None, || Some(1)), Some(1));
        assert_eq!(super::start_monitor(false, || panic!(), || panic!()), None);
    }

    #[test]
    fn start_brings_the_bar_back_over_a_full_screen_app_on_its_monitor() {
        assert!(hides(true, None, 1, false)); // a full-screen app in front: the bar hides
        assert!(!hides(true, Some(1), 1, false)); // Start opens over it, a game too: the bar comes up, as Windows' taskbar does
        assert!(hides(true, Some(2), 1, false)); // Start on another monitor: this bar stays hidden
        assert!(!hides(false, None, 1, false));
    }

    #[test]
    fn a_bar_up_over_a_full_screen_app_stays_while_it_is_being_used() {
        // A click on the bar closes Start and the game is in front again: the bar stays while the pointer is on it, or one of
        // Crest's menus or panels is in front, so the click lands (#131).
        assert!(!hides(true, None, 1, true));
        // Once it was hidden, nothing but Start brings it back over the game: the pointer at the bottom of a game does not.
        assert!(kept(false, true, false) == false);
        assert!(kept(true, true, false) && kept(true, false, true));
        // Up, but the pointer left it and nothing of Crest's is in front: it hides again.
        assert!(!kept(true, false, false));
    }

    #[test]
    fn only_on_the_screen_in_use_the_bar_slides_where_the_app_in_front_is() {
        // Off: every bar slides wherever a window touches it, as before (#97).
        assert!(may_slide(false, Fg::Listed(5), false));
        assert!(may_slide(false, Fg::Desktop, false));
        // On: only the bar of the app in front's monitor; the others stay over a maximized window.
        assert!(may_slide(true, Fg::Listed(5), true));
        assert!(!may_slide(true, Fg::Listed(5), false));
        // The desktop in front, or nothing seen yet: no app in use, every bar stays.
        assert!(!may_slide(true, Fg::Desktop, true));
        assert!(!may_slide(true, Fg::Other, true));
    }

    #[test]
    fn start_and_windows_menus_hold_the_bar_but_crest_windows_do_not() {
        assert!(held(true, false, false)); // Start open
        assert!(held(false, true, false)); // a window with no button, not Crest's
        assert!(!held(false, true, true)); // a Crest window
        assert!(!held(false, false, false)); // an app with a button, or the desktop
    }

    #[test]
    fn always_hidden_a_bar_slides_away_with_or_without_a_window_in_front() {
        let monitor = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };
        let window = RECT { left: 400, top: 200, right: 1200, bottom: 700 };
        // #185: the monitor itself stands in for the window in front, so it always touches the bar.
        assert_eq!(slide_frame(true, monitor, Some(window)), Some(monitor));
        assert_eq!(slide_frame(true, monitor, None), Some(monitor));
        // As today: the window in front, or nothing.
        assert_eq!(slide_frame(false, monitor, Some(window)), Some(window));
        assert_eq!(slide_frame(false, monitor, None), None);
    }

    #[test]
    fn an_apps_own_menu_does_not_hold_the_bar_unless_opened_from_it() {
        // #187: Telegram's context menu, a window with no button of the app in front, is that app.
        assert!(!holds_other(true, true, false));
        // The same app's tray menu, opened with the pointer on a bar, holds it as Windows' menus do.
        assert!(holds_other(true, true, true));
        // Another process's (Win+X, the calendar, another app's tray menu) holds it, wherever the pointer was.
        assert!(holds_other(true, false, false));
        assert!(!holds_other(false, false, true), "no window without a button");
    }

    #[test]
    fn a_menu_counts_as_opened_from_a_bar_by_where_the_pointer_was_when_it_came() {
        let mut first = None;
        assert!(from_bar_at_first(&mut first, Some(7), true));
        // Still the same menu: the pointer has left the bar for it, and it still counts as opened from there.
        assert!(from_bar_at_first(&mut first, Some(7), false));
        // Another one, the pointer elsewhere.
        assert!(!from_bar_at_first(&mut first, Some(9), false));
        assert!(!from_bar_at_first(&mut first, Some(9), true));
        // Gone: the next one is judged afresh.
        assert!(!from_bar_at_first(&mut first, None, true));
        assert!(from_bar_at_first(&mut first, Some(9), true));
    }

    #[test]
    fn a_bar_with_a_monitor_below_never_slides_away() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let (top, laptop) = (r(0, -1080, 1920, 0), r(320, 0, 1760, 900));
        assert!(below(top, &[top, laptop])); // an external monitor above a laptop
        assert!(!below(laptop, &[top, laptop]));
        assert!(!below(r(0, 0, 1920, 1080), &[r(0, 0, 1920, 1080), r(1920, 0, 3840, 1080)])); // side by side
        assert!(!below(top, &[top, r(1920, 0, 2560, 900)])); // below the line, but past its right edge
    }

    #[test]
    fn a_bar_above_its_monitors_bottom_edge_never_slides_away() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let screen = r(0, 0, 1920, 1080);
        assert!(!stays_up(screen, screen, &[screen])); // the work area down to the bottom edge: the bar may slide away
        assert!(!stays_up(screen, r(64, 0, 1920, 1080), &[screen])); // an appbar on the left leaves the bottom edge as it is
        assert!(stays_up(screen, r(0, 0, 1920, 1032), &[screen])); // a band kept at the bottom: the strip would float above the edge
        let (top, laptop) = (r(0, -1080, 1920, 0), r(320, 0, 1760, 900));
        assert!(stays_up(top, top, &[top, laptop])); // another monitor below
    }

    #[test]
    fn a_monitor_that_cannot_slide_is_counted() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let (free, banded) = (r(0, 0, 1920, 1080), r(1920, 0, 3840, 1080));
        // The second's work area ends above its bottom edge.
        assert_eq!(blocked_count(&[(free, free), (banded, r(1920, 0, 3840, 1032))], &[free, banded]), 1);
    }

    #[test]
    fn crests_own_reserved_strip_never_keeps_a_bar_up() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let screen = r(0, 0, 1920, 1080);
        let own = r(0, 1036, 1920, 1080);
        assert_eq!(own_band_off(r(0, 0, 1920, 1036), &[own]), screen);
        assert!(!stays_up(screen, own_band_off(r(0, 0, 1920, 1036), &[own]), &[screen])); // auto-hide just turned on, removal on its way
        assert!(stays_up(screen, own_band_off(r(0, 0, 1920, 992), &[r(0, 992, 1920, 1036)]), &[screen])); // another program's band below Crest's still counts
        assert_eq!(own_band_off(r(0, 0, 1920, 1036), &[r(1920, 1036, 3840, 1080)]), r(0, 0, 1920, 1036)); // another monitor's strip
        assert_eq!(blocked_count(&[(screen, own_band_off(r(0, 0, 1920, 1036), &[own]))], &[screen]), 0);
    }

    #[test]
    fn a_top_bar_reads_its_top_edge_through_the_flip() {
        let r = |left, top, right, bottom| RECT { left, top, right, bottom };
        let f = |r| flip(true, r);
        let (top, laptop) = (r(0, -1080, 1920, 0), r(320, 0, 1760, 900));
        assert!(stays_up(f(laptop), f(laptop), &[f(top), f(laptop)])); // an external monitor above the laptop's top bar
        assert!(!stays_up(f(top), f(top), &[f(top), f(laptop)]));
        let screen = r(0, 0, 1920, 1080);
        assert!(stays_up(f(screen), f(r(0, 48, 1920, 1080)), &[f(screen)])); // another program's band at the top
        assert!(!stays_up(f(screen), f(r(0, 0, 1920, 1032)), &[f(screen)])); // a band at the bottom leaves the top edge as it is
        // Crest's own top strip is given back.
        assert_eq!(own_band_off(f(r(0, 44, 1920, 1080)), &[f(r(0, 0, 1920, 44))]), f(screen));
        assert_eq!(flip(false, screen), screen);
    }

    #[test]
    fn a_frame_in_the_bars_css_px() {
        let frame = RECT { left: 100, top: 1000, right: 1100, bottom: 2100 };
        assert_eq!(in_bar(frame, (0, 1200), 2.0), Rect { x: 50.0, y: -100.0, w: 500.0, h: 550.0 });
    }
}
