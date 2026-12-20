//! When each Claude login ends, and the reminder before it (#192).
//!
//! A claude.ai login has a hard time limit; using Claude does not extend it
//! (https://code.claude.com/docs/en/authentication, "Check when a stored login
//! ends"). `claude auth status --text` (2.1.318+) names two dates:
//!
//! ```text
//! Sign-in ends: between 2026-11-20 and 2026-11-23 (2026-11-23T17:04:11.000Z)
//! ```
//!
//! The docs say to sign in before the earlier one. `loginExpiresAt` of the
//! JSON form is the later one, so Jean reads the text form.
//!
//! `auth status` (both forms) lets the CLI renew an expired access token. To
//! stay out of the way of running `claude` processes, a login whose end is
//! known is not read again while one of the account's processes runs, except
//! after a login and right before a reminder. The end does not move while the
//! login lives, so nothing is missed. CLIs before 2.1.318 are never asked.
//!
//! The dates and the reminders already shown are in `claude-logins.json`. That
//! file holds no token and no e-mail address.

use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio::sync::Mutex;

use super::accounts::{self, ResolvedClaudeAccount};
use crate::http_server::EmitExt;

const STATE_FILE: &str = "claude-logins.json";
const UPDATED_EVENT: &str = "claude-login:updated";
const READ_TIMEOUT: Duration = Duration::from_secs(20);
/// First CLI whose `auth status` names the end of a login.
const MIN_CLI_VERSION: [u32; 3] = [2, 1, 318];

const HOUR: u64 = 60 * 60;
const DAY: u64 = 24 * HOUR;
const READ_EVERY: u64 = 6 * HOUR;
/// Near the end and when signed out, so a login in a terminal shows sooner.
const READ_EVERY_NEAR_END: u64 = HOUR;
/// A renewed token can report the same end a little differently. A new login
/// moves it by weeks.
const SAME_LOGIN_TOLERANCE: u64 = DAY;

/// How close the end of a login is. Later variants are closer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoginStage {
    FiveDays,
    OneDay,
    Expired,
}

/// What is known about one account's login. Times are unix seconds.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LoginRecord {
    checked_at: u64,
    signed_in: bool,
    /// The earlier date. `None` when the CLI only says "any day now".
    ends_from: Option<u64>,
    /// The later date. `None` when the end is not known.
    ends_by: Option<u64>,
    /// The last reminder shown for this login.
    reminded: Option<LoginStage>,
}

type Records = BTreeMap<String, LoginRecord>;

/// One answer of `claude auth status --text`.
#[derive(Debug, Clone, Copy, PartialEq)]
enum LoginRead {
    SignedOut,
    SignedIn {
        ends_from: Option<u64>,
        ends_by: Option<u64>,
    },
}

/// One account's login, for the clients.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeLogin {
    pub account_id: String,
    pub label: String,
    pub active: bool,
    /// For `auth login --email`. Only set when the CLI names the end of a
    /// login: such a CLI has the flag.
    pub email: Option<String>,
    /// Sign in before this time (unix seconds). `None` when unknown, or when
    /// the login can end any day now.
    pub ends_at: Option<u64>,
    /// The login ends at this time at the latest (unix seconds).
    pub ends_by: Option<u64>,
    /// `None` while the end is far away or not known.
    pub stage: Option<LoginStage>,
    /// The reminder to claim and show now.
    pub due: Option<LoginStage>,
    pub checked_at: u64,
}

impl LoginRecord {
    fn stage(&self, now: u64) -> Option<LoginStage> {
        let ends_by = self.ends_by?;
        if !self.signed_in || ends_by <= now {
            return Some(LoginStage::Expired);
        }
        match self.ends_from.map_or(0, |from| from.saturating_sub(now)) {
            left if left <= DAY => Some(LoginStage::OneDay),
            left if left <= 5 * DAY => Some(LoginStage::FiveDays),
            _ => None,
        }
    }

    /// The reminder to show now: each stage once per login, only the closest
    /// one, and "expired" only for the account that runs use.
    fn due(&self, active: bool, now: u64) -> Option<LoginStage> {
        self.stage(now)
            .filter(|stage| Some(*stage) > self.reminded)
            .filter(|stage| *stage != LoginStage::Expired || active)
    }

    fn needs_read(&self, claude_running: bool, now: u64) -> bool {
        if self.ends_by.is_some() && claude_running {
            return false;
        }
        let every = if !self.signed_in || self.stage(now).is_some() {
            READ_EVERY_NEAR_END
        } else {
            READ_EVERY
        };
        now.saturating_sub(self.checked_at) >= every
    }

    fn apply(&mut self, read: LoginRead, now: u64) {
        self.checked_at = now;
        match read {
            LoginRead::SignedIn { ends_from, ends_by } => {
                let same_login = matches!((self.ends_by, ends_by), (Some(old), Some(new))
                    if old.abs_diff(new) < SAME_LOGIN_TOLERANCE);
                self.signed_in = true;
                self.ends_by = ends_by;
                if same_login {
                    self.ends_from = ends_from.or(self.ends_from);
                } else {
                    self.ends_from = ends_from;
                    self.reminded = None;
                }
            }
            LoginRead::SignedOut => {
                // Signed out at or after the end: expired. Before it, the user
                // logged out: that login needs no reminder.
                let ended = self.ends_by.is_some() && self.ends_from.is_none_or(|from| from <= now);
                self.signed_in = false;
                if !ended {
                    self.ends_from = None;
                    self.ends_by = None;
                    self.reminded = None;
                }
            }
        }
    }
}

/// Parses `claude auth status --text`. The end is on a line that starts with
/// `Sign-in`; older CLIs, API keys and unknown ends have no such line.
fn parse_status(success: bool, stdout: &str) -> Result<LoginRead, String> {
    if !success {
        return if stdout.contains("Not logged in") {
            Ok(LoginRead::SignedOut)
        } else {
            Err("unexpected answer of `claude auth status`".to_string())
        };
    }
    let line = stdout
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("Sign-in"));
    let ends_by = line.and_then(|line| {
        let (_, rest) = line.rsplit_once('(')?;
        let (date, _) = rest.split_once(')')?;
        let date = chrono::DateTime::parse_from_rfc3339(date).ok()?;
        u64::try_from(date.timestamp()).ok()
    });
    // The CLI prints UTC days. The start of the day is the safe reading.
    let ends_from = line.and_then(|line| {
        let (_, rest) = line.split_once("between ")?;
        let date = chrono::NaiveDate::parse_from_str(rest.get(..10)?, "%Y-%m-%d").ok()?;
        u64::try_from(date.and_hms_opt(0, 0, 0)?.and_utc().timestamp()).ok()
    });
    Ok(LoginRead::SignedIn {
        ends_from: ends_from.filter(|_| ends_by.is_some()),
        ends_by,
    })
}

async fn read_login(cli: &Path, account: &ResolvedClaudeAccount) -> Result<LoginRead, String> {
    let mut cmd = crate::platform::wsl_aware_command(&cli.to_string_lossy(), None);
    cmd.args(["auth", "status", "--text"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    account.apply_env(&mut cmd);
    let mut cmd = tokio::process::Command::from(cmd);
    cmd.kill_on_drop(true);
    let output = tokio::time::timeout(READ_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "`claude auth status` timed out".to_string())?
        .map_err(|e| format!("could not run `claude auth status`: {e}"))?;
    parse_status(
        output.status.success(),
        &String::from_utf8_lossy(&output.stdout),
    )
}

fn load_records(path: &Path) -> Records {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_records(path: &Path, records: &Records) -> Result<(), String> {
    let text = serde_json::to_string_pretty(records).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("Failed to write {STATE_FILE}: {e}"))
}

/// Reads the login of each account in `accounts`, one at a time. A failed read keeps
/// what is known and waits for the next turn.
async fn read_into<F, Fut>(
    records: &mut Records,
    accounts: &[ResolvedClaudeAccount],
    now: u64,
    read: F,
) where
    F: Fn(ResolvedClaudeAccount) -> Fut,
    Fut: Future<Output = Result<LoginRead, String>>,
{
    for account in accounts {
        let record = records.entry(account.id.clone()).or_default();
        match read(account.clone()).await {
            Ok(answer) => record.apply(answer, now),
            Err(e) => {
                log::debug!("Login end of Claude account {} not read: {e}", account.id);
                record.checked_at = now;
            }
        }
    }
}

fn supports_login_end(version: Option<&str>) -> bool {
    let parts: Vec<u32> = version
        .unwrap_or_default()
        .split('.')
        .map_while(|part| part.parse().ok())
        .collect();
    parts.as_slice() >= MIN_CLI_VERSION.as_slice()
}

/// The CLI to ask, or `None` when it is missing or too old.
async fn login_end_cli(app: &AppHandle) -> Option<PathBuf> {
    let status = super::check_claude_cli_installed(app.clone()).await.ok()?;
    if !supports_login_end(status.version.as_deref()) {
        return None;
    }
    status.path.map(PathBuf::from)
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(STATE_FILE))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// One reader at a time: no two CLI calls for one account, and a reminder can
/// be claimed only once.
static LOCK: Mutex<()> = Mutex::const_new(());

/// Reads `accounts`. Without a CLI that can tell, what is known stays.
async fn refresh(app: &AppHandle, records: &mut Records, accounts: &[ResolvedClaudeAccount]) {
    if accounts.is_empty() {
        return;
    }
    let cli = login_end_cli(app).await;
    read_into(records, accounts, now_secs(), |account| {
        let cli = cli.clone();
        async move {
            match cli {
                Some(cli) => read_login(&cli, &account).await,
                None => Err("Claude CLI missing or older than 2.1.318".to_string()),
            }
        }
    })
    .await;
}

fn snapshot(prefs: &crate::AppPreferences, records: &Records, now: u64) -> Vec<ClaudeLogin> {
    let active_id = accounts::active_account(prefs).id;
    accounts::all_accounts(prefs)
        .into_iter()
        .map(|account| {
            let record = records.get(&account.id).cloned().unwrap_or_default();
            let active = account.id == active_id;
            ClaudeLogin {
                active,
                email: record.ends_by.and_then(|_| {
                    super::commands::read_claude_account_email(account.config_dir.as_deref())
                }),
                ends_at: record.ends_from.filter(|from| *from > now),
                ends_by: record.ends_by,
                stage: record.stage(now),
                due: record.due(active, now),
                checked_at: record.checked_at,
                account_id: account.id,
                label: account.label,
            }
        })
        .collect()
}

/// Drops accounts that are gone, saves, and tells every client when a login
/// changed.
fn finish(
    app: &AppHandle,
    path: &Path,
    prefs: &crate::AppPreferences,
    before: &Records,
    mut records: Records,
) -> Result<Vec<ClaudeLogin>, String> {
    let known = accounts::all_accounts(prefs);
    records.retain(|id, _| known.iter().any(|account| account.id == *id));
    let logins = snapshot(prefs, &records, now_secs());
    if records == *before {
        return Ok(logins);
    }
    save_records(path, &records)?;
    let without_check_time = |records: &Records| {
        let mut records = records.clone();
        records
            .values_mut()
            .for_each(|record| record.checked_at = 0);
        records
    };
    if without_check_time(&records) != without_check_time(before) {
        if let Err(e) = app.emit_all(UPDATED_EVENT, &logins) {
            log::warn!("Failed to emit {UPDATED_EVENT}: {e}");
        }
    }
    Ok(logins)
}

/// The login of every account, root first. Reads only what is old; with
/// `force` (after a login) every account.
pub async fn get_claude_logins(app: AppHandle, force: bool) -> Result<Vec<ClaudeLogin>, String> {
    let _guard = LOCK.lock().await;
    let path = state_path(&app)?;
    let prefs = crate::load_preferences_sync(&app).unwrap_or_default();
    let before = load_records(&path);
    let mut records = before.clone();
    let now = now_secs();
    let stale: Vec<_> = accounts::all_accounts(&prefs)
        .into_iter()
        .filter(|account| {
            let running = || {
                account
                    .config_path()
                    .is_some_and(|dir| super::usage_renew::claude_running(&dir))
            };
            force
                || records
                    .get(&account.id)
                    .is_none_or(|record| record.needs_read(running(), now))
        })
        .collect();
    refresh(&app, &mut records, &stale).await;
    finish(&app, &path, &prefs, &before, records)
}

/// Claims the due reminder of an account. Only the first client gets it, also
/// after a restart. The login is read again first, so a sign-in that happened
/// in a terminal stops the reminder.
pub async fn claim_claude_login_reminder(
    app: AppHandle,
    account_id: String,
) -> Result<Option<ClaudeLogin>, String> {
    let _guard = LOCK.lock().await;
    let path = state_path(&app)?;
    let prefs = crate::load_preferences_sync(&app).unwrap_or_default();
    let Some(account) = accounts::all_accounts(&prefs)
        .into_iter()
        .find(|account| account.id == account_id)
    else {
        return Ok(None);
    };
    let active = accounts::active_account(&prefs).id == account_id;
    let before = load_records(&path);
    let is_due = |records: &Records| {
        records
            .get(&account_id)
            .and_then(|record| record.due(active, now_secs()))
    };
    if is_due(&before).is_none() {
        return Ok(None);
    }
    let mut records = before.clone();
    refresh(&app, &mut records, &[account]).await;
    let due = is_due(&records);
    if let (Some(stage), Some(record)) = (due, records.get_mut(&account_id)) {
        record.reminded = Some(stage);
    }
    let logins = finish(&app, &path, &prefs, &before, records)?;
    Ok(due.and_then(|stage| {
        logins
            .into_iter()
            .find(|login| login.account_id == account_id)
            .map(|login| ClaudeLogin {
                due: Some(stage),
                ..login
            })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 2026-11-01T00:00:00Z
    const NOW: u64 = 1_793_491_200;

    fn signed_in(from: Option<u64>, by: u64) -> LoginRead {
        LoginRead::SignedIn {
            ends_from: from,
            ends_by: Some(by),
        }
    }

    fn login(from: u64, by: u64) -> LoginRecord {
        let mut record = LoginRecord::default();
        record.apply(signed_in(Some(from), by), NOW);
        record
    }

    /// What a claim does with a due reminder.
    fn remind(record: &mut LoginRecord, active: bool, now: u64) -> Option<LoginStage> {
        let due = record.due(active, now);
        record.reminded = due.or(record.reminded);
        due
    }

    #[test]
    fn parses_the_range_and_takes_the_earlier_date() {
        let text = "Login method: Claude Max account\nSign-in ends: between 2026-11-20 and 2026-11-23 (2026-11-23T17:04:11.000Z)\n";
        assert_eq!(
            parse_status(true, text),
            // 2026-11-20T00:00:00Z and 2026-11-23T17:04:11Z
            Ok(signed_in(Some(1_795_132_800), 1_795_453_451))
        );
    }

    #[test]
    fn parses_any_day_now_and_may_have_ended() {
        assert_eq!(
            parse_status(
                true,
                "Sign-in ends: any day now, by 2026-11-23 (2026-11-23T17:04:11.000Z)"
            ),
            Ok(signed_in(None, 1_795_453_451))
        );
        assert_eq!(
            parse_status(
                true,
                "Sign-in may have ended: between 2026-11-20 and 2026-11-23 (2026-11-23T17:04:11.000Z)"
            ),
            Ok(signed_in(Some(1_795_132_800), 1_795_453_451))
        );
    }

    #[test]
    fn an_old_cli_or_a_changed_text_gives_no_date_and_no_error() {
        let unknown = Ok(LoginRead::SignedIn {
            ends_from: None,
            ends_by: None,
        });
        assert_eq!(parse_status(true, "Login method: Claude Max"), unknown);
        assert_eq!(parse_status(true, "Sign-in ends: some day"), unknown);
        assert_eq!(parse_status(true, "Sign-in ends: between é"), unknown);
        assert_eq!(
            parse_status(false, "Not logged in. Run claude auth login\n"),
            Ok(LoginRead::SignedOut)
        );
        assert!(parse_status(false, "error: unknown option '--text'").is_err());

        assert!(supports_login_end(Some("2.1.318")));
        assert!(supports_login_end(Some("2.2.0")));
        assert!(!supports_login_end(Some("2.1.317")));
        assert!(!supports_login_end(Some("1.0.400")));
        assert!(!supports_login_end(None));

        let mut record = LoginRecord::default();
        record.apply(unknown.unwrap(), NOW);
        assert_eq!(record.stage(NOW), None);
        assert_eq!(record.due(true, NOW + 90 * DAY), None);
    }

    #[test]
    fn reminds_once_per_stage_before_the_earlier_date() {
        let (from, by) = (NOW + 20 * DAY, NOW + 23 * DAY);
        let mut record = login(from, by);
        assert_eq!(remind(&mut record, true, NOW), None);
        assert_eq!(remind(&mut record, true, from - 5 * DAY - 1), None);

        let at = from - 5 * DAY;
        assert_eq!(remind(&mut record, true, at), Some(LoginStage::FiveDays));
        assert_eq!(remind(&mut record, true, at + DAY), None);
        let at = from - DAY;
        assert_eq!(remind(&mut record, true, at), Some(LoginStage::OneDay));
        // "Any day now": the same stage, no second reminder.
        assert_eq!(remind(&mut record, true, from + DAY), None);
        assert_eq!(remind(&mut record, true, by), Some(LoginStage::Expired));
        assert_eq!(remind(&mut record, true, by + 30 * DAY), None);
    }

    #[test]
    fn a_late_start_shows_only_the_closest_stage() {
        let mut record = login(NOW + 20 * DAY, NOW + 23 * DAY);
        let now = NOW + 20 * DAY;
        assert_eq!(remind(&mut record, true, now), Some(LoginStage::OneDay));
        assert_eq!(remind(&mut record, true, now), None);
    }

    #[test]
    fn an_expired_login_reminds_only_for_the_active_account() {
        let mut record = login(NOW + 2 * DAY, NOW + 5 * DAY);
        // Before the end every account reminds.
        assert_eq!(remind(&mut record, false, NOW), Some(LoginStage::FiveDays));
        let now = NOW + 6 * DAY;
        assert_eq!(remind(&mut record, false, now), None);
        assert_eq!(record.stage(now), Some(LoginStage::Expired));
        // Made active later: now its runs fail.
        assert_eq!(remind(&mut record, true, now), Some(LoginStage::Expired));
    }

    #[test]
    fn a_new_login_resets_the_reminders_and_a_renewed_token_does_not() {
        let mut record = login(NOW + 2 * DAY, NOW + 5 * DAY);
        assert!(remind(&mut record, true, NOW).is_some());

        record.apply(signed_in(Some(NOW + 2 * DAY), NOW + 5 * DAY + 90), NOW);
        assert_eq!(record.due(true, NOW), None);

        record.apply(signed_in(Some(NOW + 25 * DAY), NOW + 28 * DAY), NOW);
        assert_eq!(record.stage(NOW), None);
        assert_eq!(record.reminded, None);
        assert_eq!(record.due(true, NOW + 21 * DAY), Some(LoginStage::FiveDays));
    }

    #[test]
    fn signed_out_is_expired_only_after_the_end() {
        let mut record = login(NOW + 2 * DAY, NOW + 5 * DAY);
        record.apply(LoginRead::SignedOut, NOW + 3 * DAY);
        assert_eq!(record.stage(NOW + 3 * DAY), Some(LoginStage::Expired));

        // A logout by the user, weeks before the end.
        let mut record = login(NOW + 20 * DAY, NOW + 23 * DAY);
        record.apply(LoginRead::SignedOut, NOW);
        assert_eq!(record.stage(NOW + 30 * DAY), None);
        // Never signed in.
        let mut record = LoginRecord::default();
        record.apply(LoginRead::SignedOut, NOW);
        assert_eq!(record.stage(NOW), None);
    }

    #[test]
    fn reads_seldom_and_not_beside_a_running_claude() {
        let record = login(NOW + 20 * DAY, NOW + 23 * DAY);
        assert!(!record.needs_read(false, NOW + 5 * HOUR));
        assert!(record.needs_read(false, NOW + 6 * HOUR));
        assert!(!record.needs_read(true, NOW + 10 * DAY));
        // Near the end: each hour.
        let record = login(NOW + 2 * DAY, NOW + 5 * DAY);
        assert!(record.needs_read(false, NOW + HOUR));
        // Never read: also beside a running process, or no date would show.
        assert!(LoginRecord::default().needs_read(true, NOW));
    }

    fn account(id: &str, dir: Option<&Path>) -> ResolvedClaudeAccount {
        ResolvedClaudeAccount {
            id: id.to_string(),
            label: id.to_string(),
            config_dir: dir.map(|dir| dir.to_string_lossy().to_string()),
        }
    }

    #[tokio::test]
    async fn a_failed_read_keeps_the_date_and_the_state_survives_a_restart() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join(STATE_FILE);
        let mut records = Records::new();
        records.insert("root".into(), login(NOW + 2 * DAY, NOW + 5 * DAY));
        remind(records.get_mut("root").unwrap(), true, NOW);

        read_into(&mut records, &[account("root", None)], NOW + 9, |_| async {
            Err("timed out".to_string())
        })
        .await;
        assert_eq!(records["root"].ends_by, Some(NOW + 5 * DAY));
        assert_eq!(records["root"].checked_at, NOW + 9);

        save_records(&path, &records).unwrap();
        let loaded = load_records(&path);
        assert_eq!(loaded, records);
        assert_eq!(loaded["root"].due(true, NOW), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn asks_the_cli_under_the_config_folder_of_the_account() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("claude");
        std::fs::write(
            &cli,
            "#!/bin/sh\necho \"$*\" > \"$CLAUDE_CONFIG_DIR/args\"\necho 'Sign-in ends: between 2026-11-20 and 2026-11-23 (2026-11-23T17:04:11.000Z)'\n",
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();

        let read = read_login(&cli, &account("acc", Some(temp.path()))).await;
        assert_eq!(read, Ok(signed_in(Some(1_795_132_800), 1_795_453_451)));
        let args = std::fs::read_to_string(temp.path().join("args")).unwrap();
        assert_eq!(args.trim(), "auth status --text");
    }
}
