//! The last backend login failure this instance saw (#165).
//!
//! A Claude run whose login expired ends at once with an auth error. The chat
//! shows it, but an orchestrator on another machine asks `get_usage` or
//! `list_instances` before it starts work. This file keeps the last auth
//! failure per backend so those tools can report it without a model call:
//! a run that ends with `RunErrorKind::AuthFailed` records it, the next run of
//! the same backend that ends without an error clears it.
//!
//! Only Claude reports `AuthFailed` today; the file is keyed by backend so a
//! second backend needs no new format.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::types::{Backend, RunError, RunErrorKind};

const HEALTH_FILE: &str = "backend-health.json";

/// One backend's login failure.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendIssue {
    pub kind: RunErrorKind,
    pub message: String,
    /// Unix seconds when the failing run ended
    pub seen_at: u64,
    /// Session whose run failed
    pub session_id: String,
}

type Issues = BTreeMap<String, BackendIssue>;

fn backend_key(backend: &Backend) -> String {
    serde_json::to_value(backend)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| format!("{backend:?}").to_lowercase())
}

fn health_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(HEALTH_FILE))
}

fn read_issues(app: &AppHandle) -> Issues {
    health_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_issues(app: &AppHandle, issues: &Issues) {
    let Some(path) = health_path(app) else {
        return;
    };
    let result = serde_json::to_string_pretty(issues)
        .map_err(|e| e.to_string())
        .and_then(|text| {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            std::fs::write(&path, text).map_err(|e| e.to_string())
        });
    if let Err(e) = result {
        log::warn!("Failed to write {HEALTH_FILE}: {e}");
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Record how a finished (not cancelled) run ended. An auth failure is stored;
/// any run without an error proves the login works again and clears it.
/// Other errors (an API 500, a crash) say nothing about the login.
pub fn record_run_end(
    app: &AppHandle,
    backend: &Backend,
    session_id: &str,
    error: Option<&RunError>,
) {
    let key = backend_key(backend);
    let mut issues = read_issues(app);
    match error {
        Some(error) if error.kind == RunErrorKind::AuthFailed => {
            issues.insert(
                key,
                BackendIssue {
                    kind: error.kind.clone(),
                    message: error.message.clone(),
                    seen_at: now_secs(),
                    session_id: session_id.to_string(),
                },
            );
        }
        Some(_) => return,
        None => {
            if issues.remove(&key).is_none() {
                return;
            }
        }
    }
    write_issues(app, &issues);
}

/// The stored login failures as `{ "<backend>": BackendIssue }`, `None` when
/// every backend is fine.
pub fn issues_json(app: &AppHandle) -> Option<serde_json::Value> {
    let issues = read_issues(app);
    if issues.is_empty() {
        return None;
    }
    serde_json::to_value(issues).ok()
}

/// The stored login failure of one backend.
pub fn issue(app: &AppHandle, backend: &Backend) -> Option<BackendIssue> {
    read_issues(app).remove(&backend_key(backend))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auth_error() -> RunError {
        RunError {
            kind: RunErrorKind::AuthFailed,
            message: "Failed to authenticate: login expired".to_string(),
            retry_message: None,
        }
    }

    #[test]
    fn an_auth_failure_is_kept_until_a_clean_run_of_the_same_backend() {
        let temp = tempfile::tempdir().unwrap();
        let app = AppHandle::new(temp.path().into(), temp.path().into()).unwrap();
        assert!(issues_json(&app).is_none());

        record_run_end(&app, &Backend::Claude, "s1", Some(&auth_error()));
        let stored = issue(&app, &Backend::Claude).expect("stored");
        assert_eq!(stored.kind, RunErrorKind::AuthFailed);
        assert_eq!(stored.session_id, "s1");
        assert!(stored.seen_at > 0);
        let json = issues_json(&app).unwrap();
        assert_eq!(json["claude"]["kind"], "auth_failed");
        assert!(json["claude"]["seenAt"].is_u64());

        // Another error and another backend's clean run leave it alone.
        let api_error = RunError {
            kind: RunErrorKind::ApiError,
            message: "API Error: 500".to_string(),
            retry_message: None,
        };
        record_run_end(&app, &Backend::Claude, "s2", Some(&api_error));
        record_run_end(&app, &Backend::Codex, "s3", None);
        assert_eq!(issue(&app, &Backend::Claude), Some(stored));

        record_run_end(&app, &Backend::Claude, "s4", None);
        assert!(issue(&app, &Backend::Claude).is_none());
        assert!(issues_json(&app).is_none());
    }
}
