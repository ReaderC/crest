//! Find on screen: every monitor copied in memory and read with Windows' own OCR
//! (Windows.Media.Ocr, in the user's profile languages, else English). Nothing is written
//! to disk; each copy is dropped once read, and the text only goes to the Find page.
//! Crest's windows are kept out of the copies, as for screenshots.

use std::sync::Once;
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
use super::{monitors, shot, Hold};

/// OCR of a few screens takes about a second; past this the page says so instead of waiting.
pub(crate) const TIMEOUT: Duration = Duration::from_secs(15);
const HIGHLIGHT_FOR: Duration = Duration::from_secs(2);

#[derive(Serialize)]
pub struct FoundLine {
    text: String,
    /// Index in the Capture tool's order: primary first, then left to right.
    monitor: usize,
    /// Physical pixels of the virtual screen, with a margin for the highlight.
    rect: Rect,
}

#[tauri::command]
pub async fn find_scan(app: AppHandle) -> std::result::Result<Vec<FoundLine>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    // Its own thread: on a timeout it finishes on its own and drops what it read.
    std::thread::spawn(move || {
        let _ = tx.send(scan(&app));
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

// Windows also copies the pixels into a buffer and a bitmap. Keep 4K screenshots intact, but cap
// the working set for large pictures even when both sides fit the engine's dimension limit.
fn ocr_size(w: u32, h: u32, max: u32) -> (u32, u32) {
    const MAX_PIXELS: f64 = 12_000_000.0;
    let by_area = (MAX_PIXELS / (w as f64 * h as f64)).sqrt();
    let by_side = max as f64 / w.max(h) as f64;
    let scale = by_area.min(by_side).min(1.0);
    let fit = |v: u32| ((v as f64 * scale) as u32).max(1);
    (fit(w), fit(h))
}

fn ocr_pixels(mut img: image::RgbaImage, max: u32) -> image::RgbaImage {
    // Flatten before averaging so the colours of transparent pixels do not bleed into the text.
    let over = crate::qr::over_white;
    for pixel in img.pixels_mut() {
        let [r, g, b, a] = pixel.0;
        pixel.0 = [over(b, a), over(g, a), over(r, a), 255];
    }
    let (w, h) = ocr_size(img.width(), img.height(), max);
    if (w, h) == img.dimensions() { img } else { image::imageops::thumbnail(&img, w, h) }
}

/// The text Windows' OCR reads in a picture (the Clipboard tool's images), a line of it to a line, its transparent parts read
/// over white. Joins this thread to COM's multithreaded apartment, as `scan` does: the caller runs it on a thread of its own.
/// "no-ocr" without an OCR language, "failed" when the read fails.
pub(crate) fn read_picture(rgba: image::RgbaImage) -> std::result::Result<String, String> {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let engine = engine().map_err(|_| "no-ocr")?;
    let max = OcrEngine::MaxImageDimension().unwrap_or(10_000).max(1);
    let img = ocr_pixels(rgba, max);
    let (w, h) = img.dimensions();
    let read = || -> Result<Vec<String>> {
        let buffer = CryptographicBuffer::CreateFromByteArray(img.as_raw())?;
        drop(img);
        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&buffer, BitmapPixelFormat::Bgra8, w as i32, h as i32, BitmapAlphaMode::Ignore)?;
        drop(buffer);
        let result = engine.RecognizeAsync(&bitmap)?.join()?;
        Ok(result.Lines()?.into_iter().filter_map(|line| line.Text().ok().map(|t| clean_cjk(&t.to_string()))).collect())
    };
    read().map(|lines| lines.join("\n")).map_err(|_| "failed".into())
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
}

/// The middle dot, the ellipsis and the long dash: every script uses them, most with a space on each side ("Today · 12:30").
fn sign(c: char) -> bool {
    matches!(c, '\u{b7}' | '\u{2026}' | '\u{2014}')
}

fn digit(c: char) -> bool {
    c.is_ascii_digit() || ('\u{ff10}'..='\u{ff19}').contains(&c)
}

/// Windows' OCR puts a space between CJK characters ("你 好 世 界"), which no search query matches.
/// A space with a CJK character on both sides goes; one next to Latin text stays, as mixed text
/// is written ("你好 world"). Digits and ASCII punctuation in CJK context lose their spaces too
/// ("2026 年", "你好, 世界"), while Korean word spaces and Latin spacing stay. A `sign` loses its
/// spaces only between CJK characters. Full-width spaces count as spaces.
fn clean_cjk(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == ' ' || c == '\u{3000}' {
            let before = out.chars().next_back();
            let after = chars[i + 1..].iter().find(|&&n| n != ' ' && n != '\u{3000}').copied();
            if let (Some(b), Some(a)) = (before, after) {
                let punct = |x: char| ",.!?;:%)]}".contains(x) || "([{".contains(x);
                let drop = if sign(b) || sign(a) {
                    // What stands on each side of it; the end of the line counts as CJK ("加载中 …").
                    let text = |c: &char| !sign(*c) && *c != ' ' && *c != '\u{3000}';
                    out.chars().rev().find(text).is_some_and(cjk) && chars[i + 1..].iter().copied().find(text).is_none_or(cjk)
                } else {
                    (cjk(b) && (cjk(a) || digit(a) || punct(a)))
                        || (digit(b) && cjk(a))
                        || (punct(b) && cjk(a)
                            && out.chars().rev().nth(1).is_some_and(|p| cjk(p) || digit(p)))
                };
                if drop {
                    continue;
                }
            }
        }
        out.push(c);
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

#[cfg(test)]
mod tests {
    use super::clean_cjk;

    #[test]
    fn clipboard_ocr_bounds_area_even_below_the_windows_side_limit() {
        use super::ocr_size;
        assert_eq!(ocr_size(3840, 2160, 10_000), (3840, 2160));
        assert_eq!(ocr_size(20_000, 200, 10_000), (10_000, 100));
        let (w, h) = ocr_size(8602, 5376, 10_000);
        assert!(w * h <= 12_000_000);
        assert!((w as f64 / h as f64 - 8602.0 / 5376.0).abs() < 0.001);
        assert_eq!(ocr_size(5376, 8602, 10_000), (h, w));
    }

    #[test]
    fn clipboard_ocr_reuses_the_decode_and_flattens_over_white_before_shrinking() {
        let img = image::RgbaImage::from_raw(2, 1, vec![10, 20, 30, 255, 0, 0, 0, 0]).unwrap();
        let pixels = super::ocr_pixels(img.clone(), 1);
        let original = img.as_ptr();
        let full = super::ocr_pixels(img, 10_000);
        assert_eq!(full.as_ptr(), original);
        assert_eq!(full.as_raw(), &[30, 20, 10, 255, 255, 255, 255, 255]);
        assert_eq!(pixels.dimensions(), (1, 1));
        assert_eq!(pixels.as_raw(), &[143, 138, 133, 255]);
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
    fn signs_every_language_uses_keep_their_spaces_unless_between_cjk() {
        // U+00B7, U+2026 and U+2014 are written with spaces in other languages.
        for text in ["Today \u{b7} 12:30", "Loading \u{2026} 5", "10 \u{2014} 20", "\u{b7} \u{b7} \u{b7}"] {
            assert_eq!(clean_cjk(text), text);
        }
        assert_eq!(clean_cjk("东 京 \u{b7} 大 阪"), "东京\u{b7}大阪");
        assert_eq!(clean_cjk("你 好 \u{2026}\u{2026} 世 界"), "你好\u{2026}\u{2026}世界");
        assert_eq!(clean_cjk("你 好 \u{2014} 世 界"), "你好\u{2014}世界");
        assert_eq!(clean_cjk("加 载 中 \u{2026}"), "加载中\u{2026}");
        // With a number or Latin text on one side both spaces stay, never only one; so does the one after a bullet.
        assert_eq!(clean_cjk("今 天 \u{b7} 12:30"), "今天 \u{b7} 12:30");
        assert_eq!(clean_cjk("你 好 \u{2014} world"), "你好 \u{2014} world");
        assert_eq!(clean_cjk("\u{b7} 苹 果"), "\u{b7} 苹果");
    }
}

#[cfg(test)]
mod live {
    //! Reads text drawn into a bitmap, without the screen. Needs an OCR language installed:
    //! `cargo test --lib capture::find::live -- --ignored`.
    use super::*;
    use windows::Win32::Graphics::Gdi::{PatBlt, SetBkMode, SetTextColor, TextOutW, TRANSPARENT, WHITENESS};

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
        eprintln!("{lines:?}");
        let (found, rect) = lines.iter().find(|(t, _)| t.contains("Invoice")).expect("line read");
        assert!(found.contains("2026"), "{found}");
        // Drawn at 40, 60 on a monitor at -1920, 100: the frame lies around it, moved onto that monitor.
        assert!((-1890..=-1870).contains(&rect.x) && (150..=175).contains(&rect.y) && rect.w > 300 && rect.h > 30, "{rect:?}");
    }
}
