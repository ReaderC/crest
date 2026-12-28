//! Settings > Connections control for the installed Antigravity CLI (`agy`) on Windows.
//! Shares the same CLI lookup as `run_agy`; Crest downloads nothing and leaves sign-in to Google.
use super::{agy_command, agy_exit, agy_output, spawn_agy, UsageState};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

/// For `agy login --status`: the CLI gives up by itself after 15 s when it cannot reach Google.
const STATUS_TIMEOUT: Duration = Duration::from_secs(20);

fn run_exe(exe: &Path, args: &[&str], timeout: Duration) -> bool {
    let Ok(child) = agy_command(exe).args(args).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else {
        return false;
    };
    agy_output(child, timeout).is_ok()
}

/// What the answer to `agy login --status` says (agy_exit's); None for a CLI that is there but not signed in.
fn status_answer(answer: Option<(i32, Option<String>)>) -> Option<&'static str> {
    match answer {
        Some((0, _)) => Some("connected"),
        // A saved sign-in it could not check (offline), or no answer in time: `agy login` and `/usage` would both open Google's sign-in.
        Some((1, Some(text))) if text.contains("could not verify") => Some("failed"),
        None => Some("failed"),
        Some((1, _)) => None,
        // `agy login` exists since 1.5.28; an older CLI refuses `--status` with 2 and keeps working via `-p /usage`.
        _ => Some("legacy"),
    }
}

/// Checks an `agy` executable and optionally launches `agy login`.
/// Returns `(status, newly_signed_in)`: `newly_signed_in` is true only after a fresh sign-in succeeds,
/// so pressing Connect while already signed in never drops the cached reading or bypasses a 429 pause.
fn probe_exe(exe: &Path, status_child: std::process::Child, connect: bool) -> (&'static str, bool) {
    if let Some(status) = status_answer(agy_exit(status_child, STATUS_TIMEOUT)) {
        return (status, false);
    }
    if !connect {
        return ("ready", false);
    }
    // 310 s: the CLI gives up by itself after waiting 300 for the browser.
    if run_exe(exe, &["login"], Duration::from_secs(310))
        && run_exe(exe, &["login", "--status"], STATUS_TIMEOUT)
    {
        ("connected", true)
    } else {
        ("failed", false)
    }
}

/// Checks the installed `agy` CLI (same lookup as `run_agy`) and returns `(status, newly_signed_in, exe)`.
pub(super) fn probe_cli_exe(connect: bool) -> (&'static str, bool, Option<PathBuf>) {
    let Some((exe, child)) = spawn_agy(&["login", "--status"], Stdio::piped) else {
        return ("missing", false, None);
    };
    let (status, newly_signed_in) = probe_exe(&exe, child, connect);
    (status, newly_signed_in, Some(exe))
}

fn probe_cli(connect: bool) -> (&'static str, bool) {
    let (status, newly_signed_in, _) = probe_cli_exe(connect);
    (status, newly_signed_in)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Status,
    Connect,
    Refresh,
}

fn refreshes_usage(action: &Action) -> bool {
    matches!(action, Action::Status | Action::Refresh)
}

// A working app or CLI needs no re-check while its reading is fresh. An error with old data is not current.
fn current(state: &UsageState, now: u64) -> bool {
    state.cache.lock().unwrap().get("gemini").is_some_and(|(next, p)| {
        *next > now && p.error.is_none() && !p.windows.is_empty()
    })
}

fn request_refresh(state: &UsageState) {
    if let Some((next, p)) = state.cache.lock().unwrap().get_mut("gemini") {
        // Keep the last good reading on failure and honour Retry-After across restarts.
        *next = p.retry_at.unwrap_or(0);
    }
}

/// Drops the cached Antigravity reading and 429 backoff only when a new sign-in succeeded.
fn clear_after_sign_in(state: &UsageState, newly_signed_in: bool) -> bool {
    if !newly_signed_in {
        return false;
    }
    state.cache.lock().unwrap().remove("gemini");
    state.backoff.lock().unwrap().remove("gemini");
    true
}

fn status_from_error(error: Option<&str>) -> &'static str {
    match error {
        // A 429 comes from the running app: it is connected, only the next reading has to wait.
        None | Some("rate-limited") => "connected",
        Some("not-found") => "missing",
        Some("not-signed-in") => "ready",
        Some(_) => "failed",
    }
}

/// Connect on a CLI that needs no new sign-in: the card reads again now, a 429 pause kept (`request_refresh`).
fn reads_again(status: &str, newly_signed_in: bool) -> bool {
    !newly_signed_in && matches!(status, "connected" | "legacy")
}

async fn refresh_gemini(app: &tauri::AppHandle, state: &UsageState) -> Result<&'static str, ()> {
    request_refresh(state);
    let (provider, stored) = super::usage_one("gemini", state).await;
    if stored {
        super::save_disk_cache(app, state);
    }
    Ok(status_from_error(provider.error.as_deref()))
}

#[tauri::command]
pub async fn antigravity_connection(
    action: Action,
    app: tauri::AppHandle,
    state: tauri::State<'_, UsageState>,
) -> Result<&'static str, ()> {
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = BUSY.lock().await;
    super::load_disk_cache(&app, &state);
    if matches!(action, Action::Status) && current(&state, crate::now_ms()) {
        return Ok("connected");
    }
    if refreshes_usage(&action) {
        return refresh_gemini(&app, &state).await;
    }
    let connect = matches!(action, Action::Connect);
    let (status, newly_signed_in) = tauri::async_runtime::spawn_blocking(move || probe_cli(connect)).await.map_err(|_| ())?;
    if reads_again(status, newly_signed_in) {
        return refresh_gemini(&app, &state).await;
    }
    if newly_signed_in {
        let gate = state.inflight.lock().unwrap().entry("gemini".into()).or_default().clone();
        let _running = gate.lock().await;
        if clear_after_sign_in(&state, true) {
            super::save_disk_cache(&app, &state);
        }
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::{Provider, Window};

    #[test]
    fn a_status_check_that_does_not_answer_in_time_opens_no_sign_in() {
        assert_eq!(status_answer(None), Some("failed"));
        assert_eq!(status_answer(Some((0, None))), Some("connected"));
        assert_eq!(status_answer(Some((2, None))), Some("legacy"));
        assert_eq!(status_answer(Some((1, None))), None);
    }

    #[test]
    fn status_checks_the_app_usage_source_before_the_cli() {
        assert!(refreshes_usage(&Action::Status));
        assert!(refreshes_usage(&Action::Refresh));
        assert!(!refreshes_usage(&Action::Connect));
        assert_eq!(status_from_error(None), "connected");
        assert_eq!(status_from_error(Some("not-found")), "missing");
        assert_eq!(status_from_error(Some("not-signed-in")), "ready");
        assert_eq!(status_from_error(Some("rate-limited")), "connected");
        assert_eq!(status_from_error(Some("failed")), "failed");
    }

    #[test]
    fn connect_on_a_signed_in_cli_reads_again() {
        assert!(reads_again("connected", false));
        assert!(reads_again("legacy", false));
        assert!(!reads_again("connected", true));
        assert!(!reads_again("ready", false));
        assert!(!reads_again("failed", false));
    }

    #[test]
    fn probe_distinguishes_signed_out_legacy_and_signed_in_clis() {
        let dir = std::env::temp_dir().join(format!("crest-agy-probe-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let run_probe = |name: &str, script: &str| {
            let cmd = dir.join(name);
            std::fs::write(&cmd, script).unwrap();
            let child = agy_command(&cmd)
                .args(["login", "--status"])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            probe_exe(&cmd, child, false)
        };
        // Installed CLI >= 1.5.28 that is not signed in: login --status answers 1 -> "ready".
        assert_eq!(
            run_probe("ready.cmd", "@echo off\r\n>&2 echo Error: not signed in; run 'agy login' to sign in\r\nexit /b 1\r\n"),
            ("ready", false)
        );
        // Signed in, but Google out of reach: 1 as well, told apart by its message -> "failed", so nothing opens a sign-in.
        assert_eq!(
            run_probe("offline.cmd", "@echo off\r\n>&2 echo Error: could not verify saved credentials: no such host\r\nexit /b 1\r\n"),
            ("failed", false)
        );
        // Older CLI without `login`: it refuses --status with 2, and answers --help with 0 all the same -> "legacy" so /usage still runs.
        assert_eq!(run_probe("legacy.cmd", "@echo off\r\nif \"%2\"==\"--help\" exit /b 0\r\nexit /b 2\r\n"), ("legacy", false));
        // Signed-in CLI: login --status succeeds -> "connected".
        assert_eq!(run_probe("ok.cmd", "@echo off\r\nexit /b 0\r\n"), ("connected", false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_keeps_data_and_rate_limits_and_leaves_other_providers_alone() {
        let state = UsageState::default();
        let mut p = Provider::new("gemini");
        p.windows.push(Window { kind: "session".into(), used_percent: 20.0, resets_at: None, window_secs: None });
        state.cache.lock().unwrap().insert("gemini".into(), (500, p.clone()));
        state.cache.lock().unwrap().insert("codex".into(), (800, Provider::new("codex")));
        assert!(current(&state, 499));
        assert!(!current(&state, 500));
        request_refresh(&state);
        assert_eq!(state.cache.lock().unwrap()["gemini"].0, 0);
        p.error = Some("rate-limited".into());
        p.retry_at = Some(700);
        state.cache.lock().unwrap().insert("gemini".into(), (900, p));
        assert!(!current(&state, 499));
        request_refresh(&state);
        let cache = state.cache.lock().unwrap();
        assert_eq!(cache["gemini"].0, 700);
        assert_eq!(cache["gemini"].1.windows.len(), 1);
        assert_eq!(cache["codex"].0, 800);
    }

    #[test]
    fn connect_drops_cache_only_after_a_new_sign_in() {
        let state = UsageState::default();
        let mut p = Provider::new("gemini");
        p.windows.push(Window { kind: "session".into(), used_percent: 35.0, resets_at: None, window_secs: None });
        p.error = Some("rate-limited".into());
        p.retry_at = Some(900);
        state.cache.lock().unwrap().insert("gemini".into(), (900, p));
        state.backoff.lock().unwrap().entry("gemini".into()).or_default().fail(100, Some(60), 0.0);

        // Already signed in: pressing Connect must preserve both the cached reading and the 429 pause.
        assert!(!clear_after_sign_in(&state, false));
        assert!(state.cache.lock().unwrap().contains_key("gemini"));
        assert!(state.backoff.lock().unwrap().get_mut("gemini").and_then(|b| b.retry_at(120)).is_some());

        // Fresh sign-in succeeded: clear the previous account's reading and backoff.
        assert!(clear_after_sign_in(&state, true));
        assert!(!state.cache.lock().unwrap().contains_key("gemini"));
        assert!(!state.backoff.lock().unwrap().contains_key("gemini"));
    }
}
