//! The bar's search: files and folders by name from Windows' index, under the user's folder, and their thumbnails
//! (src/features/taskbar/search/files.ts). Only the index answers: a folder it does not cover is never walked, so a search
//! never keeps the disk busy.

use std::os::windows::fs::MetadataExt;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use windows::core::{AgileReference, Interface, HSTRING};
use windows::Storage::Search::{FolderDepth, IndexerOption, QueryOptions, SortEntry};
use windows::Storage::{StorageFolder, StorageItemTypes};
use windows::Win32::Foundation::{E_FAIL, SIZE};
use windows::Win32::Graphics::Gdi::DeleteObject;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF, SIIGBF_ICONONLY, SIIGBF_RESIZETOFIT};

/// A file or folder the index found.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub path: String,
    pub name: String,
    pub folder: bool,
}

/// How long a query may take before the page gets nothing. On an index of 210 000 items it takes 0.2 s and up to 0.1 ms for each
/// name its first word matches, or 15 s and more when that word has a digit. Windows runs it to its end even when nobody waits for
/// it any more (Cancel only drops the answer), and other searches can wait behind it meanwhile.
const DEADLINE: Duration = Duration::from_millis(1500);
const MAX_RESULTS: u32 = 50;

/// File types of more than two letters, which a PC can hold by the ten thousand.
const FILE_TYPES: [&str; 30] = [
    "avi", "bmp", "css", "csv", "dll", "doc", "docx", "exe", "gif", "heic", "htm", "html", "ico", "jpeg", "jpg", "json", "log", "mkv",
    "mov", "pdf", "png", "ppt", "pptx", "svg", "txt", "webp", "xls", "xlsx", "xml", "zip",
];

/// The words typed as an AQS filter on the file's name, each word somewhere in it. An AQS phrase cannot escape a quote, so quotes
/// go. None for nothing left to look for, and for a sum or a path ("12*8"), with a character no name holds.
///
/// Windows finds the names the first word matches and looks for the others in those, but reads every name for a word with a digit.
/// So the longest part without one goes first, a whole word or a piece of one ("mp" before "mp4"): every name looked for holds it.
/// A file type counts as two letters: "run json" goes through the names with "run", as those with "json" can be 40 000.
pub(crate) fn aqs_name_filter(query: &str) -> Option<String> {
    if query.contains(['\\', '/', ':', '*', '?', '<', '>', '|']) {
        return None;
    }
    let query = query.replace('"', "");
    // From the right, as max_by_key keeps the last of equals: of two parts as long, the one typed first leads.
    let parts = query.rsplit(|c: char| c.is_whitespace() || c.is_ascii_digit());
    // Not dots, dashes and underscores alone, as most names have them, nor the marks a digit leaves behind (a keycap emoji).
    let leads = |p: &&str| p.trim_start_matches(['.', '-', '_']).starts_with(|c: char| c.is_ascii() || c.is_alphabetic());
    let length = |p: &&str| if FILE_TYPES.contains(&p.trim_start_matches('.').to_lowercase().as_str()) { 2 } else { p.len() };
    let first = parts.filter(leads).max_by_key(length);
    let words = first.into_iter().chain(query.split_whitespace().filter(|w| Some(*w) != first));
    let terms: Vec<String> = words.map(|w| format!("System.FileName:~=\"{w}\"")).collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

/// The user's folder, kept from the first search on: Windows takes 240 ms to hand it over the first time, 10 ms after that.
static HOME: Mutex<Option<AgileReference<StorageFolder>>> = Mutex::new(None);

/// Runs `work` on the value kept in `slot`, fetched first while none is; a failure forgets it, so the next call fetches it again.
fn with_kept<T: Clone, R>(
    slot: &Mutex<Option<T>>,
    fetch: impl FnOnce() -> windows::core::Result<T>,
    work: impl FnOnce(&T) -> windows::core::Result<R>,
) -> windows::core::Result<R> {
    let slot = || slot.lock().unwrap_or_else(|e| e.into_inner());
    let value = {
        let mut kept = slot();
        match &*kept {
            Some(value) => value.clone(),
            None => kept.insert(fetch()?).clone(),
        }
    };
    let done = work(&value);
    if done.is_err() {
        *slot() = None;
    }
    done
}

fn user_folder() -> windows::core::Result<AgileReference<StorageFolder>> {
    let home = std::env::var("USERPROFILE").map_err(|_| E_FAIL)?;
    AgileReference::new(&StorageFolder::GetFolderFromPathAsync(&HSTRING::from(home))?.join()?)
}

/// The index's matches under `folder`, newest first.
fn find(folder: &StorageFolder, filter: &str, limit: u32) -> windows::core::Result<Vec<Found>> {
    let options = QueryOptions::new()?;
    options.SetFolderDepth(FolderDepth::Deep)?;
    // Not ...AndOptimizeForIndexedProperties: up to 30 ms quicker, but one match indexed without its attributes fails the search.
    options.SetIndexerOption(IndexerOption::OnlyUseIndexer)?;
    options.SetUserSearchFilter(&HSTRING::from(filter))?;
    options.SortOrder()?.Append(&SortEntry { PropertyName: HSTRING::from("System.DateModified"), AscendingOrder: false })?;
    let items = folder.CreateItemQueryWithOptions(&options)?.GetItemsAsync(0, limit)?.join()?;
    let mut found = Vec::new();
    for item in items {
        found.push(Found { path: item.Path()?.to_string(), name: item.Name()?.to_string(), folder: item.IsOfType(StorageItemTypes::Folder)? });
    }
    Ok(found)
}

/// Files and folders whose name holds every word typed; a search that outlasts DEADLINE gives nothing and its late answer is
/// dropped. Each has a thread while it runs, so one that takes seconds does not hold up the next.
#[tauri::command]
pub async fn search_files(query: String, limit: u32) -> Vec<Found> {
    let Some(filter) = aqs_name_filter(&query) else { return Vec::new() };
    let search = crate::quick::blocking(move || with_kept(&HOME, user_folder, |home| find(&home.resolve()?, &filter, limit.min(MAX_RESULTS))));
    tokio::time::timeout(DEADLINE, search).await.ok().and_then(Result::ok).and_then(Result::ok).unwrap_or_default()
}

/// Whether attributes mark a file that lives only in the cloud: reading it, even opening it, would download it.
fn cloud_only_attrs(attrs: u32) -> bool {
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x4_0000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    attrs & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}

/// A path the thumbnail may read: a local drive's ("C:\\..."), never a network share or a device path, which would reach out
/// (and hand a server this PC's sign-in) before any picture comes back.
fn local_path_ok(path: &str) -> bool {
    let b = path.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// Whether reading the file would download it from the cloud (OneDrive and the like): those get their icon only.
fn cloud_only(path: &str) -> bool {
    std::fs::metadata(path).is_ok_and(|m| cloud_only_attrs(m.file_attributes()))
}

/// Explorer's picture of the item as a PNG data URL: a photo's or a video's thumbnail, else its icon.
fn thumb(path: &str, size: i32) -> Option<String> {
    let flags: SIIGBF = if cloud_only(path) { SIIGBF_ICONONLY } else { SIIGBF_RESIZETOFIT };
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None).ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let bitmap = factory.GetImage(SIZE { cx: size, cy: size }, flags).ok()?;
        let png = crate::launcher::bitmap_to_png(bitmap);
        let _ = DeleteObject(bitmap.into());
        Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png?)))
    }
}

/// The picture of a found item, `size` px square at most. One STA thread per call, as the shell expects.
#[tauri::command]
pub async fn search_file_thumb(path: String, size: u32) -> Option<String> {
    if !local_path_ok(&path) {
        return None;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        let _ = tx.send(thumb(&path, size.clamp(16, 512) as i32));
    });
    rx.await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_filter_keeps_each_word_and_drops_the_quotes_aqs_cannot_escape() {
        assert_eq!(aqs_name_filter("holiday").as_deref(), Some("System.FileName:~=\"holiday\""));
        assert_eq!(aqs_name_filter("my \"tax\"").as_deref(), Some("System.FileName:~=\"tax\" System.FileName:~=\"my\""));
        assert_eq!(aqs_name_filter("(c) a&b").as_deref(), Some("System.FileName:~=\"(c)\" System.FileName:~=\"a&b\""));
        assert_eq!(aqs_name_filter("  \"\" "), None);
    }

    #[test]
    fn the_longest_part_without_a_digit_goes_first() {
        let order = |q: &str| aqs_name_filter(q).unwrap().replace("System.FileName:~=", "").replace('"', "");
        assert_eq!(order("my old report"), "report my old");
        assert_eq!(order("2025 cv"), "cv 2025");
        // A piece of a word leads the word itself, the first of two as long.
        assert_eq!(order("mp4"), "mp mp4");
        assert_eq!(order("my img_2025.jpg"), "img_ my img_2025.jpg");
        assert_eq!(order("(1)"), "( (1)");
        // Digits with nothing but dots, dashes and underscores between them stay as typed, and so does a keycap emoji.
        assert_eq!(order("2025-12 1.5"), "2025-12 1.5");
        assert_eq!(order("1\u{fe0f}\u{20e3} cv"), "cv 1\u{fe0f}\u{20e3}");
        assert_eq!(order("1\u{fe0f}\u{20e3}cv"), "1\u{fe0f}\u{20e3}cv");
    }

    #[test]
    fn a_file_type_counts_as_two_letters() {
        let order = |q: &str| aqs_name_filter(q).unwrap().replace("System.FileName:~=", "").replace('"', "");
        assert_eq!(order("run json"), "run json");
        assert_eq!(order("holiday jpeg"), "holiday jpeg");
        assert_eq!(order("cv .PNG"), "cv .PNG");
        // As long as a word of two letters, which can be in more names still: the first typed leads.
        assert_eq!(order("csv no"), "csv no");
        assert_eq!(order("png json"), "png json");
        // Longer than a letter alone, shorter than a Chinese character, a word already.
        assert_eq!(order("a json"), "json a");
        assert_eq!(order("1.pdf"), ".pdf 1.pdf");
        assert_eq!(order("json \u{5199}"), "\u{5199} json");
    }

    #[test]
    fn a_text_no_name_can_hold_asks_nothing() {
        for q in ["12*8.5", "10:30", "km/h", r"C:\Users", "what?", "a|b", "<b>", "report *"] {
            assert_eq!(aqs_name_filter(q), None, "{q}");
        }
    }

    #[test]
    fn the_folder_is_fetched_once_and_again_after_a_failed_search() {
        let slot = Mutex::new(None);
        let search = |fetched: u8, answer: windows::core::Result<()>| with_kept(&slot, || Ok(fetched), |&folder| answer.map(|()| folder));
        assert_eq!(search(1, Ok(())), Ok(1));
        assert_eq!(search(2, Ok(())), Ok(1));
        assert!(search(3, Err(E_FAIL.into())).is_err());
        assert_eq!(search(4, Ok(())), Ok(4));
        // A folder Windows did not hand over is asked for again.
        let empty = Mutex::new(None::<u8>);
        assert!(with_kept(&empty, || Err(E_FAIL.into()), |&folder| Ok(folder)).is_err());
        assert_eq!(with_kept(&empty, || Ok(5), |&folder| Ok(folder)), Ok(5));
    }

    #[test]
    fn a_file_only_in_the_cloud_is_known_by_any_of_its_three_attributes() {
        assert!(cloud_only_attrs(0x1000) && cloud_only_attrs(0x40_0000) && cloud_only_attrs(0x4_0000));
        assert!(!cloud_only_attrs(0x20) && !cloud_only_attrs(0));
    }

    #[test]
    fn thumbnails_read_local_drives_only() {
        assert!(local_path_ok(r"C:\Users\me\Pictures\a.jpg") && local_path_ok("D:/Videos/b.mp4"));
        for bad in [r"\\server\share\a.jpg", "//server/share/a.jpg", r"\\?\C:\a.jpg", r"\\.\pipe\x", "relative\\a.jpg", "C:a.jpg", ""] {
            assert!(!local_path_ok(bad), "{bad}");
        }
    }

    /// On this PC: what the index finds for a word, and a thumbnail of the first hit.
    #[test]
    #[ignore = "reads this PC's index"]
    fn the_index_answers_with_names_and_pictures() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        let found = rt.block_on(search_files("crest".into(), 10));
        for f in &found {
            println!("{} | {} | folder {}", f.name, f.path, f.folder);
        }
        assert!(!found.is_empty(), "the index found nothing for 'crest'");
        let first = found.iter().find(|f| !f.folder).expect("a file");
        let picture = rt.block_on(search_file_thumb(first.path.clone(), 64));
        assert!(picture.is_some_and(|p| p.starts_with("data:image/png;base64,")));
    }
}
