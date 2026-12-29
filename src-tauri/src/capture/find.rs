//! Find on screen and region OCR: monitors copied in memory and read with Windows' own OCR
//! (Windows.Media.Ocr, in the user's profile languages, else English), and a picked region
//! read by the enhanced PP-OCR component when it is on, else Windows' OCR with every
//! installed script tried and the longest read kept. Nothing is written to disk; each copy
//! is dropped once read. Crest's windows are kept out of the copies, as for screenshots.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::AppHandle;
use windows::core::{h, w, Result};
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRoundRectRgn, CreateSolidBrush, DeleteObject, SetWindowRgn, RGN_DIFF};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::*;

use super::math::{intersect, line_rect, Rect};
use super::{monitors, ppocr, shot, Hold};

/// OCR of a few screens takes about a second; past this the page says so instead of waiting.
const TIMEOUT: Duration = Duration::from_secs(15);
const HIGHLIGHT_FOR: Duration = Duration::from_secs(2);

#[derive(Serialize)]
pub struct FoundLine {
    text: String,
    /// Index in the Capture tool's order: primary first, then left to right.
    monitor: usize,
    /// Physical pixels of the virtual screen, with a margin for the highlight.
    rect: Rect,
}

/// One scan at a time: a second while one runs (or one timed out and is still reading)
/// would queue behind the same engines and pile up threads holding screen copies. The
/// claim carries its generation and start, because the read cannot be cancelled: a scan
/// stuck in Windows OCR's join would otherwise hold the claim for good and every later
/// scan would be turned away. Past STALE — three times the page's own timeout, so a
/// merely slow read is never taken over — a new scan takes the claim over; the stuck
/// thread drops its result when it eventually ends, and at most one extra thread per
/// STALE window can pile up that way.
static SCANNING: Mutex<Option<(u64, Instant)>> = Mutex::new(None);
static SCAN_GENERATION: AtomicU64 = AtomicU64::new(0);
const STALE: Duration = Duration::from_secs(45);

/// The scan's claim, released on drop — including a panic unwinding the scan thread,
/// which a plain store after the scan would never reach. Only its own generation is
/// cleared: a taken-over scan ending late must not free its successor's claim.
struct ScanGuard(u64);

impl Drop for ScanGuard {
    fn drop(&mut self) {
        let mut slot = SCANNING.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some_and(|(generation, _)| generation == self.0) {
            *slot = None;
        }
    }
}

/// Claims the scan, or None while a scan younger than STALE holds it.
fn claim_scan() -> Option<ScanGuard> {
    let mut slot = SCANNING.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_some_and(|(_, started)| started.elapsed() < STALE) {
        return None;
    }
    let generation = SCAN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    *slot = Some((generation, Instant::now()));
    Some(ScanGuard(generation))
}

#[tauri::command]
pub async fn find_scan(app: AppHandle) -> std::result::Result<Vec<FoundLine>, String> {
    // Busy, not timeout: the page says the screens are still being read, and only a
    // scan that itself runs past TIMEOUT reports taking too long.
    let Some(guard) = claim_scan() else {
        return Err("busy".into());
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    // Its own thread: on a timeout it finishes on its own and drops what it read.
    std::thread::spawn(move || {
        let _guard = guard;
        let result = scan(&app);
        let _ = tx.send(result);
    });
    match tokio::time::timeout(TIMEOUT, rx).await {
        Ok(Ok(lines)) => lines,
        Ok(Err(_)) => Err("failed".into()),
        Err(_) => Err("timeout".into()),
    }
}

fn scan(app: &AppHandle) -> std::result::Result<Vec<FoundLine>, String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let engine = engine().map_err(|_| "no-ocr")?;
    let list = monitors();
    let shots: Vec<_> = {
        let _hold = Hold::new(app);
        list.iter().map(|m| shot::grab(m.rect)).collect()
    };
    let mut out = Vec::new();
    for (i, (m, dib)) in list.iter().zip(shots).enumerate() {
        let Ok(dib) = dib else { continue };
        let mut dpi = (96u32, 96u32);
        let _ = unsafe { GetDpiForMonitor(m.handle, MDT_EFFECTIVE_DPI, &mut dpi.0, &mut dpi.1) };
        // shortcut: a monitor past OcrEngine::MaxImageDimension (10000 px) is skipped, downscale it if such screens show up.
        let Ok(lines) = read(&engine, dib, m.rect, dpi.0 as f32 / 96.0) else { continue };
        out.extend(lines.into_iter().map(|(text, rect)| FoundLine { text, monitor: i, rect }));
    }
    Ok(out)
}

/// The text Windows' OCR reads in a picture (the Clipboard tool's images), a line of it to a line, its transparent parts read
/// over white. Joins this thread to COM's multithreaded apartment, as `scan` does: the caller runs it on a thread of its own.
/// "no-ocr" without an OCR language, "failed" when the read fails.
/// Which engine read a picture, so the caller can name it truthfully: the enhanced engine,
/// Windows' own, or Windows standing in because the enhanced engine is on but unusable.
/// An enhanced read that finds nothing still lets Windows try; only when Windows then reads
/// text the enhanced engine missed is the read Windows' — an empty answer stays the
/// enhanced engine's, and must not be explained with Windows language packs.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum OcrRead {
    Enhanced,
    Windows,
    Fallback,
}

impl OcrRead {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            OcrRead::Enhanced => "enhanced",
            OcrRead::Windows => "windows",
            OcrRead::Fallback => "fallback",
        }
    }
}

pub(crate) fn read_picture(rgba: image::RgbaImage) -> std::result::Result<(String, OcrRead), String> {
    read_picture_with(rgba, true)
}

/// The Clipboard tool's picture read: Windows' OCR alone, as before — the enhanced
/// component belongs to the text recognition tool's region pick, not to every image read.
pub(crate) fn read_picture_windows(rgba: image::RgbaImage) -> std::result::Result<String, String> {
    read_picture_with(rgba, false).map(|(text, _)| text)
}

fn read_picture_with(rgba: image::RgbaImage, enhanced: bool) -> std::result::Result<(String, OcrRead), String> {
    // On its own thread with a deadline: a hung engine must not hold the shortcut (and the
    // capture hold behind it) forever. The picture moves into the thread — the caller has no
    // further use for it, and a copy of a whole region is the largest thing here. The thread
    // is left to finish and drop it.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(read_picture_now(&rgba, enhanced));
    });
    rx.recv_timeout(TIMEOUT).unwrap_or_else(|_| Err("failed".into()))
}

fn read_picture_now(rgba: &image::RgbaImage, enhanced: bool) -> std::result::Result<(String, OcrRead), String> {
    // Enhanced OCR first when switched on and downloaded; any failure — including finding
    // no text at all — falls through to Windows' OCR below. The fallback is named in the
    // answer and shown in the tool, never silent: a silent one once hid a recognition bug
    // behind Windows' single-language read. Nothing is written to disk for it.
    // The engine named in the answer is the one the user is told about, so a fallback never
    // passes as the enhanced read and an enhanced empty answer is not blamed on Windows.
    let mut read_by = OcrRead::Windows;
    let mut enhanced_empty = false;
    if enhanced && ppocr::active() {
        match ppocr::read_lines(rgba) {
            Ok(lines) if !lines.is_empty() => {
                return Ok((lines.into_iter().map(|(text, _)| text).collect::<Vec<_>>().join("\n"), OcrRead::Enhanced));
            }
            Ok(_) => {
                enhanced_empty = true;
            }
            Err(_) => {
                read_by = OcrRead::Fallback;
            }
        }
    } else if enhanced && ppocr::enabled() {
        read_by = OcrRead::Fallback;
    }
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let engines = match engines() {
        Ok(engines) => engines,
        // The enhanced engine already read and found nothing; missing Windows packs do not
        // turn that into a Windows problem.
        Err(_) if enhanced_empty => return Ok((String::new(), OcrRead::Enhanced)),
        // Both engines out: say so, instead of blaming Windows' packs alone.
        Err(_) if read_by == OcrRead::Fallback => return Err("no-ocr-fallback".into()),
        Err(_) => return Err("no-ocr".into()),
    };
    // shortcut: past OcrEngine::MaxImageDimension (10000 px) the picture is scaled down, so very small text in it may be lost.
    let max = OcrEngine::MaxImageDimension().unwrap_or(10_000).max(1);
    let fitted;
    let img = if rgba.width() > max || rgba.height() > max {
        let k = max as f32 / rgba.width().max(rgba.height()) as f32;
        let size = |v: u32| ((v as f32 * k) as u32).clamp(1, max);
        fitted = image::imageops::resize(rgba, size(rgba.width()), size(rgba.height()), image::imageops::FilterType::Triangle);
        &fitted
    } else {
        rgba
    };
    let over = crate::qr::over_white;
    let bgra: Vec<u8> = img.as_raw().chunks_exact(4).flat_map(|p| [over(p[2], p[3]), over(p[1], p[3]), over(p[0], p[3]), 255]).collect();
    let bitmap = CryptographicBuffer::CreateFromByteArray(&bgra)
        .and_then(|b| SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&b, BitmapPixelFormat::Bgra8, img.width() as i32, img.height() as i32, BitmapAlphaMode::Ignore))
        .map_err(|_| "failed".to_string())?;
    // Every installed script reads the picture; the longest read wins (see `engines`).
    let mut best: Option<Vec<String>> = None;
    for engine in &engines {
        let Ok(result) = engine.RecognizeAsync(&bitmap).and_then(|op| op.join()) else { continue };
        let Ok(lines) = result.Lines() else { continue };
        let lines: Vec<String> = lines.into_iter().filter_map(|line| line.Text().ok().map(|t| clean_cjk(&t.to_string()))).collect();
        if best.as_ref().is_none_or(|b| text_len(&lines) > text_len(b)) {
            best = Some(lines);
        }
    }
    best.map(|lines| {
        let text = join_lines(&lines);
        let read_by = if enhanced_empty && text.trim().is_empty() { OcrRead::Enhanced } else { read_by };
        (text, read_by)
    }).ok_or_else(|| "failed".into())
}

/// One engine per script among the installed OCR languages. A single engine reads only its own
/// script: with English installed, the profile pick is English and kanji read as nothing, where
/// the Chinese engine alone read them fine. So every script tries and the longest read wins.
/// Mixed text is why not stop at the first non-empty read: English can succeed and still drop
/// the Chinese. Within a script the engines overlap almost completely — German reads English
/// text about as well as English does — so one representative per script is enough and keeps
/// the serial reads few however many packs are installed. Chinese, Japanese and Korean are
/// each their own script here: their characters overlap but no one engine reads all three.
/// Known limit: the longest read wins the whole picture, so in mixed-script text the winning
/// engine garbles the other script (kanji plus Latin: "HIRO" came back "HIR()"). Picking each
/// script's text separately reads cleanly. The enhanced PP-OCR component is that multilingual
/// model; this path is the Windows-only fallback when it is off or finds nothing.
fn engines() -> Result<Vec<OcrEngine>> {
    let langs: Vec<Language> = OcrEngine::AvailableRecognizerLanguages().map(|langs| langs.into_iter().collect()).unwrap_or_default();
    let tags: Vec<String> = langs.iter().map(|lang| lang.LanguageTag().map(|tag| tag.to_string()).unwrap_or_default()).collect();
    // The profile language represents its script when installed; English represents Latin.
    let profile = OcrEngine::TryCreateFromUserProfileLanguages()
        .ok()
        .and_then(|engine| engine.RecognizerLanguage().ok())
        .and_then(|lang| lang.LanguageTag().ok())
        .map(|tag| tag.to_string());
    let mut out: Vec<OcrEngine> = representatives(&tags, profile.as_deref())
        .into_iter()
        .filter_map(|i| OcrEngine::TryCreateFromLanguage(&langs[i]).ok())
        .collect();
    if out.is_empty() {
        out.push(OcrEngine::TryCreateFromUserProfileLanguages().or_else(|_| OcrEngine::TryCreateFromLanguage(&Language::CreateLanguage(h!("en-US"))?))?);
    }
    Ok(out)
}

/// The script a language tag is read in, for grouping engines: Latin and Cyrillic languages
/// share one group each, everything else (Chinese, Japanese, Korean, Greek, Arabic, ...) is
/// its own group, keyed by its primary subtag.
fn script(tag: &str) -> &str {
    // Simplified and Traditional Chinese are different reads, not one script.
    let lower = tag.to_lowercase();
    if lower.starts_with("zh-hant") || lower.starts_with("zh-tw") || lower.starts_with("zh-hk") || lower.starts_with("zh-mo") {
        return "zh-hant";
    }
    let primary = tag.split('-').next().unwrap_or(tag);
    match primary {
        // Latin script, as far as Windows ships OCR packs for it.
        "en" | "de" | "fr" | "es" | "it" | "pt" | "nl" | "sv" | "da" | "nb" | "nn" | "fi" | "pl" | "cs" | "sk" | "sl" | "hr" | "hu" | "tr" | "id"
        | "ms" | "vi" | "ro" | "bs" | "sq" | "et" | "lv" | "lt" | "ca" | "eu" | "gl" | "af" | "sw" | "fil" | "uz" | "az" => "latin",
        // Cyrillic script.
        "ru" | "uk" | "bg" | "sr" | "mk" | "be" | "kk" | "ky" | "mn" | "tg" => "cyrillic",
        other => other,
    }
}

/// Indices of the tags that represent their script: the profile language for its script,
/// English for Latin, else the first installed. Groups keep their first-appearance order.
fn representatives(tags: &[String], profile: Option<&str>) -> Vec<usize> {
    let mut groups: Vec<(&str, usize)> = Vec::new();
    for (i, tag) in tags.iter().enumerate() {
        let group = script(tag);
        // The profile language outranks English as Latin's representative.
        let rank = |tag: &str| {
            if profile.is_some_and(|p| p.eq_ignore_ascii_case(tag)) {
                2
            } else if group == "latin" && tag.to_lowercase().starts_with("en") {
                1
            } else {
                0
            }
        };
        match groups.iter_mut().find(|(g, _)| *g == group) {
            Some((_, kept)) => {
                if rank(tag) > rank(&tags[*kept]) {
                    *kept = i;
                }
            }
            None => groups.push((group, i)),
        }
    }
    groups.into_iter().map(|(_, i)| i).collect()
}

/// How much text a read found, in characters: the score the longest read wins by.
fn text_len(lines: &[String]) -> usize {
    lines.iter().map(|l| l.chars().count()).sum()
}

/// OCR in the user's profile languages, else English.
fn engine() -> Result<OcrEngine> {
    OcrEngine::TryCreateFromUserProfileLanguages().or_else(|_| OcrEngine::TryCreateFromLanguage(&Language::CreateLanguage(h!("en-US"))?))
}

/// The lines in a copy of `monitor` taken at `scale`, as text and screen rectangle. Takes the copy to drop it once handed to OCR.
fn read(engine: &OcrEngine, dib: shot::Dib, monitor: Rect, scale: f32) -> Result<Vec<(String, Rect)>> {
    // GDI leaves the alpha byte at 0: ignored, or the copy would count as transparent.
    let bitmap = CryptographicBuffer::CreateFromByteArray(dib.pixels()).and_then(|b| SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&b, BitmapPixelFormat::Bgra8, dib.w, dib.h, BitmapAlphaMode::Ignore));
    drop(dib);
    let result = engine.RecognizeAsync(&bitmap?)?.join()?;
    let mut out = Vec::new();
    for line in result.Lines()? {
        let words: Vec<_> = line.Words().into_iter().flatten().filter_map(|w| w.BoundingRect().ok()).map(|r| (r.X, r.Y, r.Width, r.Height)).collect();
        if let (Ok(text), Some(rect)) = (line.Text(), line_rect(&words, monitor, scale)) {
            out.push((clean_cjk(&text.to_string()), rect));
        }
    }
    Ok(out)
}

/// Whether `c` is a CJK character or CJK punctuation: text in these scripts is written without spaces.
fn cjk(c: char) -> bool {
    // Hangul is deliberately absent: Korean separates words with spaces, so
    // deleting them would join words that were never joined.
    matches!(c,
        '\u{2e80}'..='\u{303e}' | '\u{3040}'..='\u{33ff}'
        | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'
        | '\u{f900}'..='\u{faff}' | '\u{fe30}'..='\u{fe6f}'
        | '\u{ff01}'..='\u{ff0f}' | '\u{ff1a}'..='\u{ff20}'
        | '\u{ff3b}'..='\u{ff40}' | '\u{ff5b}'..='\u{ff9f}'
        | '\u{ffe0}'..='\u{ffe6}' | '\u{20000}'..='\u{2fa1f}')
        || "。、，！？：；「」『』（）【】·…—～".contains(c)
}

fn digit(c: char) -> bool {
    c.is_ascii_digit() || ('\u{ff10}'..='\u{ff19}').contains(&c)
}

/// Windows' OCR puts a space between CJK characters ("你 好 世 界"), which no search query matches.
/// A space with a CJK character on both sides goes; one next to Latin text stays, as mixed text
/// is written ("你好 world"). Digits and ASCII punctuation in CJK context lose their spaces too
/// ("2026 年", "你好, 世界"), while Korean word spaces and Latin spacing stay. Full-width
/// spaces count as spaces.
fn clean_cjk(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == ' ' || c == '\u{3000}' {
            let before = out.chars().next_back();
            let after = chars[i + 1..].iter().find(|&&n| n != ' ' && n != '\u{3000}').copied();
            if let (Some(b), Some(a)) = (before, after) {
                let punct = |x: char| ",.!?;:%)]}".contains(x) || "([{".contains(x);
                let drop = (cjk(b) && (cjk(a) || digit(a) || punct(a)))
                    || (digit(b) && cjk(a))
                    || (punct(b) && cjk(a)
                        && out.chars().rev().nth(1).is_some_and(|p| cjk(p) || digit(p)));
                if drop {
                    continue;
                }
            }
        }
        out.push(c);
    }
    out
}

/// Joins OCR lines into text. A line break inside CJK text is only where the column wrapped, so
/// lines join directly when both sides are CJK and the first does not end a sentence; a sentence
/// ending (。！？) or a Latin boundary keeps the break, as paragraphs and lists are written.
fn join_lines(lines: &[String]) -> String {
    let mut out = String::new();
    for line in lines {
        if !out.is_empty() {
            let before = out.chars().next_back().unwrap();
            let after = line.chars().next();
            let wrapped = cjk(before) && after.is_some_and(cjk) && !"。！？.!?".contains(before);
            if !wrapped {
                out.push('\n');
            }
        }
        out.push_str(line);
    }
    out
}

/// A frame around `rect` (from `find_scan`) for two seconds: always on top, click-through, never in captures.
#[tauri::command]
pub fn find_highlight(rect: Rect) {
    std::thread::spawn(move || {
        let _ = highlight(rect);
    });
}

const CLASS: windows::core::PCWSTR = w!("CrestFindHighlight");

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

fn highlight(rect: Rect) -> Result<()> {
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    // The page sends the rectangle back: keep it on the screens.
    let Some(r) = intersect(rect, shot::virtual_screen()) else { return Ok(()) };
    static REGISTER: Once = Once::new();
    unsafe {
        let instance = GetModuleHandleW(None)?;
        REGISTER.call_once(|| {
            let class = WNDCLASSW {
                lpfnWndProc: Some(proc),
                hInstance: instance.into(),
                lpszClassName: CLASS,
                // Orange, the window's only paint: the region below leaves just a frame of it.
                hbrBackground: CreateSolidBrush(COLORREF(0x000a_9fff)),
                ..Default::default()
            };
            RegisterClassW(&class);
        });
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            CLASS,
            w!("Crest highlight"),
            WS_POPUP,
            r.x,
            r.y,
            r.w,
            r.h,
            None,
            None,
            Some(instance.into()),
            None,
        )?;
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 235, LWA_ALPHA);
        // A rounded frame as thick as a tenth of the line, 2 to 6 px.
        let (t, round) = ((r.h / 10).clamp(2, 6), (r.h / 3).max(6));
        let outer = CreateRoundRectRgn(0, 0, r.w + 1, r.h + 1, round, round);
        let inner = CreateRoundRectRgn(t, t, r.w - t + 1, r.h - t + 1, round - t, round - t);
        CombineRgn(Some(outer), Some(outer), Some(inner), RGN_DIFF);
        let _ = DeleteObject(inner.into());
        // The window owns the region from here.
        SetWindowRgn(hwnd, Some(outer), false);
        let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        let until = Instant::now() + HIGHLIGHT_FOR;
        let mut msg = MSG::default();
        while Instant::now() < until {
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            std::thread::sleep(Duration::from_millis(16));
        }
        let _ = DestroyWindow(hwnd);
    }
    Ok(())
}

/// The OCR languages the settings offer to install: capability tags, nothing else is ever
/// handed to the elevated installer below.
const OCR_PACKS: [&str; 9] = ["en-US", "ja-JP", "ko-KR", "de-DE", "fr-FR", "es-ES", "ru-RU", "zh-CN", "zh-TW"];

/// The OCR languages Windows can read now, as language tags ("en-US", "zh-Hans-CN", …).
/// Off the main thread: COM is initialised on the thread that asks, never the main one,
/// whose apartment the rest of the app assumes.
#[tauri::command]
pub async fn ocr_languages() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        OcrEngine::AvailableRecognizerLanguages()
            .map(|langs| langs.into_iter().filter_map(|l| l.LanguageTag().ok().map(|t| t.to_string())).collect())
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

/// Installs one Windows OCR language pack (a system component, so this asks for administrator
/// rights and Windows downloads the pack). "cancelled" when the elevation prompt is refused,
/// "busy" while another pack change runs, "failed" otherwise; the pack can take minutes, so
/// this waits off the main thread.
#[tauri::command]
pub async fn ocr_install(lang: String) -> std::result::Result<(), String> {
    change_pack(lang, "Add-WindowsCapability").await
}

/// Removes one Windows OCR language pack, the install above in reverse.
#[tauri::command]
pub async fn ocr_remove(lang: String) -> std::result::Result<(), String> {
    change_pack(lang, "Remove-WindowsCapability").await
}

/// One pack change at a time: a second install/remove while one runs would queue behind it in
/// DISM for minutes. The frontend disables its buttons, but its state can reset (a dev reload),
/// so the guard lives here. "busy" tells the settings another change is already running.
static PACK_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct PackGuard;

impl Drop for PackGuard {
    fn drop(&mut self) {
        PACK_BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

async fn change_pack(lang: String, verb: &'static str) -> std::result::Result<(), String> {
    if !OCR_PACKS.contains(&lang.as_str()) {
        return Err("failed".into());
    }
    if PACK_BUSY.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("busy".into());
    }
    // The guard lives in the blocking work, not this future: cancelling the future must not
    // free the slot while DISM is still running behind it.
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PackGuard;
        run_pack(&lang, verb)
    })
    .await
    .map_err(|_| "failed".to_string())?
}

fn run_pack(lang: &str, verb: &str) -> std::result::Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0};
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    use windows::Win32::System::Threading::{GetExitCodeProcess, TerminateProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    // `lang` is one of OCR_PACKS, so nothing in it can break out of the quoted capability name.
    let params: Vec<u16> = format!(
        "-NoProfile -NonInteractive -Command \"$ErrorActionPreference='Stop'; try {{ {verb} -Online -Name 'Language.OCR~~~{lang}~0.0.1.0' | Out-Null }} catch {{ exit 1 }}\""
    )
    .encode_utf16()
    .chain(Some(0))
    .collect();
    // The full path, never a bare name: elevation must not resolve powershell.exe through a
    // search order that includes the (writable) folder a portable Crest sits in.
    let mut system_dir = [0u16; 260];
    let len = unsafe { GetSystemDirectoryW(Some(&mut system_dir)) } as usize;
    if len == 0 || len >= system_dir.len() {
        return Err("failed".into());
    }
    let system_dir: Vec<u16> = system_dir[..len].iter().copied().chain(Some(0)).collect();
    let powershell: Vec<u16> = system_dir[..len]
        .iter()
        .copied()
        .chain("\\WindowsPowerShell\\v1.0\\powershell.exe".encode_utf16())
        .chain(Some(0))
        .collect();
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(powershell.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        lpDirectory: PCWSTR(system_dir.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    unsafe {
        if let Err(e) = ShellExecuteExW(&mut info) {
            return Err(if e.code() == ERROR_CANCELLED.to_hresult() { "cancelled" } else { "failed" }.into());
        }
        if info.hProcess.is_invalid() {
            return Err("failed".into());
        }
        // Ten minutes: the download rides Windows Update and can be slow; past that the
        // settings say it failed rather than waiting forever (the change may still finish).
        let waited = WaitForSingleObject(info.hProcess, 600_000);
        if waited != WAIT_OBJECT_0 {
            // Past ten minutes the change is given up on. Terminating an elevated process
            // from here may be refused, so it can still finish behind the next change,
            // which then queues in DISM; the settings say it failed either way.
            let _ = TerminateProcess(info.hProcess, 1);
        }
        let mut code = 1;
        let _ = GetExitCodeProcess(info.hProcess, &mut code);
        let _ = CloseHandle(info.hProcess);
        if waited == WAIT_OBJECT_0 && code == 0 {
            Ok(())
        } else {
            Err("failed".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{clean_cjk, join_lines, representatives};

    #[test]
    fn one_engine_represents_each_script() {
        let tags = |list: &[&str]| list.iter().map(|t| t.to_string()).collect::<Vec<_>>();
        // Latin languages collapse to English, Cyrillic to the first installed.
        assert_eq!(representatives(&tags(&["de-DE", "fr-FR", "en-US", "es-ES"]), None), [2]);
        assert_eq!(representatives(&tags(&["uk-UA", "ru-RU"]), None), [0]);
        // The profile language represents its script instead.
        assert_eq!(representatives(&tags(&["en-US", "de-DE"]), Some("de-DE")), [1]);
        assert_eq!(representatives(&tags(&["ru-RU", "uk-UA"]), Some("uk-UA")), [1]);
        // Chinese, Japanese and Korean each try, and Latin alongside them.
        assert_eq!(representatives(&tags(&["en-US", "zh-Hans-CN", "ja-JP", "ko-KR"]), None), [0, 1, 2, 3]);
        assert_eq!(representatives(&tags(&["zh-TW", "zh-CN"]), None), [0, 1]);
    }

    #[test]
    fn spaces_between_cjk_characters_go() {
        assert_eq!(clean_cjk("你 好 世 界"), "你好世界");
        assert_eq!(clean_cjk("你  好"), "你好");
        assert_eq!(clean_cjk("你\u{3000}好"), "你好");
        assert_eq!(clean_cjk("こ ん に ち は 世 界"), "こんにちは世界");
        assert_eq!(clean_cjk("東 京 ス カ イ ツ リ ー"), "東京スカイツリー");
    }

    #[test]
    fn spaces_next_to_latin_text_stay() {
        assert_eq!(clean_cjk("你好 world"), "你好 world");
        assert_eq!(clean_cjk("hello 世界"), "hello 世界");
        assert_eq!(clean_cjk("中 文 English 中 文"), "中文 English 中文");
        assert_eq!(clean_cjk("hello world"), "hello world");
    }

    #[test]
    fn spaces_beside_cjk_punctuation_go() {
        assert_eq!(clean_cjk("你 好 ， 世 界 。"), "你好，世界。");
        assert_eq!(clean_cjk("真 的 吗 ？ 是 的 ！"), "真的吗？是的！");
        assert_eq!(clean_cjk("你好, 世界"), "你好,世界");
        assert_eq!(clean_cjk("2026 年 12 月"), "2026年12月");
        assert_eq!(clean_cjk("第 3 章"), "第3章");
        assert_eq!(clean_cjk("hello, 世界"), "hello, 世界");
        assert_eq!(clean_cjk("안녕 하세요"), "안녕 하세요");
        assert_eq!(clean_cjk("ﾃｽﾄ ﾃﾞｽ"), "ﾃｽﾄﾃﾞｽ");
        assert_eq!(clean_cjk("Ｈｅｌｌｏ 世界"), "Ｈｅｌｌｏ 世界");
    }

    #[test]
    fn wrapped_cjk_lines_join() {
        let lines = vec!["清晨的雾气还没有散尽，远处的山峦在薄雾中".into(), "若隐若现，渔船已经缓缓驶离了码头。".into()];
        assert_eq!(join_lines(&lines), "清晨的雾气还没有散尽，远处的山峦在薄雾中若隐若现，渔船已经缓缓驶离了码头。");
    }

    #[test]
    fn sentence_and_latin_breaks_stay() {
        let lines = vec!["第一段结束。".into(), "第二段开始。".into(), "hello world".into(), "next line".into()];
        assert_eq!(join_lines(&lines), "第一段结束。\n第二段开始。\nhello world\nnext line");
    }

    #[test]
    #[ignore]
    fn reads_drawn_text() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let dib = shot::Dib::new(800, 200).unwrap();
        let text: Vec<u16> = "Invoice number 2026".encode_utf16().collect();
        unsafe {
            let font = windows::Win32::Graphics::Gdi::CreateFontW(48, 0, 0, 0, 400, 0, 0, 0, Default::default(), Default::default(), Default::default(), Default::default(), 0, w!("Segoe UI"));
            let _ = PatBlt(dib.dc, 0, 0, 800, 200, WHITENESS);
            windows::Win32::Graphics::Gdi::SelectObject(dib.dc, font.into());
            SetBkMode(dib.dc, TRANSPARENT);
            SetTextColor(dib.dc, COLORREF(0));
            let _ = TextOutW(dib.dc, 40, 60, &text);
        }
        let monitor = Rect { x: -1920, y: 100, w: 800, h: 200 };
        let lines = read(&engine().unwrap(), dib, monitor, 1.0).unwrap();
        let (found, rect) = lines.iter().find(|(t, _)| t.contains("Invoice")).expect("line read");
        assert!(found.contains("2026"), "{found}");
        // Drawn at 40, 60 on a monitor at -1920, 100: the frame lies around it, moved onto that monitor.
        assert!((-1890..=-1870).contains(&rect.x) && (150..=175).contains(&rect.y) && rect.w > 300 && rect.h > 30, "{rect:?}");
    }
}
