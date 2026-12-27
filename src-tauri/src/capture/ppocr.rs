//! Enhanced OCR: PP-OCRv5 mobile (PaddlePaddle, Apache-2.0) as an optional component the user
//! downloads once (~28 MB to download, ~39 MB on disk: two models, the dictionary, and
//! Microsoft's ONNX Runtime library, MIT). One multilingual model reads mixed-script text in
//! one pass, where Windows' OCR picks one language and garbles the rest. The component lives
//! in the local app data folder; every file is checked against a pinned SHA-256 when it is
//! downloaded, again before an existing copy is trusted, and again before the runtime loads,
//! and can be removed again in the settings. Nothing here runs until the user downloads it
//! and switches it on; screenshots stay in memory and are never written to disk or sent
//! anywhere — the component download is the only network request this module makes. Any
//! failure (missing or altered files, the runtime refusing to load, a model error) falls
//! back to Windows' OCR in find.rs.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use super::math::Rect;

/// The pinned component files: name on disk, where it comes from, its SHA-256. The runtime
/// library is Microsoft's official NuGet package, but only the one DLL inside it is fetched
/// (HTTP range requests into the zip, ~6.4 MB instead of the whole 160 MB package); its
/// version matches the `ort` crate's API level (1.31).
const DET_URL: &str = "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx";
const DET_SHA: &str = "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d";
const REC_URL: &str = "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.onnx";
const REC_SHA: &str = "da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092";
const DICT_URL: &str = "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.yml";
const DICT_SHA: &str = "5dfeb2777f6d0db8177d8128a8acfcf6e6276dc4ac73ea3bf0dc06d6a5e85d8e";
const NUPKG_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.31.0/microsoft.ml.onnxruntime.1.31.0.nupkg";
#[cfg(target_arch = "aarch64")]
const DLL_ENTRY: &str = "runtimes/win-arm64/native/onnxruntime.dll";
#[cfg(target_arch = "aarch64")]
const DLL_SHA: &str = "b6da671624bce049c13c34a3b48b7ddfd1b521dbf07d20e83ff9af4441110641";
#[cfg(not(target_arch = "aarch64"))]
const DLL_ENTRY: &str = "runtimes/win-x64/native/onnxruntime.dll";
#[cfg(not(target_arch = "aarch64"))]
const DLL_SHA: &str = "0c42dc4e278f0968fdf9ebf1b1e54a74c657a9942e70803e453c91993451cf4c";
/// Each file with the hash it must match before it is trusted or loaded.
const PINNED: [(&str, &str); 4] = [("det.onnx", DET_SHA), ("rec.onnx", REC_SHA), ("dict.yml", DICT_SHA), ("onnxruntime.dll", DLL_SHA)];
const FILES: [&str; 4] = ["det.onnx", "rec.onnx", "dict.yml", "onnxruntime.dll"];
/// No single download may grow past this: the largest file is the runtime at ~17 MB.
const FILE_MAX: usize = 64 * 1024 * 1024;

static ENABLED: AtomicBool = AtomicBool::new(false);
static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    // Local, not roaming: 39 MB of models must not follow a domain profile around. A component
    // downloaded by an older build into the roaming folder is moved over once, so nobody
    // downloads it twice for the move.
    let dir = crate::portable::local_data_dir(app)?.join("ppocr");
    if !ready_in(&dir) {
        if let Ok(old) = crate::portable::app_data_dir(app) {
            let old = old.join("ppocr");
            if old != dir && ready_in(&old) && std::fs::create_dir_all(&dir).is_ok() {
                for name in FILES {
                    let _ = std::fs::rename(old.join(name), dir.join(name));
                }
            }
        }
    }
    *DIR.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir.clone());
    Ok(dir)
}

fn known_dir() -> Option<PathBuf> {
    DIR.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Whether the file on disk still matches its pinned hash. The component folder is
/// user-writable, so existence alone never proves a file is the one that was downloaded.
fn file_matches(dir: &Path, name: &str, sha256: &str) -> bool {
    std::fs::read(dir.join(name)).is_ok_and(|body| body.len() <= FILE_MAX && sha256_matches(&body, sha256))
}

/// All four files present and matching their pinned hashes.
fn verified_in(dir: &Path) -> bool {
    PINNED.iter().all(|(name, sha)| file_matches(dir, name, sha))
}

fn ready_in(dir: &Path) -> bool {
    FILES.iter().all(|name| dir.join(name).is_file())
}

/// Whether the enhanced engine should read instead of Windows' OCR: switched on in the
/// settings (synced here by `ppocr_set_enabled`) and the component downloaded.
pub(crate) fn active() -> bool {
    ENABLED.load(Ordering::SeqCst) && known_dir().is_some_and(|d| ready_in(&d))
}

/// Switched on in the settings, whether or not the component is usable: a fallback to
/// Windows' OCR while this is on is worth a log line, never silent.
pub(crate) fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

#[derive(Serialize)]
pub struct PpocrStatus {
    state: &'static str,
    bytes: u64,
}

/// Off the main thread: `dir` touches the filesystem (and moves a component an older build
/// left in the roaming folder), and a sync command would freeze every window while it does.
/// Status only reports; the hashes are checked when the component is trusted or loaded.
#[tauri::command]
pub async fn ppocr_status(app: AppHandle) -> PpocrStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(dir) = dir(&app) else { return PpocrStatus { state: "absent", bytes: 0 } };
        let bytes = FILES.iter().filter_map(|name| std::fs::metadata(dir.join(name)).ok()).map(|m| m.len()).sum();
        PpocrStatus { state: if ready_in(&dir) { "ready" } else { "absent" }, bytes }
    })
    .await
    .unwrap_or(PpocrStatus { state: "absent", bytes: 0 })
}

#[tauri::command]
pub async fn ppocr_set_enabled(app: AppHandle, enabled: bool) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _ = dir(&app);
        ENABLED.store(enabled, Ordering::SeqCst);
    })
    .await;
}

/// One component change at a time, download or removal; released on drop, so a cancelled
/// future cannot leave the component busy for good.
struct Busy;
impl Drop for Busy {
    fn drop(&mut self) {
        DOWNLOADING.store(false, Ordering::SeqCst);
    }
}
fn busy() -> Result<Busy, String> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        Err("busy".into())
    } else {
        Ok(Busy)
    }
}

#[tauri::command]
pub async fn ppocr_download(app: AppHandle) -> Result<(), String> {
    let _busy = busy()?;
    download_all(&app).await
}

/// Off the main thread: dropping the sessions waits for a recognition in flight.
#[tauri::command]
pub async fn ppocr_remove(app: AppHandle) -> Result<(), String> {
    let _busy = busy()?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = dir(&app)?;
        ENABLED.store(false, Ordering::SeqCst);
        // Drop the sessions first; the runtime library itself stays mapped once loaded, so its
        // file may refuse deletion until Crest restarts — say so instead of faking success.
        *SESSIONS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let mut failed = false;
        for name in FILES {
            let file = dir.join(name);
            if file.is_file() && std::fs::remove_file(&file).is_err() {
                failed = true;
            }
        }
        if failed {
            Err("in-use".into())
        } else {
            Ok(())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .user_agent("Crest")
        .build()
        .map_err(|_| "unavailable".to_string())
}

async fn fetch(client: &reqwest::Client, url: &str, range: Option<(u64, u64)>) -> Result<Vec<u8>, String> {
    let mut request = client.get(url);
    if let Some((from, to)) = range {
        request = request.header(reqwest::header::RANGE, format!("bytes={from}-{to}"));
    }
    let mut response = request.send().await.map_err(|_| "unavailable")?;
    // A range request answered with the whole file (200) would hand the zip parser bytes it
    // never asked for; only a partial answer counts.
    if range.is_some() && response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err("unavailable".into());
    }
    if !response.status().is_success() {
        return Err("unavailable".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "unavailable")? {
        body.extend_from_slice(&chunk);
        if body.len() > FILE_MAX {
            return Err("checksum".into());
        }
    }
    Ok(body)
}

fn sha256_matches(body: &[u8], sha256: &str) -> bool {
    format!("{:x}", Sha256::digest(body)) == sha256
}

/// One component file into place: checked, written beside its name, renamed, so a broken
/// download never looks like a ready component.
fn place(dir: &Path, name: &str, body: &[u8], sha256: &str) -> Result<(), String> {
    if !sha256_matches(body, sha256) {
        return Err("checksum".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = dir.join(format!("{name}.part"));
    // A planted symlink at the .part name must not redirect the write elsewhere.
    if std::fs::symlink_metadata(&part).is_ok_and(|m| m.file_type().is_symlink()) {
        let _ = std::fs::remove_file(&part);
    }
    {
        use std::io::Write;
        let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
        file.write_all(body).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    std::fs::rename(&part, dir.join(name)).map_err(|e| e.to_string())
}

async fn download_all(app: &AppHandle) -> Result<(), String> {
    let dir = dir(app)?;
    let client = client()?;
    for (name, url, sha) in [("det.onnx", DET_URL, DET_SHA), ("rec.onnx", REC_URL, REC_SHA), ("dict.yml", DICT_URL, DICT_SHA)] {
        if !file_matches(&dir, name, sha) {
            place(&dir, name, &fetch(&client, url, None).await?, sha)?;
        }
    }
    if !file_matches(&dir, "onnxruntime.dll", DLL_SHA) {
        let dll = fetch_dll(&client).await?;
        place(&dir, "onnxruntime.dll", &dll, DLL_SHA)?;
    }
    Ok(())
}

/// The runtime DLL out of Microsoft's NuGet package without downloading the package: a zip's
/// directory sits at its end, so range requests fetch the directory, then only the DLL's
/// compressed bytes. The result is still SHA-256 checked by the caller.
async fn fetch_dll(client: &reqwest::Client) -> Result<Vec<u8>, String> {
    // The package size first, from a one-byte range's Content-Range.
    let head = client
        .get(NUPKG_URL)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .send()
        .await
        .map_err(|_| "unavailable")?;
    if head.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err("unavailable".into());
    }
    let total: u64 = head
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('/').next())
        .and_then(|v| v.parse().ok())
        .filter(|total| *total > 0)
        .ok_or("unavailable")?;
    // The end-of-central-directory record is in the last 64 KiB or so. Every offset below is
    // checked: a malformed or hostile answer must fail the download, never panic the app
    // (release builds abort on panic).
    let tail_from = total.saturating_sub(65_557);
    let tail = fetch(client, NUPKG_URL, Some((tail_from, total - 1))).await?;
    let eocd = tail.windows(4).rposition(|w| w == b"PK\x05\x06").ok_or("checksum")?;
    let read32 = |at: usize| -> Option<u64> {
        tail.get(at..at.checked_add(4)?).and_then(|b| b.try_into().ok()).map(|b: [u8; 4]| u32::from_le_bytes(b) as u64)
    };
    let cd_size = read32(eocd + 12).filter(|n| *n > 0 && *n <= FILE_MAX as u64).ok_or("checksum")?;
    let cd_from = read32(eocd + 16).filter(|from| from.checked_add(cd_size).is_some_and(|end| end <= total)).ok_or("checksum")?;
    let cd = fetch(client, NUPKG_URL, Some((cd_from, cd_from + cd_size - 1))).await?;
    if cd.len() as u64 != cd_size {
        return Err("checksum".into());
    }
    // Walk the central directory to the DLL's entry.
    let (mut at, mut entry) = (0usize, None);
    while at.checked_add(46).is_some_and(|end| end <= cd.len()) && &cd[at..at + 4] == b"PK\x01\x02" {
        let u16at = |o: usize| -> Option<usize> {
            cd.get(at + o..at + o + 2).and_then(|b| b.try_into().ok()).map(|b: [u8; 2]| u16::from_le_bytes(b) as usize)
        };
        let u32at = |o: usize| -> Option<u64> {
            cd.get(at + o..at + o + 4).and_then(|b| b.try_into().ok()).map(|b: [u8; 4]| u32::from_le_bytes(b) as u64)
        };
        let (Some(name_len), Some(extra_len), Some(comment_len)) = (u16at(28), u16at(30), u16at(32)) else { break };
        let Some(name) = cd.get(at + 46..at + 46 + name_len) else { break };
        if name == DLL_ENTRY.as_bytes() {
            entry = match (u16at(10), u32at(20), u32at(42)) {
                (Some(method), Some(compressed), Some(local)) if compressed > 0 && compressed <= FILE_MAX as u64 => {
                    Some((method, compressed, local))
                }
                _ => None,
            };
            break;
        }
        let Some(next) = at.checked_add(46 + name_len + extra_len + comment_len) else { break };
        if next <= at {
            break;
        }
        at = next;
    }
    let (method, compressed, local) = entry.ok_or("checksum")?;
    let header_end = local.checked_add(29).filter(|end| *end < total).ok_or("checksum")?;
    let header = fetch(client, NUPKG_URL, Some((local, header_end))).await?;
    if header.len() < 30 || &header[..4] != b"PK\x03\x04" {
        return Err("checksum".into());
    }
    let name_len = u16::from_le_bytes(header[26..28].try_into().map_err(|_| "checksum")?) as u64;
    let extra_len = u16::from_le_bytes(header[28..30].try_into().map_err(|_| "checksum")?) as u64;
    let data_from = local.checked_add(30 + name_len + extra_len).ok_or("checksum")?;
    let data_to = data_from.checked_add(compressed - 1).filter(|end| *end < total).ok_or("checksum")?;
    let data = fetch(client, NUPKG_URL, Some((data_from, data_to))).await?;
    if data.len() as u64 != compressed {
        return Err("checksum".into());
    }
    match method {
        0 => Ok(data),
        8 => {
            let mut out = Vec::new();
            flate2::read::DeflateDecoder::new(&data[..])
                .take(FILE_MAX as u64 + 1)
                .read_to_end(&mut out)
                .map_err(|_| "checksum")?;
            if out.len() > FILE_MAX {
                return Err("checksum".into());
            }
            Ok(out)
        }
        _ => Err("checksum".into()),
    }
}

// ---------- inference ----------

struct Sessions {
    det: ort::session::Session,
    rec: ort::session::Session,
    dict: Vec<String>,
}

static SESSIONS: Mutex<Option<Sessions>> = Mutex::new(None);
// One environment per process (ort rc.15); it lives here for the process's life, as a
// dropped one cannot be rebuilt after the component is removed and downloaded again. Only a
// successful build is kept: a failure (a wrong-architecture library, say) can be retried
// after the component is fixed, instead of failing until restart.
static ENV: Mutex<Option<ort::environment::Environment>> = Mutex::new(None);

fn sessions(dir: &Path) -> Result<(), String> {
    let mut slot = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return Ok(());
    }
    // Nothing loads that does not match its pinned hash — the folder is user-writable, and
    // the DLL would run in this process.
    if !verified_in(dir) {
        return Err("checksum".into());
    }
    let mut env_slot = ENV.lock().unwrap_or_else(|e| e.into_inner());
    if env_slot.is_none() {
        // The runtime loads once per process, from the downloaded library; telemetry off.
        *env_slot = Some(
            ort::init_from(dir.join("onnxruntime.dll"))
                .map_err(|e| e.to_string())?
                .with_telemetry(false)
                .build()
                .map_err(|e| e.to_string())?,
        );
    }
    let env = env_slot.as_ref().ok_or("unavailable")?;
    let build = |name: &str| -> Result<ort::session::Session, String> {
        let builder = ort::session::Session::builder(env).map_err(|e| e.to_string())?;
        let mut builder = builder.with_intra_threads(4).map_err(|e| e.to_string())?;
        builder.commit_from_file(dir.join(name)).map_err(|e| e.to_string())
    };
    let yml = std::fs::read_to_string(dir.join("dict.yml")).map_err(|e| e.to_string())?;
    *slot = Some(Sessions { det: build("det.onnx")?, rec: build("rec.onnx")?, dict: parse_dict(&yml) });
    Ok(())
}

/// The recognizer's character dictionary out of its inference.yml (`character_dict:` list).
fn parse_dict(yml: &str) -> Vec<String> {
    let mut dict = Vec::new();
    let mut inside = false;
    for line in yml.lines() {
        if line.trim_start().starts_with("character_dict:") {
            inside = true;
            continue;
        }
        if inside {
            let Some(item) = line.trim_start().strip_prefix("- ") else { break };
            let item = item.trim();
            // YAML single-quoted strings double their quotes; plain ones stand as written.
            let value = if item.len() >= 2 && item.starts_with('\'') && item.ends_with('\'') {
                item[1..item.len() - 1].replace("''", "'")
            } else {
                item.to_string()
            };
            dict.push(value);
        }
    }
    dict
}

/// One detected text box in picture pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Box2 {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

/// Reading order: top to bottom, left to right within a line (boxes whose vertical centres
/// are closer than half the shorter height count as one line).
fn sort_boxes(boxes: &mut [Box2]) {
    // Cluster into lines first, then sort each line left to right: a pairwise "same line"
    // comparator is not a total order and newer Rust sorts may panic on one.
    boxes.sort_by_key(|b| (b.y * 2 + b.h, b.x));
    let mut start = 0;
    while start < boxes.len() {
        let mut end = start + 1;
        while end < boxes.len() {
            let (a, b) = (boxes[start], boxes[end]);
            if ((a.y * 2 + a.h) - (b.y * 2 + b.h)).abs() < a.h.min(b.h) {
                end += 1;
            } else {
                break;
            }
        }
        boxes[start..end].sort_by_key(|b| b.x);
        start = end;
    }
}

/// DBNet's unclip: grow a box by area × ratio / perimeter on every side, so the recognizer
/// sees the whole glyphs the probability map shrank.
fn unclip(b: Box2, ratio: f32, max_w: i32, max_h: i32) -> Box2 {
    let grow = ((b.w * b.h) as f32 * ratio / (2 * (b.w + b.h)) as f32).round() as i32;
    let x = (b.x - grow).max(0);
    let y = (b.y - grow).max(0);
    Box2 { x, y, w: (b.w + 2 * grow).min(max_w - x), h: (b.h + 2 * grow).min(max_h - y) }
}

/// Boxes from a probability map: pixels over the threshold, grouped by connection.
fn boxes_from(prob: &[f32], w: usize, h: usize) -> Vec<Box2> {
    let mut seen = vec![false; w * h];
    let mut out = Vec::new();
    for start in 0..w * h {
        if seen[start] || prob[start] <= 0.3 {
            continue;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (w, h, 0usize, 0usize);
        let (mut stack, mut count, mut sum) = (vec![start], 0usize, 0f32);
        seen[start] = true;
        while let Some(at) = stack.pop() {
            let (x, y) = (at % w, at / w);
            min_x = min_x.min(x);
            max_x = max_x.max(x);
            min_y = min_y.min(y);
            max_y = max_y.max(y);
            count += 1;
            sum += prob[at];
            for (nx, ny) in [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)] {
                if nx < w && ny < h {
                    let next = ny * w + nx;
                    if !seen[next] && prob[next] > 0.3 {
                        seen[next] = true;
                        stack.push(next);
                    }
                }
            }
        }
        // Specks and faint blobs are not text lines.
        if count >= 8 && sum / count as f32 > 0.5 && max_x > min_x && max_y > min_y {
            out.push(Box2 {
                x: min_x as i32,
                y: min_y as i32,
                w: (max_x - min_x + 1) as i32,
                h: (max_y - min_y + 1) as i32,
            });
        }
    }
    out
}

/// CTC greedy decode: the likeliest character per step, repeats and blanks (index 0) dropped;
/// the dictionary follows the blank, with a space after it.
fn ctc_decode(logits: &[f32], steps: usize, classes: usize, dict: &[String]) -> String {
    if classes == 0 || steps.checked_mul(classes).is_none_or(|n| n > logits.len()) {
        return String::new();
    }
    let mut out = String::new();
    let mut last = 0usize;
    for step in 0..steps {
        let row = &logits[step * classes..(step + 1) * classes];
        let best = row.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).map(|(i, _)| i).unwrap_or(0);
        if best != 0 && best != last {
            if best - 1 < dict.len() {
                out.push_str(&dict[best - 1]);
            } else if best - 1 == dict.len() {
                out.push(' ');
            }
        }
        last = best;
    }
    out.trim().to_string()
}

/// Bilinear resize of an RGBA picture to `w`×`h`, as BGR floats normalized per channel —
/// PP-OCR's models were trained on BGR.
fn tensor(rgba: &image::RgbaImage, w: usize, h: usize, mean: [f32; 3], std: [f32; 3]) -> Vec<f32> {
    if w == 0 || h == 0 || rgba.width() == 0 || rgba.height() == 0 {
        return vec![0f32; 3 * w * h];
    }
    let (sw, sh) = (rgba.width() as f32, rgba.height() as f32);
    let mut out = vec![0f32; 3 * w * h];
    for y in 0..h {
        for x in 0..w {
            let sx = ((x as f32 + 0.5) * sw / w as f32 - 0.5).clamp(0.0, sw - 1.0);
            let sy = ((y as f32 + 0.5) * sh / h as f32 - 0.5).clamp(0.0, sh - 1.0);
            let (x0, y0) = (sx.floor() as u32, sy.floor() as u32);
            let (x1, y1) = ((x0 + 1).min(rgba.width() - 1), (y0 + 1).min(rgba.height() - 1));
            let (fx, fy) = (sx - x0 as f32, sy - y0 as f32);
            for (channel, source) in [2usize, 1, 0].into_iter().enumerate() {
                let sample = |px: u32, py: u32| {
                    let p = rgba.get_pixel(px, py).0;
                    crate::qr::over_white(p[source], p[3]) as f32 / 255.0
                };
                let top = sample(x0, y0) * (1.0 - fx) + sample(x1, y0) * fx;
                let bottom = sample(x0, y1) * (1.0 - fx) + sample(x1, y1) * fx;
                out[channel * w * h + y * w + x] = (top * (1.0 - fy) + bottom * fy - mean[channel]) / std[channel];
            }
        }
    }
    out
}

fn run(session: &mut ort::session::Session, shape: [usize; 4], data: Vec<f32>) -> Result<(Vec<i64>, Vec<f32>), String> {
    let tensor = ort::value::Tensor::from_array((shape, data)).map_err(|e| e.to_string())?;
    let outputs = session.run(ort::inputs![tensor]).map_err(|e| e.to_string())?;
    let (shape, data) = outputs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    Ok((shape.to_vec(), data.to_vec()))
}

/// The picture's text lines with their boxes, in reading order. Err says why the enhanced
/// engine could not read, so the caller's fallback to Windows' OCR can log it.
pub(crate) fn read_lines(rgba: &image::RgbaImage) -> Result<Vec<(String, Rect)>, String> {
    let dir = known_dir().ok_or("component folder unknown")?;
    if !ready_in(&dir) {
        return Err("component files missing".into());
    }
    sessions(&dir)?;
    let mut slot = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    let sessions = slot.as_mut().ok_or("sessions not built")?;
    read_lines_with(sessions, rgba).ok_or_else(|| "detection failed".to_string())
}

fn read_lines_with(sessions: &mut Sessions, rgba: &image::RgbaImage) -> Option<Vec<(String, Rect)>> {
    let (width, height) = (rgba.width() as i32, rgba.height() as i32);
    // Detection runs on a copy whose sides are multiples of 32, longest side at most 1600:
    // screen text is small, and shrinking a wide pick to 960 breaks one line into fragments.
    let scale = (1600.0 / width.max(height) as f32).min(1.0);
    let side = |v: i32| (((v as f32 * scale) as i32 + 31) / 32 * 32).max(32) as usize;
    let (dw, dh) = (side(width), side(height));
    let input = tensor(rgba, dw, dh, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
    let (_, prob) = run(&mut sessions.det, [1, 3, dh, dw], input).ok()?;
    if prob.len() < dw * dh {
        return None;
    }
    let mut boxes: Vec<Box2> = boxes_from(&prob, dw, dh)
        .into_iter()
        .map(|b| {
            let back = |v: i32, from: usize, to: i32| (v as f32 * to as f32 / from as f32).round() as i32;
            unclip(
                Box2 { x: back(b.x, dw, width), y: back(b.y, dh, height), w: back(b.w, dw, width).max(1), h: back(b.h, dh, height).max(1) },
                1.5,
                width,
                height,
            )
        })
        .filter(|b| b.w >= 4 && b.h >= 4)
        .collect();
    sort_boxes(&mut boxes);
    let mut out = Vec::new();
    for b in boxes {
        let crop = image::imageops::crop_imm(rgba, b.x as u32, b.y as u32, b.w as u32, b.h as u32).to_image();
        // Recognition: height 48, width by aspect. The cap is the model's dynamic-shape
        // maximum (3200 in its inference.yml), not the 320 of its training batch: squeezing
        // a long line into 320 leaves the CTC decoder too few steps and reads as nothing.
        let rw = ((48.0 * b.w as f32 / b.h as f32).ceil() as usize).clamp(16, 3200);
        let input = tensor(&crop, rw, 48, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
        let Ok((shape, logits)) = run(&mut sessions.rec, [1, 3, 48, rw], input) else { continue };
        if shape.len() != 3 || shape.iter().any(|n| *n <= 0) {
            continue;
        }
        let text = ctc_decode(&logits, shape[1] as usize, shape[2] as usize, &sessions.dict);
        if !text.is_empty() {
            out.push((text, Rect { x: b.x, y: b.y, w: b.w, h: b.h }));
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::{boxes_from, ctc_decode, parse_dict, sort_boxes, unclip, Box2};

    #[test]
    fn ctc_drops_blanks_and_repeats() {
        let dict = vec!["a".to_string(), "b".to_string()];
        // Steps pick a, a, blank, b, space (index 3 = after the dictionary).
        let mut logits = vec![0f32; 5 * 4];
        for (step, pick) in [1usize, 1, 0, 2, 3].into_iter().enumerate() {
            logits[step * 4 + pick] = 1.0;
        }
        assert_eq!(ctc_decode(&logits, 5, 4, &dict), "ab");
    }

    #[test]
    fn boxes_read_top_to_bottom_then_left_to_right() {
        let mut boxes = [
            Box2 { x: 100, y: 50, w: 40, h: 10 },
            Box2 { x: 10, y: 52, w: 40, h: 10 },
            Box2 { x: 10, y: 10, w: 40, h: 10 },
        ];
        sort_boxes(&mut boxes);
        assert_eq!(boxes.map(|b| (b.x, b.y)), [(10, 10), (10, 52), (100, 50)]);
    }

    #[test]
    fn unclip_grows_and_clamps() {
        let grown = unclip(Box2 { x: 0, y: 0, w: 100, h: 20 }, 1.5, 1000, 1000);
        assert_eq!((grown.x, grown.y), (0, 0));
        assert!(grown.w > 100 && grown.h > 20);
    }

    #[test]
    fn probability_blobs_become_boxes() {
        let (w, h) = (40usize, 20usize);
        let mut prob = vec![0f32; w * h];
        for y in 5..10 {
            for x in 5..25 {
                prob[y * w + x] = 0.9;
            }
        }
        assert_eq!(boxes_from(&prob, w, h), [Box2 { x: 5, y: 5, w: 20, h: 5 }]);
    }

    #[test]
    fn dictionary_parses_quoted_and_plain() {
        let yml = "PostProcess:\n  character_dict:\n  - 'a'\n  - ''''\n  - \u{4e2d}\n  other: 1\n";
        assert_eq!(parse_dict(yml), ["a", "'", "\u{4e2d}"]);
    }
}
