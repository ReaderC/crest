//! Enhanced OCR: PP-OCR (PaddlePaddle, Apache-2.0) as an optional component the user
//! downloads once, in one of two models the settings choose between: v5 mobile (~28 MB to
//! download, ~39 MB on disk) or v6 small (~38 MB, ~49 MB; 50 languages in one model and
//! somewhat more accurate, somewhat slower). Both share Microsoft's ONNX Runtime library
//! (MIT), downloaded once. One multilingual model reads mixed-script text in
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
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::math::Rect;

/// The pinned component files: name on disk, where it comes from, its SHA-256. The runtime
/// library is Microsoft's official NuGet package, but only the one DLL inside it is fetched
/// (HTTP range requests into the zip, ~6.4 MB instead of the whole 160 MB package); its
/// version matches the `ort` crate's API level (1.31).
/// One downloadable model: its files (name on disk, official address, pinned SHA-256) and
/// the detection thresholds its inference.yml names. v5 mobile keeps the component folder's
/// root (where it has always lived); v6 small sits in its own subfolder, so both can be
/// downloaded side by side and switching back needs no new download.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Model {
    V5,
    V6,
}

impl Model {
    fn parse(name: &str) -> Model {
        if name == "v6" { Model::V6 } else { Model::V5 }
    }
    fn name(self) -> &'static str {
        match self {
            Model::V5 => "v5",
            Model::V6 => "v6",
        }
    }
    fn folder(self, dir: &Path) -> PathBuf {
        match self {
            Model::V5 => dir.to_path_buf(),
            Model::V6 => dir.join("v6"),
        }
    }
    /// Name on disk, official address, pinned SHA-256 and the file's exact size: the size
    /// is pinned with the hash (both change only with a new model) so download progress
    /// has a total before the first byte arrives, instead of trusting a Content-Length
    /// a redirect or a range answer may not carry.
    fn files(self) -> [(&'static str, &'static str, &'static str, u64); 3] {
        match self {
            Model::V5 => [
                ("det.onnx", "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx", "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d", 4_826_518),
                ("rec.onnx", "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.onnx", "da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092", 16_534_782),
                ("dict.yml", "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.yml", "5dfeb2777f6d0db8177d8128a8acfcf6e6276dc4ac73ea3bf0dc06d6a5e85d8e", 148_345),
            ],
            Model::V6 => [
                ("det.onnx", "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/main/inference.onnx", "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e", 9_880_512),
                ("rec.onnx", "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/main/inference.onnx", "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634", 21_159_378),
                ("dict.yml", "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/main/inference.yml", "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1", 150_579),
            ],
        }
    }
    /// (probability threshold, mean box score, unclip ratio) from the model's inference.yml.
    fn detection(self) -> (f32, f32, f32) {
        match self {
            Model::V5 => (0.3, 0.5, 1.5),
            Model::V6 => (0.2, 0.45, 1.4),
        }
    }
}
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
/// The library's size on disk, for the progress total (see Model::files). Exact for the
/// x64 library; the arm64 one differs a little, which only skews its progress share.
const DLL_SIZE: u64 = 17_253_176;
const MODEL_FILES: [&str; 3] = ["det.onnx", "rec.onnx", "dict.yml"];
/// No single download may grow past this: the largest file is the runtime at ~17 MB.
const FILE_MAX: usize = 64 * 1024 * 1024;

static ENABLED: AtomicBool = AtomicBool::new(false);
/// The model the settings chose (0 = v5 mobile, 1 = v6 small), synced by `ppocr_set_enabled`.
static MODEL: AtomicU8 = AtomicU8::new(0);

fn chosen() -> Model {
    if MODEL.load(Ordering::SeqCst) == 1 { Model::V6 } else { Model::V5 }
}
static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    // Local, not roaming: 39 MB of models must not follow a domain profile around.
    let dir = crate::portable::local_data_dir(app)?.join("ppocr");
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

/// The model's files and the shared runtime present and matching their pinned hashes.
fn verified_in(dir: &Path, model: Model) -> bool {
    let folder = model.folder(dir);
    model.files().iter().all(|(name, _, sha, _)| file_matches(&folder, name, sha)) && file_matches(dir, "onnxruntime.dll", DLL_SHA)
}

fn ready_in(dir: &Path, model: Model) -> bool {
    let folder = model.folder(dir);
    MODEL_FILES.iter().all(|name| folder.join(name).is_file()) && dir.join("onnxruntime.dll").is_file()
}

/// Whether the enhanced engine should read instead of Windows' OCR: switched on in the
/// settings (synced here by `ppocr_set_enabled`) and the component downloaded.
pub(crate) fn active() -> bool {
    ENABLED.load(Ordering::SeqCst) && known_dir().is_some_and(|d| ready_in(&d, chosen()))
}

/// Switched on in the settings, whether or not the component is usable: while this is on,
/// a read Windows' OCR does instead is named a fallback in the answer, never silent.
pub(crate) fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

#[derive(Serialize)]
pub struct PpocrStatus {
    state: &'static str,
    bytes: u64,
}

/// Off the main thread: `dir` touches the filesystem, and hashing the component takes a
/// moment; a sync command would freeze every window while it does.
/// "ready" means the files are really there and match their pinned hashes — never the
/// settings switch alone, so a component deleted or damaged behind Crest's back cannot
/// keep showing as downloaded.
#[tauri::command]
pub async fn ppocr_status(app: AppHandle, model: String) -> PpocrStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let model = Model::parse(&model);
        let Ok(dir) = dir(&app) else { return PpocrStatus { state: "absent", bytes: 0 } };
        let folder = model.folder(&dir);
        let bytes = MODEL_FILES.iter().filter_map(|name| std::fs::metadata(folder.join(name)).ok()).map(|m| m.len()).sum::<u64>()
            + std::fs::metadata(dir.join("onnxruntime.dll")).map(|m| m.len()).unwrap_or(0);
        PpocrStatus { state: if verified_in(&dir, model) { "ready" } else { "absent" }, bytes }
    })
    .await
    .unwrap_or(PpocrStatus { state: "absent", bytes: 0 })
}

#[tauri::command]
pub async fn ppocr_set_enabled(app: AppHandle, enabled: bool, model: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _ = dir(&app);
        MODEL.store(if Model::parse(&model) == Model::V6 { 1 } else { 0 }, Ordering::SeqCst);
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

/// Set by ppocr_cancel_download, read by the download in flight: between files and on
/// every chunk, so a cancel lands within one chunk instead of after the whole file.
static CANCELLED: AtomicBool = AtomicBool::new(false);

fn cancelled() -> Result<(), String> {
    if CANCELLED.load(Ordering::SeqCst) {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}

/// Download progress for the settings button: bytes done of the component's total,
/// emitted as a whole percent only when it changes, so a fast connection does not
/// flood the settings window with an event per chunk. Files already present and
/// matching count as done from the start — a resumed download does not pretend to
/// start from zero. The percent stops at 99: placing and hashing the last file is
/// not download, and the button clears when the command answers either way.
struct Progress {
    app: AppHandle,
    model: &'static str,
    total: u64,
    done: u64,
    shown: u64,
}

impl Progress {
    fn report(&mut self, extra: u64) {
        let percent = ((self.done + extra) * 100 / self.total.max(1)).min(99);
        if percent != self.shown {
            self.shown = percent;
            let _ = self.app.emit("ocr://download-progress", serde_json::json!({ "model": self.model, "percent": percent }));
        }
    }
    fn advance(&mut self, bytes: u64) {
        self.done += bytes;
        self.report(0);
    }
}

#[tauri::command]
pub async fn ppocr_download(app: AppHandle, model: String) -> Result<(), String> {
    let _busy = busy()?;
    CANCELLED.store(false, Ordering::SeqCst);
    download_all(&app, Model::parse(&model)).await
}

/// The settings' stop button: the download in flight answers "cancelled" at its next
/// chunk or file boundary. Files already placed stay (the next download skips them);
/// nothing half-written is kept. A cancel that arrives after the last file is placed
/// loses to the finished download, which then simply stands.
#[tauri::command]
pub fn ppocr_cancel_download() {
    CANCELLED.store(true, Ordering::SeqCst);
}

/// Off the main thread: dropping the sessions waits for a recognition in flight.
#[tauri::command]
pub async fn ppocr_remove(app: AppHandle, model: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // The guard lives in the blocking work, not the future: cancelling the future must
        // not free the component for a download while the removal is still running.
        let _busy = busy()?;
        let model = Model::parse(&model);
        let dir = dir(&app)?;
        let folder = model.folder(&dir);
        // Drop the sessions if they hold this model; the runtime library itself stays mapped
        // once loaded, so its file may refuse deletion until Crest restarts.
        {
            let mut slot = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
            if slot.as_ref().is_some_and(|(held, _)| *held == model) {
                *slot = None;
            }
        }
        // The library goes only when no model remains to need it, and first: it is the one
        // file that can refuse (still mapped), and if it does, nothing else has been touched
        // — the component stays whole for the removal after a restart instead of losing its
        // models now and reporting "absent" then.
        let other = if model == Model::V5 { Model::V6 } else { Model::V5 };
        if !ready_in(&dir, other) {
            let dll = dir.join("onnxruntime.dll");
            if dll.is_file() && std::fs::remove_file(&dll).is_err() {
                return Err("in-use".into());
            }
        }
        for name in MODEL_FILES {
            let file = folder.join(name);
            if file.is_file() && std::fs::remove_file(&file).is_err() {
                return Err("in-use".into());
            }
        }
        // ENABLED stays as the settings say: it is the only source of truth for the switch.
        // Clearing it here left the settings showing Enhanced while Rust quietly read with
        // Windows' OCR — no fallback note, and re-downloading never turned it back on.
        // With it kept, a removed component reads as a fallback until it is back.
        Ok(())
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

/// One file (or range) into memory. `on_chunk` hears the bytes so far of this fetch,
/// for the progress button; a cancel is honoured between chunks.
async fn fetch(client: &reqwest::Client, url: &str, range: Option<(u64, u64)>, on_chunk: &mut (dyn FnMut(u64) + Send)) -> Result<Vec<u8>, String> {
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
        cancelled()?;
        body.extend_from_slice(&chunk);
        if body.len() > FILE_MAX {
            return Err("checksum".into());
        }
        on_chunk(body.len() as u64);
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
    let written = (|| -> std::io::Result<()> {
        use std::io::Write;
        let mut file = std::fs::File::create(&part)?;
        file.write_all(body)?;
        file.sync_all()
    })()
    .and_then(|()| std::fs::rename(&part, dir.join(name)));
    if let Err(e) = written {
        // No half-written part left behind for the next download to trip over.
        let _ = std::fs::remove_file(&part);
        return Err(e.to_string());
    }
    Ok(())
}

async fn download_all(app: &AppHandle, model: Model) -> Result<(), String> {
    let dir = dir(app)?;
    let folder = model.folder(&dir);
    let client = client()?;
    let total: u64 = model.files().iter().map(|(_, _, _, size)| size).sum::<u64>() + DLL_SIZE;
    let mut progress = Progress { app: app.clone(), model: model.name(), total, done: 0, shown: u64::MAX };
    progress.report(0);
    let result = download_files(&client, &dir, &folder, model, &mut progress).await;
    if matches!(&result, Err(e) if e == "cancelled") {
        // No half-written part left behind; whole files already placed stay, so the
        // next download picks up where this one stopped.
        for name in MODEL_FILES {
            let _ = std::fs::remove_file(folder.join(format!("{name}.part")));
        }
        let _ = std::fs::remove_file(dir.join("onnxruntime.dll.part"));
    }
    result
}

async fn download_files(client: &reqwest::Client, dir: &Path, folder: &Path, model: Model, progress: &mut Progress) -> Result<(), String> {
    for (name, url, sha, size) in model.files() {
        cancelled()?;
        if file_matches(folder, name, sha) {
            progress.advance(size);
        } else {
            let body = fetch(client, url, None, &mut |n| progress.report(n.min(size))).await?;
            place(folder, name, &body, sha)?;
            progress.advance(size);
        }
    }
    cancelled()?;
    if file_matches(dir, "onnxruntime.dll", DLL_SHA) {
        progress.advance(DLL_SIZE);
    } else {
        let dll = fetch_dll(client, progress).await?;
        place(dir, "onnxruntime.dll", &dll, DLL_SHA)?;
        progress.advance(DLL_SIZE);
    }
    Ok(())
}

/// The runtime DLL out of Microsoft's NuGet package without downloading the package: a zip's
/// directory sits at its end, so range requests fetch the directory, then only the DLL's
/// compressed bytes. The result is still SHA-256 checked by the caller.
async fn fetch_dll(client: &reqwest::Client, progress: &mut Progress) -> Result<Vec<u8>, String> {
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
    cancelled()?;
    let tail_from = total.saturating_sub(65_557);
    let tail = fetch(client, NUPKG_URL, Some((tail_from, total - 1)), &mut |_| {}).await?;
    let eocd = tail.windows(4).rposition(|w| w == b"PK\x05\x06").ok_or("checksum")?;
    let read32 = |at: usize| -> Option<u64> {
        tail.get(at..at.checked_add(4)?).and_then(|b| b.try_into().ok()).map(|b: [u8; 4]| u32::from_le_bytes(b) as u64)
    };
    let cd_size = read32(eocd + 12).filter(|n| *n > 0 && *n <= FILE_MAX as u64).ok_or("checksum")?;
    let cd_from = read32(eocd + 16).filter(|from| from.checked_add(cd_size).is_some_and(|end| end <= total)).ok_or("checksum")?;
    let cd = fetch(client, NUPKG_URL, Some((cd_from, cd_from + cd_size - 1)), &mut |_| {}).await?;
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
    let header = fetch(client, NUPKG_URL, Some((local, header_end)), &mut |_| {}).await?;
    if header.len() < 30 || &header[..4] != b"PK\x03\x04" {
        return Err("checksum".into());
    }
    let name_len = u16::from_le_bytes(header[26..28].try_into().map_err(|_| "checksum")?) as u64;
    let extra_len = u16::from_le_bytes(header[28..30].try_into().map_err(|_| "checksum")?) as u64;
    let data_from = local.checked_add(30 + name_len + extra_len).ok_or("checksum")?;
    let data_to = data_from.checked_add(compressed - 1).filter(|end| *end < total).ok_or("checksum")?;
    // The library's share of the progress is its size on disk, but what travels is the
    // compressed entry: scale the bytes received onto that share, so the percent
    // neither stalls through the largest single fetch nor jumps when it lands.
    let data = fetch(client, NUPKG_URL, Some((data_from, data_to)), &mut |n| progress.report(n * DLL_SIZE / compressed)).await?;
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

static SESSIONS: Mutex<Option<(Model, Sessions)>> = Mutex::new(None);
// One environment per process (ort rc.15); it lives here for the process's life, as a
// dropped one cannot be rebuilt after the component is removed and downloaded again. Only a
// successful build is kept: a failure (a wrong-architecture library, say) can be retried
// after the component is fixed, instead of failing until restart.
static ENV: Mutex<Option<ort::environment::Environment>> = Mutex::new(None);

fn sessions(dir: &Path, model: Model) -> Result<(), String> {
    let mut slot = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    if slot.as_ref().is_some_and(|(held, _)| *held == model) {
        return Ok(());
    }
    // Nothing loads that does not match its pinned hash — the folder is user-writable, and
    // the DLL would run in this process.
    if !verified_in(dir, model) {
        return Err("checksum".into());
    }
    let folder = model.folder(dir);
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
        builder.commit_from_file(folder.join(name)).map_err(|e| e.to_string())
    };
    let yml = std::fs::read_to_string(folder.join("dict.yml")).map_err(|e| e.to_string())?;
    *slot = Some((model, Sessions { det: build("det.onnx")?, rec: build("rec.onnx")?, dict: parse_dict(&yml) }));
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
fn boxes_from(prob: &[f32], w: usize, h: usize, thresh: f32, box_thresh: f32) -> Vec<Box2> {
    let mut seen = vec![false; w * h];
    let mut out = Vec::new();
    for start in 0..w * h {
        if seen[start] || prob[start] <= thresh {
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
                    if !seen[next] && prob[next] > thresh {
                        seen[next] = true;
                        stack.push(next);
                    }
                }
            }
        }
        // Specks and faint blobs are not text lines.
        if count >= 8 && sum / count as f32 > box_thresh && max_x > min_x && max_y > min_y {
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
    let model = chosen();
    if !ready_in(&dir, model) {
        return Err("component files missing".into());
    }
    sessions(&dir, model)?;
    let mut slot = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    let (_, sessions) = slot.as_mut().ok_or("sessions not built")?;
    read_lines_with(sessions, model, rgba).ok_or_else(|| "detection failed".to_string())
}

/// Detection tiles for a picture: one tile up to 1600 a side; wider or taller picks (an
/// ultrawide screen framed whole, a tall page) are cut into overlapping 1600 tiles instead
/// of shrinking the whole picture to 1600, which erases small text. The tile grows past
/// 1600 only when the picture is so large that 1600 tiles would pass 36 of them.
fn tiles(width: i32, height: i32) -> Vec<(i32, i32, i32, i32)> {
    let tile = 1600.max((width.max(height) + 5) / 6);
    let starts = |len: i32| -> Vec<i32> {
        if len <= tile {
            return vec![0];
        }
        // A fifth of overlap, so a line crossing a cut is whole in one of the two tiles.
        let step = tile * 4 / 5;
        let mut out = vec![0];
        while out.last().unwrap() + tile < len {
            out.push((out.last().unwrap() + step).min(len - tile));
        }
        out
    };
    let mut out = Vec::new();
    for y in starts(height) {
        for x in starts(width) {
            out.push((x, y, tile.min(width - x), tile.min(height - y)));
        }
    }
    out
}

/// Boxes from overlapping tiles: the same line found twice keeps one copy, and fragments of
/// one long line cut by a tile edge join back into a single box (recognition segments it).
/// Separate columns on one row stay apart: their gap is wider than a line height.
fn merge_boxes(boxes: Vec<Box2>) -> Vec<Box2> {
    let iou = |a: &Box2, b: &Box2| {
        let (x, y) = (a.x.max(b.x), a.y.max(b.y));
        let (w, h) = ((a.x + a.w).min(b.x + b.w) - x, (a.y + a.h).min(b.y + b.h) - y);
        if w <= 0 || h <= 0 {
            return 0.0;
        }
        (w * h) as f32 / (a.w * a.h + b.w * b.h - w * h) as f32
    };
    let mut kept: Vec<Box2> = Vec::new();
    for b in boxes {
        // A line cut by one tile's edge and whole in the next overlaps its whole copy: keep
        // the larger box, or the cut copy wins by arriving first and the line loses its tail.
        match kept.iter_mut().find(|k| iou(k, &b) > 0.6) {
            Some(k) if b.w * b.h > k.w * k.h => *k = b,
            Some(_) => {}
            None => kept.push(b),
        }
    }
    sort_boxes(&mut kept);
    let mut merged: Vec<Box2> = Vec::new();
    for b in kept {
        match merged.last_mut() {
            Some(last) if {
                let overlap = (last.y + last.h).min(b.y + b.h) - last.y.max(b.y);
                overlap > last.h.min(b.h) / 2 && b.x >= last.x && b.x - (last.x + last.w) < last.h.max(b.h) * 3 / 2
            } =>
            {
                let (x, y) = (last.x.min(b.x), last.y.min(b.y));
                last.w = (last.x + last.w).max(b.x + b.w) - x;
                last.h = (last.y + last.h).max(b.y + b.h) - y;
                last.x = x;
                last.y = y;
            }
            _ => merged.push(b),
        }
    }
    merged
}

/// Two recognition segments joined at their overlap: the longest suffix of the first that
/// repeats as the second's prefix is said once.
fn join_segments(first: &str, second: &str) -> String {
    let a: Vec<char> = first.chars().collect();
    let b: Vec<char> = second.chars().collect();
    for n in (1..=a.len().min(b.len())).rev() {
        if a[a.len() - n..] == b[..n] {
            return format!("{first}{}", b[n..].iter().collect::<String>());
        }
    }
    // No shared text at the seam: a word split there still reads as one word only when both
    // sides are letters; anything else gets the space the line would have had.
    let word = |c: Option<&char>| c.is_some_and(|c| c.is_alphanumeric());
    if word(a.last()) && word(b.first()) {
        format!("{first}{second}")
    } else {
        format!("{first} {second}")
    }
}

/// One line box read: height 48, width by aspect, capped at the model's dynamic-shape
/// maximum (3200 in its inference.yml, not the 320 of its training batch — squeezing a long
/// line into 320 leaves the CTC decoder too few steps and reads as nothing). A line wider
/// than the cap allows is read in overlapping segments instead of being squeezed.
fn recognize(sessions: &mut Sessions, rgba: &image::RgbaImage, b: &Box2) -> String {
    // Up to twice the cap's aspect one squeezed read beats segment seams (verified offline
    // on a 5120-wide pick); past that the squeeze empties the read, so segment. Segments
    // overlap by four line heights: a seam through a word is read whole in one of the two
    // segments, and join_segments says the shared text once.
    let seg_w = if b.w <= b.h * 120 { b.w } else { (b.h * 48).max(1) };
    let mut starts = vec![0];
    while starts.last().unwrap() + seg_w < b.w {
        starts.push((starts.last().unwrap() + seg_w - b.h * 4).min(b.w - seg_w));
    }
    let mut text = String::new();
    for x in starts {
        let crop = image::imageops::crop_imm(rgba, (b.x + x) as u32, b.y as u32, seg_w.min(b.w - x) as u32, b.h as u32).to_image();
        let rw = ((48.0 * crop.width() as f32 / b.h as f32).ceil() as usize).clamp(16, 3200);
        let input = tensor(&crop, rw, 48, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
        let Ok((shape, logits)) = run(&mut sessions.rec, [1, 3, 48, rw], input) else { continue };
        if shape.len() != 3 || shape.iter().any(|n| *n <= 0) {
            continue;
        }
        let part = ctc_decode(&logits, shape[1] as usize, shape[2] as usize, &sessions.dict);
        if part.is_empty() {
            continue;
        }
        text = if text.is_empty() { part } else { join_segments(&text, &part) };
    }
    text
}

/// Ruby annotations (furigana) over Japanese text read as stray kana lines between the body
/// lines and poison the translation. A line far shorter than the body lines and sitting
/// directly on top of one is annotation, not text, and goes. The line below must be
/// body-sized and the gap a fraction of its height — footnotes (below the body, stacked
/// at their own size) stay.
fn drop_ruby(boxes: Vec<Box2>) -> Vec<Box2> {
    if boxes.len() < 2 {
        return boxes;
    }
    let mut heights: Vec<i32> = boxes.iter().map(|b| b.h).collect();
    heights.sort_unstable();
    // The body size: the upper quartile, so a page half ruby does not drag the reference down.
    let body = heights[heights.len() * 3 / 4].max(1);
    boxes
        .iter()
        .filter(|b| {
            let ruby = b.h * 20 < body * 13
                && boxes.iter().any(|below| {
                    below.h * 5 >= body * 4
                        && b.x < below.x + below.w
                        && below.x < b.x + b.w
                        // Unclipping grows the ruby box down over the body line, so the gap
                        // is often negative; a ruby row merged across the line is as wide as
                        // the body, so width cannot separate them either.
                        && (-below.h / 2..=below.h * 3 / 5).contains(&(below.y - (b.y + b.h)))
                });
            !ruby
        })
        .copied()
        .collect()
}

fn read_lines_with(sessions: &mut Sessions, model: Model, rgba: &image::RgbaImage) -> Option<Vec<(String, Rect)>> {
    let (width, height) = (rgba.width() as i32, rgba.height() as i32);
    // Detection at native size per tile (sides multiples of 32): shrinking a wide pick to
    // one 1600 picture breaks lines into fragments and loses small text outright.
    let mut boxes: Vec<Box2> = Vec::new();
    for (tx, ty, tw, th) in tiles(width, height) {
        let tile = image::imageops::crop_imm(rgba, tx as u32, ty as u32, tw as u32, th as u32).to_image();
        let side = |v: i32| (((v + 31) / 32 * 32).max(32)) as usize;
        let (dw, dh) = (side(tw), side(th));
        let input = tensor(&tile, dw, dh, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
        let (_, prob) = run(&mut sessions.det, [1, 3, dh, dw], input).ok()?;
        if prob.len() < dw * dh {
            return None;
        }
        boxes.extend(boxes_from(&prob, dw, dh, model.detection().0, model.detection().1).into_iter().map(|b| {
            let back = |v: i32, from: usize, to: i32| (v as f32 * to as f32 / from as f32).round() as i32;
            unclip(
                Box2 { x: tx + back(b.x, dw, tw), y: ty + back(b.y, dh, th), w: back(b.w, dw, tw).max(1), h: back(b.h, dh, th).max(1) },
                model.detection().2,
                width,
                height,
            )
        }));
    }
    let mut boxes: Vec<Box2> = drop_ruby(merge_boxes(boxes).into_iter().filter(|b| b.w >= 4 && b.h >= 4).collect());
    sort_boxes(&mut boxes);
    let mut out = Vec::new();
    for b in boxes {
        let text = recognize(sessions, rgba, &b);
        if !text.is_empty() {
            out.push((text, Rect { x: b.x, y: b.y, w: b.w, h: b.h }));
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::{boxes_from, ctc_decode, drop_ruby, join_segments, merge_boxes, parse_dict, sort_boxes, tiles, unclip, Box2};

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
        assert_eq!(boxes_from(&prob, w, h, 0.3, 0.5), [Box2 { x: 5, y: 5, w: 20, h: 5 }]);
    }

    #[test]
    fn ultrawide_picks_tile_instead_of_shrinking() {
        assert_eq!(tiles(800, 600).len(), 1);
        let wide = tiles(5120, 1440);
        assert_eq!(wide.len(), 4);
        assert!(wide.iter().all(|&(_, _, w, h)| w <= 1600 && h <= 1600));
        // The tiles cover the whole width with overlap.
        assert_eq!(wide.last().unwrap().0 + wide.last().unwrap().2, 5120);
        assert!(tiles(7680, 4320).len() <= 36);
    }

    #[test]
    fn tile_boxes_dedupe_and_join_one_line() {
        let merged = merge_boxes(vec![
            Box2 { x: 0, y: 10, w: 1500, h: 30 },
            Box2 { x: 4, y: 11, w: 1490, h: 29 },
            Box2 { x: 1480, y: 10, w: 1500, h: 30 },
            Box2 { x: 0, y: 100, w: 400, h: 30 },
            Box2 { x: 900, y: 100, w: 400, h: 30 },
        ]);
        assert_eq!(merged.len(), 3);
        assert_eq!((merged[0].x, merged[0].w), (0, 2980));
    }

    #[test]
    fn segments_join_at_the_overlap() {
        assert_eq!(join_segments("the quick brown", "brown fox"), "the quick brown fox");
        assert_eq!(join_segments("hello wor", "world"), "hello world");
    }

    #[test]
    fn ruby_lines_drop_but_footnotes_stay() {
        let body = |y| Box2 { x: 0, y, w: 600, h: 36 };
        let kept = drop_ruby(vec![
            Box2 { x: 100, y: 82, w: 60, h: 14 },
            body(100),
            Box2 { x: 200, y: 182, w: 60, h: 14 },
            body(200),
            // A footnote under the body, at ruby size but below and stacked: kept.
            Box2 { x: 0, y: 300, w: 500, h: 16 },
            Box2 { x: 0, y: 322, w: 500, h: 16 },
        ]);
        assert_eq!(kept.len(), 4);
        assert!(kept.iter().all(|b| b.h >= 16));
    }

    #[test]
    fn dictionary_parses_quoted_and_plain() {
        let yml = "PostProcess:\n  character_dict:\n  - 'a'\n  - ''''\n  - \u{4e2d}\n  other: 1\n";
        assert_eq!(parse_dict(yml), ["a", "'", "\u{4e2d}"]);
    }
}
