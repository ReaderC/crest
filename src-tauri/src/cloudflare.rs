//! The bar's Cloudflare widget, read-only: a zone's visits and traffic and the account's Workers since a time the frontend picks
//! (its local midnight), and the zones for the picker in Settings. A token with Analytics Read (and Zone Read for the list), kept as
//! `cloudflare.token` in Credential Manager, never leaves Rust.
//! Errors: no-key, not-found, token-rejected, rate-limited, offline, parse, failed.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::http::Shared;
use crate::{net_error, now_ms};

/// A little under the frontend's 5 minute poll, so each poll reads Cloudflare again.
const CACHE: Duration = Duration::from_secs(290);
const MIN_FORCED: Duration = Duration::from_secs(60);
const API: &str = "https://api.cloudflare.com/client/v4";

#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Zone {
    id: String,
    name: String,
    account: String,
}

/// The zone's today: requests and bytes served, page views and visits (the hours' unique visitors added up).
#[derive(Clone, Serialize, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoneStats {
    requests: u64,
    bytes: u64,
    page_views: u64,
    uniques: u64,
    fetched_at: u64,
}

/// The account's Workers today, over every script.
#[derive(Clone, Serialize, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStats {
    requests: u64,
    errors: u64,
    fetched_at: u64,
}

#[derive(Default)]
pub struct ZoneStatsState(Mutex<Option<(String, Instant, ZoneStats)>>);
#[derive(Default)]
pub struct WorkerStatsState(Mutex<Option<(String, Instant, WorkerStats)>>);

/// A zone's or an account's tag: 32 hex digits.
fn valid_tag(tag: &str) -> bool {
    tag.len() == 32 && tag.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A zone's name as it goes into the dashboard's address: a host name, letters, digits, dots and hyphens.
fn valid_zone_name(name: &str) -> bool {
    (1..=253).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') && !name.starts_with('.') && !name.contains("..")
}

/// A start in UTC as `toISOString` gives it without the milliseconds: `2026-11-28T23:00:00Z`.
fn valid_since(since: &str) -> bool {
    let b = since.as_bytes();
    b.len() == 20
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            10 => *c == b'T',
            13 | 16 => *c == b':',
            19 => *c == b'Z',
            _ => c.is_ascii_digit(),
        })
}

fn status_error(status: reqwest::StatusCode) -> String {
    match status.as_u16() {
        // 400 is Cloudflare's answer to a token that is not one ("Invalid request headers").
        400 | 401 | 403 => "token-rejected",
        404 => "not-found",
        429 => "rate-limited",
        _ => "failed",
    }
    .into()
}

#[derive(Deserialize)]
struct GqlError {
    message: String,
}

#[derive(Deserialize)]
struct Gql<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Option<Vec<GqlError>>,
}

/// A GraphQL answer's data, or its first error: token-rejected when it is about the token, failed otherwise.
fn gql_data<T>(body: Gql<T>) -> Result<T, String> {
    if let Some(e) = body.errors.as_ref().and_then(|e| e.first()) {
        let m = e.message.to_ascii_lowercase();
        return Err(if m.contains("authentication") || m.contains("authoriz") || m.contains("permission") { "token-rejected" } else { "failed" }.into());
    }
    body.data.ok_or_else(|| "parse".to_string())
}

#[derive(Deserialize)]
struct ZoneData {
    viewer: ZoneViewer,
}
#[derive(Deserialize)]
struct ZoneViewer {
    zones: Vec<ZoneGroups>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZoneGroups {
    http_requests1h_groups: Vec<HourGroup>,
}
#[derive(Deserialize)]
struct HourGroup {
    sum: HourSum,
    uniq: HourUniq,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HourSum {
    requests: u64,
    bytes: u64,
    page_views: u64,
}
#[derive(Deserialize)]
struct HourUniq {
    uniques: u64,
}

#[derive(Deserialize)]
struct WorkerData {
    viewer: WorkerViewer,
}
#[derive(Deserialize)]
struct WorkerViewer {
    accounts: Vec<WorkerGroups>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerGroups {
    workers_invocations_adaptive: Vec<WorkerGroup>,
}
#[derive(Deserialize)]
struct WorkerGroup {
    sum: WorkerSum,
}
#[derive(Deserialize)]
struct WorkerSum {
    requests: u64,
    errors: u64,
}

/// The hours added up; no zone in the answer is a zone the token does not reach.
// Unique visitors are counted per hour, so one who comes back in another hour counts again.
fn zone_totals(d: ZoneData) -> Result<ZoneStats, String> {
    let zone = d.viewer.zones.into_iter().next().ok_or("not-found")?;
    Ok(zone.http_requests1h_groups.iter().fold(ZoneStats::default(), |t, g| ZoneStats {
        requests: t.requests + g.sum.requests,
        bytes: t.bytes + g.sum.bytes,
        page_views: t.page_views + g.sum.page_views,
        uniques: t.uniques + g.uniq.uniques,
        fetched_at: 0,
    }))
}

fn worker_totals(d: WorkerData) -> Result<WorkerStats, String> {
    let account = d.viewer.accounts.into_iter().next().ok_or("not-found")?;
    Ok(account.workers_invocations_adaptive.iter().fold(WorkerStats::default(), |t, g| WorkerStats {
        requests: t.requests + g.sum.requests,
        errors: t.errors + g.sum.errors,
        fetched_at: 0,
    }))
}

#[derive(Deserialize)]
struct ZoneList {
    result: Vec<ZoneItem>,
}
#[derive(Deserialize)]
struct ZoneItem {
    id: String,
    name: String,
    account: ZoneAccount,
}
#[derive(Deserialize)]
struct ZoneAccount {
    id: String,
}

fn token() -> Result<String, String> {
    crate::secrets::read("cloudflare.token").map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).ok_or_else(|| "no-key".to_string())
}

fn client() -> Result<reqwest::Client, String> {
    static CLIENT: Shared = Shared::new(|| reqwest::Client::builder().timeout(Duration::from_secs(12)).user_agent("Crest"));
    CLIENT.get().map_err(|_| "failed".to_string())
}

async fn read_json<T: serde::de::DeserializeOwned>(request: reqwest::RequestBuilder) -> Result<T, String> {
    let r = request.send().await.map_err(net_error)?;
    if !r.status().is_success() {
        return Err(status_error(r.status()));
    }
    r.json().await.map_err(|_| "parse".to_string())
}

async fn graphql<T: serde::de::DeserializeOwned>(query: &str, variables: serde_json::Value) -> Result<T, String> {
    let token = token()?;
    let body: Gql<T> = read_json(client()?.post(format!("{API}/graphql")).bearer_auth(token).json(&serde_json::json!({ "query": query, "variables": variables }))).await?;
    gql_data(body)
}

const ZONE_QUERY: &str = "query($zone:string,$since:Time){viewer{zones(filter:{zoneTag:$zone}){httpRequests1hGroups(limit:24,filter:{datetime_geq:$since}){sum{requests bytes pageViews}uniq{uniques}}}}}";
const WORKERS_QUERY: &str = "query($account:string,$since:Time){viewer{accounts(filter:{accountTag:$account}){workersInvocationsAdaptive(limit:100,filter:{datetime_geq:$since}){sum{requests errors}}}}}";

/// The zones the token reaches, for the picker in Settings.
// shortcut: the first 50 zones; page through them for an account with more.
#[tauri::command]
pub async fn cloudflare_zones() -> Result<Vec<Zone>, String> {
    let token = token()?;
    let list: ZoneList = read_json(client()?.get(format!("{API}/zones?per_page=50")).bearer_auth(token)).await?;
    Ok(list.result.into_iter().map(|z| Zone { id: z.id, name: z.name, account: z.account.id }).collect())
}

/// The zone's requests, bytes, page views and visits since `since` (UTC, valid_since).
#[tauri::command]
pub async fn cloudflare_zone_stats(zone: String, since: String, force: bool, state: State<'_, ZoneStatsState>) -> Result<ZoneStats, String> {
    if !valid_tag(&zone) {
        return Err("not-found".into());
    }
    if !valid_since(&since) {
        return Err("failed".into());
    }
    let key = format!("{zone}:{since}");
    if let Some((k, at, data)) = state.0.lock().unwrap().as_ref() {
        if *k == key && at.elapsed() < if force { MIN_FORCED } else { CACHE } {
            return Ok(data.clone());
        }
    }
    let data: ZoneData = graphql(ZONE_QUERY, serde_json::json!({ "zone": zone, "since": since })).await?;
    let data = ZoneStats { fetched_at: now_ms(), ..zone_totals(data)? };
    *state.0.lock().unwrap() = Some((key, Instant::now(), data.clone()));
    Ok(data)
}

/// The account's Workers requests and errors since `since`, every script added up.
#[tauri::command]
pub async fn cloudflare_workers(account: String, since: String, force: bool, state: State<'_, WorkerStatsState>) -> Result<WorkerStats, String> {
    if !valid_tag(&account) {
        return Err("not-found".into());
    }
    if !valid_since(&since) {
        return Err("failed".into());
    }
    let key = format!("{account}:{since}");
    if let Some((k, at, data)) = state.0.lock().unwrap().as_ref() {
        if *k == key && at.elapsed() < if force { MIN_FORCED } else { CACHE } {
            return Ok(data.clone());
        }
    }
    let data: WorkerData = graphql(WORKERS_QUERY, serde_json::json!({ "account": account, "since": since })).await?;
    let data = WorkerStats { fetched_at: now_ms(), ..worker_totals(data)? };
    *state.0.lock().unwrap() = Some((key, Instant::now(), data.clone()));
    Ok(data)
}

/// The zone's page of the dashboard, in the browser: only a valid tag and host name, so the bar cannot open any other address.
#[tauri::command(async)]
pub fn cloudflare_open_dashboard(account: String, zone: String) -> Result<(), String> {
    if !valid_tag(&account) || !valid_zone_name(&zone) {
        return Err("not-found".into());
    }
    crate::open_url(&format!("https://dash.cloudflare.com/{account}/{zone}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_tags_names_and_starts() {
        assert!(valid_tag("023e105f4ecef8ad9ca31a8372d0c353"));
        for bad in ["", "023e105f4ecef8ad9ca31a8372d0c35", "023e105f4ecef8ad9ca31a8372d0c35g", "../e105f4ecef8ad9ca31a8372d0c353a"] {
            assert!(!valid_tag(bad), "{bad}");
        }
        assert!(valid_zone_name("example.com") && valid_zone_name("my-site.co.uk"));
        for bad in ["", ".com", "a..b", "a/b", "a?b=1", "exa mple.com"] {
            assert!(!valid_zone_name(bad), "{bad}");
        }
        assert!(valid_since("2026-11-28T23:00:00Z"));
        for bad in ["2026-11-28T23:00:00.000Z", "2026-11-28", "2026-11-28T23:00:00+01:00", "2026-11-28T23:00:0aZ", "\"}){x}#2026-11"] {
            assert!(!valid_since(bad), "{bad}");
        }
    }

    #[test]
    fn adds_up_the_zones_hours() {
        let body = r#"{"data":{"viewer":{"zones":[{"httpRequests1hGroups":[
            {"sum":{"requests":1200,"bytes":5000000,"pageViews":300},"uniq":{"uniques":80}},
            {"sum":{"requests":800,"bytes":2500000,"pageViews":150},"uniq":{"uniques":45}}]}]}},"errors":null}"#;
        let d = gql_data(serde_json::from_str::<Gql<ZoneData>>(body).unwrap()).unwrap();
        assert_eq!(zone_totals(d).unwrap(), ZoneStats { requests: 2000, bytes: 7_500_000, page_views: 450, uniques: 125, fetched_at: 0 });
        let none = r#"{"data":{"viewer":{"zones":[]}},"errors":null}"#;
        assert_eq!(zone_totals(gql_data(serde_json::from_str::<Gql<ZoneData>>(none).unwrap()).unwrap()), Err("not-found".into()));
    }

    #[test]
    fn adds_up_the_workers() {
        let body = r#"{"data":{"viewer":{"accounts":[{"workersInvocationsAdaptive":[{"sum":{"requests":900,"errors":3}},{"sum":{"requests":100,"errors":0}}]}]}}}"#;
        let d = gql_data(serde_json::from_str::<Gql<WorkerData>>(body).unwrap()).unwrap();
        assert_eq!(worker_totals(d).unwrap(), WorkerStats { requests: 1000, errors: 3, fetched_at: 0 });
    }

    #[test]
    fn graphql_errors_are_failures_or_a_rejected_token() {
        let err = |m: &str| gql_data(serde_json::from_str::<Gql<WorkerData>>(&format!(r#"{{"data":null,"errors":[{{"message":"{m}"}}]}}"#)).unwrap()).err();
        assert_eq!(err("Authentication error"), Some("token-rejected".into()));
        assert_eq!(err("not authorized for that account"), Some("token-rejected".into()));
        assert_eq!(err("cannot request data older than 3 days"), Some("failed".into()));
    }

    #[test]
    fn reads_the_zone_list() {
        let body = r#"{"success":true,"errors":[],"result":[{"id":"023e105f4ecef8ad9ca31a8372d0c353","name":"example.com","status":"active","account":{"id":"01a7362d577a6c3019a474fd6f485823","name":"Me"}}]}"#;
        let list: ZoneList = serde_json::from_str(body).unwrap();
        assert_eq!(list.result.len(), 1);
        assert_eq!((list.result[0].name.as_str(), list.result[0].account.id.as_str()), ("example.com", "01a7362d577a6c3019a474fd6f485823"));
    }

    #[test]
    #[ignore = "reads the Cloudflare account of the token in Credential Manager"]
    fn lists_the_live_zones() {
        println!("{:?}", tauri::async_runtime::block_on(cloudflare_zones()));
    }
}
