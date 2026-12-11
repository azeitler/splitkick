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

/// The login failures as `{ "<backend>": BackendIssue }`, `None` when every
/// backend is fine. For Claude without a run record, the auth error the last
/// usage fetch of the active account stored in its cache file (#171): a file
/// read, no request, so `/api/auth` stays cheap (#168).
pub fn issues_json(app: &AppHandle) -> Option<serde_json::Value> {
    let serde_json::Value::Object(mut errors) = serde_json::to_value(read_issues(app)).ok()? else {
        return None;
    };
    if !errors.contains_key("claude") {
        let prefs = crate::load_preferences_sync(app).unwrap_or_default();
        let active = crate::claude_cli::accounts::active_account(&prefs);
        let usage_error =
            crate::claude_cli::cached_claude_usage_auth_error(active.config_dir.as_deref());
        add_usage_issue(&mut errors, usage_error.as_ref());
    }
    (!errors.is_empty()).then_some(serde_json::Value::Object(errors))
}

/// Sets `errors.claude` to `{ kind, message, source: "usage" }` from the
/// active account's usage auth error (#171), before any run has failed. A run
/// record wins: it is an object with `seenAt` and `sessionId`.
pub fn add_usage_issue(
    errors: &mut serde_json::Map<String, serde_json::Value>,
    usage_error: Option<&crate::claude_cli::ClaudeUsageAuthError>,
) {
    if errors
        .get("claude")
        .is_some_and(serde_json::Value::is_object)
    {
        return;
    }
    if let Some(error) = usage_error {
        errors.insert(
            "claude".to_string(),
            serde_json::json!({
                "kind": error.kind,
                "message": error.message,
                "source": "usage",
            }),
        );
    }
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
        assert!(issue(&app, &Backend::Claude).is_none());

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
    }

    #[test]
    fn a_usage_auth_error_is_reported_unless_a_run_record_exists() {
        let usage_error = crate::claude_cli::ClaudeUsageAuthError {
            kind: "auth_failed".to_string(),
            message: "Claude token expired.".to_string(),
        };
        // No run has failed yet: the usage fetch is enough (#171).
        let mut errors = serde_json::Map::new();
        add_usage_issue(&mut errors, Some(&usage_error));
        assert_eq!(errors["claude"]["kind"], "auth_failed");
        assert_eq!(errors["claude"]["source"], "usage");
        assert_eq!(errors["claude"]["message"], "Claude token expired.");

        // A clean fetch: nothing.
        let mut errors = serde_json::Map::new();
        add_usage_issue(&mut errors, None);
        assert!(errors.is_empty());

        // The run record wins.
        let temp = tempfile::tempdir().unwrap();
        let app = AppHandle::new(temp.path().into(), temp.path().into()).unwrap();
        record_run_end(&app, &Backend::Claude, "s1", Some(&auth_error()));
        let serde_json::Value::Object(mut errors) = issues_json(&app).unwrap() else {
            panic!("object");
        };
        add_usage_issue(&mut errors, Some(&usage_error));
        assert_eq!(errors["claude"]["sessionId"], "s1");
        assert!(errors["claude"].get("source").is_none());
    }
}
