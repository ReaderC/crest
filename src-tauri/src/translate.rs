//! Offline translation of lyrics: the files the page's translation worker needs (public/translate/worker.js), kept in
//! the app data folder.
//!
//! - The engine: Bergamot, the WebAssembly build Firefox translates pages with (MPL-2.0), pinned to one version and
//!   its SHA-256, downloaded once from Mozilla's CDN.
//! - The models: Mozilla's translation models (MPL-2.0), one folder per language pair, all to or from English. Which
//!   files make up a pair comes from Firefox's own catalog (Remote Settings), which gives every file's SHA-256 and size;
//!   a file is kept only when both match. Only the records Firefox on a desktop release uses are taken.
//!
//! Only the song's lines go through the worker, on this computer; nothing about the song is sent anywhere.

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::http::Shared;

const CATALOG: &str = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records";
const CDN: &str = "https://firefox-settings-attachments.cdn.mozilla.net/";
/// bergamot-translator 3.0 from Firefox's translations-wasm collection; public/translate/bergamot-translator.js is its glue.
const ENGINE: &str = "main-workspace/translations-wasm/05082c31-aee8-4249-9e01-c1865afd7520.wasm";
const ENGINE_SHA256: &str = "a3a89d9ad0a4ed8f27bf3e403701b23f5709816f6376438503f2fa5b0182c2dc";
const ENGINE_SIZE: u64 = 4_960_506;
/// No model file is near this; a larger size in the catalog is not downloaded.
const MAX_FILE: u64 = 200 * 1024 * 1024;
/// The files a pair can have: a model, a shortlist, and one vocabulary or a source and a target one.
const KINDS: [&str; 5] = ["model", "lex", "vocab", "srcvocab", "trgvocab"];

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::portable::app_data_dir(app).map_err(|e| e.to_string())?.join("translation"))
}

/// A language code as the catalog writes it ("ja", "zh_hant"): nothing that could leave the folder.
fn code_ok(code: &str) -> bool {
    (2..=8).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
}

/// The catalog's code for a language: Chinese is "zh-Hans" there.
fn catalog_code(code: &str) -> &str {
    if code == "zh" {
        "zh-Hans"
    } else {
        code
    }
}

/// Whether a pair's folder holds a whole set: model, shortlist and its vocabulary or vocabularies.
fn complete(names: &[&str]) -> bool {
    let has = |n: &str| names.contains(&n);
    has("model") && has("lex") && (has("vocab") || (has("srcvocab") && has("trgvocab")))
}

fn pair_dir(app: &AppHandle, from: &str, to: &str) -> Result<PathBuf, String> {
    if !code_ok(from) || !code_ok(to) || (from != "en" && to != "en") {
        return Err("pair".into());
    }
    Ok(root(app)?.join(format!("{from}-{to}")))
}

#[derive(Serialize)]
pub struct Status {
    /// The engine is downloaded.
    engine: bool,
    /// Downloaded pairs ("ja-en"), their size on disk in bytes, and whether the vocabulary comes as two files.
    pairs: Vec<(String, u64, bool)>,
}

#[tauri::command]
pub fn translate_status(app: AppHandle) -> Status {
    let Ok(root) = root(&app) else { return Status { engine: false, pairs: Vec::new() } };
    let engine = std::fs::metadata(root.join("engine.wasm")).is_ok_and(|m| m.len() == ENGINE_SIZE);
    let pairs = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let dir = e.path();
            let present: Vec<(&str, u64)> = KINDS.iter().filter_map(|k| std::fs::metadata(dir.join(k)).ok().map(|m| (*k, m.len()))).collect();
            let names: Vec<&str> = present.iter().map(|(k, _)| *k).collect();
            complete(&names).then(|| (e.file_name().to_string_lossy().into_owned(), present.iter().map(|(_, n)| n).sum(), !names.contains(&"vocab")))
        })
        .collect();
    Status { engine, pairs }
}

#[derive(Deserialize, Clone)]
struct Attachment {
    location: String,
    hash: String,
    size: u64,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Record {
    from_lang: String,
    to_lang: String,
    file_type: String,
    version: String,
    #[serde(default)]
    filter_expression: Option<String>,
    attachment: Attachment,
}

/// Whether Firefox on a desktop release takes this record: no filter, or one that only leaves out Android's release.
fn for_desktop(filter: Option<&str>) -> bool {
    match filter.map(str::trim).unwrap_or("") {
        "" => true,
        f => f == "env.appinfo.OS != 'Android' || env.channel != 'release'",
    }
}

/// "2.1" > "2.0" > "2.0a1" > "1.0": numbers first, a pre-release suffix below the plain release.
fn version_key(v: &str) -> (Vec<u32>, bool) {
    let (num, pre) = match v.find(|c: char| c.is_ascii_alphabetic()) {
        Some(i) => (&v[..i], true),
        None => (v, false),
    };
    (num.split('.').map(|p| p.parse().unwrap_or(0)).collect(), !pre)
}

/// The files of the newest desktop version of a pair, or None when that version is not a whole set.
fn pick(records: &[Record], from: &str, to: &str) -> Option<Vec<(&'static str, Attachment)>> {
    let (from, to) = (catalog_code(from), catalog_code(to));
    let mine: Vec<&Record> = records.iter().filter(|r| r.from_lang == from && r.to_lang == to && for_desktop(r.filter_expression.as_deref())).collect();
    let newest = mine.iter().map(|r| version_key(&r.version)).max()?;
    let files: Vec<(&'static str, Attachment)> = KINDS
        .iter()
        .filter_map(|kind| mine.iter().find(|r| version_key(&r.version) == newest && r.file_type == *kind).map(|r| (*kind, r.attachment.clone())))
        .collect();
    complete(&files.iter().map(|(k, _)| *k).collect::<Vec<_>>()).then_some(files)
}

async fn fetch(client: &reqwest::Client, location: &str, sha256: &str, size: u64) -> Result<Vec<u8>, String> {
    if size > MAX_FILE {
        return Err("too-large".into());
    }
    let res = client.get(format!("{CDN}{location}")).send().await.map_err(|_| "unavailable")?;
    if !res.status().is_success() {
        return Err("unavailable".into());
    }
    let bytes = res.bytes().await.map_err(|_| "unavailable")?;
    if bytes.len() as u64 != size || format!("{:x}", Sha256::digest(&bytes)) != sha256 {
        return Err("checksum".into());
    }
    Ok(bytes.to_vec())
}

fn write(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().ok_or("failed")?).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Downloads the engine (once) and the pair's three files; returns the pair's size. Nothing is kept unless it matches.
#[tauri::command]
pub async fn translate_download(from: String, to: String, app: AppHandle) -> Result<u64, String> {
    let dir = pair_dir(&app, &from, &to)?;
    let root = root(&app)?;
    let client = reqwest::Client::builder().timeout(Duration::from_secs(600)).user_agent("Crest").build().map_err(|_| "unavailable")?;
    let engine = root.join("engine.wasm");
    if !std::fs::metadata(&engine).is_ok_and(|m| m.len() == ENGINE_SIZE) {
        write(&engine, &fetch(&client, ENGINE, ENGINE_SHA256, ENGINE_SIZE).await?)?;
    }
    #[derive(Deserialize)]
    struct Catalog {
        data: Vec<Record>,
    }
    let catalog: Catalog = client.get(CATALOG).send().await.map_err(|_| "unavailable")?.json().await.map_err(|_| "unavailable")?;
    let files = pick(&catalog.data, &from, &to).ok_or("no-model")?;
    // A new version can bring other files: the old set goes first.
    let _ = std::fs::remove_dir_all(&dir);
    let mut total = 0;
    for (kind, a) in files {
        write(&dir.join(kind), &fetch(&client, &a.location, &a.hash, a.size).await?)?;
        total += a.size;
    }
    Ok(total)
}

#[tauri::command(async)]
pub fn translate_remove(from: String, to: String, app: AppHandle) -> Result<(), String> {
    match std::fs::remove_dir_all(pair_dir(&app, &from, &to)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// One file for the worker, as raw bytes: "engine", or one of a pair's files (`KINDS`).
#[tauri::command]
pub async fn translate_file(pair: Option<String>, kind: String, app: AppHandle) -> Result<tauri::ipc::Response, String> {
    let path = match pair {
        None if kind == "engine" => root(&app)?.join("engine.wasm"),
        Some(pair) if KINDS.contains(&kind.as_str()) => {
            let (from, to) = pair.split_once('-').ok_or("pair")?;
            pair_dir(&app, from, to)?.join(&kind)
        }
        _ => return Err("file".into()),
    };
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(path)).await.map_err(|e| e.to_string())?.map_err(|_| "missing")?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// DeepL API endpoint: Free keys end with ":fx", Pro keys use api.deepl.com (#207).
fn deepl_url(key: &str) -> &'static str {
    if key.trim().ends_with(":fx") {
        "https://api-free.deepl.com/v2/translate"
    } else {
        "https://api.deepl.com/v2/translate"
    }
}

/// Maps Crest language codes to DeepL source/target codes (#207).
fn deepl_lang(code: &str, target: bool) -> String {
    match (code.trim().to_ascii_lowercase().as_str(), target) {
        ("zh" | "zh-cn" | "zh-hans", true) => "ZH-HANS".into(),
        ("zh-tw" | "zh-hant" | "zh_hant", true) => "ZH-HANT".into(),
        ("zh" | "zh-cn" | "zh-tw" | "zh-hans" | "zh-hant" | "zh_hant", false) => "ZH".into(),
        ("en", true) => "EN-US".into(),
        ("en", false) => "EN".into(),
        ("pt", true) => "PT-BR".into(),
        ("pt", false) => "PT".into(),
        (other, _) => other.to_ascii_uppercase(),
    }
}

#[derive(Deserialize)]
struct DeepLResponse {
    translations: Vec<DeepLItem>,
}

#[derive(Deserialize)]
struct DeepLItem {
    text: String,
}

/// Translates `text` using the user's DeepL API key stored in the OS secret store (#207).
#[tauri::command]
pub async fn translate_deepl(text: String, from: Option<String>, to: String) -> Result<String, String> {
    let key = crate::secrets::read("translate.deepl").map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()).ok_or("no-key")?;
    let mut body = serde_json::Map::new();
    body.insert("text".into(), serde_json::json!([text]));
    body.insert("target_lang".into(), serde_json::json!(deepl_lang(&to, true)));
    if let Some(src) = from.filter(|s| !s.trim().is_empty()) {
        body.insert("source_lang".into(), serde_json::json!(deepl_lang(&src, false)));
    }
    static CLIENT: Shared = Shared::new(|| reqwest::Client::builder().timeout(Duration::from_secs(30)).user_agent("Crest"));
    let client = CLIENT.get().map_err(|e| format!("Keine Verbindung: {e}"))?;
    let res = client
        .post(deepl_url(&key))
        .header("Authorization", format!("DeepL-Auth-Key {key}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Keine Verbindung: {e}"))?;
    let status = res.status().as_u16();
    if status == 403 {
        return Err("Schlüssel abgelehnt (403): DeepL".into());
    }
    if status == 456 || status == 429 {
        return Err("Limit erreicht (429): DeepL".into());
    }
    if !res.status().is_success() {
        return Err(format!("Fehler {status}: DeepL"));
    }
    let parsed: DeepLResponse = res.json().await.map_err(|e| format!("Keine Verbindung: {e}"))?;
    parsed.translations.into_iter().next().map(|t| t.text).ok_or_else(|| "Übersetzung fehlgeschlagen".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(from: &str, to: &str, kind: &str, version: &str, filter: &str, location: &str) -> Record {
        Record {
            from_lang: from.into(),
            to_lang: to.into(),
            file_type: kind.into(),
            version: version.into(),
            filter_expression: Some(filter.into()),
            attachment: Attachment { location: location.into(), hash: "h".into(), size: 1 },
        }
    }

    /// The newest version Firefox on a desktop release would use: Android-only and nightly-only records stay out.
    #[test]
    fn picks_the_newest_desktop_files_of_a_pair() {
        let android = "env.appinfo.OS == 'Android' ";
        let desktop = "env.appinfo.OS != 'Android' || env.channel != 'release'";
        let nightly = "env.channel == 'default' || env.channel == 'nightly'";
        let mut records = Vec::new();
        for kind in ["model", "lex", "vocab"] {
            records.push(rec("ja", "en", kind, "2.1", android, &format!("android-{kind}")));
            records.push(rec("ja", "en", kind, "2.0", desktop, &format!("desktop-{kind}")));
            records.push(rec("ja", "en", kind, "2.0a1", nightly, &format!("nightly-{kind}")));
            records.push(rec("ja", "en", kind, "1.0", "", &format!("old-{kind}")));
            records.push(rec("en", "it", kind, "2.1", "", &format!("it-{kind}")));
        }
        let got: Vec<String> = pick(&records, "ja", "en").unwrap().into_iter().map(|(_, a)| a.location).collect();
        assert_eq!(got, ["desktop-model", "desktop-lex", "desktop-vocab"]);
        // Two vocabularies instead of one, and Chinese under its catalog code.
        for kind in ["model", "lex", "srcvocab", "trgvocab"] {
            records.push(rec("en", "zh-Hans", kind, "2.2", "", &format!("zh-{kind}")));
        }
        let got: Vec<&str> = pick(&records, "en", "zh").unwrap().into_iter().map(|(k, _)| k).collect();
        assert_eq!(got, ["model", "lex", "srcvocab", "trgvocab"]);
        assert!(pick(&records, "ko", "en").is_none());
        // A version with a file missing gives nothing.
        records.retain(|r| !(r.to_lang == "it" && r.file_type == "lex"));
        assert!(pick(&records, "en", "it").is_none());
    }

    #[test]
    fn versions_and_codes() {
        assert!(version_key("2.1") > version_key("2.0") && version_key("2.0") > version_key("2.0a1") && version_key("2.0a1") > version_key("1.0"));
        assert!(code_ok("ja") && code_ok("zh_hant") && code_ok("fa"));
        assert_eq!(catalog_code("fa"), "fa");
        assert!(!code_ok("..") && !code_ok("j/a") && !code_ok("J") && !code_ok(""));
    }

    #[test]
    fn deepl_picks_free_or_pro_endpoint_and_maps_languages() {
        assert_eq!(deepl_url("abc-123:fx"), "https://api-free.deepl.com/v2/translate");
        assert_eq!(deepl_url("  abc-123:fx  "), "https://api-free.deepl.com/v2/translate");
        assert_eq!(deepl_url("abc-123"), "https://api.deepl.com/v2/translate");
        assert_eq!(deepl_lang("en", true), "EN-US");
        assert_eq!(deepl_lang("en", false), "EN");
        assert_eq!(deepl_lang("pt", true), "PT-BR");
        assert_eq!(deepl_lang("pt", false), "PT");
        assert_eq!(deepl_lang("zh", true), "ZH-HANS");
        assert_eq!(deepl_lang("zh_hant", true), "ZH-HANT");
        assert_eq!(deepl_lang("zh", false), "ZH");
        assert_eq!(deepl_lang("ja", true), "JA");
        assert_eq!(deepl_lang("fa", true), "FA");
        assert_eq!(deepl_lang("fa", false), "FA");
    }
}
