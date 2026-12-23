//! Display brightness for the closed notch's HUD.
//!
//! - Built-in panel: WMI's `WmiMonitorBrightnessEvent` (root\WMI), read semi-synchronously on this thread, so nothing calls
//!   back into the process. The panel's level at the start is the baseline: only a different one is reported.
//! - External monitors: DDC/CI has no change event, so while the Brightness alert is on and can show (status.ts ddcRead) they are
//!   read every `POLL`, each monitor's first reading being its baseline. A monitor that does not answer three times in a row is left
//!   alone for a minute.
//!
//! - The Overview's slider sets the calling window's monitor: DDC/CI for an external one, WMI's WmiSetBrightness for a laptop
//!   panel. For a moment after that, changes are taken as the new baseline, so the closed notch doesn't announce what the slider
//!   just did. With "same brightness on every screen" on (`all`) it sets every monitor the same way, its own first; another monitor
//!   that takes neither is left out for a minute, so a drag does not wait on it at every write (#102). With it on, a change made
//!   outside Crest (Windows' slider or the brightness keys on the panel, a monitor's buttons while DDC/CI is read) moves the
//!   other screens to the same level (`follow`, #134).
//! - A monitor's DDC/CI scale is kept from its last reading, so a slider step is one write. Two commands to one monitor go out GAP
//!   apart and never at once, and when the writes stop its level is read back and written again where it missed the last one. The
//!   panel's WMI connection is kept too.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::AppHandle;
use windows::core::{w, BOOL, BSTR, PCWSTR};
use windows::Win32::Devices::Display::{
    DestroyPhysicalMonitors, DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
    GetPhysicalMonitorsFromHMONITOR, QueryDisplayConfig, SetMonitorBrightness, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_MODE_INFO,
    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
    DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY, PHYSICAL_MONITOR, QDC_ONLY_ACTIVE_PATHS,
};
use windows::Win32::Foundation::{ERROR_SUCCESS, HWND, LPARAM, RECT, TRUE};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, MonitorFromWindow, DISPLAY_DEVICEW, HDC, HMONITOR, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoSetProxyBlanket, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, EOAC_NONE, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE,
};
use windows::Win32::System::Variant::{VariantClear, VariantToUInt32, VARIANT};
use windows::Win32::System::Wmi::{IEnumWbemClassObject, IWbemClassObject, IWbemLocator, IWbemServices, WbemLocator, WBEM_FLAG_FORWARD_ONLY, WBEM_FLAG_RETURN_IMMEDIATELY};

/// How often external monitors are read while the Brightness alert is on. A DDC/CI read takes tens of milliseconds per monitor.
const POLL: Duration = Duration::from_secs(2);
/// Failed reads in a row after which a monitor counts as without DDC/CI.
const GIVE_UP: u8 = 3;
/// How long a monitor that gave up is left alone: it may have been asleep, or unplugged and back.
const RETRY: Duration = Duration::from_secs(60);
// RPC_C_AUTHN_WINNT and RPC_C_AUTHZ_NONE (Win32_System_Rpc is not enabled).
const AUTHN_WINNT: u32 = 10;
const AUTHZ_NONE: u32 = 0;

static DDC: AtomicBool = AtomicBool::new(false);
static ALL: AtomicBool = AtomicBool::new(false);
/// Until when a change counts as the slider's own (brightness_set), not as news for the closed notch.
static QUIET_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
/// How long after the slider a change stays its own: the panel's WMI event and the next DDC poll come within it.
const QUIET: Duration = Duration::from_millis(2500);
/// Other monitors that took neither DDC/CI nor WMI in `all` mode, and until when they are left out (RETRY after the miss).
static REFUSED: Mutex<Vec<(isize, Instant)>> = Mutex::new(Vec::new());
/// The time a monitor gets between two DDC/CI commands, as the standard asks; some miss a faster one.
const GAP: Duration = Duration::from_millis(50);
/// The writes are over when none came for this long; each monitor is then read back, since a DDC/CI write has no answer.
const SETTLE: Duration = Duration::from_millis(300);
/// How old a level may be for the Overview's slider to take it instead of reading the monitor: the poll's last one is younger, its own
/// (QuickTiles.tsx asks every 3 s) is not.
const FRESH: Duration = Duration::from_millis(2500);
/// The writes so far (`write`), so the read back runs only after the last one.
static WRITES: AtomicU64 = AtomicU64::new(0);

/// A physical monitor: its display handle and index on it, as the poll keys its readings.
type Key = (isize, usize);
/// A DDC/CI reading on the monitor's own scale: min, current, max.
type Reading = (u32, u32, u32);

/// What a physical monitor's DDC/CI last told.
#[derive(Default)]
struct Known {
    /// When its last command went out, for a reading when its answer came. SetMonitorBrightness returns only after GAP itself
    /// (Microsoft: about 50 ms), so a drag's writes follow each other without a further wait.
    last: Option<Instant>,
    /// Its own scale (min, max), so a write needs no reading first.
    range: Option<(u32, u32)>,
    /// Its level from the last reading, and when; none after a write, which has no answer.
    level: Option<(u8, Instant)>,
}

impl Known {
    /// How long the next command waits.
    fn wait(&self, now: Instant) -> Duration {
        self.last.map_or(Duration::ZERO, |last| (last + GAP).saturating_duration_since(now))
    }

    /// A reading's scale and level; a miss forgets both.
    fn read(&mut self, reading: Option<Reading>, now: Instant) {
        self.last = Some(now);
        self.range = reading.map(|(min, _, max)| (min, max));
        self.level = reading.and_then(|(min, cur, max)| ddc_percent(min, cur, max)).map(|l| (l, now));
    }

    /// A write leaves the level to the next reading: a monitor may miss it, or ignore it in some picture modes. A refused one forgets
    /// the scale too, so it is read again.
    fn wrote(&mut self, done: bool) {
        self.level = None;
        if !done {
            self.range = None;
        }
    }

    fn fresh(&self, now: Instant) -> Option<u8> {
        self.level.filter(|&(_, at)| now.saturating_duration_since(at) < FRESH).map(|(level, _)| level)
    }
}

/// What is known of every physical monitor, for the monitors Windows showed when it was taken.
#[derive(Default)]
struct Bus {
    screens: Vec<isize>,
    known: HashMap<Key, Arc<Mutex<Known>>>,
}

impl Bus {
    /// Another set of monitors (one plugged, a projection mode) may put another monitor behind a handle: all is forgotten.
    fn on(&mut self, screens: Vec<isize>) {
        if self.screens != screens {
            *self = Bus { screens, known: HashMap::new() };
        }
    }
}

static BUS: LazyLock<Mutex<Bus>> = LazyLock::new(Default::default);

/// What is known of `key`. Its lock is held through each command to it, so the poll, the Overview's read and the slider never talk
/// to one monitor at once, while another monitor's commands go on.
fn known(key: Key) -> Arc<Mutex<Known>> {
    let screens = screens();
    let mut bus = BUS.lock().unwrap();
    bus.on(screens);
    bus.known.entry(key).or_default().clone()
}

/// The WMI connection the slider and the Overview's reads go through, kept: a new one costs about 10 ms at every step.
struct Wmi {
    services: IWbemServices,
    /// The monitors the names below were found for.
    screens: Vec<isize>,
    /// The WMI instance of each laptop panel found so far, by its display handle.
    names: HashMap<isize, String>,
    /// WmiSetBrightness's in-parameters, made at the first write.
    params: Option<IWbemClassObject>,
}

// SAFETY: made in the multithreaded apartment, whose proxies any of its threads may call (the brightness thread and on_com_thread's
// join it); the mutex lets one caller at a time. The proxies last as long as that apartment, which the brightness thread keeps: it
// never ends.
unsafe impl Send for Wmi {}

impl Wmi {
    fn new(services: IWbemServices) -> Self {
        Wmi { services, screens: screens(), names: HashMap::new(), params: None }
    }
}

static WMI: Mutex<Option<Wmi>> = Mutex::new(None);
/// The laptop panel whose brightness changed last (its WMI instance) and its level, kept from the panels' events while those run: the
/// Overview takes it from here. Forgotten with another set of monitors and when the charger comes or goes: a panel that was off meanwhile
/// (a lid shut on a dock) may be back at another level without an event.
static PANEL: Mutex<Option<(String, u8)>> = Mutex::new(None);

fn quiet() -> bool {
    QUIET_UNTIL.lock().unwrap().is_some_and(|until| Instant::now() < until)
}

/// The charger was plugged or unplugged: the power plan moves the panel's brightness with it, and the HUD would cover that alert.
pub fn power_switched() {
    *QUIET_UNTIL.lock().unwrap() = Some(Instant::now() + QUIET);
    *PANEL.lock().unwrap() = None;
}

pub fn set_ddc(on: bool) {
    DDC.store(on, Ordering::Relaxed);
}

/// Settings display.brightnessAll: an outside change on one screen moves the others too (`follow`, #134).
pub fn set_all(on: bool) {
    ALL.store(on, Ordering::Relaxed);
}

pub fn spawn(app: AppHandle) {
    thread::spawn(move || run(app));
}

fn run(app: AppHandle) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let services = unsafe { wmi(r"ROOT\WMI") }.inspect_err(|e| eprintln!("brightness: WMI failed: {e}")).ok();
    if let Some(services) = &services {
        WMI.lock().unwrap().get_or_insert_with(|| Wmi::new(services.clone()));
    }
    let mut events = services.as_ref().and_then(|s| unsafe { query(s, "SELECT * FROM WmiMonitorBrightnessEvent", true) }.inspect_err(|e| eprintln!("brightness: panel events failed: {e}")).ok());
    // Read after subscribing, so no change falls between the two.
    let first = services.as_ref().and_then(|s| unsafe { first_panel(s) });
    let mut panel = first.as_ref().map(|&(_, level)| level);
    if events.is_some() {
        *PANEL.lock().unwrap() = first;
    }
    let mut external: HashMap<(isize, usize), u8> = HashMap::new();
    let mut fails: HashMap<(isize, usize), u8> = HashMap::new();
    let mut next_poll = Instant::now() + POLL;
    let mut retry_at = Instant::now() + RETRY;
    loop {
        let wait = next_poll.saturating_duration_since(Instant::now());
        match &events {
            Some(e) => match unsafe { next_level(e, wait) } {
                Ok(Some(level)) if panel != Some(level) => {
                    panel = Some(level);
                    if !quiet() {
                        crate::sysevents::emit_level(&app, "brightness", level, false);
                        if ALL.load(Ordering::Relaxed) {
                            if let Some(own) = monitors().into_iter().find(|&m| unsafe { is_panel(m) }) {
                                unsafe { follow(level, own.0 as isize, &mut panel, &mut external) };
                            }
                        }
                    }
                }
                Ok(_) => {}
                // WMI went away (service restart): the panel stays silent rather than spinning on the error.
                Err(e) => {
                    eprintln!("brightness: panel events stopped: {e}");
                    events = None;
                    *PANEL.lock().unwrap() = None;
                }
            },
            None => thread::sleep(wait),
        }
        if Instant::now() < next_poll {
            continue;
        }
        next_poll = Instant::now() + POLL;
        // Off, or the screen is off or just came back (standby.rs): no DDC/CI while the graphics driver powers the
        // outputs down or up. The first reading after it becomes the new baseline, so waking never alerts.
        if !DDC.load(Ordering::Relaxed) || crate::standby::settling() {
            external.clear();
            fails.clear();
            continue;
        }
        // Taken before the poll, which can outlast the quiet window on slow monitors and still read the slider's own change.
        let quiet = quiet();
        if Instant::now() >= retry_at {
            fails.clear();
            retry_at = Instant::now() + RETRY;
        }
        let mut now = unsafe { external_levels(&mut fails) };
        // And after it: the slider may have started meanwhile.
        let quiet = quiet || self::quiet();
        let mut moved = None;
        for (key, level) in &now {
            if !quiet && external.get(key).is_some_and(|before| before != level) {
                crate::sysevents::emit_level(&app, "brightness", *level, false);
                moved = Some((key.0, *level));
            }
        }
        if let Some((from, level)) = moved.filter(|_| ALL.load(Ordering::Relaxed)) {
            unsafe { follow(level, from, &mut panel, &mut now) };
        }
        external = now;
    }
}

pub(crate) unsafe fn wmi(namespace: &str) -> windows::core::Result<IWbemServices> {
    unsafe {
        let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER)?;
        let empty = BSTR::new();
        let services = locator.ConnectServer(&BSTR::from(namespace), &empty, &empty, &empty, 0, &empty, None)?;
        // Without impersonation WMI can refuse the query when the process never set its COM security.
        blanket(&services)?;
        Ok(services)
    }
}

unsafe fn blanket(proxy: impl windows::core::Param<windows::core::IUnknown>) -> windows::core::Result<()> {
    unsafe { CoSetProxyBlanket(proxy, AUTHN_WINNT, AUTHZ_NONE, PCWSTR::null(), RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOAC_NONE) }
}

pub(crate) unsafe fn query(services: &IWbemServices, wql: &str, notification: bool) -> windows::core::Result<IEnumWbemClassObject> {
    unsafe {
        let flags = WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY;
        let (lang, wql) = (BSTR::from("WQL"), BSTR::from(wql));
        let list = if notification { services.ExecNotificationQuery(&lang, &wql, flags, None)? } else { services.ExecQuery(&lang, &wql, flags, None)? };
        let _ = blanket(&list);
        Ok(list)
    }
}

/// The next panel event's level within `wait`, kept in PANEL too; `Ok(None)` when none came.
unsafe fn next_level(events: &IEnumWbemClassObject, wait: Duration) -> windows::core::Result<Option<u8>> {
    unsafe {
        let mut objects: [Option<IWbemClassObject>; 1] = [None];
        let mut returned = 0;
        events.Next(wait.as_millis().min(i32::MAX as u128) as i32, &mut objects, &mut returned).ok()?;
        let Some(event) = objects[0].as_ref().filter(|_| returned == 1) else { return Ok(None) };
        let level = prop_u8(event, w!("Brightness"));
        *PANEL.lock().unwrap() = prop_string(event, w!("InstanceName")).zip(level);
        Ok(level)
    }
}

/// The objects a plain query returns, up to its end or an error (a PC without a panel ends the list with one).
unsafe fn objects(list: &IEnumWbemClassObject) -> impl Iterator<Item = IWbemClassObject> + '_ {
    std::iter::from_fn(move || {
        let mut objects: [Option<IWbemClassObject>; 1] = [None];
        let mut returned = 0;
        // WBEM_INFINITE: a plain query ends on its own.
        let done = unsafe { list.Next(-1, &mut objects, &mut returned) };
        objects[0].take().filter(|_| done.is_ok() && returned == 1)
    })
}

/// The first laptop panel WMI knows, its instance and level.
unsafe fn first_panel(services: &IWbemServices) -> Option<(String, u8)> {
    unsafe {
        let list = query(services, "SELECT InstanceName, CurrentBrightness FROM WmiMonitorBrightness", false).ok()?;
        let panel = objects(&list).next()?;
        prop_string(&panel, w!("InstanceName")).zip(prop_u8(&panel, w!("CurrentBrightness")))
    }
}

unsafe fn prop_u8(object: &IWbemClassObject, name: PCWSTR) -> Option<u8> {
    unsafe {
        let mut value = VARIANT::default();
        object.Get(name, 0, &mut value, None, None).ok()?;
        let level = VariantToUInt32(&value).ok();
        let _ = VariantClear(&mut value);
        level.map(|l| l.min(100) as u8)
    }
}

/// The brightness of every external monitor that answers over DDC/CI, keyed by its display handle and index on it.
unsafe fn external_levels(fails: &mut HashMap<(isize, usize), u8>) -> HashMap<(isize, usize), u8> {
    let mut out = HashMap::new();
    unsafe {
        for monitor in monitors() {
            // Never the laptop's own panel: it is read through WMI above.
            if is_panel(monitor) {
                continue;
            }
            physical(monitor, |list| {
                for (i, physical) in list.iter().enumerate() {
                    let key = (monitor.0 as isize, i);
                    let failed = fails.entry(key).or_insert(0);
                    if *failed >= GIVE_UP {
                        continue;
                    }
                    match ddc_read(key, physical).and_then(|(min, cur, max)| ddc_percent(min, cur, max)) {
                        Some(level) => {
                            *failed = 0;
                            out.insert(key, level);
                        }
                        None => *failed += 1,
                    }
                }
            });
        }
    }
    out
}

/// Every monitor Windows shows a desktop on.
fn monitors() -> Vec<HMONITOR> {
    let mut list: Vec<HMONITOR> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut list as *mut _ as isize));
    }
    list
}

/// The monitors' handles in a stable order, to tell when the set changed.
fn screens() -> Vec<isize> {
    let mut list: Vec<isize> = monitors().iter().map(|m| m.0 as isize).collect();
    list.sort_unstable();
    list
}

unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
    unsafe { (*(list.0 as *mut Vec<HMONITOR>)).push(monitor) };
    TRUE
}

/// The monitor the calling window is on: the notch's, or a bar's for the Overview in its panel.
fn notch_monitor(window: &tauri::WebviewWindow) -> Option<isize> {
    let hwnd = window.hwnd().ok()?;
    Some(unsafe { MonitorFromWindow(HWND(hwnd.0), MONITOR_DEFAULTTONEAREST) }.0 as isize)
}

/// Runs `job` on a thread of its own with COM, off the command thread (a DDC/CI call can take a tenth of a second).
async fn on_com_thread<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        job()
    })
    .await
    .map_err(|e| e.to_string())
}

/// The slider's level for the calling window's monitor: over DDC/CI, else its laptop panel through WMI; None when it can't be set from here.
#[tauri::command]
pub async fn brightness_get(window: tauri::WebviewWindow) -> Option<u8> {
    let monitor = notch_monitor(&window)?;
    on_com_thread(move || unsafe {
        let monitor = HMONITOR(monitor as _);
        let ddc = if is_panel(monitor) { None } else { ddc_level(monitor) };
        ddc.or_else(|| with_panel(monitor, |wmi, name| panel_level(&wmi.services, name)))
    })
    .await
    .ok()
    .flatten()
}

/// Sets the calling window's monitor to `percent`; with `all` every monitor (settings display.brightnessAll), done when any took it.
#[tauri::command]
pub async fn brightness_set(window: tauri::WebviewWindow, percent: u8, all: bool) -> Result<(), String> {
    let own = notch_monitor(&window).ok_or("no-monitor")?;
    let percent = percent.min(100);
    *QUIET_UNTIL.lock().unwrap() = Some(Instant::now() + QUIET);
    let done = on_com_thread(move || {
        let others: Vec<isize> = if all { monitors().iter().map(|m| m.0 as isize).collect() } else { Vec::new() };
        !write(own, &others, true, percent).is_empty()
    })
    .await?;
    // Counted again from the end: a slow DDC/CI write must not let its own change through.
    *QUIET_UNTIL.lock().unwrap() = Some(Instant::now() + QUIET);
    if done {
        Ok(())
    } else {
        Err("unsupported".into())
    }
}

/// One monitor to `percent`: DDC/CI for an external one, else its laptop panel through WMI.
unsafe fn set_monitor(monitor: HMONITOR, percent: u8) -> bool {
    unsafe {
        match if is_panel(monitor) { None } else { ddc_set(monitor, percent) } {
            Some(done) => done,
            None => with_panel(monitor, |wmi, name| panel_set(wmi, name, percent)).is_some(),
        }
    }
}

/// The monitors a write goes to: the calling window's first, then each other one once, but those `skip` leaves out. Without
/// `own_too` the own monitor is left out: it changed by itself and the others follow it (#134).
fn targets(own: isize, others: &[isize], own_too: bool, skip: impl Fn(isize) -> bool) -> Vec<isize> {
    let mut out = vec![own];
    for &m in others {
        if !out.contains(&m) && !skip(m) {
            out.push(m);
        }
    }
    if !own_too {
        out.remove(0);
    }
    out
}

/// Sets `targets` to `percent` one after another, each in its own call (a monitor that refuses only costs its own attempt), and
/// leaves an other one that refused out for RETRY. Returns the monitors that took it; those are read back once the writes are over.
fn write(own: isize, others: &[isize], own_too: bool, percent: u8) -> Vec<isize> {
    // Counted before it reaches a monitor, so a read back still under way gives way to it.
    let n = WRITES.fetch_add(1, Ordering::Relaxed) + 1;
    let now = Instant::now();
    let mut refused = REFUSED.lock().unwrap().clone();
    refused.retain(|&(_, until)| now < until);
    let mut took = Vec::new();
    for monitor in targets(own, others, own_too, |m| refused.iter().any(|&(r, _)| r == m)) {
        if unsafe { set_monitor(HMONITOR(monitor as _), percent) } {
            took.push(monitor);
        } else if monitor != own {
            refused.push((monitor, now + RETRY));
        }
    }
    *REFUSED.lock().unwrap() = refused;
    let written = took.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SETTLE).await;
        if WRITES.load(Ordering::Relaxed) == n {
            let _ = on_com_thread(move || written.into_iter().for_each(|m| unsafe { read_back(HMONITOR(m as _), percent, n, own_too) })).await;
        }
    });
    took
}

/// An outside change on `from` with "same brightness on every screen" on: the other screens follow it (#134). Their new levels
/// become the watch's baselines, so the follow itself is never announced or followed again.
unsafe fn follow(level: u8, from: isize, panel: &mut Option<u8>, external: &mut HashMap<(isize, usize), u8>) {
    let all: Vec<isize> = monitors().iter().map(|m| m.0 as isize).collect();
    for monitor in write(from, &all, false, level) {
        if unsafe { is_panel(HMONITOR(monitor as _)) } {
            *panel = Some(level);
        }
        external.iter_mut().filter(|(key, _)| key.0 == monitor).for_each(|(_, v)| *v = level);
    }
}

/// A physical monitor's DDC/CI commands; the tests bring a monitor of their own.
trait Ddc {
    fn read(&self) -> Option<Reading>;
    fn set(&self, value: u32) -> bool;
}

impl Ddc for PHYSICAL_MONITOR {
    fn read(&self) -> Option<Reading> {
        let (mut min, mut cur, mut max) = (0, 0, 0);
        (unsafe { GetMonitorBrightness(self.hPhysicalMonitor, &mut min, &mut cur, &mut max) } != 0 && max > min).then_some((min, cur, max))
    }

    fn set(&self, value: u32) -> bool {
        unsafe { SetMonitorBrightness(self.hPhysicalMonitor, value) != 0 }
    }
}

/// One DDC/CI command to `key`, GAP after the one before it; `keep` notes its answer.
fn command<T>(key: Key, run: impl FnOnce() -> T, keep: impl FnOnce(&T, &mut Known)) -> T {
    let known = known(key);
    let mut known = known.lock().unwrap();
    thread::sleep(known.wait(Instant::now()));
    known.last = Some(Instant::now());
    let out = run();
    keep(&out, &mut known);
    out
}

/// One DDC/CI reading of `key`, kept for its scale and level.
fn ddc_read(key: Key, monitor: &impl Ddc) -> Option<Reading> {
    command(key, || monitor.read(), |&reading, known| known.read(reading, Instant::now()))
}

/// One DDC/CI reading, asked again on a miss (the monitor may still be busy with the command before).
fn ddc_answer(key: Key, monitor: &impl Ddc) -> Option<Reading> {
    ddc_read(key, monitor).or_else(|| ddc_read(key, monitor))
}

/// `key` to `percent` on the scale kept for it; read first when there is none or the monitor refused a write on it. None when it
/// doesn't answer.
fn ddc_write(key: Key, monitor: &impl Ddc, percent: u8) -> Option<bool> {
    let set = |(min, max)| command(key, || monitor.set(ddc_value(min, max, percent)), |&done, known| known.wrote(done));
    let range = known(key).lock().unwrap().range;
    if range.is_some_and(set) {
        return Some(true);
    }
    ddc_answer(key, monitor).map(|(min, _, max)| set((min, max)))
}

/// Reads `key` after the last write (`percent`) and writes it again when it stands elsewhere: whether it did. `last` false gives way to
/// a newer write; it is asked under the monitor's lock, which that write takes after counting itself.
fn ddc_check(key: Key, monitor: &impl Ddc, percent: u8, last: impl Fn() -> bool) -> bool {
    let Some((min, cur, max)) = ddc_answer(key, monitor) else { return false };
    let value = ddc_value(min, max, percent);
    let again = || last().then(|| monitor.set(value));
    let keep = |sent: &Option<bool>, known: &mut Known| match sent {
        Some(done) => known.wrote(*done),
        // Nothing went out, and GAP is over: the newer write need not wait for it again.
        None => known.last = None,
    };
    cur != value && command(key, again, keep) == Some(true)
}

/// The level of `key`: its last one while fresh, else read now.
fn ddc_current(key: Key, monitor: &impl Ddc) -> Option<u8> {
    let fresh = known(key).lock().unwrap().fresh(Instant::now());
    fresh.or_else(|| ddc_answer(key, monitor).and_then(|(min, cur, max)| ddc_percent(min, cur, max)))
}

/// The level of the first physical monitor that answers over DDC/CI.
unsafe fn ddc_level(monitor: HMONITOR) -> Option<u8> {
    unsafe { physical(monitor, |list| list.iter().enumerate().find_map(|(i, m)| ddc_current((monitor.0 as isize, i), m))).flatten() }
}

/// Sets every physical monitor that answers over DDC/CI. None when none answers.
unsafe fn ddc_set(monitor: HMONITOR, percent: u8) -> Option<bool> {
    unsafe {
        physical(monitor, |list| {
            let (mut answered, mut done) = (false, false);
            for (i, m) in list.iter().enumerate() {
                if let Some(took) = ddc_write((monitor.0 as isize, i), m, percent) {
                    answered = true;
                    done |= took;
                }
            }
            answered.then_some(done)
        })
        .flatten()
    }
}

/// After the last write (`n`), see `ddc_check`. Not while the screen is off or just back (standby.rs), as in the poll. The poll may have
/// read a monitor before it is written again here: after the slider (`own_too`) the quiet window starts anew then, so that is no news
/// either. After a follow it does not, or the next outside change would go unseen.
unsafe fn read_back(monitor: HMONITOR, percent: u8, n: u64, own_too: bool) {
    unsafe {
        if is_panel(monitor) || crate::standby::settling() {
            return;
        }
        physical(monitor, |list| {
            for (i, m) in list.iter().enumerate() {
                if ddc_check((monitor.0 as isize, i), m, percent, || WRITES.load(Ordering::Relaxed) == n) && own_too {
                    *QUIET_UNTIL.lock().unwrap() = Some(Instant::now() + QUIET);
                }
            }
        });
    }
}

/// A laptop's own panel: internal, embedded DisplayPort (eDP) or embedded UDI.
pub(crate) fn embedded(tech: DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY) -> bool {
    tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL || tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED || tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED
}

/// Whether a monitor shows a laptop's own panel, from the output technology of its display paths. DDC/CI there runs
/// over the panel's AUX channel, the one the graphics driver uses to power the panel off on lid close and standby, and
/// a read in that moment can hang the driver (DRIVER_POWER_STATE_FAILURE): such a panel is only ever read and set
/// through WMI. A monitor duplicated onto the panel counts as the panel; one whose paths can't be read counts as a
/// panel too, so in doubt no DDC/CI is sent.
unsafe fn is_panel(monitor: HMONITOR) -> bool {
    unsafe {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool() {
            return true;
        }
        let (mut path_count, mut mode_count) = (0u32, 0u32);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count) != ERROR_SUCCESS {
            return true;
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut path_count, paths.as_mut_ptr(), &mut mode_count, modes.as_mut_ptr(), None) != ERROR_SUCCESS {
            return true;
        }
        let device = &info.szDevice[..info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len())];
        let mut techs = Vec::new();
        for path in &paths[..path_count as usize] {
            let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            source.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            source.header.size = std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
            source.header.adapterId = path.sourceInfo.adapterId;
            source.header.id = path.sourceInfo.id;
            if DisplayConfigGetDeviceInfo(&mut source.header) != 0 {
                continue;
            }
            let name = &source.viewGdiDeviceName;
            if name[..name.iter().position(|&c| c == 0).unwrap_or(name.len())] == *device {
                techs.push(path.targetInfo.outputTechnology);
            }
        }
        shows_panel(&techs)
    }
}

/// The paths of one monitor: none found (unknown) or any of them embedded makes it a panel.
fn shows_panel(techs: &[DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY]) -> bool {
    techs.is_empty() || techs.iter().any(|&t| embedded(t))
}

/// Runs `f` on the laptop panel WMI knows for this monitor, through the kept connection; None when it is no such panel. On an error
/// the connection is dropped (WMI may have restarted) and `f` runs once more on a new one.
unsafe fn with_panel<T>(monitor: HMONITOR, f: impl Fn(&mut Wmi, &str) -> windows::core::Result<T>) -> Option<T> {
    unsafe {
        // Only a panel's name is kept: is_panel is the cheap check that the handle still shows one.
        let (key, keep, screens) = (monitor.0 as isize, is_panel(monitor), screens());
        let mut slot = WMI.lock().unwrap();
        for _ in 0..if slot.is_some() { 2 } else { 1 } {
            if slot.is_none() {
                *slot = Some(Wmi::new(wmi(r"ROOT\WMI").ok()?));
            }
            let kept = slot.as_mut()?;
            if kept.screens != screens {
                kept.names.clear();
                *PANEL.lock().unwrap() = None;
                kept.screens = screens.clone();
            }
            let name = match kept.names.get(&key).filter(|_| keep).cloned() {
                Some(name) => name,
                None => match panel_name(&kept.services, &hardware_code(monitor)?) {
                    Ok(Some(name)) if keep => kept.names.entry(key).or_insert(name).clone(),
                    Ok(Some(name)) => name,
                    Ok(None) => return None,
                    Err(_) => {
                        *slot = None;
                        continue;
                    }
                },
            };
            match f(kept, &name) {
                Ok(out) => return Some(out),
                Err(_) => *slot = None,
            }
        }
        None
    }
}

/// The WMI instance of the laptop panel with this hardware code, None when WMI knows none.
unsafe fn panel_name(services: &IWbemServices, code: &str) -> windows::core::Result<Option<String>> {
    unsafe {
        let list = query(services, "SELECT InstanceName FROM WmiMonitorBrightness", false)?;
        let name = objects(&list).find_map(|o| prop_string(&o, w!("InstanceName")).filter(|name| same_hardware(name, code)));
        Ok(name)
    }
}

/// The panel's level from its last event, else read now. No reading counts as an error: the instance may be gone, and a new
/// connection looks the panel up again.
unsafe fn panel_level(services: &IWbemServices, name: &str) -> windows::core::Result<u8> {
    let kept = PANEL.lock().unwrap().as_ref().filter(|(panel, _)| panel.eq_ignore_ascii_case(name)).map(|&(_, level)| level);
    if let Some(level) = kept {
        return Ok(level);
    }
    unsafe {
        let wql = format!("SELECT CurrentBrightness FROM WmiMonitorBrightness WHERE InstanceName='{}'", wql_escape(name));
        let list = query(services, &wql, false)?;
        let level = objects(&list).next().and_then(|o| prop_u8(&o, w!("CurrentBrightness")));
        level.ok_or_else(windows::core::Error::empty)
    }
}

/// WmiMonitorBrightnessMethods.WmiSetBrightness(Timeout 0, Brightness) on the panel's instance.
unsafe fn panel_set(wmi: &mut Wmi, name: &str, percent: u8) -> windows::core::Result<()> {
    unsafe {
        let params = match &wmi.params {
            Some(params) => params.clone(),
            None => {
                let mut class = None;
                wmi.services.GetObject(&BSTR::from("WmiMonitorBrightnessMethods"), Default::default(), None, Some(&mut class), None)?;
                let class = class.ok_or_else(windows::core::Error::empty)?;
                let mut input = None;
                class.GetMethod(w!("WmiSetBrightness"), 0, &mut input, std::ptr::null_mut())?;
                let params = input.ok_or_else(windows::core::Error::empty)?.SpawnInstance(0)?;
                // WMI takes a uint32 as VT_I4 (a VT_UI4 is a type mismatch, 0x80041005); a uint8 as VT_UI1.
                params.Put(w!("Timeout"), 0, &VARIANT::from(0i32), 0)?;
                wmi.params.insert(params).clone()
            }
        };
        params.Put(w!("Brightness"), 0, &VARIANT::from(percent), 0)?;
        // An object path takes the key in double quotes (WQL above takes single ones).
        let path = BSTR::from(format!(r#"WmiMonitorBrightnessMethods.InstanceName="{}""#, name.replace('\\', r"\\").replace('"', r#"\""#)));
        // Its event tells the level the panel makes of it; none comes when that is the one it has, and then it is read.
        *PANEL.lock().unwrap() = None;
        wmi.services.ExecMethod(&path, &BSTR::from("WmiSetBrightness"), Default::default(), None, &params, None, None)
    }
}

/// Runs `f` on the monitor's physical monitors and releases them; None when it has none.
unsafe fn physical<T>(monitor: HMONITOR, f: impl FnOnce(&[PHYSICAL_MONITOR]) -> T) -> Option<T> {
    unsafe {
        let mut count = 0;
        if GetNumberOfPhysicalMonitorsFromHMONITOR(monitor, &mut count).is_err() || count == 0 {
            return None;
        }
        let mut list = vec![PHYSICAL_MONITOR::default(); count as usize];
        GetPhysicalMonitorsFromHMONITOR(monitor, &mut list).ok()?;
        let out = f(&list);
        let _ = DestroyPhysicalMonitors(&list);
        Some(out)
    }
}

/// The monitor's hardware code ("BOE0812"): the second part of its device id, `MONITOR\BOE0812\{...}\0001`.
unsafe fn hardware_code(monitor: HMONITOR) -> Option<String> {
    unsafe {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool() {
            return None;
        }
        let mut device = DISPLAY_DEVICEW { cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
        if !EnumDisplayDevicesW(PCWSTR(info.szDevice.as_ptr()), 0, &mut device, 0).as_bool() {
            return None;
        }
        let end = device.DeviceID.iter().position(|&c| c == 0).unwrap_or(device.DeviceID.len());
        String::from_utf16_lossy(&device.DeviceID[..end]).split('\\').nth(1).filter(|c| !c.is_empty()).map(str::to_owned)
    }
}

/// A WMI monitor instance (`DISPLAY\BOE0812\4&2b...&UID8388688_0`) belongs to the monitor with that hardware code.
fn same_hardware(instance: &str, code: &str) -> bool {
    instance.split('\\').nth(1).is_some_and(|c| c.eq_ignore_ascii_case(code))
}

/// A value inside single quotes in WQL or an object path: backslash and quote escaped.
fn wql_escape(s: &str) -> String {
    s.replace('\\', r"\\").replace('\'', r"\'")
}

unsafe fn prop_string(object: &IWbemClassObject, name: PCWSTR) -> Option<String> {
    unsafe {
        let mut value = VARIANT::default();
        object.Get(name, 0, &mut value, None, None).ok()?;
        let text = BSTR::try_from(&value).ok().map(|b| b.to_string());
        let _ = VariantClear(&mut value);
        text.filter(|t| !t.is_empty())
    }
}

/// A slider percent on the monitor's own DDC/CI scale.
fn ddc_value(min: u32, max: u32, percent: u8) -> u32 {
    min + ((max - min) as f64 * percent.min(100) as f64 / 100.0).round() as u32
}

/// A DDC/CI reading on the monitor's own scale (often 0..100, not always) as a percent.
fn ddc_percent(min: u32, current: u32, max: u32) -> Option<u8> {
    if max <= min {
        return None;
    }
    let span = (max - min) as f64;
    Some(((current.clamp(min, max) - min) as f64 * 100.0 / span).round() as u8)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    /// Laptop panels never get DDC/CI; external outputs do; in doubt (no path found) a monitor counts as a panel.
    #[test]
    fn panels_are_told_from_external_monitors() {
        use windows::Win32::Devices::Display::{DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EXTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HDMI};
        let (int, edp, udi) = (DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED);
        let (hdmi, dp) = (DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HDMI, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EXTERNAL);
        assert!(shows_panel(&[edp]) && shows_panel(&[int]) && shows_panel(&[udi]));
        assert!(!shows_panel(&[hdmi]) && !shows_panel(&[dp]));
        // Duplicated onto the panel: still the panel.
        assert!(shows_panel(&[hdmi, edp]));
        assert!(shows_panel(&[]));
    }

    /// One screen or every screen: the calling window's monitor always first and only once, a refused other one left out.
    #[test]
    fn a_write_goes_to_its_own_monitor_first_then_the_others() {
        let none = |_| false;
        assert_eq!(targets(7, &[], true, none), vec![7]);
        assert_eq!(targets(7, &[3, 7, 9], true, none), vec![7, 3, 9]);
        assert_eq!(targets(7, &[3, 3, 9], true, none), vec![7, 3, 9]);
        assert_eq!(targets(7, &[3, 7, 9], true, |m| m == 3), vec![7, 9]);
        // The own monitor is set even when it refused before, as with the option off.
        assert_eq!(targets(7, &[3, 7], true, |m| m == 7), vec![7, 3]);
    }

    /// A change made outside Crest on one screen (Windows' slider, the brightness keys): the others follow it, that one is left as
    /// it is, so its own event never comes back as another change (#134).
    #[test]
    fn an_outside_change_moves_only_the_other_screens() {
        let none = |_| false;
        assert_eq!(targets(7, &[3, 7, 9], false, none), vec![3, 9]);
        assert_eq!(targets(7, &[3, 7, 9], false, |m| m == 9), vec![3]);
        assert_eq!(targets(7, &[7], false, none), Vec::<isize>::new());
    }

    /// Live: prints each monitor and whether it counts as a panel (a laptop's own screen must).
    #[test]
    #[ignore]
    fn panels_live() {
        unsafe {
            for m in monitors() {
                println!("{:?} code {:?} panel {}", m.0, hardware_code(m), is_panel(m));
            }
        }
    }

    #[test]
    fn ddc_percent_maps_the_monitor_scale() {
        assert_eq!(ddc_percent(0, 70, 100), Some(70));
        assert_eq!(ddc_percent(0, 128, 255), Some(50));
        assert_eq!(ddc_percent(20, 20, 120), Some(0));
        // Out of range readings are clamped, a broken range is no reading.
        assert_eq!(ddc_percent(0, 300, 100), Some(100));
        assert_eq!(ddc_percent(50, 50, 50), None);
        assert_eq!(ddc_percent(80, 10, 20), None);
    }

    #[test]
    fn slider_percent_goes_back_to_the_monitor_scale() {
        assert_eq!(ddc_value(0, 100, 70), 70);
        assert_eq!(ddc_value(0, 255, 50), 128);
        assert_eq!(ddc_value(20, 120, 0), 20);
        assert_eq!(ddc_value(0, 100, 250), 100);
        for p in [0, 33, 50, 99, 100] {
            assert_eq!(ddc_percent(0, ddc_value(0, 255, p), 255), Some(p));
        }
    }

    /// A monitor's next command waits for GAP after its last one: none before the first, the rest of it after a reading.
    #[test]
    fn ddc_commands_are_spaced() {
        let now = Instant::now();
        let mut known = Known::default();
        assert_eq!(known.wait(now), Duration::ZERO);
        known.read(None, now);
        assert_eq!(known.wait(now), GAP);
        assert_eq!(known.wait(now + Duration::from_millis(20)), Duration::from_millis(30));
        assert_eq!(known.wait(now + GAP * 2), Duration::ZERO);
    }

    /// A reading gives the scale a write needs and the level the Overview shows. A write leaves only the scale, a miss of either nothing.
    #[test]
    fn a_monitor_scale_is_kept_until_a_command_misses() {
        let now = Instant::now();
        let mut known = Known::default();
        known.read(Some((0, 128, 255)), now);
        assert_eq!((known.range, known.fresh(now)), (Some((0, 255)), Some(50)));
        // The poll's last level is always fresh; the one the Overview read itself 3 s ago is not, so it reads again.
        assert_eq!(known.fresh(now + POLL + Duration::from_millis(400)), Some(50));
        assert_eq!(known.fresh(now + Duration::from_millis(2900)), None);
        known.wrote(true);
        assert_eq!((known.range, known.fresh(now)), (Some((0, 255)), None));
        known.wrote(false);
        assert_eq!((known.range, known.fresh(now)), (None, None));
        known.read(Some((0, 40, 100)), now);
        known.read(None, now);
        assert_eq!((known.range, known.fresh(now)), (None, None));
    }

    /// A monitor on a scale of 0..200 that counts its readings and notes its writes; `next` is what becomes of the next write.
    #[derive(Default)]
    struct Fake {
        level: Cell<u32>,
        reads: Cell<u32>,
        writes: RefCell<Vec<u32>>,
        next: Cell<Next>,
    }

    #[derive(Clone, Copy, Default, PartialEq)]
    enum Next {
        #[default]
        Taken,
        /// The call fails.
        Refused,
        /// The call succeeds, but the monitor missed it.
        Lost,
    }

    impl Ddc for Fake {
        fn read(&self) -> Option<Reading> {
            self.reads.set(self.reads.get() + 1);
            Some((0, self.level.get(), 200))
        }

        fn set(&self, value: u32) -> bool {
            self.writes.borrow_mut().push(value);
            let next = self.next.take();
            if next == Next::Taken {
                self.level.set(value);
            }
            next != Next::Refused
        }
    }

    /// A drag reads the monitor once, for its scale; each step is then one write, GAP after the command before it.
    #[test]
    fn a_slider_step_is_one_write() {
        let (key, monitor, start) = ((-1, 0), Fake::default(), Instant::now());
        for percent in [10, 20, 30, 40] {
            assert_eq!(ddc_write(key, &monitor, percent), Some(true));
        }
        assert_eq!(monitor.reads.get(), 1);
        assert_eq!(*monitor.writes.borrow(), [20, 40, 60, 80]);
        assert!(start.elapsed() >= GAP * 4);
    }

    /// A write the monitor refuses on the kept scale reads it again and is sent once more.
    #[test]
    fn a_refused_write_reads_the_scale_again() {
        let (key, monitor) = ((-1, 1), Fake::default());
        assert_eq!(ddc_write(key, &monitor, 10), Some(true));
        monitor.next.set(Next::Refused);
        assert_eq!(ddc_write(key, &monitor, 50), Some(true));
        assert_eq!((monitor.level.get(), monitor.reads.get()), (100, 2));
    }

    /// The monitor missed the drag's last write: read back, it gets it again. One that took it gets nothing, and a newer write wins.
    #[test]
    fn the_last_write_is_read_back() {
        let (key, monitor) = ((-1, 2), Fake::default());
        ddc_write(key, &monitor, 10);
        monitor.next.set(Next::Lost);
        assert_eq!(ddc_write(key, &monitor, 50), Some(true));
        assert!(!ddc_check(key, &monitor, 50, || false));
        assert_eq!(monitor.level.get(), 20);
        // Nothing went out, so the newer write goes at once.
        assert_eq!(known(key).lock().unwrap().wait(Instant::now()), Duration::ZERO);
        assert!(ddc_check(key, &monitor, 50, || true));
        assert_eq!(monitor.level.get(), 100);
        assert!(!ddc_check(key, &monitor, 50, || true));
        assert_eq!(*monitor.writes.borrow(), [20, 100, 100]);
    }

    /// A monitor that ignores its writes (a fixed picture mode): the Overview shows the level it has, neither the slider's nor the one the
    /// read back sent again. One that took the write is not read once more for it.
    #[test]
    fn a_write_does_not_tell_the_level() {
        let (key, monitor) = ((-1, 3), Fake::default());
        monitor.level.set(80);
        monitor.next.set(Next::Lost);
        assert_eq!(ddc_write(key, &monitor, 80), Some(true));
        assert_eq!(ddc_current(key, &monitor), Some(40));
        monitor.next.set(Next::Lost);
        assert!(ddc_check(key, &monitor, 80, || true));
        assert_eq!(ddc_current(key, &monitor), Some(40));
        assert_eq!(ddc_write(key, &monitor, 80), Some(true));
        assert!(!ddc_check(key, &monitor, 80, || true));
        let reads = monitor.reads.get();
        assert_eq!((ddc_current(key, &monitor), monitor.reads.get()), (Some(80), reads));
    }

    /// Another set of monitors forgets every monitor's scale: a handle may show another monitor now.
    #[test]
    fn another_set_of_monitors_forgets_the_scales() {
        let mut bus = Bus::default();
        bus.on(vec![1, 2]);
        bus.known.entry((2, 0)).or_default();
        bus.on(vec![1, 2]);
        assert!(bus.known.contains_key(&(2, 0)));
        bus.on(vec![1]);
        assert!(bus.known.is_empty());
    }

    #[test]
    fn a_wmi_panel_matches_its_monitor_by_hardware_code() {
        assert!(same_hardware(r"DISPLAY\BOE0812\4&2b7f1d2&0&UID8388688_0", "BOE0812"));
        assert!(same_hardware(r"DISPLAY\boe0812\x_0", "BOE0812"));
        assert!(!same_hardware(r"DISPLAY\LGD06B9\x_0", "BOE0812"));
        assert!(!same_hardware("garbage", "BOE0812"));
        assert_eq!(wql_escape(r"DISPLAY\A'B"), r"DISPLAY\\A\'B");
    }
}
