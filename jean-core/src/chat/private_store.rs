//! JSON list files in app data that only the owner may read
//! (`schedules.json`, `automations.json`): an in-memory copy behind one
//! mutex, written with temp file + rename, mode 0600.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::Serialize;
use tauri::AppHandle;

/// `<app data>/<name>`, creating the app data folder.
pub(crate) fn data_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {e}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;
    Ok(dir.join(name))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// Read a list; a missing file is an empty list. A file written before
/// #122 was world-readable, so it is made private first.
pub(crate) fn read_list<T: DeserializeOwned>(path: &Path) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    restrict_to_owner(path);
    let contents = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {e}", file_name(path)))?;
    serde_json::from_str(&contents).map_err(|e| format!("Failed to parse {}: {e}", file_name(path)))
}

/// Write a list atomically, readable by the owner only. Templates can hold
/// MCP configs with tokens (#122).
pub(crate) fn write_list<T: Serialize>(path: &Path, list: &[T]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(list)
        .map_err(|e| format!("Failed to serialize {}: {e}", file_name(path)))?;
    write_private_json(path, &json)
}

/// Make an existing file readable by the owner only.
pub(crate) fn restrict_to_owner(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
            log::warn!("Could not make {} private: {e}", path.display());
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Temp file (0600) + rename.
pub(crate) fn write_private_json(path: &Path, json: &str) -> Result<(), String> {
    let temp_path = path.with_extension("tmp");
    super::run_secrets::write_private_file(&temp_path, json.as_bytes())
        .map_err(|e| format!("Failed to write {}: {e}", file_name(path)))?;
    std::fs::rename(&temp_path, path)
        .map_err(|e| format!("Failed to finalize {}: {e}", file_name(path)))
}

/// Change the list and save it, under one lock. `write` runs only when `f`
/// reports a change; the memory copy changes only when the write worked.
pub(crate) fn update_list<T: Clone, R>(
    store: &Mutex<Vec<T>>,
    write: impl FnOnce(&[T]) -> Result<(), String>,
    f: impl FnOnce(&mut Vec<T>) -> (bool, R),
) -> Result<R, String> {
    let mut list = store.lock().unwrap();
    let mut next = list.clone();
    let (changed, out) = f(&mut next);
    if changed {
        write(&next)?;
        *list = next;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn list_files_are_readable_by_the_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        // An older file was world-readable; a stale temp file too.
        std::fs::write(&path, "[]").unwrap();
        std::fs::write(path.with_extension("tmp"), "x").unwrap();
        for file in [&path, &path.with_extension("tmp")] {
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o644)).unwrap();
        }

        write_private_json(&path, "[]").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        restrict_to_owner(&path);

        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[]");
    }

    #[test]
    fn update_writes_only_on_change_and_keeps_memory_on_a_failed_write() {
        let store = Mutex::new(vec![1, 2]);
        let mut writes = 0;
        let out = update_list(
            &store,
            |_| {
                writes += 1;
                Ok(())
            },
            |_| (false, "same"),
        )
        .unwrap();
        assert_eq!((out, writes), ("same", 0));

        let failed = update_list(
            &store,
            |_| Err("disk full".to_string()),
            |list| {
                list.push(3);
                (true, ())
            },
        );
        assert!(failed.is_err());
        assert_eq!(*store.lock().unwrap(), vec![1, 2]);
    }
}
