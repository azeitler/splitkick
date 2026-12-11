//! Report commands for the UI (WebSocket dispatch) and the MCP tools.

use std::path::{Path, PathBuf};

use tauri::AppHandle;

use super::store::{
    self, Item, ItemSource, MetaPatch, NewReport, Payload, VersionInput, VersionMeta,
};
use super::{Report, ReportKind, ReportSource, ReportView, REPORTS_DIR};
use crate::http_server::EmitExt;

/// `<app data>/reports`.
pub fn reports_root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {e}"))?;
    Ok(dir.join(REPORTS_DIR))
}

/// Tell every client (native and web) that reports changed.
fn emit(app: &AppHandle) {
    let keys = ["reports"];
    if let Err(e) = app.emit_all("cache:invalidate", &serde_json::json!({ "keys": keys })) {
        log::error!("Failed to emit cache:invalidate for reports: {e}");
    }
}

fn view(root: &Path, report: Report) -> ReportView {
    let dir = store::report_dir(root, &report.id);
    let versions_dir = store::versions_dir(root, &report.id);
    ReportView {
        report,
        dir: dir.to_string_lossy().into_owned(),
        versions_dir: versions_dir.to_string_lossy().into_owned(),
        sources: Vec::new(),
    }
}

/// Source sessions, checked lazily: a deleted session shows as `alive: false`.
fn sources(app: &AppHandle, report: &Report) -> Vec<ReportSource> {
    report
        .source_sessions
        .iter()
        .map(|id| match crate::chat::storage::load_metadata(app, id) {
            Ok(Some(meta)) => ReportSource {
                session_id: id.clone(),
                project_id: project_of_worktree(app, &meta.worktree_id),
                name: Some(meta.name),
                worktree_id: Some(meta.worktree_id),
                alive: true,
            },
            _ => ReportSource {
                session_id: id.clone(),
                name: None,
                worktree_id: None,
                project_id: None,
                alive: false,
            },
        })
        .collect()
}

/// The project of a worktree, if it still exists.
pub fn project_of_worktree(app: &AppHandle, worktree_id: &str) -> Option<String> {
    let data = crate::projects::storage::load_projects_data(app).ok()?;
    data.find_worktree(worktree_id)
        .map(|w| w.project_id.clone())
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("Report task failed: {e}"))?
}

pub async fn list_reports(
    app: AppHandle,
    project_id: Option<String>,
    tag: Option<String>,
    session_id: Option<String>,
) -> Result<Vec<ReportView>, String> {
    let root = reports_root(&app)?;
    let reports = store::list(&root)?;
    Ok(reports
        .into_iter()
        .filter(|r| project_id.is_none() || r.project_id == project_id)
        .filter(|r| {
            tag.as_ref()
                .is_none_or(|t| r.tags.iter().any(|x| x.eq_ignore_ascii_case(t)))
        })
        .filter(|r| {
            session_id
                .as_ref()
                .is_none_or(|s| r.source_sessions.contains(s))
        })
        .map(|r| view(&root, r))
        .collect())
}

pub async fn get_report(app: AppHandle, report_id: String) -> Result<ReportView, String> {
    let root = reports_root(&app)?;
    let report = store::load(&root, &report_id)?;
    let sources = sources(&app, &report);
    Ok(ReportView {
        sources,
        ..view(&root, report)
    })
}

pub async fn mark_report_read(app: AppHandle, report_id: String) -> Result<ReportView, String> {
    let root = reports_root(&app)?;
    let before = store::load(&root, &report_id)?;
    if !before.unread {
        return Ok(view(&root, before));
    }
    let report = store::set_unread(&root, &report_id, false)?;
    emit(&app);
    Ok(view(&root, report))
}

pub async fn update_report_meta(
    app: AppHandle,
    report_id: String,
    title: Option<String>,
    note: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<ReportView, String> {
    let root = reports_root(&app)?;
    let report = store::update_meta(&root, &report_id, MetaPatch { title, note, tags })?;
    emit(&app);
    Ok(view(&root, report))
}

pub async fn delete_report(app: AppHandle, report_id: String) -> Result<(), String> {
    let root = reports_root(&app)?;
    blocking(move || store::delete(&root, &report_id)).await?;
    emit(&app);
    Ok(())
}

pub async fn export_report_version(
    app: AppHandle,
    report_id: String,
    version: u32,
    destination: String,
) -> Result<(), String> {
    let root = reports_root(&app)?;
    blocking(move || store::export_version(&root, &report_id, version, Path::new(&destination)))
        .await
}

/// Create a report. Files are checked and copied off the async runtime.
pub async fn create_report(
    app: &AppHandle,
    new: NewReport,
    input: VersionInput,
) -> Result<ReportView, String> {
    let root = reports_root(app)?;
    let report = blocking(move || {
        let payload = store::collect(&input)?;
        let report = store::create(&root, new, payload)?;
        Ok(view(&root, report))
    })
    .await?;
    emit(app);
    Ok(report)
}

/// Add a version. `unchanged` = the content equals the newest version.
pub async fn add_report_version(
    app: &AppHandle,
    report_id: String,
    input: VersionInput,
    meta: VersionMeta,
) -> Result<(ReportView, bool), String> {
    let root = reports_root(app)?;
    let (report, unchanged) = blocking(move || {
        let payload = store::collect(&input)?;
        let out = store::add_version(&root, &report_id, payload, meta)?;
        Ok((view(&root, out.report), out.unchanged))
    })
    .await?;
    emit(app);
    Ok((report, unchanged))
}

/// "Promote to report": the newest version of a session artifact becomes v1
/// of a new report. The user picked it, so the byte limits do not apply.
pub async fn promote_artifact_to_report(
    app: AppHandle,
    session_id: String,
    artifact_id: String,
) -> Result<ReportView, String> {
    let meta = crate::chat::storage::load_metadata(&app, &session_id)?
        .ok_or_else(|| format!("Unknown session: {session_id}"))?;
    let artifact = meta
        .artifacts
        .iter()
        .find(|a| a.id == artifact_id)
        .ok_or_else(|| format!("Unknown artifact: {artifact_id}"))?
        .clone();
    let snapshot = artifact
        .versions
        .last()
        .and_then(|v| v.snapshot.clone())
        .map(|name| crate::chat::artifacts::snapshot_dir(&app, &session_id).map(|d| d.join(name)))
        .transpose()?;
    let project_id = project_of_worktree(&app, &meta.worktree_id);
    let root = reports_root(&app)?;
    let report = blocking(move || {
        let payload = match snapshot {
            Some(path) => {
                let name = artifact
                    .target
                    .split(['/', '\\'])
                    .rfind(|s| !s.is_empty())
                    .unwrap_or("file")
                    .to_string();
                let size = std::fs::metadata(&path)
                    .map_err(|e| format!("The artifact copy is missing: {e}"))?
                    .len();
                Payload::Files {
                    items: vec![Item {
                        name,
                        size,
                        source: ItemSource::Path(path),
                    }],
                    single: true,
                }
            }
            None if artifact.target.starts_with("http://")
                || artifact.target.starts_with("https://") =>
            {
                Payload::Url(artifact.target.clone())
            }
            None => store::collect(&VersionInput {
                files: vec![artifact.target.clone()],
                force: true,
                ..Default::default()
            })?,
        };
        let kind = payload.infer_kind().unwrap_or(ReportKind::Folder);
        let report = store::create(
            &root,
            NewReport {
                title: artifact.title.clone(),
                kind: Some(kind),
                project_id,
                tags: Vec::new(),
                note: artifact.note.clone(),
                change: None,
                session_id: Some(session_id),
                unread: false,
            },
            payload,
        )?;
        Ok(view(&root, report))
    })
    .await?;
    emit(&app);
    Ok(report)
}
