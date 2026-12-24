//! Muse (the desktop app) for the Agents tool: its one global state, read from the `run.json` the app keeps in its
//! package folder (`%LOCALAPPDATA%\Packages\Facebook.Muse_*\LocalState\run.json`) and rewrites while it runs.
//!
//! Muse offers no documented interface for this, unlike Claude Code's `agents --json` (agents.rs), so this reads the
//! smallest thing that answers "working, waiting or idle": `phase`, `alive_at` and, inside `context`, `agent_activity`
//! and the last command it ran. Nothing else in that folder is opened — no sign-in, no approvals, no chat cache — and
//! only those fields leave this module, as JSON text the page parses (src/features/agents/muse.ts). If the file is
//! missing, unreadable or shaped differently than expected, the answer is "not-found" and the Agents list simply has
//! no Muse row: a Muse update can take the row away, never break the tool.
//!
//! Windows only for now: the Mac app's data folder is not known yet, so other systems answer "not-found" too.

use serde_json::{json, Value};
#[cfg(windows)]
use std::path::PathBuf;

/// run.json is a small status file; more than this is not it.
#[cfg(windows)]
const MAX_BYTES: u64 = 256 * 1024;

#[tauri::command]
pub async fn muse_status() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(status).await.map_err(|_| "failed".to_string())?.map_err(String::from)
}

/// Brings the Muse app forward, or starts it: clicking its Agents row. Windows knows a packaged app by its family
/// name, and Explorer opens `shell:AppsFolder\<family>!App` the way a Start-menu tile does — an already running app
/// is focused, not started twice. The family name comes from the package folder's own name, checked character by
/// character before it is used; nothing the page sends reaches the command.
#[tauri::command]
pub async fn muse_open() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(open).await.map_err(|_| "failed".to_string())?.map_err(String::from)
}

fn open() -> Result<(), &'static str> {
    #[cfg(windows)]
    {
        let family = package_family().ok_or("not-found")?;
        let target = apps_folder_target(&family).ok_or("not-found")?;
        let mut cmd = crate::opener();
        cmd.arg(target);
        crate::spawn_and_reap(cmd).map_err(|_| "failed")
    }
    #[cfg(not(windows))]
    Err("not-found")
}

/// The Muse package's family name (its folder under Packages), for opening the app. When several folders linger, the
/// one whose run.json was written last is the install that runs; a folder without one still names an installed app.
#[cfg(windows)]
fn package_family() -> Option<String> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
    let mut best: Option<(std::time::SystemTime, String)> = None;
    let mut any: Option<String> = None;
    for entry in std::fs::read_dir(local.join("Packages")).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if apps_folder_target(&name).is_none() {
            continue;
        }
        if any.is_none() {
            any = Some(name.clone());
        }
        let run = entry.path().join("LocalState").join("run.json");
        if let Ok(modified) = std::fs::metadata(&run).and_then(|m| m.modified()) {
            if best.as_ref().is_none_or(|(t, _)| modified > *t) {
                best = Some((modified, name));
            }
        }
    }
    best.map(|(_, name)| name).or(any)
}

/// `shell:AppsFolder\Facebook.Muse_<hash>!App` for a package folder name, or None for anything that is not exactly
/// that shape: the name is about to become a command argument, so no separator, quote or space may ride along.
#[cfg_attr(not(windows), allow(dead_code))]
fn apps_folder_target(folder: &str) -> Option<String> {
    let suffix = folder.strip_prefix("Facebook.Muse_")?;
    if suffix.is_empty() || !suffix.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_')) {
        return None;
    }
    Some(format!("shell:AppsFolder\\{folder}!App"))
}

fn status() -> Result<String, &'static str> {
    #[cfg(windows)]
    {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).ok_or("not-found")?;
        let packages = local.join("Packages");
        let mut best: Option<(f64, Value)> = None;
        for entry in std::fs::read_dir(&packages).map_err(|_| "not-found")?.flatten() {
            // The package folder's suffix is a hash of the publisher, so it is matched by prefix, not named.
            if !entry.file_name().to_string_lossy().starts_with("Facebook.Muse_") {
                continue;
            }
            let file = entry.path().join("LocalState").join("run.json");
            let Ok(meta) = std::fs::metadata(&file) else { continue };
            if meta.len() > MAX_BYTES {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&file) else { continue };
            let Some(found) = extract(&text) else { continue };
            // Several package folders can linger (an old install beside the current one): the freshest heartbeat wins.
            let key = alive_key(&found);
            if best.as_ref().is_none_or(|(k, _)| key > *k) {
                best = Some((key, found));
            }
        }
        best.map(|(_, v)| v.to_string()).ok_or("not-found")
    }
    #[cfg(not(windows))]
    Err("not-found")
}

/// The fields the page may see, picked out of run.json's text; None when the text is no status file of the known shape.
#[cfg_attr(not(windows), allow(dead_code))]
fn extract(text: &str) -> Option<Value> {
    let root: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let context = root.get("context")?;
    // Without the activity there is nothing to show; the rest may be missing and the page decides what that means.
    context.get("agent_activity")?.as_str()?;
    Some(json!({
        "phase": root.get("phase").cloned().unwrap_or(Value::Null),
        "alive_at": root.get("alive_at").cloned().unwrap_or(Value::Null),
        "context": {
            "agent_activity": context.get("agent_activity").cloned().unwrap_or(Value::Null),
            "last_node_command": context.get("last_node_command").cloned().unwrap_or(Value::Null),
            "last_node_command_ended_at": context.get("last_node_command_ended_at").cloned().unwrap_or(Value::Null),
        },
    }))
}

/// How fresh a heartbeat is, for choosing between package folders: epoch milliseconds, however Muse wrote them
/// (a number in seconds or milliseconds, or an ISO time). Anything else counts as oldest.
#[cfg_attr(not(windows), allow(dead_code))]
fn alive_key(status: &Value) -> f64 {
    match status.get("alive_at") {
        Some(Value::Number(n)) => {
            let v = n.as_f64().unwrap_or(0.0);
            if v > 1e12 { v } else { v * 1000.0 }
        }
        Some(Value::String(s)) => parse_iso_ms(s).unwrap_or(0.0),
        _ => 0.0,
    }
}

/// "2026-12-25T00:37:15.123+08:00" (or Z, or without a zone: read as UTC) as epoch milliseconds. Only the shape Muse
/// writes is accepted; the page does the same sum again for the staleness check, this one only orders the folders.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_iso_ms(s: &str) -> Option<f64> {
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-');
    let (year, month, day): (i64, i64, i64) = (d.next()?.parse().ok()?, d.next()?.parse().ok()?, d.next()?.parse().ok()?);
    if d.next().is_some() {
        return None;
    }
    // The zone: Z, or ±hh:mm / ±hhmm at the end. The time itself holds no sign but the zone's.
    let (time, offset_min) = if let Some(t) = time.strip_suffix('Z') {
        (t, 0)
    } else if let Some(at) = time.rfind(['+', '-']) {
        let zone = &time[at + 1..];
        if zone.is_empty() || !zone.bytes().all(|b| b.is_ascii_digit() || b == b':') {
            return None;
        }
        let (zh, zm) = zone.split_once(':').unwrap_or((&zone[..2.min(zone.len())], &zone[2.min(zone.len())..]));
        let mins: i64 = zh.parse::<i64>().ok()? * 60 + if zm.is_empty() { 0 } else { zm.parse().ok()? };
        (&time[..at], if time.as_bytes()[at] == b'-' { -mins } else { mins })
    } else {
        (time, 0)
    };
    let mut t = time.split(':');
    let (hour, minute): (i64, i64) = (t.next()?.parse().ok()?, t.next()?.parse().ok()?);
    let sec_text = t.next()?;
    if t.next().is_some() {
        return None;
    }
    let (sec, frac_ms) = match sec_text.split_once('.') {
        Some((sec, frac)) => {
            let digits: String = frac.chars().take(3).collect();
            let ms: i64 = format!("{digits:0<3}").parse().ok()?;
            (sec.parse::<i64>().ok()?, ms)
        }
        None => (sec_text.parse().ok()?, 0),
    };
    // Days since the epoch, by the civil calendar (Howard Hinnant's days_from_civil).
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some((((days * 24 + hour) * 60 + minute - offset_min) * 60 + sec) as f64 * 1000.0 + frac_ms as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_status_fields_leave() {
        let text = r#"{"phase":"running","alive_at":1766590635000,"pid":4120,"context":{"agent_activity":"needs_approval","last_node_command":"files.write","last_node_command_ended_at":null,"app_active":true},"auth":{"token":"secret"}}"#;
        let found = extract(text).unwrap();
        assert_eq!(found["phase"], "running");
        assert_eq!(found["context"]["agent_activity"], "needs_approval");
        assert_eq!(found["context"]["last_node_command"], "files.write");
        // Nothing else of the file is in the answer: no pid, no app_active, above all no sign-in.
        let out = found.to_string();
        assert!(!out.contains("secret") && !out.contains("4120") && !out.contains("app_active"), "{out}");
    }

    #[test]
    fn a_file_of_another_shape_is_no_status() {
        assert!(extract("").is_none());
        assert!(extract("not json").is_none());
        assert!(extract(r#"{"phase":"running"}"#).is_none());
        assert!(extract(r#"{"context":{}}"#).is_none());
        assert!(extract(r#"{"context":{"agent_activity":3}}"#).is_none());
        // Missing side fields are the page's to judge, not a reason to drop the row here.
        assert!(extract(r#"{"context":{"agent_activity":"idle"}}"#).is_some());
    }

    #[test]
    fn the_apps_folder_target_is_exactly_the_package() {
        assert_eq!(
            apps_folder_target("Facebook.Muse_8xx8rvfyw5nnt").as_deref(),
            Some("shell:AppsFolder\\Facebook.Muse_8xx8rvfyw5nnt!App")
        );
        // Anything that could bend the argument into another path or command is refused, as is another app's folder.
        for bad in ["Facebook.Muse_", "Facebook.Muse_..\\evil", "Facebook.Muse_a b", "Facebook.Muse_a\"b", "Facebook.Other_8xx8rvfyw5nnt", "Muse_8xx8rvfyw5nnt", ""] {
            assert!(apps_folder_target(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn heartbeats_order_however_they_are_written() {
        let ms = alive_key(&json!({ "alive_at": 1766590635000i64 }));
        let secs = alive_key(&json!({ "alive_at": 1766590635i64 }));
        assert_eq!(ms, secs);
        // The same moment as an ISO time in two zones.
        assert_eq!(parse_iso_ms("2026-12-25T00:37:15+08:00"), parse_iso_ms("2026-12-24T16:37:15Z"));
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00Z"), Some(0.0));
        assert_eq!(parse_iso_ms("1970-01-01T01:00:00.500+01:00"), Some(500.0));
        assert!(parse_iso_ms("yesterday").is_none());
        assert_eq!(alive_key(&json!({})), 0.0);
        assert_eq!(alive_key(&json!({ "alive_at": "soon" })), 0.0);
    }
}
