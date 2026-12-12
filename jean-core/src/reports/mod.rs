//! Reports (#176): global, versioned outputs that live outside sessions.
//!
//! A report is stored in `<app data>/reports/<id>/report.json`, and each of
//! its versions in `versions/<n>/<files>`. Files are copied, so a report
//! outlives the worktree and the session that made it. Session artifacts
//! (#107) are a different thing: the working files of one session.
//!
//! Every update with new content adds a version; the same content adds none.
//! Contract: `docs/developer/reports.md`.

pub mod commands;
pub mod store;

use serde::{Deserialize, Serialize};

pub use commands::*;

/// Folder under the app data dir that holds all reports.
pub const REPORTS_DIR: &str = "reports";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReportKind {
    Markdown,
    Html,
    Pdf,
    Image,
    Video,
    Folder,
    Url,
}

impl ReportKind {
    pub fn parse(value: &str) -> Result<Self, String> {
        serde_json::from_value(serde_json::json!(value.trim().to_lowercase())).map_err(|_| {
            format!(
                "Unknown report kind \"{value}\". Use one of: markdown, html, pdf, image, video, folder, url."
            )
        })
    }

    /// Kinds that hold exactly one file per version.
    pub fn is_single_file(self) -> bool {
        matches!(
            self,
            Self::Markdown | Self::Html | Self::Pdf | Self::Image | Self::Video
        )
    }
}

/// One copied file of a version. `name` is relative, `/`-separated.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReportFile {
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReportVersion {
    pub version: u32,
    #[serde(default)]
    pub files: Vec<ReportFile>,
    /// The link of a `url` report. Such a version has no files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// What changed against the previous version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<String>,
    /// The session that wrote this version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Report {
    pub id: String,
    pub title: String,
    pub kind: ReportKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    /// Sessions that wrote a version, oldest first, no duplicates.
    #[serde(default)]
    pub source_sessions: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    /// Set when an agent writes a version, cleared when the user opens it.
    #[serde(default)]
    pub unread: bool,
    /// Oldest first. Never empty.
    #[serde(default)]
    pub versions: Vec<ReportVersion>,
}

impl Report {
    pub fn latest(&self) -> Option<&ReportVersion> {
        self.versions.last()
    }
}

/// A source session as the UI shows it: "session deleted" when `alive` is false.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReportSource {
    pub session_id: String,
    pub name: Option<String>,
    pub worktree_id: Option<String>,
    pub project_id: Option<String>,
    pub alive: bool,
}

/// A report with the absolute paths the UI needs.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReportView {
    #[serde(flatten)]
    pub report: Report,
    /// Absolute folder of the report.
    pub dir: String,
    /// Absolute folder of its versions: `<dir>/versions`.
    pub versions_dir: String,
    /// Filled by `get_report` only.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<ReportSource>,
}
