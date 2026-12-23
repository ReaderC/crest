//! Settings → Resources: what Crest takes now, as Task Manager counts it. Read only while that page is open (it asks every 2 s).
//!
//! - Crest's processes: crest.exe and every descendant of it named crest.exe, msedgewebview2.exe or Pomelo.exe; an app opened from
//!   the bar is Crest's child too and does not count, nor does another app's WebView2.
//! - RAM: each one's private working set (Task Manager's Memory column).
//! - CPU: the time those processes used since the poll before, as a share of all cores.
//! - GPU: the "GPU Engine" counters per process (system.rs `Pdh`), Task Manager's way: the busiest engine kind, summed over them.
//!
//! The page's poll runs on a worker thread, not the main one that runs every Crest window. The process list and the GPU query are
//! dropped `LINGER` after the last poll: sysinfo keeps a handle to every process it lists. The CPU times stay, so the page's next
//! visit starts with a real figure.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::{AppHandle, Manager, State};
use windows::core::w;
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2};
use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

use crate::system::Pdh;

/// Names of Crest's own processes, lowercase.
const OURS: [&str; 3] = ["crest.exe", "msedgewebview2.exe", "pomelo.exe"];

/// `root` and its descendants with one of Crest's names, from (pid, parent, lowercase name). Pure.
fn ours(tree: &[(u32, u32, String)], root: u32) -> Vec<u32> {
    let mut found = vec![root];
    let mut i = 0;
    while i < found.len() {
        let parent = found[i];
        found.extend(tree.iter().filter(|(pid, p, name)| *p == parent && *pid != parent && OURS.contains(&name.as_str())).map(|(pid, ..)| *pid));
        i += 1;
    }
    found
}

/// Task Manager's GPU figure for a group of processes: per engine kind the sum over them, the busiest kind, 0 to 100. Pure.
fn gpu_percent(engines: &[(String, f64)], pids: &HashSet<u32>) -> f64 {
    let mut kinds: HashMap<&str, f64> = HashMap::new();
    for (name, value) in engines {
        let Some(pid) = name.strip_prefix("pid_").and_then(|r| r.split('_').next()).and_then(|n| n.parse::<u32>().ok()) else { continue };
        let Some(kind) = name.rsplit_once("engtype_").map(|(_, k)| k) else { continue };
        if pids.contains(&pid) {
            *kinds.entry(kind).or_default() += value;
        }
    }
    kinds.into_values().fold(0.0, f64::max).clamp(0.0, 100.0)
}

/// The CPU time each process has used, in 100 ns, by its pid.
type Times = HashMap<u32, u64>;

/// The share of all cores the processes used while `passed` went by, 0 to 100, from their times `before` it and `now`. One that
/// started since counts with all of its own. Pure.
fn cpu_percent(before: &Times, now: &Times, passed: Duration, cores: usize) -> f64 {
    let used: u64 = now.iter().map(|(pid, time)| time.saturating_sub(before.get(pid).copied().unwrap_or(0))).sum();
    let all = passed.as_nanos() as f64 / 100.0 * cores as f64;
    if all == 0.0 { 0.0 } else { (used as f64 / all * 100.0).clamp(0.0, 100.0) }
}

/// What the page shows; MB are 1024².
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ResourcesNow {
    ram_mb: f64,
    cpu_percent: f64,
    gpu_percent: f64,
    crest_mb: f64,
    webview_mb: f64,
    graphics_mb: f64,
    pomelo_mb: f64,
}

/// The process list and the GPU query are dropped this long after the last poll (the page asks every 2 s), as system.rs
/// `PROCESS_LINGER` does.
const LINGER: Duration = Duration::from_secs(10);

/// Kept between calls: CPU and GPU are rates over the time since the last one.
#[derive(Default)]
pub struct ResourcesState(Mutex<Kept>);

#[derive(Default)]
struct Kept {
    probe: Option<(System, Option<Pdh>)>,
    /// When the last poll was, and the times it read.
    cpu: Option<(Instant, Times)>,
    polls: u64,
}

impl Kept {
    /// Counts a poll: its number, which the drop after it checks.
    fn poll(&mut self) -> u64 {
        self.polls += 1;
        self.polls
    }

    /// The drop `LINGER` after poll `n`: only when no poll came since.
    fn sweep(&mut self, n: u64) {
        if self.polls == n {
            self.probe = None;
        }
    }
}

// The PDH query is used only under the mutex.
unsafe impl Send for ResourcesState {}
unsafe impl Sync for ResourcesState {}

/// A process's private working set in MB and the CPU time it has used, in 100 ns; 0 for what cannot be read.
fn used(pid: u32) -> (f64, u64) {
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return (0.0, 0) };
        let mut c = PROCESS_MEMORY_COUNTERS_EX2 { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32, ..Default::default() };
        let read = GetProcessMemoryInfo(handle, &mut c as *mut _ as *mut PROCESS_MEMORY_COUNTERS, c.cb).is_ok();
        let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        // The times stay 0 when this fails.
        let _ = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
        let _ = CloseHandle(handle);
        let time = |t: FILETIME| u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime);
        (if read { c.PrivateWorkingSetSize as f64 / 1_048_576.0 } else { 0.0 }, time(kernel) + time(user))
    }
}

#[tauri::command(async)]
pub fn resources_now(app: AppHandle, state: State<'_, ResourcesState>) -> Option<ResourcesNow> {
    let kept = &mut *state.0.lock().unwrap_or_else(|e| e.into_inner());
    let n = kept.poll();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LINGER).await;
        app.state::<ResourcesState>().0.lock().unwrap_or_else(|e| e.into_inner()).sweep(n);
    });
    let (sys, pdh) = kept.probe.get_or_insert_with(|| (System::new(), Pdh::open(&[w!("\\GPU Engine(*)\\Utilization Percentage")])));
    Some(measure(sys, pdh.as_ref(), &mut kept.cpu))
}

/// `last`: when the poll before was and the times it read, replaced by this one's.
fn measure(sys: &mut System, pdh: Option<&Pdh>, last: &mut Option<(Instant, Times)>) -> ResourcesNow {
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let tree: Vec<(u32, u32, String)> = sys
        .processes()
        .iter()
        .map(|(pid, p)| (pid.as_u32(), p.parent().map_or(0, |pp| pp.as_u32()), p.name().to_string_lossy().to_lowercase()))
        .collect();
    let pids = ours(&tree, std::process::id());
    // Command lines only for Crest's own processes, once each (they tell WebView2's GPU process apart): each is a read of the
    // process's memory, and every process on the PC was read before.
    let unread: Vec<Pid> = pids.iter().map(|&p| Pid::from_u32(p)).filter(|&p| sys.process(p).is_some_and(|p| p.cmd().is_empty())).collect();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&unread), false, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
    let mut now = ResourcesNow::default();
    let mut times = Times::new();
    for &pid in &pids {
        let Some(p) = sys.process(Pid::from_u32(pid)) else { continue };
        let (mb, time) = used(pid);
        times.insert(pid, time);
        let name = p.name().to_string_lossy().to_lowercase();
        if name == "pomelo.exe" {
            now.pomelo_mb += mb;
        } else if name == "crest.exe" {
            now.crest_mb += mb;
        } else {
            now.webview_mb += mb;
            if p.cmd().iter().any(|a| a.to_string_lossy() == "--type=gpu-process") {
                now.graphics_mb += mb;
            }
        }
        now.ram_mb += mb;
    }
    let at = Instant::now();
    if let Some((then, before)) = last.as_ref() {
        now.cpu_percent = cpu_percent(before, &times, at.duration_since(*then), std::thread::available_parallelism().map_or(1, |n| n.get()));
    }
    *last = Some((at, times));
    if let Some(pdh) = pdh.filter(|q| q.collect()) {
        now.gpu_percent = gpu_percent(&pdh.read(0), &pids.iter().copied().collect());
    }
    now
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn p(pid: u32, parent: u32, name: &str) -> (u32, u32, String) {
        (pid, parent, name.to_string())
    }

    #[test]
    fn only_crest_and_its_own_webview2_and_pomelo_count() {
        let tree = [
            p(10, 1, "crest.exe"),
            p(11, 10, "crest.exe"),           // a guard
            p(20, 10, "msedgewebview2.exe"),  // Crest's WebView2 browser
            p(21, 20, "msedgewebview2.exe"),  // its GPU process
            p(30, 10, "pomelo.exe"),          // the wheel
            p(40, 10, "chrome.exe"),          // an app opened from the bar
            p(41, 40, "chrome.exe"),
            p(50, 1, "msedgewebview2.exe"),   // another app's WebView2
            p(51, 50, "msedgewebview2.exe"),
        ];
        let mut got = ours(&tree, 10);
        got.sort_unstable();
        assert_eq!(got, vec![10, 11, 20, 21, 30]);
    }

    #[test]
    fn gpu_is_the_busiest_engine_kind_summed_over_crest_only() {
        let ours: HashSet<u32> = [21, 22].into();
        let engines = [
            ("pid_21_luid_0x0_0x1_phys_0_eng_0_engtype_3D".to_string(), 3.0),
            ("pid_22_luid_0x0_0x1_phys_0_eng_0_engtype_3D".to_string(), 2.5),
            ("pid_21_luid_0x0_0x1_phys_0_eng_5_engtype_Copy".to_string(), 4.0),
            ("pid_99_luid_0x0_0x1_phys_0_eng_0_engtype_3D".to_string(), 80.0), // a game
        ];
        assert_eq!(gpu_percent(&engines, &ours), 5.5);
        assert_eq!(gpu_percent(&[], &ours), 0.0);
        assert_eq!(gpu_percent(&[("pid_21_luid_x_engtype_3D".to_string(), 150.0)], &ours), 100.0);
    }

    #[test]
    fn the_process_list_goes_only_after_the_last_poll() {
        let mut kept = Kept { probe: Some((System::new(), None)), ..Default::default() };
        let first = kept.poll();
        let second = kept.poll();
        kept.sweep(first);
        assert!(kept.probe.is_some(), "a poll came after the first");
        kept.sweep(second);
        assert!(kept.probe.is_none());
        // The page opened again: a new list, which the old poll's drop leaves alone.
        kept.probe = Some((System::new(), None));
        let third = kept.poll();
        kept.sweep(second);
        assert!(kept.probe.is_some());
        kept.sweep(third);
        assert!(kept.probe.is_none());
    }

    #[test]
    fn cpu_is_a_share_of_all_cores_since_the_last_poll() {
        const SECOND: u64 = 10_000_000;
        let before = Times::from([(10, 5 * SECOND), (20, 7 * SECOND), (30, 9 * SECOND)]);
        // Two seconds on four cores: one second of 10, one of 40, started since; 20 did nothing, 30 ended.
        let now = Times::from([(10, 6 * SECOND), (20, 7 * SECOND), (40, SECOND)]);
        assert_eq!(cpu_percent(&before, &now, Duration::from_secs(2), 4), 25.0);
        assert_eq!(cpu_percent(&before, &Times::from([(10, 90 * SECOND)]), Duration::from_secs(2), 4), 100.0);
        // The pid of a process that ended, given to a newer one.
        assert_eq!(cpu_percent(&before, &Times::from([(30, SECOND)]), Duration::from_secs(2), 4), 0.0);
        assert_eq!(cpu_percent(&before, &now, Duration::ZERO, 4), 0.0);
    }

    /// The process list goes when the page closes, the times do not: the first poll of its next visit has a real CPU figure.
    #[test]
    fn a_new_process_list_keeps_the_cpu_figure() {
        let mut last = None;
        assert_eq!(measure(&mut System::new(), None, &mut last).cpu_percent, 0.0, "nothing to count from");
        // Windows counts CPU time in ticks of about 16 ms: busy until the next one.
        let (_, ticks) = used(std::process::id());
        let busy = Instant::now();
        while used(std::process::id()).1 == ticks && busy.elapsed() < Duration::from_secs(5) {}
        let now = measure(&mut System::new(), None, &mut last);
        assert!(now.cpu_percent > 0.0 && now.ram_mb > 0.0, "{now:?}");
    }
}
