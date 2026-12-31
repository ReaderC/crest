//! The quick panel's Wi-Fi page, through Windows.Devices.WiFi: the networks nearby, connecting with a saved profile or a
//! password typed once, and disconnecting. While a scan runs the page lists what Windows' own list has (`nearby`, wlanapi).
//!
//! Windows asks the user's location consent for every call of either. `taskbar_wifi_scan` only reads it (`CheckAccess`,
//! which never prompts), and only `taskbar_wifi_allow`, run by a click on the page, may show Windows' prompt
//! (`RequestAccessAsync`). Stato's signal (sysevents.rs) is followed only once `checked` reads allowed. The password passes once,
//! into Windows' credential, and is never logged nor put in an error: every answer is a fixed word ("denied", "settings", "none",
//! "unavailable", "password", "timeout", "failed").
//!
//! Only bars call these (`bar::from_bar`, the notch refused too). The Store package declares no `wiFiControl`, so there each
//! command answers "settings" (the bar never runs there anyway).

use std::cmp::Reverse;
use std::ffi::c_void;
use std::mem::transmute;
use std::ptr::{null, null_mut};
use std::slice::from_raw_parts;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::WebviewWindow;
use windows::core::{s, GUID, HSTRING};
use windows::Devices::WiFi::{WiFiAccessStatus, WiFiAdapter, WiFiAvailableNetwork, WiFiConnectionStatus, WiFiReconnectionKind};
use windows::Networking::Connectivity::{ConnectionProfileFilter, NetworkAuthenticationType, NetworkInformation};
use windows::Security::Authorization::AppCapabilityAccess::{AppCapability, AppCapabilityAccessStatus};
use windows::Security::Credentials::PasswordCredential;
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::NetworkManagement::WiFi::{
    DOT11_AUTH_ALGORITHM, DOT11_AUTH_ALGO_80211_OPEN, DOT11_AUTH_ALGO_80211_SHARED_KEY, DOT11_AUTH_ALGO_OWE, DOT11_AUTH_ALGO_RSNA_PSK, DOT11_AUTH_ALGO_WPA3_SAE,
    DOT11_AUTH_ALGO_WPA_NONE, DOT11_AUTH_ALGO_WPA_PSK, WLAN_AVAILABLE_NETWORK, WLAN_AVAILABLE_NETWORK_CONNECTED, WLAN_AVAILABLE_NETWORK_HAS_PROFILE,
    WLAN_AVAILABLE_NETWORK_LIST, WLAN_INTERFACE_INFO, WLAN_INTERFACE_INFO_LIST,
};
use windows::Win32::System::LibraryLoader::GetProcAddress;
use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
use windows_future::AsyncStatus;

use super::bar;
use crate::sysevents::Wlan;

/// What a network asks to join: nothing, a password, or more than the page offers (Windows' settings).
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Open,
    Personal,
    Enterprise,
}

/// One row of the page.
#[derive(Serialize, Debug, PartialEq)]
pub struct WifiNetwork {
    ssid: String,
    /// 0 to 4.
    bars: u8,
    kind: Kind,
    /// Windows has a WLAN profile of that name.
    saved: bool,
    connected: bool,
}

/// `state`: "allowed" (with the rows), "ask" (Windows would prompt), "denied" (refused in Windows' privacy settings), "none" (no
/// Wi-Fi adapter).
#[derive(Serialize)]
pub struct WifiList {
    state: &'static str,
    networks: Vec<WifiNetwork>,
}

/// A network as the adapter's report or Windows' own list gives it.
struct Seen {
    ssid: String,
    bars: u8,
    kind: Kind,
    direct: bool,
}

/// Enhanced open (OWE) is open; WEP and every pre-shared key ask a password; 802.1X, Ihv and unknown kinds go to Windows' settings.
fn kind_of(auth: NetworkAuthenticationType) -> Kind {
    use NetworkAuthenticationType as A;
    match auth {
        A::None | A::Open80211 | A::Owe => Kind::Open,
        A::WpaPsk | A::RsnaPsk | A::Wpa3Sae | A::SharedKey80211 | A::WpaNone => Kind::Personal,
        _ => Kind::Enterprise,
    }
}

/// `kind_of` for Windows' own list.
fn listed_kind(auth: DOT11_AUTH_ALGORITHM) -> Kind {
    match auth {
        DOT11_AUTH_ALGO_80211_OPEN | DOT11_AUTH_ALGO_OWE => Kind::Open,
        DOT11_AUTH_ALGO_80211_SHARED_KEY | DOT11_AUTH_ALGO_WPA_PSK | DOT11_AUTH_ALGO_WPA_NONE | DOT11_AUTH_ALGO_RSNA_PSK | DOT11_AUTH_ALGO_WPA3_SAE => Kind::Personal,
        _ => Kind::Enterprise,
    }
}

/// One row per name with its strongest signal, hidden networks and Wi-Fi Direct left out; the network in use first, then by
/// signal, then by name.
fn rows(seen: Vec<Seen>, connected: Option<&str>, saved: &[String]) -> Vec<WifiNetwork> {
    let mut out: Vec<WifiNetwork> = Vec::new();
    for s in seen.into_iter().filter(|s| !s.direct && !s.ssid.is_empty()) {
        let bars = s.bars.min(4);
        match out.iter_mut().find(|n| n.ssid == s.ssid) {
            Some(n) if n.bars >= bars => {}
            Some(n) => {
                n.bars = bars;
                n.kind = s.kind;
            }
            None => out.push(WifiNetwork { connected: connected == Some(s.ssid.as_str()), saved: saved.contains(&s.ssid), kind: s.kind, bars, ssid: s.ssid }),
        }
    }
    out.sort_by_key(|n| (!n.connected, Reverse(n.bars), n.ssid.to_lowercase()));
    out
}

/// Windows' own list as rows. A network with a profile is in it twice, so what one entry says of a name counts for the name.
fn listed(found: &[WLAN_AVAILABLE_NETWORK]) -> Vec<WifiNetwork> {
    let name = |n: &WLAN_AVAILABLE_NETWORK| String::from_utf8_lossy(&n.dot11Ssid.ucSSID[..n.dot11Ssid.uSSIDLength.min(32) as usize]).into_owned();
    let flagged = |flag: u32| found.iter().filter(move |n| n.dwFlags & flag != 0).map(name);
    let saved: Vec<String> = flagged(WLAN_AVAILABLE_NETWORK_HAS_PROFILE).collect();
    let seen = found
        .iter()
        // A quarter of the quality per bar, as in the adapter's report; Wi-Fi Direct is told by the name its standard gives it.
        .map(|n| Seen { bars: n.wlanSignalQuality.div_ceil(25) as u8, kind: listed_kind(n.dot11DefaultAuthAlgorithm), direct: name(n).starts_with("DIRECT-"), ssid: name(n) })
        .collect();
    rows(seen, flagged(WLAN_AVAILABLE_NETWORK_CONNECTED).next().as_deref(), &saved)
}

/// The networks in Windows' own list, read in some 30 ms whatever the adapter does: it fills within a second of a scan's start, while
/// the adapter's report waits some 4 s for the scan's end. None without a WLAN service.
fn nearby() -> Option<Vec<WifiNetwork>> {
    type Adapters = unsafe extern "system" fn(HANDLE, *const c_void, *mut *mut WLAN_INTERFACE_INFO_LIST) -> u32;
    type Networks = unsafe extern "system" fn(HANDLE, *const GUID, u32, *const c_void, *mut *mut WLAN_AVAILABLE_NETWORK_LIST) -> u32;
    type Free = unsafe extern "system" fn(*const c_void);
    let wlan = Wlan::open()?;
    unsafe {
        let adapters: Adapters = transmute(GetProcAddress(wlan.lib, s!("WlanEnumInterfaces"))?);
        let networks: Networks = transmute(GetProcAddress(wlan.lib, s!("WlanGetAvailableNetworkList"))?);
        let free: Free = transmute(GetProcAddress(wlan.lib, s!("WlanFreeMemory"))?);
        let mut all = null_mut();
        if adapters(wlan.handle, null(), &mut all) != 0 {
            return None;
        }
        let ids: Vec<GUID> = from_raw_parts((&raw const (*all).InterfaceInfo).cast::<WLAN_INTERFACE_INFO>(), (*all).dwNumberOfItems as usize).iter().map(|a| a.InterfaceGuid).collect();
        free(all.cast());
        let mut found = Vec::new();
        for id in &ids {
            let mut list = null_mut();
            // Refused by an adapter that is off.
            if networks(wlan.handle, id, 0, null(), &mut list) == 0 {
                found.extend_from_slice(from_raw_parts((&raw const (*list).Network).cast::<WLAN_AVAILABLE_NETWORK>(), (*list).dwNumberOfItems as usize));
                free(list.cast());
            }
        }
        Some(listed(&found))
    }
}

/// Windows' prompt answered "allowed" in this run. An unpackaged app may read "not declared" from `CheckAccess` even then, so
/// that reading counts as allowed once the prompt granted it; after a restart the first click answers at once.
static GRANTED: AtomicBool = AtomicBool::new(false);

/// Windows' consent as `CheckAccess` reads it, `granted` being the prompt's answer in this run. An unpackaged app may get "not
/// declared": its click asks Windows, which answers at once when Crest is already allowed.
fn access_word(s: AppCapabilityAccessStatus, granted: bool) -> &'static str {
    match s {
        AppCapabilityAccessStatus::Allowed => "allowed",
        AppCapabilityAccessStatus::NotDeclaredByApp if granted => "allowed",
        AppCapabilityAccessStatus::UserPromptRequired | AppCapabilityAccessStatus::NotDeclaredByApp => "ask",
        _ => "denied",
    }
}

/// The answer to Windows' prompt.
fn request_word(s: WiFiAccessStatus) -> &'static str {
    if s == WiFiAccessStatus::Allowed { "allowed" } else { "denied" }
}

fn connect_code(s: WiFiConnectionStatus) -> Result<(), &'static str> {
    use WiFiConnectionStatus as S;
    match s {
        S::Success => Ok(()),
        S::InvalidCredential => Err("password"),
        S::NetworkNotAvailable => Err("unavailable"),
        S::Timeout => Err("timeout"),
        S::UnsupportedAuthenticationProtocol => Err("settings"),
        S::AccessRevoked => Err("denied"),
        _ => Err("failed"),
    }
}

/// How long a connect may take from the click on: Windows may never answer one (#301).
const CONNECT_LIMIT: Duration = Duration::from_secs(30);
/// How long a scan may hold up the connects that wait for it: some 4 s are usual, and Windows gives one up itself after 20 s.
const SCAN_LIMIT: Duration = Duration::from_secs(25);

/// Looks every 50 ms until it is `over`, or `end` has come: whether it was over.
fn by(end: Instant, mut over: impl FnMut() -> bool) -> bool {
    while !over() {
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    true
}

/// Whether the operation of that status has yet to end.
fn running(status: windows::core::Result<AsyncStatus>) -> bool {
    status == Ok(AsyncStatus::Started)
}

/// Set by the connecting row's Cancel (#174), which the connect under way sees as it waits.
static CANCELLED: AtomicBool = AtomicBool::new(false);

/// `by` for a connect: "cancelled" once `cancel` is set, also when it was over, "timeout" when `end` came first.
fn waited(end: Instant, cancel: &AtomicBool, mut over: impl FnMut() -> bool) -> Result<(), &'static str> {
    let cancelled = || cancel.load(Ordering::SeqCst);
    let ended = by(end, || cancelled() || over());
    if cancelled() {
        return Err("cancelled");
    }
    ended.then_some(()).ok_or("timeout")
}

/// The calling window must be a bar. The Store package declares `wiFiControl` for the page (packaging/store/AppxManifest.xml).
fn guard(window: &WebviewWindow) -> Result<(), String> {
    bar::from_bar(window)
}

/// Runs `job` on a COM thread (it waits on WinRT); any failure is a fixed word.
async fn run<T: Send + 'static>(job: impl FnOnce() -> Result<T, &'static str> + Send + 'static) -> Result<T, String> {
    crate::quick::blocking(job).await.map_err(|_| "failed".to_string())?.map_err(String::from)
}

/// Windows' consent, read without prompting: by the page, and by sysevents.rs before it follows Stato's signal.
pub(crate) fn checked() -> &'static str {
    AppCapability::Create(&HSTRING::from("wiFiControl")).and_then(|c| c.CheckAccess()).map(|s| access_word(s, GRANTED.load(Ordering::Relaxed))).unwrap_or("denied")
}

/// The adapter of the page's last finished scan, for connecting: its report holds what that scan found, a new object's only what
/// Windows' own list has at that moment.
static ADAPTER: Mutex<Option<WiFiAdapter>> = Mutex::new(None);

/// Held while a scan runs, and by a connect as it looks its network up: Windows holds a scan for 20 s and then fails it when an
/// adapter is looked up meanwhile.
static SCANNING: Mutex<()> = Mutex::new(());

/// Waits for the scan under way, if any, and keeps the next from starting.
fn after_scan() -> MutexGuard<'static, ()> {
    SCANNING.lock().unwrap_or_else(|e| e.into_inner())
}

/// The value kept in `slot`, or a new one from `find` when none is kept (a failure keeps nothing).
fn kept<T: Clone>(slot: &Mutex<Option<T>>, find: impl FnOnce() -> Result<T, &'static str>) -> Result<T, &'static str> {
    let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(a) = slot.as_ref() {
        return Ok(a.clone());
    }
    let found = find();
    *slot = found.as_ref().ok().cloned();
    found
}

/// A new value from `find`, kept in `slot` only once `scan` has run on it, the lock not held meanwhile: a connect during the scan
/// still gets the previous object with its full report. With none before it the new one is kept from the start, so nothing looks for
/// another during the scan (SCANNING). A failed find keeps nothing; a scan that fails to start keeps what it found.
fn rescanned<T: Clone>(slot: &Mutex<Option<T>>, find: impl FnOnce() -> Result<T, &'static str>, scan: impl FnOnce(&T) -> Result<(), &'static str>) -> Result<T, &'static str> {
    let found = {
        let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
        let found = find();
        if slot.is_none() {
            *slot = found.as_ref().ok().cloned();
        }
        found
    };
    let scanned = found.as_ref().map_or(Ok(()), scan);
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = found.as_ref().ok().cloned();
    scanned.and(found)
}

/// The first Wi-Fi adapter, "none" without one. Each scan looks it up again, so an adapter plugged or pulled is seen.
fn find_adapter() -> Result<WiFiAdapter, &'static str> {
    let all = WiFiAdapter::FindAllAdaptersAsync().and_then(|op| op.join()).map_err(|_| "failed")?;
    all.into_iter().next().ok_or("none")
}

/// The adapter of the last scan, for connecting and disconnecting.
fn adapter() -> Result<WiFiAdapter, &'static str> {
    kept(&ADAPTER, find_adapter)
}

/// The networks in the adapter's report; one whose read fails is left out.
fn seen(adapter: &WiFiAdapter) -> Result<Vec<Seen>, &'static str> {
    let report = adapter.NetworkReport().and_then(|r| r.AvailableNetworks()).map_err(|_| "failed")?;
    Ok(report
        .into_iter()
        .filter_map(|n| {
            Some(Seen {
                ssid: n.Ssid().ok()?.to_string_lossy(),
                bars: n.SignalBars().ok()?,
                kind: kind_of(n.SecuritySettings().and_then(|s| s.NetworkAuthenticationType()).ok()?),
                direct: n.IsWiFiDirect().ok()?,
            })
        })
        .collect())
}

/// The strongest network of that name in the adapter's report.
fn reported(adapter: &WiFiAdapter, ssid: &str) -> Result<Option<WiFiAvailableNetwork>, &'static str> {
    let report = adapter.NetworkReport().and_then(|r| r.AvailableNetworks()).map_err(|_| "failed")?;
    Ok(report.into_iter().filter(|n| n.Ssid().is_ok_and(|s| s.to_string_lossy() == ssid)).max_by_key(|n| n.SignalBars().unwrap_or(0)))
}

/// The page's rows: after a fresh scan when `scan` (its open, the consent and its refresh button), else as Windows' own list has them
/// now. Without consent, only the state: nothing else is called.
#[tauri::command]
pub async fn taskbar_wifi_scan(window: WebviewWindow, scan: bool) -> Result<WifiList, String> {
    guard(&window)?;
    run(move || {
        let state = checked();
        if state != "allowed" {
            return Ok(WifiList { state, networks: vec![] });
        }
        if !scan {
            return nearby().map(|networks| WifiList { state, networks }).ok_or("failed");
        }
        // WinRT runs an operation from its creation: the saved profiles are read during the scan and joined after it.
        let saved = ConnectionProfileFilter::new().and_then(|f| {
            f.SetIsWlanConnectionProfile(true)?;
            NetworkInformation::FindConnectionProfilesAsync(&f)
        });
        let found = match SCANNING.try_lock() {
            // Another bar's scan is under way: its report serves this one too.
            Err(TryLockError::WouldBlock) => {
                drop(after_scan());
                adapter()
            }
            // A failed scan still leaves the last report.
            _held => rescanned(&ADAPTER, find_adapter, |a| a.ScanAsync().map_err(|_| "failed").map(|op| { by(Instant::now() + SCAN_LIMIT, || !running(op.Status())); })),
        };
        let adapter = match found {
            Err("none") => return Ok(WifiList { state: "none", networks: vec![] }),
            other => other?,
        };
        // Asked after the scan, so a network joined or left during it shows; it runs alongside the report's read.
        let connected = adapter.NetworkAdapter().and_then(|n| n.GetConnectedProfileAsync()).ok();
        let seen = seen(&adapter)?;
        let connected = connected
            .and_then(|op| op.join().and_then(|p| p.WlanConnectionProfileDetails()).and_then(|d| d.GetConnectedSsid()).ok())
            .map(|s| s.to_string_lossy())
            .filter(|s| !s.is_empty());
        let saved: Vec<String> = saved
            .and_then(|op| op.join())
            .map(|list| list.into_iter().filter_map(|p| p.ProfileName().ok()).map(|n| n.to_string_lossy()).collect())
            .unwrap_or_default();
        Ok(WifiList { state, networks: rows(seen, connected.as_deref(), &saved) })
    })
    .await
}

/// The click on "Show nearby networks": Windows' prompt. "allowed" or "denied". The page then asks the focus back
/// (`taskbar_wifi_focus`), only if it still waits with the panel open.
#[tauri::command]
pub async fn taskbar_wifi_allow(window: WebviewWindow) -> Result<String, String> {
    guard(&window)?;
    let word = run(|| WiFiAdapter::RequestAccessAsync().and_then(|op| op.join()).map(request_word).map_err(|_| "failed")).await?;
    GRANTED.store(word == "allowed", Ordering::Relaxed);
    crate::sysevents::consent_changed();
    Ok(word.into())
}

/// The bar takes back the focus Windows' prompt took. A plain `SetForegroundWindow`, which Windows refuses once the user went to
/// another app; tao's `set_focus` would then tap Alt into that app and take the focus anyway.
#[tauri::command]
pub fn taskbar_wifi_focus(window: WebviewWindow) -> Result<(), String> {
    guard(&window)?;
    let hwnd = window.hwnd().map_err(|_| "failed")?;
    let _ = unsafe { SetForegroundWindow(HWND(hwnd.0)) };
    Ok(())
}

/// Joins `ssid` as the last report saw it, or as Windows' own list has it now (no scan of its own), with Windows' saved profile
/// when `password` is None, else with that password, which Windows saves with automatic reconnection as it does itself. It starts
/// once the scan under way is over.
#[tauri::command]
pub async fn taskbar_wifi_connect(window: WebviewWindow, ssid: String, password: Option<String>) -> Result<(), String> {
    guard(&window)?;
    run(move || {
        if checked() != "allowed" {
            return Err("denied");
        }
        CANCELLED.store(false, Ordering::SeqCst);
        let end = Instant::now() + CONNECT_LIMIT;
        // The page scans as it opens, so most clicks fall into a scan: maybe why Windows left some without an answer (#301).
        let mut idle = None;
        waited(end, &CANCELLED, || {
            idle = SCANNING.try_lock().ok();
            idle.is_some()
        })?;
        let mut adapter = adapter()?;
        let mut net = reported(&adapter, &ssid)?;
        if net.is_none() {
            // A row only Windows' own list has yet: with no scan under way a new adapter's report is that list.
            adapter = find_adapter()?;
            net = reported(&adapter, &ssid)?;
        }
        drop(idle);
        let net = net.ok_or("unavailable")?;
        let auth = net.SecuritySettings().and_then(|s| s.NetworkAuthenticationType()).map_err(|_| "failed")?;
        if kind_of(auth) == Kind::Enterprise {
            return Err("settings");
        }
        // Cancelled as it looked the network up: the one in use stays.
        if CANCELLED.load(Ordering::SeqCst) {
            return Err("cancelled");
        }
        let auto = WiFiReconnectionKind::Automatic;
        let op = match password {
            Some(p) if p.is_empty() => return Err("password"),
            Some(p) => {
                let cred = PasswordCredential::new().map_err(|_| "failed")?;
                cred.SetPassword(&HSTRING::from(p.as_str())).map_err(|_| "failed")?;
                drop(p);
                adapter.ConnectWithPasswordCredentialAsync(&net, auto, &cred)
            }
            None => adapter.ConnectAsync(&net, auto),
        }
        .map_err(|_| "failed")?;
        if let Err(word) = waited(end, &CANCELLED, || !running(op.Status())) {
            let _ = op.Cancel();
            // Cancel leaves what Windows had joined of it; out of time, Windows may be on another network by now, which stays.
            if word == "cancelled" {
                let _ = adapter.Disconnect();
            }
            return Err(word);
        }
        connect_code(op.GetResults().and_then(|r| r.ConnectionStatus()).map_err(|_| "failed")?)
    })
    .await
}

/// Stops the connect under way (its row's Cancel, #174), whatever it waits for. Nothing when none is.
#[tauri::command]
pub fn taskbar_wifi_cancel(window: WebviewWindow) -> Result<(), String> {
    guard(&window)?;
    CANCELLED.store(true, Ordering::SeqCst);
    Ok(())
}

/// Leaves the network in use.
#[tauri::command]
pub async fn taskbar_wifi_disconnect(window: WebviewWindow) -> Result<(), String> {
    guard(&window)?;
    run(|| {
        if checked() != "allowed" {
            return Err("denied");
        }
        adapter()?.Disconnect().map_err(|_| "failed")?;
        // Windows answers before it has left, and the page reads its list next.
        by(Instant::now() + Duration::from_secs(1), || !nearby().is_some_and(|l| l.iter().any(|n| n.connected)));
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::NetworkManagement::WiFi::{DOT11_AUTH_ALGO_RSNA, DOT11_AUTH_ALGO_WPA, DOT11_AUTH_ALGO_WPA3_ENT};
    use windows_future::{IAsyncAction, IAsyncOperation};

    fn seen(ssid: &str, bars: u8, auth: NetworkAuthenticationType) -> Seen {
        Seen { ssid: ssid.into(), bars, kind: kind_of(auth), direct: false }
    }

    #[test]
    fn one_row_per_name_the_strongest_kept_the_one_in_use_first() {
        let psk = NetworkAuthenticationType::RsnaPsk;
        let list = rows(
            vec![seen("Cafe", 1, psk), seen("Home", 2, psk), seen("Cafe", 3, psk), seen("Lab", 4, NetworkAuthenticationType::Open80211)],
            Some("Home"),
            &["Home".to_string()],
        );
        assert_eq!(list.iter().map(|n| (n.ssid.as_str(), n.bars, n.connected)).collect::<Vec<_>>(), [("Home", 2, true), ("Lab", 4, false), ("Cafe", 3, false)]);
        assert!(list[0].saved && !list[2].saved);
        assert_eq!(list[1].kind, Kind::Open);
    }

    #[test]
    fn equal_signals_sort_by_name_and_bars_stay_in_range() {
        let open = NetworkAuthenticationType::Open80211;
        let list = rows(vec![seen("beta", 9, open), seen("Alpha", 4, open)], None, &[]);
        assert_eq!(list.iter().map(|n| (n.ssid.as_str(), n.bars)).collect::<Vec<_>>(), [("Alpha", 4), ("beta", 4)]);
    }

    #[test]
    fn hidden_and_wifi_direct_networks_are_left_out() {
        let psk = NetworkAuthenticationType::RsnaPsk;
        let mut direct = seen("DIRECT-xy", 4, psk);
        direct.direct = true;
        assert!(rows(vec![seen("", 4, psk), direct], None, &[]).is_empty());
    }

    #[test]
    fn security_decides_password_or_settings() {
        use NetworkAuthenticationType as A;
        for a in [A::None, A::Open80211, A::Owe] {
            assert_eq!(kind_of(a), Kind::Open);
        }
        for a in [A::WpaPsk, A::RsnaPsk, A::Wpa3Sae, A::SharedKey80211, A::WpaNone] {
            assert_eq!(kind_of(a), Kind::Personal);
        }
        for a in [A::Wpa, A::Rsna, A::Wpa3Enterprise192Bits, A::Wpa3Enterprise, A::Ihv, A::Unknown] {
            assert_eq!(kind_of(a), Kind::Enterprise);
        }
    }

    #[test]
    fn access_is_asked_only_where_windows_would_prompt() {
        use AppCapabilityAccessStatus as C;
        assert_eq!(access_word(C::Allowed, false), "allowed");
        assert_eq!(access_word(C::UserPromptRequired, false), "ask");
        assert_eq!(access_word(C::NotDeclaredByApp, false), "ask");
        assert_eq!(access_word(C::DeniedByUser, false), "denied");
        assert_eq!(access_word(C::DeniedBySystem, false), "denied");
        // Granted by the prompt in this run: honoured only where an unpackaged Crest reads "not declared".
        assert_eq!(access_word(C::NotDeclaredByApp, true), "allowed");
        assert_eq!(access_word(C::UserPromptRequired, true), "ask");
        assert_eq!(access_word(C::DeniedByUser, true), "denied");
        assert_eq!(request_word(WiFiAccessStatus::Allowed), "allowed");
        assert_eq!(request_word(WiFiAccessStatus::DeniedByUser), "denied");
        assert_eq!(request_word(WiFiAccessStatus::DeniedBySystem), "denied");
        assert_eq!(request_word(WiFiAccessStatus::Unspecified), "denied");
    }

    #[test]
    fn the_scanned_adapter_is_kept_for_connect_and_found_again_at_each_scan() {
        let slot = Mutex::new(None);
        assert_eq!(kept(&slot, || Ok(1)), Ok(1));
        // Connect and disconnect reuse the object the scan filled.
        assert_eq!(kept(&slot, || Ok(2)), Ok(1));
        // A scan looks again, and until it ends a connect still gets the previous object, the lock free.
        let during = |_: &i32| {
            assert_eq!(*slot.try_lock().expect("lock free during the scan"), Some(1));
            Ok(())
        };
        assert_eq!(rescanned(&slot, || Ok(3), during), Ok(3));
        assert_eq!(kept(&slot, || Ok(4)), Ok(3));
        // A scan that fails to start says so and keeps what it found.
        assert_eq!(rescanned(&slot, || Ok(5), |_| Err("failed")), Err("failed"));
        assert_eq!(kept(&slot, || Ok(6)), Ok(5));
        // An adapter gone at a scan is forgotten, and nothing scans.
        assert_eq!(rescanned(&slot, || Err("none"), |_| unreachable!()), Err::<i32, _>("none"));
        assert_eq!(kept(&slot, || Ok(7)), Ok(7));
    }

    #[test]
    fn nothing_looks_for_an_adapter_during_the_first_scan() {
        // Windows fails the scan 20 s later when something does.
        let slot = Mutex::new(None);
        let during = |_: &i32| {
            assert_eq!(kept(&slot, || panic!("a lookup during the scan")), Ok(1));
            Ok(())
        };
        assert_eq!(rescanned(&slot, || Ok(1), during), Ok(1));
        assert_eq!(kept(&slot, || Ok(2)), Ok(1));
    }

    /// An entry of Windows' own list.
    fn entry(ssid: &str, quality: u32, auth: DOT11_AUTH_ALGORITHM, flags: u32) -> WLAN_AVAILABLE_NETWORK {
        let mut n = WLAN_AVAILABLE_NETWORK { wlanSignalQuality: quality, dot11DefaultAuthAlgorithm: auth, dwFlags: flags, ..Default::default() };
        n.dot11Ssid.uSSIDLength = ssid.len() as u32;
        n.dot11Ssid.ucSSID[..ssid.len()].copy_from_slice(ssid.as_bytes());
        n
    }

    #[test]
    fn windows_own_list_reads_as_the_adapters_report_does() {
        // A network with a profile is in it twice: what either entry says counts for its row.
        let list = listed(&[
            entry("Home", 42, DOT11_AUTH_ALGO_RSNA_PSK, WLAN_AVAILABLE_NETWORK_HAS_PROFILE | WLAN_AVAILABLE_NETWORK_CONNECTED),
            entry("Home", 45, DOT11_AUTH_ALGO_RSNA_PSK, 0),
            entry("Caf\u{e9}", 84, DOT11_AUTH_ALGO_80211_OPEN, 0),
            entry("Office", 69, DOT11_AUTH_ALGO_RSNA, WLAN_AVAILABLE_NETWORK_HAS_PROFILE),
            entry("", 90, DOT11_AUTH_ALGO_RSNA_PSK, 0),
            entry("DIRECT-tv", 90, DOT11_AUTH_ALGO_RSNA_PSK, 0),
        ]);
        let row = |ssid: &str, bars, kind, saved, connected| WifiNetwork { ssid: ssid.into(), bars, kind, saved, connected };
        assert_eq!(list, [row("Home", 2, Kind::Personal, true, true), row("Caf\u{e9}", 4, Kind::Open, false, false), row("Office", 3, Kind::Enterprise, true, false)]);
        // The bars Windows' report gave for these qualities, measured on one PC.
        for (quality, bars) in [(0, 0), (6, 1), (24, 1), (42, 2), (48, 2), (69, 3), (82, 4), (100, 4)] {
            assert_eq!(listed(&[entry("Home", quality, DOT11_AUTH_ALGO_WPA3_SAE, 0)])[0].bars, bars, "{quality}");
        }
        for (auth, kind) in [
            (DOT11_AUTH_ALGO_OWE, Kind::Open),
            (DOT11_AUTH_ALGO_WPA3_SAE, Kind::Personal),
            (DOT11_AUTH_ALGO_WPA_PSK, Kind::Personal),
            (DOT11_AUTH_ALGO_80211_SHARED_KEY, Kind::Personal),
            (DOT11_AUTH_ALGO_WPA3_ENT, Kind::Enterprise),
            (DOT11_AUTH_ALGO_WPA, Kind::Enterprise),
        ] {
            assert_eq!(listed(&[entry("Home", 50, auth, 0)])[0].kind, kind);
        }
    }

    #[test]
    fn connection_answers_are_fixed_words() {
        use WiFiConnectionStatus as S;
        assert_eq!(connect_code(S::Success), Ok(()));
        assert_eq!(connect_code(S::InvalidCredential), Err("password"));
        assert_eq!(connect_code(S::NetworkNotAvailable), Err("unavailable"));
        assert_eq!(connect_code(S::Timeout), Err("timeout"));
        assert_eq!(connect_code(S::UnsupportedAuthenticationProtocol), Err("settings"));
        assert_eq!(connect_code(S::AccessRevoked), Err("denied"));
        assert_eq!(connect_code(S::UnspecifiedFailure), Err("failed"));
    }

    #[test]
    fn a_connects_wait_ends_with_windows_answer_its_cancel_or_its_limit() {
        let (cancel, later) = (AtomicBool::new(false), || Instant::now() + Duration::from_secs(9));
        let op = IAsyncOperation::spawn(|| {
            std::thread::sleep(Duration::from_millis(120));
            Ok(7)
        });
        assert_eq!(waited(later(), &cancel, || !running(op.Status())), Ok(()));
        assert_eq!(op.GetResults(), Ok(7));
        // One Windows never answers.
        let (_open, never) = std::sync::mpsc::channel::<()>();
        let op = IAsyncAction::spawn(move || never.recv().map_err(|_| windows::core::Error::empty()));
        let over = || !running(op.Status());
        assert_eq!(waited(Instant::now() + Duration::from_millis(120), &cancel, over), Err("timeout"));
        // Cancel needs nothing from Windows, and counts also over an answer that came with it.
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(waited(later(), &cancel, over), Err("cancelled"));
        assert_eq!(waited(later(), &cancel, || true), Err("cancelled"));
    }

    #[test]
    fn a_connect_starts_once_the_scan_is_over_and_waits_for_nothing_without_a_limit() {
        // Windows may never answer one, and the page then said "connecting" for good (#301).
        let src = include_str!("wifi.rs");
        let connect = &src[src.find("fn taskbar_wifi_connect").unwrap()..];
        let connect = &connect[..connect.find("\n}").unwrap()];
        assert!(connect.find("SCANNING").expect("waits for the scan") < connect.find("adapter()").unwrap());
        assert!(!connect.contains(".join()") && !connect.contains("after_scan()"));
    }

    #[test]
    fn only_the_click_asks_windows_and_no_message_carries_the_password_or_an_error() {
        // The module's code above its tests, read as text: one prompt, in taskbar_wifi_allow, and nothing that formats or logs.
        let src = include_str!("wifi.rs");
        let code = &src[..src.find("#[cfg(test)]").unwrap()];
        let ask = concat!("RequestAccess", "Async(");
        assert_eq!(code.matches(ask).count(), 1);
        let at = code.find(ask).unwrap();
        assert!(code.find("fn taskbar_wifi_allow").unwrap() < at && at < code.find("fn taskbar_wifi_connect").unwrap());
        for leak in ["eprintln!", "println!", "dbg!", "format!", "panic!", "e.to_string()", "{e}", "{password"] {
            assert!(!code.contains(leak), "wifi.rs must not contain {leak}");
        }
    }

    #[test]
    fn the_focus_comes_back_only_when_the_page_asks_and_never_through_taos_alt_tap() {
        // tao's set_focus sends Alt to the app in front when Windows refuses the focus; the prompt's answer focuses nothing.
        let src = include_str!("wifi.rs");
        let code = &src[..src.find("#[cfg(test)]").unwrap()];
        assert!(!code.contains(concat!("set_", "focus(")));
        let allow = &code[code.find("fn taskbar_wifi_allow").unwrap()..];
        let allow = &allow[..allow.find("\n}").unwrap()];
        assert!(!allow.contains("SetForegroundWindow"));
        assert!(code.contains("fn taskbar_wifi_focus"));
    }
}

#[cfg(test)]
mod live {
    //! One scan, as the page's first open: `cargo test --lib taskbar::wifi::live -- --ignored --nocapture`. How many networks Windows' own
    //! list has as the scan goes on, how long each read takes, when the scan ends, and whether both lists then say the same. No names.
    use super::*;

    #[test]
    #[ignore]
    fn windows_own_list_fills_while_the_first_scan_runs() {
        assert_eq!(checked(), "allowed");
        let size = |a: &WiFiAdapter| a.NetworkReport().and_then(|r| r.AvailableNetworks()).and_then(|l| l.Size()).unwrap_or(0);
        let start = Instant::now();
        let scan = std::thread::spawn(move || {
            let _held = after_scan();
            let a = rescanned(&ADAPTER, find_adapter, |a| {
                eprintln!("{:>5} ms  scan starts", start.elapsed().as_millis());
                let status = a.ScanAsync().map(|op| op.join().is_ok());
                eprintln!("{:>5} ms  scan ends, ok {status:?}", start.elapsed().as_millis());
                Ok(())
            });
            size(&a.unwrap())
        });
        while !scan.is_finished() {
            let read = Instant::now();
            let rows = nearby().expect("a WLAN service");
            eprintln!("{:>5} ms  {} networks, {} in use, read in {} ms", start.elapsed().as_millis(), rows.len(), rows.iter().filter(|n| n.connected).count(), read.elapsed().as_millis());
            assert!(adapter().is_ok());
            std::thread::sleep(Duration::from_millis(600));
        }
        let new = size(&find_adapter().unwrap());
        eprintln!("the scan's report {} entries, a new adapter's {new}", scan.join().unwrap());
        let (report, list) = (rows(seen(&adapter().unwrap()).unwrap(), None, &[]), nearby().unwrap());
        let same = |f: fn(&WifiNetwork, &WifiNetwork) -> bool| report.iter().filter(|r| list.iter().any(|n| n.ssid == r.ssid && f(n, r))).count();
        eprintln!("names in the report {}, in the list {}, in both {}; same kind {}, same bars {}", report.len(), list.len(), same(|_, _| true), same(|a, b| a.kind == b.kind), same(|a, b| a.bars == b.bars));
        assert!(start.elapsed() < Duration::from_secs(12), "something disturbed the scan");
    }
}
