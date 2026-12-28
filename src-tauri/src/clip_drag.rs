//! The files behind pictures dragged out of the Clipboard.
//!
//! The history keeps a copied picture in memory, but a drop needs a file: chats, mail clients and browsers take a path and
//! may read it long after the drop (a chat only as the message is sent). So the picture is written to a folder of its own in
//! `%TEMP%` as its drag starts. The file lives as long as the entry in the history: removing the entry or clearing the
//! history deletes it, and so does quitting Crest (or the next start, after a crash).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub fn root() -> PathBuf {
    std::env::temp_dir().join("crest").join("clipboard-drag")
}

/// The file with entry `id`'s picture, `image-<id>.png`: a plain name, as the other app shows it. A second drag of the entry gets the same file, unless an app changed it.
pub fn write(root: &Path, id: u64, png: &[u8]) -> io::Result<PathBuf> {
    let dir = root.join(id.to_string());
    fs::create_dir_all(&dir)?;
    for file in fs::read_dir(&dir)?.flatten() {
        if fs::read(file.path()).is_ok_and(|bytes| bytes == png) {
            return Ok(file.path());
        }
    }
    let path = free_path(&dir, &format!("image-{id}"));
    fs::write(&path, png)?;
    Ok(path)
}

/// Deletes the files of the entries that left the history. One an app still holds open goes as Crest quits.
pub fn prune(root: &Path, keep: impl Fn(u64) -> bool) {
    let Ok(dirs) = fs::read_dir(root) else { return };
    for dir in dirs.flatten() {
        if !dir.file_name().to_str().and_then(|n| n.parse().ok()).is_some_and(&keep) {
            let _ = fs::remove_dir_all(dir.path());
        }
    }
}

/// Paths dropped on Crest itself: a picture dragged from the bar's Clipboard to the notch would leave the Shelf with a file
/// that goes with the history, so it is copied to `pictures` first, where a pasted picture goes too. Others stay as they are.
pub fn keep_dropped(root: &Path, pictures: &Path, paths: Vec<String>) -> Vec<String> {
    // Both in their full form: %TEMP% may be spelled with 8.3 names.
    let Ok(root) = root.canonicalize() else { return paths };
    let kept = |path: &String| {
        let from = Path::new(path).canonicalize().ok().filter(|p| p.starts_with(&root))?;
        fs::create_dir_all(pictures).ok()?;
        let to = free_path(pictures, from.file_stem()?.to_str()?);
        fs::copy(&from, &to).ok()?;
        Some(to.display().to_string())
    };
    paths.into_iter().map(|p| kept(&p).unwrap_or(p)).collect()
}

/// `stem`.png in `dir`, or `stem` (2).png and so on while that name is taken.
pub fn free_path(dir: &Path, stem: &str) -> PathBuf {
    let mut path = dir.join(format!("{stem}.png"));
    for n in 2.. {
        if !path.exists() {
            break;
        }
        path = dir.join(format!("{stem} ({n}).png"));
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("crest-clip-drag-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_second_drag_gets_the_same_file_unless_it_was_changed() {
        let root = folder("write");
        let first = write(&root, 7, b"png").unwrap();
        assert_eq!(first, root.join("7").join("image-7.png"));
        assert_eq!(write(&root, 7, b"png").unwrap(), first);
        fs::write(&first, b"edited").unwrap();
        let again = write(&root, 7, b"png").unwrap();
        assert_eq!(again, root.join("7").join("image-7 (2).png"));
        assert_eq!(fs::read(again).unwrap(), b"png");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_file_goes_with_its_entry() {
        let root = folder("prune");
        let gone = write(&root, 1, b"1").unwrap();
        let stays = write(&root, 2, b"2").unwrap();
        prune(&root, |id| id == 2);
        assert!(!gone.exists() && stays.exists());
        prune(&root, |_| false);
        assert!(!stays.exists());
        fs::remove_dir_all(&root).unwrap();
        // Nothing was ever dragged: no folder, no error.
        prune(&root, |_| false);
    }

    #[test]
    fn a_picture_dropped_on_crest_outlives_the_history() {
        let root = folder("drop");
        let pictures = folder("pictures");
        let dragged = write(&root, 1, b"1").unwrap().display().to_string();
        let kept = keep_dropped(&root, &pictures, vec!["C:\\other.txt".into(), dragged]);
        assert_eq!(kept[0], "C:\\other.txt");
        assert_eq!(kept[1], pictures.join("image-1.png").display().to_string());
        prune(&root, |_| false);
        assert_eq!(fs::read(&kept[1]).unwrap(), b"1");
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&pictures).unwrap();
    }
}
