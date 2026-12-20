//! Claude CLI management module
//!
//! Handles downloading, installing, and managing the Claude CLI binary
//! embedded within the Jean application.

pub mod accounts;
mod commands;
mod config;
mod login_end;
pub mod mcp;
mod usage_renew;

pub use accounts::{normalize_accounts, ClaudeAccount};
pub use commands::*;
pub use config::*;
pub use login_end::{claim_claude_login_reminder, get_claude_logins, LoginStage};
pub use usage_renew::claude_usage_renews_settled;
