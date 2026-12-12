//! Disk layout, versioning, dedupe and input guards of reports.
//!
//! Every function takes the reports root (`<app data>/reports`), so tests run
//! on a temp dir. One lock serializes all writes of `report.json` files;
//! copies are made before the lock in a staging folder and renamed in under it.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;

use super::{Report, ReportFile, ReportKind, ReportVersion};
use crate::chat::artifacts::{local_file, resolve_target, sha256_file};

/// Per file. `force` lifts it for a version with one file.
pub const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// Per version, all files together. `force` lifts it for one file.
pub const MAX_VERSION_BYTES: u64 = 100 * 1024 * 1024;
/// Files per version. `force` never lifts it.
pub const MAX_FILES: usize = 1000;
/// File name of inline markdown content.
pub const INLINE_FILE_NAME: &str = "report.md";

const REPORT_FILE: &str = "report.json";
const VERSIONS_DIR: &str = "versions";
const STAGING_PREFIX: &str = ".staging-";

static LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mb(bytes: u64) -> String {
    format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
}

// ============================================================================
// Input
// ============================================================================

/// What the caller gives for a new version. Exactly one of the three.
#[derive(Debug, Clone, Default)]
pub struct VersionInput {
    /// Inline markdown, stored as `report.md`.
    pub content: Option<String>,
    /// Paths (or `file://` URLs). Relative paths resolve in `base_dir`.
    pub files: Vec<String>,
    pub url: Option<String>,
    /// The calling session's worktree. Empty: paths must be absolute.
    pub base_dir: String,
    /// Lift the byte limits for a version with one file.
    pub force: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ItemSource {
    Inline(String),
    Path(PathBuf),
}

/// One file to copy into a version.
#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub name: String,
    pub size: u64,
    pub source: ItemSource,
}

/// Checked input of a version.
#[derive(Debug, Clone, PartialEq)]
pub enum Payload {
    Url(String),
    /// `single` is true when the input was one file (not a folder): only
    /// then can the kind be a single-file kind.
    Files {
        items: Vec<Item>,
        single: bool,
    },
}

impl Payload {
    /// The kind this input suggests when the caller names none.
    pub fn infer_kind(&self) -> Result<ReportKind, String> {
        match self {
            Payload::Url(_) => Ok(ReportKind::Url),
            Payload::Files { items, single } => {
                if !single {
                    return Ok(ReportKind::Folder);
                }
                let name = items.first().map(|i| i.name.as_str()).unwrap_or("");
                kind_from_name(name).ok_or_else(|| {
                    format!(
                        "Cannot tell the report kind from \"{name}\". Pass kind: markdown, html, pdf, image, video or folder."
                    )
                })
            }
        }
    }

    /// Is this input valid for a report of `kind`?
    pub fn check_kind(&self, kind: ReportKind) -> Result<(), String> {
        match (kind, self) {
            (ReportKind::Url, Payload::Url(_)) => Ok(()),
            (ReportKind::Url, _) => Err("A url report needs `url`, not files or content.".into()),
            (_, Payload::Url(_)) => Err(format!(
                "A {} report needs files or content, not a url.",
                kind_name(kind)
            )),
            (ReportKind::Folder, Payload::Files { .. }) => Ok(()),
            (k, Payload::Files { items, single }) => {
                if !single || items.len() != 1 {
                    return Err(format!(
                        "A {} report holds one file. Pass one file, or use kind: folder.",
                        kind_name(k)
                    ));
                }
                Ok(())
            }
        }
    }
}

fn kind_name(kind: ReportKind) -> &'static str {
    match kind {
        ReportKind::Markdown => "markdown",
        ReportKind::Html => "html",
        ReportKind::Pdf => "pdf",
        ReportKind::Image => "image",
        ReportKind::Video => "video",
        ReportKind::Folder => "folder",
        ReportKind::Url => "url",
    }
}

fn kind_from_name(name: &str) -> Option<ReportKind> {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_lowercase)?;
    match ext.as_str() {
        "md" | "markdown" => Some(ReportKind::Markdown),
        "html" | "htm" => Some(ReportKind::Html),
        "pdf" => Some(ReportKind::Pdf),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" | "bmp" => Some(ReportKind::Image),
        "mp4" | "m4v" | "mov" | "webm" => Some(ReportKind::Video),
        _ => None,
    }
}

/// Turn the caller's input into a checked payload. Fails on symlinks, on too
/// many files and on the byte limits (unless `force` and one file).
pub fn collect(input: &VersionInput) -> Result<Payload, String> {
    let given = [
        input.content.is_some(),
        !input.files.is_empty(),
        input.url.is_some(),
    ]
    .iter()
    .filter(|b| **b)
    .count();
    if given != 1 {
        return Err("Pass exactly one of: content (inline markdown), files, url.".into());
    }
    if let Some(url) = &input.url {
        let url = url.trim();
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(format!("\"{url}\" is not an http(s) URL."));
        }
        return Ok(Payload::Url(url.to_string()));
    }
    let payload = if let Some(content) = &input.content {
        Payload::Files {
            items: vec![Item {
                name: INLINE_FILE_NAME.to_string(),
                size: content.len() as u64,
                source: ItemSource::Inline(content.clone()),
            }],
            single: true,
        }
    } else {
        collect_paths(&input.files, &input.base_dir)?
    };
    if let Payload::Files { items, .. } = &payload {
        check_limits(items, input.force)?;
    }
    Ok(payload)
}

fn collect_paths(files: &[String], base_dir: &str) -> Result<Payload, String> {
    let mut items = Vec::new();
    let mut single = false;
    for raw in files {
        let resolved = resolve_target(raw.trim(), base_dir);
        let path = local_file(&resolved)
            .ok_or_else(|| format!("\"{raw}\" is a URL. Pass a file path, or use url."))?;
        if !path.is_absolute() {
            return Err(format!(
                "\"{raw}\" is relative and there is no worktree to resolve it in. Pass an absolute path."
            ));
        }
        let meta = fs::symlink_metadata(&path)
            .map_err(|e| format!("Cannot read \"{}\": {e}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(symlink_error(&path));
        }
        if meta.is_dir() {
            let prefix = if files.len() == 1 {
                String::new()
            } else {
                format!("{}/", file_name(&path))
            };
            walk(&path, &prefix, &mut items)?;
        } else if meta.is_file() {
            single = files.len() == 1;
            items.push(Item {
                name: file_name(&path),
                size: meta.len(),
                source: ItemSource::Path(path),
            });
        } else {
            return Err(format!("\"{}\" is not a regular file.", path.display()));
        }
        if items.len() > MAX_FILES {
            return Err(too_many_files());
        }
    }
    if items.is_empty() {
        return Err("The given folders hold no files.".into());
    }
    items.sort_by(|a, b| a.name.cmp(&b.name));
    if let Some(pair) = items.windows(2).find(|w| w[0].name == w[1].name) {
        return Err(format!(
            "Two inputs have the same name \"{}\". Put them in one folder, or rename one.",
            pair[0].name
        ));
    }
    Ok(Payload::Files { items, single })
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string())
}

fn symlink_error(path: &Path) -> String {
    format!(
        "\"{}\" is a symlink. Reports never follow symlinks: pass the real file.",
        path.display()
    )
}

fn too_many_files() -> String {
    format!(
        "More than {MAX_FILES} files. Pick a smaller folder (no .git or node_modules), or ask the user how to split the report."
    )
}

fn walk(dir: &Path, prefix: &str, items: &mut Vec<Item>) -> Result<(), String> {
    let entries =
        fs::read_dir(dir).map_err(|e| format!("Cannot read folder \"{}\": {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Cannot read folder \"{}\": {e}", dir.display()))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|e| format!("Cannot read \"{}\": {e}", path.display()))?;
        let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
        if meta.file_type().is_symlink() {
            return Err(symlink_error(&path));
        }
        if meta.is_dir() {
            walk(&path, &format!("{name}/"), items)?;
        } else if meta.is_file() {
            items.push(Item {
                name,
                size: meta.len(),
                source: ItemSource::Path(path),
            });
            if items.len() > MAX_FILES {
                return Err(too_many_files());
            }
        }
    }
    Ok(())
}

/// The limits. They fail the call, so the model re-plans or asks the user.
pub fn check_limits(items: &[Item], force: bool) -> Result<(), String> {
    if items.len() > MAX_FILES {
        return Err(too_many_files());
    }
    if force {
        if items.len() != 1 {
            return Err(format!(
                "force works only for a version with a single file; this one has {} files. Make the input smaller instead.",
                items.len()
            ));
        }
        return Ok(());
    }
    if let Some(big) = items.iter().find(|i| i.size > MAX_FILE_BYTES) {
        return Err(format!(
            "\"{}\" is {}, over the {} limit per file. Use a smaller file, or ask the user and then pass force: true (single file only).",
            big.name,
            mb(big.size),
            mb(MAX_FILE_BYTES)
        ));
    }
    let total: u64 = items.iter().map(|i| i.size).sum();
    if total > MAX_VERSION_BYTES {
        return Err(format!(
            "The files are {} together, over the {} limit per version. Pick fewer or smaller files, or ask the user how to split the report.",
            mb(total),
            mb(MAX_VERSION_BYTES)
        ));
    }
    Ok(())
}

// ============================================================================
// Disk
// ============================================================================

/// Ids are uuids. Refuse anything that could leave the reports root.
pub fn check_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(format!("Unknown reportId: {id}"))
    }
}

pub fn report_dir(root: &Path, id: &str) -> PathBuf {
    root.join(id)
}

pub fn versions_dir(root: &Path, id: &str) -> PathBuf {
    root.join(id).join(VERSIONS_DIR)
}

fn read_report(root: &Path, id: &str) -> Result<Report, String> {
    check_id(id)?;
    let path = report_dir(root, id).join(REPORT_FILE);
    let text = fs::read_to_string(&path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("Unknown reportId: {id}")
        } else {
            format!("Failed to read report {id}: {e}")
        }
    })?;
    serde_json::from_str(&text).map_err(|e| format!("Failed to parse report {id}: {e}"))
}

fn write_report(root: &Path, report: &Report) -> Result<(), String> {
    let dir = report_dir(root, &report.id);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create report folder: {e}"))?;
    let path = dir.join(REPORT_FILE);
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let json = serde_json::to_string_pretty(report)
        .map_err(|e| format!("Failed to serialize report: {e}"))?;
    fs::write(&tmp, json).map_err(|e| format!("Failed to write report: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to save report: {e}")
    })
}

pub fn load(root: &Path, id: &str) -> Result<Report, String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_report(root, id)
}

/// All reports, last updated first. A broken file is logged and skipped.
pub fn list(root: &Path) -> Result<Vec<Report>, String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Failed to read reports folder: {e}")),
    };
    let mut reports = Vec::new();
    for entry in entries.flatten() {
        let id = entry.file_name().to_string_lossy().into_owned();
        if check_id(&id).is_err() || !entry.path().join(REPORT_FILE).is_file() {
            continue;
        }
        match read_report(root, &id) {
            Ok(report) => reports.push(report),
            Err(e) => log::warn!("Skipping report {id}: {e}"),
        }
    }
    reports.sort_by_key(|r| std::cmp::Reverse(r.updated_at));
    Ok(reports)
}

/// Serialized read-modify-write of one report. `f` returns `Err` to abort.
pub fn update_report<T>(
    root: &Path,
    id: &str,
    f: impl FnOnce(&mut Report) -> Result<T, String>,
) -> Result<(T, Report), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut report = read_report(root, id)?;
    let out = f(&mut report)?;
    write_report(root, &report)?;
    Ok((out, report))
}

pub fn delete(root: &Path, id: &str) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_report(root, id)?;
    fs::remove_dir_all(report_dir(root, id)).map_err(|e| format!("Failed to delete report: {e}"))
}

/// Copy the payload's files into a new staging folder and hash them.
fn stage(versions: &Path, payload: &Payload) -> Result<(Option<PathBuf>, Vec<ReportFile>), String> {
    let Payload::Files { items, .. } = payload else {
        return Ok((None, Vec::new()));
    };
    let staging = versions.join(format!("{STAGING_PREFIX}{}", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut files = Vec::with_capacity(items.len());
        for item in items {
            let dest = item
                .name
                .split('/')
                .fold(staging.clone(), |p, part| p.join(part));
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create report folder: {e}"))?;
            }
            match &item.source {
                ItemSource::Inline(text) => fs::write(&dest, text),
                ItemSource::Path(src) => fs::copy(src, &dest).map(|_| ()),
            }
            .map_err(|e| format!("Failed to copy \"{}\": {e}", item.name))?;
            let size = fs::metadata(&dest)
                .map_err(|e| format!("Failed to read copy of \"{}\": {e}", item.name))?
                .len();
            let sha256 =
                sha256_file(&dest).map_err(|e| format!("Failed to hash \"{}\": {e}", item.name))?;
            files.push(ReportFile {
                name: item.name.clone(),
                size,
                sha256,
            });
        }
        Ok(files)
    })();
    match result {
        Ok(files) => Ok((Some(staging), files)),
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            Err(e)
        }
    }
}

fn same_content(last: &ReportVersion, files: &[ReportFile], url: Option<&str>) -> bool {
    last.url.as_deref() == url
        && last.files.len() == files.len()
        && last
            .files
            .iter()
            .zip(files)
            .all(|(a, b)| a.name == b.name && a.sha256 == b.sha256)
}

fn commit_staging(staging: Option<PathBuf>, versions: &Path, n: u32) -> Result<(), String> {
    let target = versions.join(n.to_string());
    // `n` is one past the newest recorded version: a folder there is the
    // leftover of a write that failed after its rename.
    if target.exists() {
        let _ = fs::remove_dir_all(&target);
    }
    match staging {
        Some(staging) => fs::rename(&staging, &target).map_err(|e| {
            let _ = fs::remove_dir_all(&staging);
            format!("Failed to save version {n}: {e}")
        }),
        None => fs::create_dir_all(&target).map_err(|e| format!("Failed to save version {n}: {e}")),
    }
}

/// Everything a new report needs besides its content.
#[derive(Debug, Clone, Default)]
pub struct NewReport {
    pub title: String,
    pub kind: Option<ReportKind>,
    pub project_id: Option<String>,
    pub tags: Vec<String>,
    pub note: Option<String>,
    pub change: Option<String>,
    pub session_id: Option<String>,
    pub unread: bool,
}

pub fn create(root: &Path, new: NewReport, payload: Payload) -> Result<Report, String> {
    let title = new.title.trim().to_string();
    if title.is_empty() {
        return Err("The report needs a title.".into());
    }
    let kind = match new.kind {
        Some(kind) => kind,
        None => payload.infer_kind()?,
    };
    payload.check_kind(kind)?;
    let id = uuid::Uuid::new_v4().to_string();
    let versions = versions_dir(root, &id);
    fs::create_dir_all(&versions).map_err(|e| format!("Failed to create report folder: {e}"))?;
    let saved = (|| {
        let (staging, files) = stage(&versions, &payload)?;
        commit_staging(staging, &versions, 1)?;
        let now = now_ms();
        let report = Report {
            id: id.clone(),
            title,
            kind,
            project_id: new.project_id,
            source_sessions: new.session_id.iter().cloned().collect(),
            tags: clean_tags(new.tags),
            note: new.note,
            created_at: now,
            updated_at: now,
            unread: new.unread,
            versions: vec![ReportVersion {
                version: 1,
                files,
                url: url_of(&payload),
                change: new.change,
                session_id: new.session_id,
                created_at: now,
            }],
        };
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        write_report(root, &report)?;
        Ok(report)
    })();
    if saved.is_err() {
        let _ = fs::remove_dir_all(report_dir(root, &id));
    }
    saved
}

fn url_of(payload: &Payload) -> Option<String> {
    match payload {
        Payload::Url(url) => Some(url.clone()),
        Payload::Files { .. } => None,
    }
}

fn clean_tags(tags: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let tag = tag.trim().to_string();
        if !tag.is_empty() && !out.iter().any(|t| t.eq_ignore_ascii_case(&tag)) {
            out.push(tag);
        }
    }
    out
}

/// Metadata the caller may change with a version, or on its own.
#[derive(Debug, Clone, Default)]
pub struct MetaPatch {
    pub title: Option<String>,
    pub note: Option<String>,
    pub tags: Option<Vec<String>>,
}

fn apply_meta(report: &mut Report, meta: MetaPatch) -> Result<bool, String> {
    let mut changed = false;
    if let Some(title) = meta.title {
        let title = title.trim().to_string();
        if title.is_empty() {
            return Err("The report needs a title.".into());
        }
        changed |= report.title != title;
        report.title = title;
    }
    if let Some(note) = meta.note {
        let note = Some(note.trim().to_string()).filter(|n| !n.is_empty());
        changed |= report.note != note;
        report.note = note;
    }
    if let Some(tags) = meta.tags {
        let tags = clean_tags(tags);
        changed |= report.tags != tags;
        report.tags = tags;
    }
    Ok(changed)
}

pub fn update_meta(root: &Path, id: &str, meta: MetaPatch) -> Result<Report, String> {
    let ((), report) = update_report(root, id, |r| {
        if apply_meta(r, meta)? {
            r.updated_at = now_ms();
        }
        Ok(())
    })?;
    Ok(report)
}

pub fn set_unread(root: &Path, id: &str, unread: bool) -> Result<Report, String> {
    Ok(update_report(root, id, |r| {
        r.unread = unread;
        Ok(())
    })?
    .1)
}

#[derive(Debug, Clone)]
pub struct VersionMeta {
    pub change: Option<String>,
    pub session_id: Option<String>,
    pub unread: bool,
    pub meta: MetaPatch,
}

/// The result of an update: `unchanged` when the content equals the newest
/// version (no version added; metadata changes still apply).
#[derive(Debug, Clone)]
pub struct UpdateOutcome {
    pub report: Report,
    pub unchanged: bool,
}

pub fn add_version(
    root: &Path,
    id: &str,
    payload: Payload,
    meta: VersionMeta,
) -> Result<UpdateOutcome, String> {
    let kind = load(root, id)?.kind;
    payload.check_kind(kind)?;
    let versions = versions_dir(root, id);
    fs::create_dir_all(&versions).map_err(|e| format!("Failed to create report folder: {e}"))?;
    let (staging, files) = stage(&versions, &payload)?;
    let url = url_of(&payload);
    let result = update_report(root, id, |report| {
        apply_meta(report, meta.meta)?;
        let unchanged = report
            .latest()
            .is_some_and(|last| same_content(last, &files, url.as_deref()));
        if unchanged {
            return Ok(true);
        }
        let n = report.latest().map(|v| v.version).unwrap_or(0) + 1;
        commit_staging(staging.clone(), &versions, n)?;
        let now = now_ms();
        if let Some(session) = &meta.session_id {
            if !report.source_sessions.contains(session) {
                report.source_sessions.push(session.clone());
            }
        }
        report.versions.push(ReportVersion {
            version: n,
            files: files.clone(),
            url: url.clone(),
            change: meta.change.clone(),
            session_id: meta.session_id.clone(),
            created_at: now,
        });
        report.updated_at = now;
        report.unread |= meta.unread;
        Ok(false)
    });
    match result {
        Ok((unchanged, report)) => {
            if unchanged {
                if let Some(staging) = &staging {
                    let _ = fs::remove_dir_all(staging);
                }
            }
            Ok(UpdateOutcome { report, unchanged })
        }
        Err(e) => {
            if let Some(staging) = &staging {
                let _ = fs::remove_dir_all(staging);
            }
            Err(e)
        }
    }
}

/// Copy one version to `dest`: the file itself for a single-file report,
/// else a folder with the version's files.
pub fn export_version(root: &Path, id: &str, version: u32, dest: &Path) -> Result<(), String> {
    let report = load(root, id)?;
    let v = report
        .versions
        .iter()
        .find(|v| v.version == version)
        .ok_or_else(|| format!("Report {id} has no version {version}"))?;
    let src = versions_dir(root, id).join(version.to_string());
    if report.kind.is_single_file() {
        let file = v.files.first().ok_or("The version has no file")?;
        fs::copy(src.join(&file.name), dest).map_err(|e| format!("Export failed: {e}"))?;
        return Ok(());
    }
    for file in &v.files {
        let target = file
            .name
            .split('/')
            .fold(dest.to_path_buf(), |p, s| p.join(s));
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Export failed: {e}"))?;
        }
        let from = file.name.split('/').fold(src.clone(), |p, s| p.join(s));
        fs::copy(from, target).map_err(|e| format!("Export failed: {e}"))?;
    }
    Ok(())
}

/// Is this entry under a report's `versions/` a leftover of a failed write?
pub fn is_staging(name: &str) -> bool {
    name.starts_with(STAGING_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input_content(text: &str) -> VersionInput {
        VersionInput {
            content: Some(text.to_string()),
            ..Default::default()
        }
    }

    fn input_files(base: &Path, files: &[&str]) -> VersionInput {
        VersionInput {
            files: files.iter().map(|s| s.to_string()).collect(),
            base_dir: base.to_string_lossy().into_owned(),
            ..Default::default()
        }
    }

    fn new_report(title: &str) -> NewReport {
        NewReport {
            title: title.into(),
            session_id: Some("s1".into()),
            unread: true,
            ..Default::default()
        }
    }

    fn meta(change: &str, session: &str) -> VersionMeta {
        VersionMeta {
            change: Some(change.into()),
            session_id: Some(session.into()),
            unread: true,
            meta: MetaPatch::default(),
        }
    }

    #[test]
    fn create_writes_version_one_with_copied_content() {
        let root = tempfile::tempdir().unwrap();
        let report = create(
            root.path(),
            new_report("Audit"),
            collect(&input_content("# Hi")).unwrap(),
        )
        .unwrap();
        assert_eq!(report.kind, ReportKind::Markdown);
        assert_eq!(report.versions.len(), 1);
        assert_eq!(report.versions[0].files[0].name, INLINE_FILE_NAME);
        let copy = versions_dir(root.path(), &report.id)
            .join("1")
            .join(INLINE_FILE_NAME);
        assert_eq!(fs::read_to_string(copy).unwrap(), "# Hi");
        assert_eq!(load(root.path(), &report.id).unwrap(), report);
    }

    #[test]
    fn update_adds_a_version_and_same_content_adds_none() {
        let root = tempfile::tempdir().unwrap();
        let r = create(
            root.path(),
            new_report("A"),
            collect(&input_content("one")).unwrap(),
        )
        .unwrap();
        let out = add_version(
            root.path(),
            &r.id,
            collect(&input_content("two")).unwrap(),
            meta("more", "s2"),
        )
        .unwrap();
        assert!(!out.unchanged);
        assert_eq!(out.report.versions.len(), 2);
        assert_eq!(out.report.versions[1].change.as_deref(), Some("more"));
        assert_eq!(out.report.source_sessions, vec!["s1", "s2"]);
        // v1 is still readable
        let v1 = versions_dir(root.path(), &r.id)
            .join("1")
            .join(INLINE_FILE_NAME);
        assert_eq!(fs::read_to_string(v1).unwrap(), "one");

        let same = add_version(
            root.path(),
            &r.id,
            collect(&input_content("two")).unwrap(),
            meta("again", "s3"),
        )
        .unwrap();
        assert!(same.unchanged);
        assert_eq!(same.report.versions.len(), 2);
        assert_eq!(same.report.source_sessions, vec!["s1", "s2"]);
        // no staging left behind
        let left: Vec<_> = fs::read_dir(versions_dir(root.path(), &r.id))
            .unwrap()
            .flatten()
            .filter(|e| is_staging(&e.file_name().to_string_lossy()))
            .collect();
        assert!(left.is_empty());
    }

    #[test]
    fn a_leftover_version_folder_does_not_block_the_next_version() {
        let root = tempfile::tempdir().unwrap();
        let r = create(
            root.path(),
            new_report("A"),
            collect(&input_content("one")).unwrap(),
        )
        .unwrap();
        let leftover = versions_dir(root.path(), &r.id).join("2");
        fs::create_dir_all(&leftover).unwrap();
        fs::write(leftover.join("stale.md"), "x").unwrap();
        let out = add_version(
            root.path(),
            &r.id,
            collect(&input_content("two")).unwrap(),
            meta("c", "s1"),
        )
        .unwrap();
        assert_eq!(out.report.versions.len(), 2);
        assert!(!leftover.join("stale.md").exists());
        assert_eq!(
            fs::read_to_string(leftover.join(INLINE_FILE_NAME)).unwrap(),
            "two"
        );
    }

    #[test]
    fn unchanged_update_still_applies_metadata() {
        let root = tempfile::tempdir().unwrap();
        let r = create(
            root.path(),
            new_report("A"),
            collect(&input_content("x")).unwrap(),
        )
        .unwrap();
        let mut m = meta("c", "s1");
        m.meta.title = Some("B".into());
        let out =
            add_version(root.path(), &r.id, collect(&input_content("x")).unwrap(), m).unwrap();
        assert!(out.unchanged);
        assert_eq!(out.report.title, "B");
    }

    #[test]
    fn folder_keeps_relative_paths_and_dedupes_by_content() {
        let work = tempfile::tempdir().unwrap();
        let dir = work.path().join("site");
        fs::create_dir_all(dir.join("img")).unwrap();
        fs::write(dir.join("index.html"), "<p>hi</p>").unwrap();
        fs::write(dir.join("img/a.png"), [1u8, 2, 3]).unwrap();
        let root = tempfile::tempdir().unwrap();
        let payload = collect(&input_files(work.path(), &["site"])).unwrap();
        let r = create(root.path(), new_report("Site"), payload).unwrap();
        assert_eq!(r.kind, ReportKind::Folder);
        let names: Vec<_> = r.versions[0]
            .files
            .iter()
            .map(|f| f.name.as_str())
            .collect();
        assert_eq!(names, vec!["img/a.png", "index.html"]);
        assert!(versions_dir(root.path(), &r.id)
            .join("1/img/a.png")
            .is_file());

        let again = add_version(
            root.path(),
            &r.id,
            collect(&input_files(work.path(), &["site"])).unwrap(),
            meta("c", "s1"),
        )
        .unwrap();
        assert!(again.unchanged);
        fs::write(dir.join("index.html"), "<p>new</p>").unwrap();
        let changed = add_version(
            root.path(),
            &r.id,
            collect(&input_files(work.path(), &["site"])).unwrap(),
            meta("c", "s1"),
        )
        .unwrap();
        assert!(!changed.unchanged);
        assert_eq!(changed.report.versions.len(), 2);
    }

    #[test]
    fn kind_is_inferred_from_the_file_and_checked_on_update() {
        let work = tempfile::tempdir().unwrap();
        fs::write(work.path().join("r.html"), "<b>x</b>").unwrap();
        fs::write(work.path().join("r.pdf"), "%PDF").unwrap();
        fs::write(work.path().join("demo.MP4"), "x").unwrap();
        fs::write(work.path().join("data.bin"), "x").unwrap();
        let root = tempfile::tempdir().unwrap();
        let r = create(
            root.path(),
            new_report("H"),
            collect(&input_files(work.path(), &["r.html"])).unwrap(),
        )
        .unwrap();
        assert_eq!(r.kind, ReportKind::Html);
        let video = create(
            root.path(),
            new_report("V"),
            collect(&input_files(work.path(), &["demo.MP4"])).unwrap(),
        )
        .unwrap();
        assert_eq!(video.kind, ReportKind::Video);
        let err = create(
            root.path(),
            new_report("B"),
            collect(&input_files(work.path(), &["data.bin"])).unwrap(),
        )
        .unwrap_err();
        assert!(err.contains("Cannot tell the report kind"));
        // explicit kind wins
        let mut n = new_report("B");
        n.kind = Some(ReportKind::Folder);
        assert!(create(
            root.path(),
            n,
            collect(&input_files(work.path(), &["data.bin"])).unwrap()
        )
        .is_ok());
        // a url payload does not fit an html report
        let url = collect(&VersionInput {
            url: Some("https://example.com".into()),
            ..Default::default()
        })
        .unwrap();
        assert!(add_version(root.path(), &r.id, url, meta("c", "s1"))
            .unwrap_err()
            .contains("not a url"));
        // two files do not fit an html report
        let two = collect(&input_files(work.path(), &["r.html", "r.pdf"])).unwrap();
        assert!(add_version(root.path(), &r.id, two, meta("c", "s1"))
            .unwrap_err()
            .contains("holds one file"));
    }

    #[test]
    fn url_reports_version_by_url() {
        let root = tempfile::tempdir().unwrap();
        let u = |s: &str| {
            collect(&VersionInput {
                url: Some(s.into()),
                ..Default::default()
            })
            .unwrap()
        };
        let r = create(root.path(), new_report("Dash"), u("https://example.com/a")).unwrap();
        assert_eq!(r.kind, ReportKind::Url);
        assert!(
            add_version(
                root.path(),
                &r.id,
                u("https://example.com/a"),
                meta("c", "s1")
            )
            .unwrap()
            .unchanged
        );
        let out = add_version(
            root.path(),
            &r.id,
            u("https://example.com/b"),
            meta("c", "s1"),
        )
        .unwrap();
        assert_eq!(
            out.report.versions[1].url.as_deref(),
            Some("https://example.com/b")
        );
        assert!(collect(&VersionInput {
            url: Some("ftp://x".into()),
            ..Default::default()
        })
        .is_err());
    }

    #[test]
    fn input_must_name_exactly_one_source() {
        assert!(collect(&VersionInput::default()).is_err());
        let both = VersionInput {
            content: Some("x".into()),
            url: Some("https://e.com".into()),
            ..Default::default()
        };
        assert!(collect(&both).unwrap_err().contains("exactly one"));
    }

    fn item(name: &str, size: u64) -> Item {
        Item {
            name: name.into(),
            size,
            source: ItemSource::Inline(String::new()),
        }
    }

    #[test]
    fn limits_fail_and_force_lifts_bytes_for_one_file_only() {
        let big = item("big.pdf", MAX_FILE_BYTES + 1);
        let err = check_limits(std::slice::from_ref(&big), false).unwrap_err();
        assert!(err.contains("big.pdf") && err.contains("force"));
        assert!(check_limits(std::slice::from_ref(&big), true).is_ok());

        let many: Vec<_> = (0..6)
            .map(|i| item(&format!("f{i}"), MAX_VERSION_BYTES / 5))
            .collect();
        assert!(check_limits(&many, false)
            .unwrap_err()
            .contains("per version"));
        assert!(check_limits(&many, true)
            .unwrap_err()
            .contains("single file"));

        let lots: Vec<_> = (0..=MAX_FILES).map(|i| item(&format!("f{i}"), 1)).collect();
        assert!(check_limits(&lots, true).unwrap_err().contains("More than"));
    }

    #[test]
    fn folder_walk_stops_over_the_file_count() {
        let work = tempfile::tempdir().unwrap();
        let dir = work.path().join("many");
        fs::create_dir_all(&dir).unwrap();
        for i in 0..=MAX_FILES {
            fs::write(dir.join(format!("{i}.txt")), "x").unwrap();
        }
        let err = collect(&input_files(work.path(), &["many"])).unwrap_err();
        assert!(err.contains("More than"));
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_refused_as_input_and_inside_folders() {
        let work = tempfile::tempdir().unwrap();
        fs::write(work.path().join("secret"), "key").unwrap();
        std::os::unix::fs::symlink(work.path().join("secret"), work.path().join("link")).unwrap();
        assert!(collect(&input_files(work.path(), &["link"]))
            .unwrap_err()
            .contains("symlink"));
        let dir = work.path().join("d");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("ok.md"), "x").unwrap();
        std::os::unix::fs::symlink(work.path().join("secret"), dir.join("inner")).unwrap();
        assert!(collect(&input_files(work.path(), &["d"]))
            .unwrap_err()
            .contains("symlink"));
    }

    #[test]
    fn same_names_from_two_inputs_fail() {
        let work = tempfile::tempdir().unwrap();
        fs::create_dir_all(work.path().join("a")).unwrap();
        fs::create_dir_all(work.path().join("b")).unwrap();
        fs::write(work.path().join("a/x.md"), "1").unwrap();
        fs::write(work.path().join("b/x.md"), "2").unwrap();
        let err = collect(&input_files(work.path(), &["a/x.md", "b/x.md"])).unwrap_err();
        assert!(err.contains("same name"));
    }

    #[test]
    fn relative_paths_need_a_worktree() {
        let input = VersionInput {
            files: vec!["x.md".into()],
            ..Default::default()
        };
        assert!(collect(&input).unwrap_err().contains("absolute"));
    }

    #[test]
    fn ids_cannot_leave_the_root() {
        let root = tempfile::tempdir().unwrap();
        assert!(load(root.path(), "../etc").is_err());
        assert!(load(root.path(), "a/b").is_err());
        assert!(load(root.path(), "nope")
            .unwrap_err()
            .contains("Unknown reportId"));
    }

    #[test]
    fn list_sorts_newest_first_and_delete_removes() {
        let root = tempfile::tempdir().unwrap();
        let a = create(
            root.path(),
            new_report("A"),
            collect(&input_content("a")).unwrap(),
        )
        .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let b = create(
            root.path(),
            new_report("B"),
            collect(&input_content("b")).unwrap(),
        )
        .unwrap();
        let ids: Vec<_> = list(root.path())
            .unwrap()
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ids, vec![b.id.clone(), a.id.clone()]);
        delete(root.path(), &a.id).unwrap();
        assert_eq!(list(root.path()).unwrap().len(), 1);
        assert!(!report_dir(root.path(), &a.id).exists());
    }

    #[test]
    fn meta_and_unread_updates() {
        let root = tempfile::tempdir().unwrap();
        let r = create(
            root.path(),
            new_report("A"),
            collect(&input_content("a")).unwrap(),
        )
        .unwrap();
        assert!(r.unread);
        assert!(!set_unread(root.path(), &r.id, false).unwrap().unread);
        let m = update_meta(
            root.path(),
            &r.id,
            MetaPatch {
                tags: Some(vec!["x".into(), " X ".into(), "y".into()]),
                note: Some("  ".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(m.tags, vec!["x", "y"]);
        assert_eq!(m.note, None);
        assert!(update_meta(
            root.path(),
            &r.id,
            MetaPatch {
                title: Some(" ".into()),
                ..Default::default()
            }
        )
        .is_err());
    }

    #[test]
    fn export_copies_a_file_or_a_folder() {
        let work = tempfile::tempdir().unwrap();
        fs::create_dir_all(work.path().join("d/sub")).unwrap();
        fs::write(work.path().join("d/sub/a.txt"), "a").unwrap();
        let root = tempfile::tempdir().unwrap();
        let md = create(
            root.path(),
            new_report("M"),
            collect(&input_content("# m")).unwrap(),
        )
        .unwrap();
        let folder = create(
            root.path(),
            new_report("F"),
            collect(&input_files(work.path(), &["d"])).unwrap(),
        )
        .unwrap();
        let out = tempfile::tempdir().unwrap();
        export_version(root.path(), &md.id, 1, &out.path().join("m.md")).unwrap();
        assert_eq!(fs::read_to_string(out.path().join("m.md")).unwrap(), "# m");
        export_version(root.path(), &folder.id, 1, &out.path().join("f")).unwrap();
        assert_eq!(
            fs::read_to_string(out.path().join("f/sub/a.txt")).unwrap(),
            "a"
        );
        assert!(export_version(root.path(), &md.id, 9, &out.path().join("x")).is_err());
    }
}
