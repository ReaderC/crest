//! The bar's Revenue widget, read-only: the account's sales since a time the frontend picks (its local midnight or the 1st of last
//! month) and its active subscriptions. A restricted key the user pastes in Settings, `stripe.key` in Credential Manager, never
//! leaves Rust. The frontend adds the sales up by local day and month and turns the subscriptions into a monthly sum (revenue.ts).
//! Errors: no-key, token-rejected, rate-limited, offline, parse, failed.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::http::Shared;
use crate::{net_error, now_ms};

/// A little under the frontend's 5 minute poll, so each poll reads Stripe again.
const CACHE: Duration = Duration::from_secs(290);
/// A forced refresh still waits this long after the last fetch.
const MIN_FORCED: Duration = Duration::from_secs(60);
// shortcut: 10 pages of 100, so 1000 sales or subscriptions; page further (or read Stripe's reports) for an account with more.
const MAX_PAGES: usize = 10;

/// One sale: `amount` in the currency's minor units (cents; yen as they are), `created` in Unix seconds.
#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Sale {
    amount: i64,
    currency: String,
    created: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sales {
    sales: Vec<Sale>,
    fetched_at: u64,
}

/// One subscription item's price: `amount` per `interval_count` `interval`s (day, week, month, year), times `quantity`.
#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    amount: i64,
    currency: String,
    interval: String,
    interval_count: u32,
    quantity: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plans {
    items: Vec<PlanItem>,
    fetched_at: u64,
}

#[derive(Default)]
pub struct SalesState(Mutex<Option<(i64, Instant, Sales)>>);
#[derive(Default)]
pub struct PlansState(Mutex<Option<(Instant, Plans)>>);

#[derive(Deserialize)]
struct Page<T> {
    data: Vec<T>,
    has_more: bool,
}

#[derive(Deserialize)]
struct BalanceTransaction {
    id: String,
    amount: i64,
    currency: String,
    created: i64,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct Subscription {
    id: String,
    items: Page<Item>,
}
#[derive(Deserialize)]
struct Item {
    quantity: Option<u32>,
    price: Price,
}
#[derive(Deserialize)]
struct Price {
    unit_amount: Option<i64>,
    currency: String,
    recurring: Option<Recurring>,
}
#[derive(Deserialize)]
struct Recurring {
    interval: String,
    interval_count: u32,
}

/// From 2010, when Stripe opened, to a day ahead of now (a clock a little off): anything else is not a start the widget asks for.
fn valid_since(since: i64, now: i64) -> bool {
    (1_262_304_000..=now + 86_400).contains(&since)
}

/// The sales among balance transactions: charges and payments, not refunds, payouts or fees.
fn sales_of(list: Vec<BalanceTransaction>) -> Vec<Sale> {
    list.into_iter()
        .filter(|t| t.kind == "charge" || t.kind == "payment")
        .map(|t| Sale { amount: t.amount, currency: t.currency, created: t.created })
        .collect()
}

/// The recurring items of the subscriptions. A tiered price has no unit amount and is left out.
// shortcut: no tiered prices, discounts or metered usage; read the upcoming invoices if those matter.
fn plans_of(list: Vec<Subscription>) -> Vec<PlanItem> {
    list.into_iter()
        .flat_map(|s| s.items.data)
        .filter_map(|i| {
            let r = i.price.recurring?;
            Some(PlanItem { amount: i.price.unit_amount?, currency: i.price.currency, interval: r.interval, interval_count: r.interval_count.max(1), quantity: i.quantity.unwrap_or(1) })
        })
        .collect()
}

fn status_error(status: reqwest::StatusCode) -> String {
    match status.as_u16() {
        // 403: a restricted key without read access to what is asked.
        401 | 403 => "token-rejected",
        429 => "rate-limited",
        _ => "failed",
    }
    .into()
}

fn client() -> Result<reqwest::Client, String> {
    static CLIENT: Shared = Shared::new(|| reqwest::Client::builder().timeout(Duration::from_secs(12)).user_agent("Crest"));
    CLIENT.get().map_err(|_| "failed".to_string())
}

/// Every page of a Stripe list at `url` (which already has its query), up to MAX_PAGES, through `starting_after`.
async fn read_all<T: serde::de::DeserializeOwned>(url: &str, id: impl Fn(&T) -> &str) -> Result<Vec<T>, String> {
    let key = crate::secrets::read("stripe.key").filter(|k| !k.trim().is_empty()).ok_or("no-key")?;
    let client = client()?;
    let mut all: Vec<T> = Vec::new();
    for _ in 0..MAX_PAGES {
        // Stripe's ids are letters, digits and underscores: nothing to escape.
        let page_url = match all.last() {
            Some(last) => format!("{url}&starting_after={}", id(last)),
            None => url.to_string(),
        };
        let r = client.get(page_url).bearer_auth(key.trim()).send().await.map_err(net_error)?;
        if !r.status().is_success() {
            return Err(status_error(r.status()));
        }
        let page: Page<T> = r.json().await.map_err(|_| "parse".to_string())?;
        let more = page.has_more && !page.data.is_empty();
        all.extend(page.data);
        if !more {
            break;
        }
    }
    Ok(all)
}

/// The sales since `since` (Unix seconds), newest first as Stripe lists them.
#[tauri::command]
pub async fn stripe_sales(since: i64, force: bool, state: State<'_, SalesState>) -> Result<Sales, String> {
    if !valid_since(since, (now_ms() / 1000) as i64) {
        return Err("failed".into());
    }
    if let Some((at_since, at, data)) = state.0.lock().unwrap().as_ref() {
        if *at_since == since && at.elapsed() < if force { MIN_FORCED } else { CACHE } {
            return Ok(data.clone());
        }
    }
    let url = format!("https://api.stripe.com/v1/balance_transactions?created[gte]={since}&limit=100");
    let list: Vec<BalanceTransaction> = read_all(&url, |t: &BalanceTransaction| &t.id).await?;
    let data = Sales { sales: sales_of(list), fetched_at: now_ms() };
    *state.0.lock().unwrap() = Some((since, Instant::now(), data.clone()));
    Ok(data)
}

/// The items of the active subscriptions, for the monthly recurring revenue. The price comes whole with each item, no expand needed.
#[tauri::command]
pub async fn stripe_plans(force: bool, state: State<'_, PlansState>) -> Result<Plans, String> {
    if let Some((at, data)) = state.0.lock().unwrap().as_ref() {
        if at.elapsed() < if force { MIN_FORCED } else { CACHE } {
            return Ok(data.clone());
        }
    }
    let list: Vec<Subscription> = read_all("https://api.stripe.com/v1/subscriptions?status=active&limit=100", |s: &Subscription| &s.id).await?;
    let data = Plans { items: plans_of(list), fetched_at: now_ms() };
    *state.0.lock().unwrap() = Some((Instant::now(), data.clone()));
    Ok(data)
}

/// The dashboard's payments, in the browser: a fixed address, so the bar cannot open any other.
#[tauri::command(async)]
pub fn stripe_open_dashboard() -> Result<(), String> {
    crate::open_url("https://dashboard.stripe.com/payments")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_a_start_from_2010_to_a_day_ahead() {
        let now = 1_795_000_000;
        assert!(valid_since(now - 86_400 * 60, now));
        assert!(valid_since(now + 3600, now));
        assert!(!valid_since(now + 86_401, now));
        assert!(!valid_since(0, now));
        assert!(!valid_since(-5, now));
    }

    #[test]
    fn keeps_charges_and_payments_only() {
        let body = r#"{"object":"list","has_more":false,"data":[
            {"id":"txn_1","amount":2500,"currency":"eur","created":1795000100,"type":"charge","fee":103},
            {"id":"txn_2","amount":-2500,"currency":"eur","created":1795000200,"type":"refund"},
            {"id":"txn_3","amount":1200,"currency":"eur","created":1795000300,"type":"payment"},
            {"id":"txn_4","amount":-9000,"currency":"eur","created":1795000400,"type":"payout"}]}"#;
        let page: Page<BalanceTransaction> = serde_json::from_str(body).unwrap();
        assert!(!page.has_more);
        assert_eq!(
            sales_of(page.data),
            vec![
                Sale { amount: 2500, currency: "eur".into(), created: 1795000100 },
                Sale { amount: 1200, currency: "eur".into(), created: 1795000300 },
            ]
        );
    }

    #[test]
    fn reads_each_recurring_item_and_skips_tiered_prices() {
        let body = r#"{"object":"list","has_more":true,"data":[
            {"id":"sub_1","status":"active","items":{"object":"list","has_more":false,"data":[
                {"id":"si_1","quantity":2,"price":{"unit_amount":1000,"currency":"usd","recurring":{"interval":"month","interval_count":1,"usage_type":"licensed"}}},
                {"id":"si_2","quantity":null,"price":{"unit_amount":12000,"currency":"usd","recurring":{"interval":"year","interval_count":1}}}]}},
            {"id":"sub_2","status":"active","items":{"object":"list","has_more":false,"data":[
                {"id":"si_3","quantity":1,"price":{"unit_amount":null,"billing_scheme":"tiered","currency":"usd","recurring":{"interval":"month","interval_count":1}}},
                {"id":"si_4","quantity":3,"price":{"unit_amount":500,"currency":"usd","recurring":{"interval":"week","interval_count":2}}}]}}]}"#;
        let page: Page<Subscription> = serde_json::from_str(body).unwrap();
        assert!(page.has_more);
        let item = |amount, interval: &str, interval_count, quantity| PlanItem { amount, currency: "usd".into(), interval: interval.into(), interval_count, quantity };
        assert_eq!(plans_of(page.data), vec![item(1000, "month", 1, 2), item(12000, "year", 1, 1), item(500, "week", 2, 3)]);
    }

    #[test]
    #[ignore = "reads the Stripe account of the key in Credential Manager"]
    fn reads_the_live_account() {
        let list: Vec<BalanceTransaction> =
            tauri::async_runtime::block_on(read_all("https://api.stripe.com/v1/balance_transactions?limit=3", |t: &BalanceTransaction| &t.id)).unwrap();
        println!("{} transactions", list.len());
    }
}
