//! GitHub contribution calendar, read-only.
//!
//! Without a token: the public page `github.com/users/<name>/contributions` (what the profile
//! shows), parsed here. With a token in Credential Manager (`github.token`): the GraphQL
//! `contributionCalendar` first, the page if that fails. Cached for an hour per user.
//! Errors: no-user, not-found, token-rejected, rate-limited, offline, parse, failed.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::http::Shared;
use crate::{net_error, now_ms};

// A little under the hourly poll in the frontend (the timestamp is taken after the request), so each poll refetches.
const CACHE: Duration = Duration::from_secs(3500);
/// A forced refresh still waits this long after the last fetch.
const MIN_FORCED: Duration = Duration::from_secs(60);

#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Day {
    date: String,
    count: u32,
    level: u8,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributions {
    user: String,
    /// Contributions in the last year, as GitHub states it.
    total: u32,
    days: Vec<Day>,
    /// "page" or "api".
    source: &'static str,
    fetched_at: u64,
}

#[derive(Default)]
pub struct GithubState(Mutex<Option<(String, Instant, Contributions)>>);

fn client() -> Result<reqwest::Client, String> {
    static CLIENT: Shared = Shared::new(|| reqwest::Client::builder().timeout(Duration::from_secs(12)).user_agent("Crest"));
    CLIENT.get().map_err(|_| "failed".to_string())
}

/// GitHub logins: letters, digits and single hyphens, at most 39 characters.
fn valid_user(user: &str) -> bool {
    !user.is_empty() && user.len() <= 39 && user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Opens the user's GitHub profile in the browser; only a valid login, so the page cannot open any other address.
#[tauri::command(async)]
pub fn github_open_profile(user: String) -> Result<(), String> {
    let user = user.trim();
    if !valid_user(user) {
        return Err("not-found".into());
    }
    crate::open_url(&format!("https://github.com/{user}"))
}

#[tauri::command]
pub async fn github_contributions(user: String, force: bool, state: State<'_, GithubState>) -> Result<Contributions, String> {
    let user = user.trim().to_string();
    if user.is_empty() {
        return Err("no-user".into());
    }
    if !valid_user(&user) {
        return Err("not-found".into());
    }
    if let Some((cached_user, at, data)) = state.0.lock().unwrap().as_ref() {
        let max_age = if force { MIN_FORCED } else { CACHE };
        if cached_user.eq_ignore_ascii_case(&user) && at.elapsed() < max_age {
            return Ok(data.clone());
        }
    }
    let client = client()?;
    let mut data = None;
    if let Some(token) = crate::secrets::read("github.token") {
        match from_api(&client, &user, &token).await {
            Ok(d) => data = Some(d),
            // A rejected token is shown rather than hidden behind the page.
            Err(e) if e == "token-rejected" => return Err(e),
            Err(_) => {}
        }
    }
    let data = match data {
        Some(d) => d,
        None => from_page(&client, &user).await?,
    };
    *state.0.lock().unwrap() = Some((user, Instant::now(), data.clone()));
    Ok(data)
}

fn status_error(status: reqwest::StatusCode) -> String {
    match status.as_u16() {
        404 => "not-found",
        403 | 429 => "rate-limited",
        _ => "failed",
    }
    .into()
}

async fn from_page(client: &reqwest::Client, user: &str) -> Result<Contributions, String> {
    let r = client.get(format!("https://github.com/users/{user}/contributions")).send().await.map_err(net_error)?;
    if !r.status().is_success() {
        return Err(status_error(r.status()));
    }
    let html = r.text().await.map_err(net_error)?;
    let (total, days) = parse_page(&html).ok_or("parse")?;
    Ok(Contributions { user: user.to_string(), total, days, source: "page", fetched_at: now_ms() })
}

/// The value of `name="…"` inside one tag, the name preceded by any ASCII whitespace.
fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!("{name}=\"");
    let mut from = 0;
    while let Some(i) = tag[from..].find(&key) {
        let at = from + i;
        if tag[..at].ends_with(|c: char| c.is_ascii_whitespace()) {
            let start = at + key.len();
            let len = tag[start..].find('"')?;
            return Some(&tag[start..start + len]);
        }
        from = at + key.len();
    }
    None
}

/// `<name` followed by whitespace (a space, tab or line break before the first attribute).
fn is_tag(tag: &str, name: &str) -> bool {
    tag.strip_prefix('<').and_then(|t| t.strip_prefix(name)).is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_whitespace()))
}

/// Leading number of a text, thousands separators allowed ("1,031 contributions on …").
fn leading_number(text: &str) -> Option<u32> {
    let digits: String = text.trim_start().chars().take_while(|c| c.is_ascii_digit() || *c == ',').filter(|c| *c != ',').collect();
    digits.parse().ok()
}

/// Total and days (sorted by date) from the contributions page. The cells sit in rows by weekday;
/// each count is in a `<tool-tip for="<cell id>">`. A cell without one keeps count 0 and its shade.
pub(crate) fn parse_page(html: &str) -> Option<(u32, Vec<Day>)> {
    let mut days: Vec<(String, Day)> = Vec::new();
    let mut counts = std::collections::HashMap::new();
    let mut rest = html;
    while let Some(i) = rest.find('<') {
        rest = &rest[i..];
        let Some(end) = rest.find('>') else { break };
        let tag = &rest[..end];
        if is_tag(tag, "td") {
            if let (Some(date), Some(id)) = (attr(tag, "data-date"), attr(tag, "id")) {
                let level = attr(tag, "data-level").and_then(|l| l.parse().ok()).unwrap_or(0u8).min(4);
                if date.len() == 10 {
                    days.push((id.to_string(), Day { date: date.to_string(), count: 0, level }));
                }
            }
        } else if is_tag(tag, "tool-tip") {
            if let Some(target) = attr(tag, "for") {
                let body = &rest[end + 1..];
                let text = &body[..body.find("</tool-tip>").unwrap_or(0)];
                counts.insert(target.to_string(), leading_number(text).unwrap_or(0));
            }
        }
        rest = &rest[end + 1..];
    }
    if days.is_empty() {
        return None;
    }
    let mut days: Vec<Day> = days.into_iter().map(|(id, d)| Day { count: counts.get(&id).copied().unwrap_or(0), ..d }).collect();
    days.sort_by(|a, b| a.date.cmp(&b.date));
    let heading = html
        .find("id=\"js-contribution-activity-description\"")
        .and_then(|i| html[i..].find('>').map(|j| &html[i + j + 1..]))
        .and_then(leading_number);
    let total = heading.unwrap_or_else(|| days.iter().map(|d| d.count).sum());
    Some((total, days))
}

#[derive(Deserialize)]
struct GqlResponse {
    data: Option<GqlData>,
}
#[derive(Deserialize)]
struct GqlData {
    user: Option<GqlUser>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GqlUser {
    contributions_collection: GqlCollection,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GqlCollection {
    contribution_calendar: GqlCalendar,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GqlCalendar {
    total_contributions: u32,
    weeks: Vec<GqlWeek>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GqlWeek {
    contribution_days: Vec<GqlDay>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GqlDay {
    date: String,
    contribution_count: u32,
    contribution_level: String,
}

const QUERY: &str = "query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{totalContributions weeks{contributionDays{date contributionCount contributionLevel}}}}}}";

async fn from_api(client: &reqwest::Client, user: &str, token: &str) -> Result<Contributions, String> {
    let r = client
        .post("https://api.github.com/graphql")
        .bearer_auth(token)
        .json(&serde_json::json!({ "query": QUERY, "variables": { "login": user } }))
        .send()
        .await
        .map_err(net_error)?;
    if r.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("token-rejected".into());
    }
    if !r.status().is_success() {
        return Err(status_error(r.status()));
    }
    let body: GqlResponse = r.json().await.map_err(|_| "parse".to_string())?;
    let calendar = body.data.and_then(|d| d.user).ok_or("not-found")?.contributions_collection.contribution_calendar;
    let days = calendar
        .weeks
        .into_iter()
        .flat_map(|w| w.contribution_days)
        .map(|d| Day {
            level: match d.contribution_level.as_str() {
                "FIRST_QUARTILE" => 1,
                "SECOND_QUARTILE" => 2,
                "THIRD_QUARTILE" => 3,
                "FOURTH_QUARTILE" => 4,
                _ => 0,
            },
            date: d.date,
            count: d.contribution_count,
        })
        .collect();
    Ok(Contributions { user: user.to_string(), total: calendar.total_contributions, days, source: "api", fetched_at: now_ms() })
}

// The overview of the bar's GitHub widget (version Overview): the stars, open pull requests and open issues of one repo or of all
// the user's own. Two REST requests a read, cached a little under the frontend's 5 minute poll: with the token they count against
// its 5000 an hour, without it against the 60 an hour GitHub gives an address (and 10 a minute for search).
const OVERVIEW_CACHE: Duration = Duration::from_secs(290);

#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    stars: u32,
    prs: u32,
    issues: u32,
    fetched_at: u64,
}

#[derive(Default)]
pub struct OverviewState(Mutex<Option<(String, Instant, Overview)>>);

#[derive(Deserialize)]
struct RepoCounts {
    stargazers_count: u32,
    open_issues_count: u32,
}

#[derive(Deserialize)]
struct SearchCount {
    total_count: u32,
}

/// `owner/name`: a valid login, then a repo name of letters, digits, `-`, `_` and `.`, never `.`, `..` or ending in `.git`.
fn valid_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else { return false };
    valid_user(owner)
        && (1..=100).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        && name != "."
        && name != ".."
        && !name.ends_with(".git")
}

/// The repo the overview reads: a bare name is one of `user`'s own (`crest` is `user/crest`), `owner/name` stays as it is.
fn full_repo(user: &str, repo: &str) -> String {
    if repo.is_empty() || repo.contains('/') || user.is_empty() { repo.to_string() } else { format!("{user}/{repo}") }
}

/// Stars, open PRs and open issues: GitHub counts a repo's open PRs among its open issues, so the PRs found by search come off.
fn tally(repos: &[RepoCounts], prs: u32) -> (u32, u32, u32) {
    let stars = repos.iter().map(|r| r.stargazers_count).sum();
    let open: u32 = repos.iter().map(|r| r.open_issues_count).sum();
    (stars, prs, open.saturating_sub(prs))
}

async fn read_json<T: serde::de::DeserializeOwned>(request: reqwest::RequestBuilder) -> Result<T, String> {
    let r = request.send().await.map_err(net_error)?;
    if r.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("token-rejected".into());
    }
    if !r.status().is_success() {
        return Err(status_error(r.status()));
    }
    r.json().await.map_err(|_| "parse".to_string())
}

/// The overview of `repo` (`owner/name`, or a bare name for one of `user`'s own), or with `repo` empty of all of `user`'s own repos.
#[tauri::command]
pub async fn github_overview(user: String, repo: String, force: bool, state: State<'_, OverviewState>) -> Result<Overview, String> {
    let user = user.trim().to_string();
    let repo = full_repo(&user, repo.trim());
    let scope = if repo.is_empty() {
        if user.is_empty() {
            return Err("no-user".into());
        }
        if !valid_user(&user) {
            return Err("not-found".into());
        }
        format!("user:{user}")
    } else {
        if !valid_repo(&repo) {
            return Err("not-found".into());
        }
        format!("repo:{repo}")
    };
    if let Some((cached, at, data)) = state.0.lock().unwrap().as_ref() {
        let max_age = if force { MIN_FORCED } else { OVERVIEW_CACHE };
        if cached.eq_ignore_ascii_case(&scope) && at.elapsed() < max_age {
            return Ok(data.clone());
        }
    }
    let client = client()?;
    let token = crate::secrets::read("github.token");
    let get = |url: String| {
        let request = client.get(url).header("Accept", "application/vnd.github+json");
        match &token {
            Some(t) => request.bearer_auth(t),
            None => request,
        }
    };
    // shortcut: the first 100 of the user's repos; follow the Link header for anyone with more.
    let repos: Vec<RepoCounts> = if repo.is_empty() {
        read_json(get(format!("https://api.github.com/users/{user}/repos?per_page=100&type=owner"))).await?
    } else {
        vec![read_json(get(format!("https://api.github.com/repos/{repo}"))).await?]
    };
    let prs: SearchCount = read_json(get(format!("https://api.github.com/search/issues?q={scope}+is:pr+is:open&per_page=1"))).await?;
    let (stars, prs, issues) = tally(&repos, prs.total_count);
    let data = Overview { stars, prs, issues, fetched_at: now_ms() };
    *state.0.lock().unwrap() = Some((scope, Instant::now(), data.clone()));
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_repo_names() {
        assert!(valid_repo("andrealo20/crest"));
        assert!(valid_repo("a-b/c.d_e-1"));
        for bad in ["", "crest", "a/b/c", "../crest", "a/..", "a/ b", "a/b?x=1", "a/", "/b", "a/.git"] {
            assert!(!valid_repo(bad), "{bad}");
        }
    }

    #[test]
    fn a_bare_repo_name_is_one_of_the_users_own() {
        assert_eq!(full_repo("andrealo20", "crest"), "andrealo20/crest");
        assert_eq!(full_repo("andrealo20", "tauri-apps/tauri"), "tauri-apps/tauri");
        assert_eq!(full_repo("", "crest"), "crest");
        assert_eq!(full_repo("andrealo20", ""), "");
    }

    #[test]
    fn tallies_stars_and_splits_open_issues_from_prs() {
        let r = |stargazers_count, open_issues_count| RepoCounts { stargazers_count, open_issues_count };
        // GitHub counts open PRs among a repo's open issues.
        assert_eq!(tally(&[r(120, 9)], 3), (120, 3, 6));
        assert_eq!(tally(&[r(120, 9), r(5, 2), r(0, 0)], 4), (125, 4, 7));
        // A search fresher than the repos' counts never makes the issues negative.
        assert_eq!(tally(&[r(1, 1)], 3), (1, 3, 0));
        assert_eq!(tally(&[], 0), (0, 0, 0));
    }

    fn day(date: &str, count: u32, level: u8) -> Day {
        Day { date: date.into(), count, level }
    }

    #[test]
    fn parses_the_fixture() {
        let (total, days) = parse_page(include_str!("../fixtures/github-contributions.html")).unwrap();
        assert_eq!(total, 1204);
        assert_eq!(
            days,
            vec![
                day("2026-10-18", 0, 0),
                day("2026-10-19", 1, 1),
                // No tool-tip: count unknown, the shade stays.
                day("2026-10-20", 0, 2),
                day("2026-10-25", 12, 3),
                day("2026-10-26", 1031, 4),
                day("2026-10-27", 0, 0),
            ]
        );
    }

    #[test]
    fn total_falls_back_to_the_sum() {
        let html = r#"<td data-date="2026-01-02" id="a" data-level="1"></td><tool-tip for="a">3 contributions</tool-tip>"#;
        assert_eq!(parse_page(html), Some((3, vec![day("2026-01-02", 3, 1)])));
    }

    #[test]
    fn accepts_any_whitespace_between_attributes() {
        let html = "<td\n\tdata-date=\"2026-01-02\"\r\n id=\"a\"\tdata-level=\"2\"></td><tool-tip\nfor=\"a\">4 contributions</tool-tip>";
        assert_eq!(parse_page(html), Some((4, vec![day("2026-01-02", 4, 2)])));
        // `data-id` must not be read as `id`, nor `<tdx` as a cell.
        let html = r#"<td data-id="x" data-date="2026-01-02" id="b"></td><tdx data-date="2026-01-03" id="c"></tdx>"#;
        assert_eq!(parse_page(html), Some((0, vec![day("2026-01-02", 0, 0)])));
    }

    #[test]
    fn rejects_pages_without_days() {
        assert_eq!(parse_page("<html><body>Not Found</body></html>"), None);
        assert_eq!(parse_page(""), None);
        assert_eq!(parse_page("<td data-date="), None);
    }

    #[test]
    fn checks_user_names() {
        assert!(valid_user("andrealo20"));
        assert!(valid_user("a-b"));
        assert!(!valid_user("a/b"));
        assert!(!valid_user("a b"));
        assert!(!valid_user("../x"));
        assert!(!valid_user(&"a".repeat(40)));
    }
}
