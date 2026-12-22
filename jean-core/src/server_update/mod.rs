//! Host self-update for Web Access / remote clients (user-triggered only).
//!
//! Web Access clients call `check_server_update` / `apply_server_update`.
//! There is no background install — the operator must confirm via UI.
//!
//! Two host channels:
//! - **Server** (`JEAN_HEADLESS=1`): fetch `server-latest.json` → download arch
//!   tarball → verify SHA-256 → atomic binary replace → systemd restart or re-exec.
//!   Containers are skipped — the binary there belongs to the container.
//! - **Desktop** (native Jean hosting Web Access): fetch desktop `latest.json`
//!   and report availability. Apply emits `host:install-desktop-update` so the
//!   native shell runs Tauri's updater (web clients cannot install installers).

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tar::Archive;
use tauri::AppHandle;

use crate::http_server::EmitExt;

mod diagnosis;
pub use diagnosis::diagnose_update_check;

const MANIFEST_URL: &str = crate::brand::SERVER_MANIFEST_URL;
/// The feed the desktop shell's native updater reads (`plugins.updater` in
/// its Tauri config). Set once at startup; see [`set_desktop_release_feed`].
static DESKTOP_RELEASE_FEED: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Record the release feed of the running desktop build, so the Web Access
/// check reads the same feed as the native updater. Safe to call more than
/// once; the first value wins.
pub fn set_desktop_release_feed(url: impl Into<String>) {
    let _ = DESKTOP_RELEASE_FEED.set(url.into());
}

/// The desktop release feed: the one the native updater reads when the shell
/// reported it, otherwise Splitkick's.
fn desktop_manifest_url(configured: Option<&str>) -> &str {
    configured.unwrap_or(crate::brand::DESKTOP_MANIFEST_URL)
}
const USER_AGENT: &str = "splitkick-server-updater";
const RESTART_GRACE: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformAsset {
    pub url: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerUpdateManifest {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub pub_date: Option<String>,
    pub platforms: HashMap<String, PlatformAsset>,
}

/// Which host update channel produced the status.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum HostUpdateChannel {
    /// Headless `splitkick-server` binary (server-latest.json).
    #[default]
    Server,
    /// Desktop Jean hosting Web Access (latest.json + native Tauri install).
    Desktop,
}

/// How far the host desktop shell has got with a remotely requested install.
///
/// A Web Access client cannot run an installer, so it asks the host to. The
/// host then downloads in its own process, which takes minutes and can fail —
/// without this the remote client had to guess, reported "installed" straight
/// away, and re-offered the same version on the next check.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum HostInstallPhase {
    /// Nothing requested, or the host finished updating.
    #[default]
    Idle,
    /// Asked, host shell has not started downloading yet.
    Requested,
    /// Tauri updater (desktop) or this process (server) downloads the update.
    Downloading,
    /// Server only: verified download is being written over the binary.
    Installing,
    /// Installed on the host; it must relaunch to apply. The user confirms
    /// that from the remote client — nobody is sitting at the host.
    Ready,
    /// The host restarts into the new version. Clients see the socket drop,
    /// reconnect and read the new version with `check_server_update`.
    Restarting,
    /// The host install failed; `message` carries the reason.
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct HostInstallState {
    pub phase: HostInstallPhase,
    pub version: Option<String>,
    pub message: Option<String>,
}

static HOST_INSTALL: std::sync::Mutex<Option<HostInstallState>> = std::sync::Mutex::new(None);

fn host_install_state() -> HostInstallState {
    HOST_INSTALL
        .lock()
        .ok()
        .and_then(|state| state.clone())
        .unwrap_or_default()
}

fn set_host_install_state(state: HostInstallState) {
    if let Ok(mut current) = HOST_INSTALL.lock() {
        *current = Some(state);
    }
}

/// Record how the host install is going and tell every connected client.
///
/// Called by the host desktop shell around its Tauri updater run, and by the
/// headless server around its own install. The phase is also returned by
/// `check_server_update`, so a client that missed the event (socket down)
/// reads it again (#195).
pub fn report_host_update_state(
    app: &AppHandle,
    phase: HostInstallPhase,
    version: Option<String>,
    message: Option<String>,
) -> Result<(), String> {
    let state = HostInstallState {
        phase,
        version,
        message,
    };
    set_host_install_state(state.clone());
    app.emit_all("host:update-state", &state)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerUpdateStatus {
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    /// False in containers, when the binary is not writable, or when only the
    /// native desktop shell can install (still true when desktop can be asked).
    pub can_update: bool,
    pub reason: Option<String>,
    #[serde(default)]
    pub channel: HostUpdateChannel,
    /// Progress of a remotely requested install, on both channels.
    #[serde(default)]
    pub host_install: HostInstallState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerUpdateApplyResult {
    pub success: bool,
    pub version: String,
    pub message: String,
    pub restart_scheduled: bool,
}

/// Desktop updater manifest (`latest.json`) — version check only.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct DesktopUpdateManifest {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
}

/// Check GitHub for a newer host release. Does not install anything.
///
/// Headless hosts use `server-latest.json`. Desktop hosts (Web Access on the
/// native app, including macOS/Windows) use desktop `latest.json` so web
/// clients can show the same update badge/modal as the native shell.
pub async fn check_server_update(_app: &AppHandle) -> Result<ServerUpdateStatus, String> {
    if is_headless_host() {
        check_headless_server_update().await
    } else {
        check_desktop_host_update().await
    }
}

async fn check_headless_server_update() -> Result<ServerUpdateStatus, String> {
    // Must use the host binary version (splitkick-server), not jean-core's crate version.
    let current_version = crate::app_version().to_string();
    let eligibility = update_eligibility();
    if let Some(reason) = &eligibility.block_reason {
        if eligibility.hard_block {
            return Ok(ServerUpdateStatus {
                update_available: false,
                current_version,
                latest_version: None,
                notes: None,
                can_update: false,
                reason: Some(reason.clone()),
                channel: HostUpdateChannel::Server,
                host_install: HostInstallState::default(),
            });
        }
    }

    let manifest = fetch_manifest(MANIFEST_URL).await?;
    let latest = normalize_version(&manifest.version);
    let available = is_newer_version(&latest, &current_version);

    let mut can_update = eligibility.can_update;
    let mut reason = eligibility.block_reason;
    if available {
        let platform = current_platform_key()?;
        if !manifest.platforms.contains_key(platform) {
            can_update = false;
            reason = Some(format!(
                "No update asset for platform '{platform}' in server-latest.json"
            ));
        }
    }

    if !available {
        set_host_install_state(HostInstallState::default());
    }

    Ok(ServerUpdateStatus {
        update_available: available,
        current_version,
        latest_version: Some(latest),
        notes: manifest.notes,
        can_update,
        reason,
        channel: HostUpdateChannel::Server,
        host_install: host_install_state(),
    })
}

async fn check_desktop_host_update() -> Result<ServerUpdateStatus, String> {
    // The released version, as the native updater sees it — the Splitkick
    // version is not in the Cargo version.
    let current_version = crate::release_version().to_string();
    let manifest = fetch_desktop_manifest(desktop_manifest_url(
        DESKTOP_RELEASE_FEED.get().map(String::as_str),
    ))
    .await?;
    let latest = normalize_version(&manifest.version);
    let available = is_newer_version(&latest, &current_version);

    // The host caught up (it relaunched into the new build), so a leftover
    // "ready to restart" phase would keep the remote badge alive forever.
    if !available {
        set_host_install_state(HostInstallState::default());
    }

    Ok(ServerUpdateStatus {
        update_available: available,
        current_version,
        latest_version: Some(latest),
        notes: manifest.notes.filter(|n| !n.trim().is_empty()),
        // Install is performed by the native shell via host:install-desktop-update.
        can_update: available,
        reason: if available {
            Some("Install runs on the host Splitkick desktop app (native updater)".to_string())
        } else {
            None
        },
        channel: HostUpdateChannel::Desktop,
        host_install: host_install_state(),
    })
}

/// Download, verify, install, and schedule restart. Must be invoked by the user.
///
/// On desktop hosts, asks the native shell to run Tauri's updater instead of
/// replacing the binary in-process.
pub async fn apply_server_update(app: AppHandle) -> Result<ServerUpdateApplyResult, String> {
    if !is_headless_host() {
        return apply_desktop_host_update(app).await;
    }

    let eligibility = update_eligibility();
    if !eligibility.can_update {
        return Err(eligibility
            .block_reason
            .unwrap_or_else(|| "Server update is not available on this host".to_string()));
    }

    let running = crate::chat::registry::get_running_sessions();
    if !running.is_empty() {
        return Err(format!(
            "Cannot update the Splitkick server while {} session{} running. Stop active sessions first.",
            running.len(),
            if running.len() == 1 { " is" } else { "s are" }
        ));
    }

    let manifest = fetch_manifest(MANIFEST_URL).await?;
    let latest = normalize_version(&manifest.version);
    let current = crate::app_version();
    if !is_newer_version(&latest, current) {
        return Ok(ServerUpdateApplyResult {
            success: true,
            version: current.to_string(),
            message: "Already running the latest version".to_string(),
            restart_scheduled: false,
        });
    }

    let platform = current_platform_key()?;
    let asset = manifest.platforms.get(platform).ok_or_else(|| {
        format!("No update asset for platform '{platform}' in server-latest.json")
    })?;

    // Clients render these phases; a failure is reported too, so a client
    // that only reconnects later still learns what happened (#195).
    let report = |phase: HostInstallPhase, message: Option<String>| {
        let _ = report_host_update_state(&app, phase, Some(latest.clone()), message);
    };
    report(HostInstallPhase::Downloading, None);
    let installed = async {
        let archive = download_bytes(&asset.url).await?;
        verify_sha256(&archive, &asset.sha256)?;
        report(HostInstallPhase::Installing, None);
        let binary = extract_server_binary(&archive)?;
        install_binary_atomically(&binary)
    }
    .await;
    if let Err(error) = installed {
        report(HostInstallPhase::Failed, Some(error.clone()));
        return Err(error);
    }
    report(HostInstallPhase::Restarting, None);

    schedule_restart();

    Ok(ServerUpdateApplyResult {
        success: true,
        version: latest.clone(),
        message: format!("Installed Splitkick server {latest}; restart scheduled"),
        restart_scheduled: true,
    })
}

async fn apply_desktop_host_update(app: AppHandle) -> Result<ServerUpdateApplyResult, String> {
    // Guards both halves: the download replaces the app bundle and the restart
    // kills the running CLIs, so neither may run over a busy host. The remote
    // client reports this and keeps its offer — an update is never forced.
    let running = crate::chat::registry::get_running_sessions();
    if !running.is_empty() {
        return Err(format!(
            "Cannot update the host Splitkick while {} session{} running on it. Stop them first.",
            running.len(),
            if running.len() == 1 { " is" } else { "s are" }
        ));
    }

    // Second press once the host finished downloading: the remote client is
    // where the user is, so it — not the host — confirms the relaunch.
    let pending = host_install_state();
    if pending.phase == HostInstallPhase::Ready {
        let version = pending
            .version
            .clone()
            .unwrap_or_else(|| crate::release_version().to_string());
        report_host_update_state(
            &app,
            HostInstallPhase::Restarting,
            Some(version.clone()),
            None,
        )?;
        app.emit_all(
            "host:relaunch-after-update",
            &serde_json::json!({ "version": version }),
        )?;
        return Ok(ServerUpdateApplyResult {
            success: true,
            version: version.clone(),
            message: format!("Restarting the host to apply {version}"),
            restart_scheduled: true,
        });
    }

    let status = check_desktop_host_update().await?;
    let latest = status
        .latest_version
        .clone()
        .unwrap_or_else(|| crate::app_version().to_string());

    if !status.update_available {
        set_host_install_state(HostInstallState::default());
        return Ok(ServerUpdateApplyResult {
            success: true,
            version: status.current_version,
            message: "Already running the latest version".to_string(),
            restart_scheduled: false,
        });
    }

    // The shell installs and reports back through `report_host_update_state`:
    // Sparkle on macOS (src-tauri/src/sparkle.rs), else App.tsx with
    // @tauri-apps/plugin-updater.
    report_host_update_state(
        &app,
        HostInstallPhase::Requested,
        Some(latest.clone()),
        None,
    )?;
    app.emit_all(
        "host:install-desktop-update",
        &serde_json::json!({ "version": latest }),
    )?;

    Ok(ServerUpdateApplyResult {
        success: true,
        version: latest.clone(),
        message: format!(
            "Update {latest} requested on the host desktop app; it will download and install there"
        ),
        restart_scheduled: false,
    })
}

/// True when running the headless `splitkick-server` binary (`JEAN_HEADLESS=1`).
pub(crate) fn is_headless_host() -> bool {
    match std::env::var("JEAN_HEADLESS") {
        Ok(value) => {
            let v = value.trim();
            v == "1" || v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("yes")
        }
        Err(_) => false,
    }
}

async fn fetch_manifest(url: &str) -> Result<ServerUpdateManifest, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch server update manifest: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Failed to fetch server update manifest: HTTP {}",
            response.status()
        ));
    }

    response
        .json::<ServerUpdateManifest>()
        .await
        .map_err(|e| format!("Invalid server update manifest: {e}"))
}

async fn fetch_desktop_manifest(url: &str) -> Result<DesktopUpdateManifest, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch desktop update manifest: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Failed to fetch desktop update manifest: HTTP {}",
            response.status()
        ));
    }

    response
        .json::<DesktopUpdateManifest>()
        .await
        .map_err(|e| format!("Invalid desktop update manifest: {e}"))
}

async fn download_bytes(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to download server update: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Failed to download server update: HTTP {}",
            response.status()
        ));
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read server update bytes: {e}"))?;
    Ok(bytes.to_vec())
}

fn verify_sha256(data: &[u8], expected: &str) -> Result<(), String> {
    let expected = expected.trim().to_lowercase();
    // Accept "hash  filename" lines from shasum -a 256
    let expected_hash = expected
        .split_whitespace()
        .next()
        .unwrap_or(&expected)
        .to_string();

    let actual = format!("{:x}", Sha256::digest(data));
    if actual != expected_hash {
        return Err(format!(
            "Server update checksum mismatch (expected {expected_hash}, got {actual})"
        ));
    }
    Ok(())
}

fn extract_server_binary(archive_content: &[u8]) -> Result<Vec<u8>, String> {
    let cursor = Cursor::new(archive_content);
    let decoder = GzDecoder::new(cursor);
    let mut archive = Archive::new(decoder);

    for entry in archive
        .entries()
        .map_err(|e| format!("Failed to read server update tar entries: {e}"))?
    {
        let mut entry =
            entry.map_err(|e| format!("Failed to read server update tar entry: {e}"))?;
        if entry.header().entry_type().is_dir() {
            continue;
        }
        let path = entry
            .path()
            .map_err(|e| format!("Failed to read tar entry path: {e}"))?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        if is_server_binary_name(name) {
            let mut data = Vec::new();
            entry
                .read_to_end(&mut data)
                .map_err(|e| format!("Failed to read {SERVER_BINARY} from archive: {e}"))?;
            if data.is_empty() {
                return Err(format!("Extracted {SERVER_BINARY} binary is empty"));
            }
            return Ok(data);
        }
    }

    Err(format!(
        "{SERVER_BINARY} binary not found inside update archive"
    ))
}

const SERVER_BINARY: &str = crate::brand::SERVER_BINARY_NAME;

/// Release assets hold `splitkick-server-linux-amd64` / `-arm64`; a local
/// build is plain `splitkick-server`. Upstream's `jean-server` never matches,
/// so a Jean tarball can not replace a Splitkick server.
fn is_server_binary_name(name: &str) -> bool {
    name == SERVER_BINARY
        || name
            .strip_prefix(SERVER_BINARY)
            .is_some_and(|rest| rest.starts_with("-linux-"))
}

fn install_binary_atomically(binary: &[u8]) -> Result<(), String> {
    let target = current_executable_path()?;
    let parent = target
        .parent()
        .ok_or_else(|| "Cannot determine install directory for the Splitkick server".to_string())?;

    let temp = parent.join(format!(
        "{}.new-{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(SERVER_BINARY),
        std::process::id()
    ));

    if let Err(error) = std::fs::write(&temp, binary) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Failed to write update binary: {error}"));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&temp)
            .map_err(|e| format!("Failed to read temp binary metadata: {e}"))?
            .permissions();
        perms.set_mode(0o755);
        if let Err(error) = std::fs::set_permissions(&temp, perms) {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("Failed to set update binary permissions: {error}"));
        }
    }

    if let Err(error) = std::fs::rename(&temp, &target) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!(
            "Failed to replace {SERVER_BINARY} binary at {}: {error}",
            target.display()
        ));
    }

    Ok(())
}

fn schedule_restart() {
    tokio::spawn(async {
        tokio::time::sleep(RESTART_GRACE).await;
        if let Err(error) = restart_server_process() {
            log::error!("Failed to restart {SERVER_BINARY} after update: {error}");
            // Last resort: exit and hope a process supervisor restarts us.
            std::process::exit(0);
        }
    });
}

fn restart_server_process() -> Result<(), String> {
    if try_systemd_restart() {
        // Current process will be stopped by systemd shortly.
        std::process::exit(0);
    }

    let exe = current_executable_path()?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut command = std::process::Command::new(&exe);
    command.args(&args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let error = command.exec();
        Err(format!("Failed to re-exec {SERVER_BINARY}: {error}"))
    }
    #[cfg(not(unix))]
    {
        command
            .spawn()
            .map_err(|e| format!("Failed to spawn updated {SERVER_BINARY}: {e}"))?;
        std::process::exit(0);
    }
}

fn try_systemd_restart() -> bool {
    let service = ["SPLITKICK_SERVER_SERVICE", "JEAN_SERVER_SERVICE"]
        .iter()
        .find_map(|key| std::env::var(key).ok())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| crate::brand::SERVER_SERVICE_NAME.to_string());

    let show = std::process::Command::new("systemctl")
        .args(["show", "--property=LoadState", "--value", &service])
        .output();

    let Ok(output) = show else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let load_state = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if load_state != "loaded" {
        return false;
    }

    let restart = std::process::Command::new("systemctl")
        .args(["restart", "--no-block", &service])
        .status();

    matches!(restart, Ok(status) if status.success())
}

#[derive(Debug, Clone)]
struct Eligibility {
    can_update: bool,
    hard_block: bool,
    block_reason: Option<String>,
}

/// Pre-release servers (`1.0.0-pre.N`) do not update themselves.
///
/// `server-latest.json` sits on the GitHub release that `releases/latest`
/// points to, and that is always the desktop release: GitHub never marks a
/// pre-release as latest. A pre-release server is updated with the installer.
fn prerelease_update_block(version: &str) -> Option<String> {
    let version = normalize_version(version);
    split_version(&version).1.map(|_| {
        format!(
            "Pre-release server {version} does not update itself. Update it with the \
             installer: install-splitkick-server.sh --version <new version>"
        )
    })
}

fn update_eligibility() -> Eligibility {
    if let Some(reason) = prerelease_update_block(crate::app_version()) {
        return Eligibility {
            can_update: false,
            hard_block: true,
            block_reason: Some(reason),
        };
    }

    if !cfg!(target_os = "linux") {
        return Eligibility {
            can_update: false,
            hard_block: true,
            block_reason: Some("Server update is only supported on Linux".to_string()),
        };
    }

    if is_containerized() {
        return Eligibility {
            can_update: false,
            hard_block: true,
            block_reason: Some(
                "Running in a container; replace the binary in the container instead".to_string(),
            ),
        };
    }

    match current_executable_path() {
        Ok(path) => {
            if !path_is_writable(&path) {
                return Eligibility {
                    can_update: false,
                    hard_block: false,
                    block_reason: Some(format!(
                        "Cannot write to {SERVER_BINARY} binary at {}",
                        path.display()
                    )),
                };
            }
        }
        Err(error) => {
            return Eligibility {
                can_update: false,
                hard_block: false,
                block_reason: Some(error),
            };
        }
    }

    if current_platform_key().is_err() {
        return Eligibility {
            can_update: false,
            hard_block: true,
            block_reason: Some("Unsupported CPU architecture for server updates".to_string()),
        };
    }

    Eligibility {
        can_update: true,
        hard_block: false,
        block_reason: None,
    }
}

fn path_is_writable(path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    let probe = parent.join(format!(".jean-update-probe-{}", std::process::id()));
    match std::fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn current_executable_path() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("Failed to resolve {SERVER_BINARY} path: {e}"))
}

fn current_platform_key() -> Result<&'static str, String> {
    match std::env::consts::ARCH {
        "x86_64" => Ok("linux-amd64"),
        "aarch64" => Ok("linux-arm64"),
        other => Err(format!(
            "Unsupported architecture for server updates: {other}"
        )),
    }
}

fn is_containerized() -> bool {
    if Path::new("/.dockerenv").exists() {
        return true;
    }
    if std::env::var_os("container").is_some() {
        return true;
    }
    if let Ok(cgroup) = std::fs::read_to_string("/proc/1/cgroup") {
        if cgroup.contains("docker")
            || cgroup.contains("containerd")
            || cgroup.contains("kubepods")
            || cgroup.contains("podman")
        {
            return true;
        }
    }
    false
}

fn normalize_version(version: &str) -> String {
    version.trim().trim_start_matches('v').to_string()
}

fn is_newer_version(candidate: &str, current: &str) -> bool {
    compare_versions(candidate, current) > 0
}

/// Compare two versions with semver precedence, including the prerelease.
///
/// The prerelease part matters for JeanZ: its builds are `0.1.73-z.11`,
/// `0.1.73-z.12`, … on the same upstream version, so ignoring everything after
/// `-` made every JeanZ build look equal and hid real updates. The rules are
/// semver's: a version with a prerelease sorts below the same version without
/// one; identifiers compare numerically when both are numbers, as ASCII
/// otherwise, and a number sorts below text. Build metadata (`+…`) is ignored.
fn compare_versions(a: &str, b: &str) -> i32 {
    let (a_main, a_pre) = split_version(a);
    let (b_main, b_pre) = split_version(b);

    let len = a_main.len().max(b_main.len());
    for i in 0..len {
        let av = a_main.get(i).copied().unwrap_or(0);
        let bv = b_main.get(i).copied().unwrap_or(0);
        if av != bv {
            return if av > bv { 1 } else { -1 };
        }
    }

    match (a_pre, b_pre) {
        (None, None) => 0,
        (None, Some(_)) => 1,
        (Some(_), None) => -1,
        (Some(a_pre), Some(b_pre)) => compare_prerelease(&a_pre, &b_pre),
    }
}

fn compare_prerelease(a: &str, b: &str) -> i32 {
    let mut a_ids = a.split('.');
    let mut b_ids = b.split('.');
    loop {
        let ordering = match (a_ids.next(), b_ids.next()) {
            (None, None) => return 0,
            (None, Some(_)) => return -1,
            (Some(_), None) => return 1,
            (Some(x), Some(y)) => match (x.parse::<u64>(), y.parse::<u64>()) {
                (Ok(xn), Ok(yn)) => xn.cmp(&yn),
                (Ok(_), Err(_)) => std::cmp::Ordering::Less,
                (Err(_), Ok(_)) => std::cmp::Ordering::Greater,
                (Err(_), Err(_)) => x.cmp(y),
            },
        };
        match ordering {
            std::cmp::Ordering::Less => return -1,
            std::cmp::Ordering::Greater => return 1,
            std::cmp::Ordering::Equal => {}
        }
    }
}

/// Numeric core and optional prerelease of a version string.
fn split_version(version: &str) -> (Vec<u32>, Option<String>) {
    let cleaned = normalize_version(version);
    let without_build = cleaned.split('+').next().unwrap_or(&cleaned);
    let (main, pre) = match without_build.split_once('-') {
        Some((main, pre)) if !pre.is_empty() => (main, Some(pre.to_string())),
        Some((main, _)) => (main, None),
        None => (without_build, None),
    };
    let parts = main
        .split('.')
        .map(|part| part.parse::<u32>().unwrap_or(0))
        .collect();
    (parts, pre)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use tar::Builder;

    /// The remote client sends the phase as camelCase JSON; a mismatch here
    /// silently pinned the badge to "Host update" forever.
    #[test]
    fn host_install_phase_round_trips_as_camel_case() {
        let state = HostInstallState {
            phase: HostInstallPhase::Downloading,
            version: Some("0.1.73-z.15".to_string()),
            message: None,
        };
        let json = serde_json::to_string(&state).unwrap();
        assert!(json.contains("\"phase\":\"downloading\""));
        let back: HostInstallState = serde_json::from_str(&json).unwrap();
        assert_eq!(back, state);
    }

    /// The web client shows these phases as the install runs and across the
    /// restart (#195); their wire names are the client's `HostInstallPhase`.
    #[test]
    fn install_and_restart_phases_use_the_client_names() {
        for (phase, name) in [
            (HostInstallPhase::Installing, "installing"),
            (HostInstallPhase::Restarting, "restarting"),
        ] {
            assert_eq!(serde_json::to_value(phase).unwrap(), name);
        }
    }

    #[test]
    fn host_install_state_defaults_to_idle_for_older_clients() {
        let status: ServerUpdateStatus = serde_json::from_str(
            r#"{"updateAvailable":false,"currentVersion":"1.0.0","latestVersion":null,
                "notes":null,"canUpdate":false,"reason":null}"#,
        )
        .unwrap();
        assert_eq!(status.host_install.phase, HostInstallPhase::Idle);
        assert_eq!(status.channel, HostUpdateChannel::Server);
    }

    #[test]
    fn stores_and_reads_back_the_host_install_phase() {
        set_host_install_state(HostInstallState {
            phase: HostInstallPhase::Ready,
            version: Some("0.1.73-z.15".to_string()),
            message: None,
        });
        assert_eq!(host_install_state().phase, HostInstallPhase::Ready);

        // A check that finds nothing new resets it, so the badge can clear
        // after the host relaunched into the new build.
        set_host_install_state(HostInstallState::default());
        assert_eq!(host_install_state().phase, HostInstallPhase::Idle);
        assert_eq!(host_install_state().version, None);
    }

    #[test]
    fn compares_semver_versions() {
        assert!(is_newer_version("0.1.68", "0.1.67"));
        assert!(is_newer_version("v0.2.0", "0.1.99"));
        assert!(!is_newer_version("0.1.67", "0.1.67"));
        assert!(!is_newer_version("0.1.66", "0.1.67"));
    }

    #[test]
    fn orders_jeanz_builds_by_their_prerelease_counter() {
        // JeanZ releases share the upstream version and differ only in `-z.N`.
        assert!(is_newer_version("0.1.73-z.12", "0.1.73-z.11"));
        assert!(!is_newer_version("0.1.73-z.11", "0.1.73-z.11"));
        assert!(!is_newer_version("0.1.73-z.10", "0.1.73-z.11"));
        // The counter is numeric, so z.10 is newer than z.9 (not ASCII order).
        assert!(is_newer_version("0.1.73-z.10", "0.1.73-z.9"));
        // The counter never restarts, even across an upstream bump.
        assert!(is_newer_version("0.2.0-z.13", "0.1.73-z.12"));
    }

    #[test]
    fn follows_semver_prerelease_precedence() {
        // A prerelease sorts below the plain version it precedes.
        assert!(is_newer_version("0.1.73", "0.1.73-z.11"));
        assert!(!is_newer_version("0.1.73-z.11", "0.1.73"));
        // Numeric identifiers sort below text; more identifiers sort higher.
        assert!(is_newer_version("1.0.0-alpha", "1.0.0-1"));
        assert!(is_newer_version("1.0.0-alpha.1", "1.0.0-alpha"));
        // Build metadata never makes a version newer.
        assert!(!is_newer_version("0.1.73+abc", "0.1.73"));
    }

    #[test]
    fn the_native_updater_feed_wins_over_the_default() {
        assert_eq!(
            desktop_manifest_url(None),
            crate::brand::DESKTOP_MANIFEST_URL
        );
        assert_eq!(
            desktop_manifest_url(Some("https://x/feed.json")),
            "https://x/feed.json"
        );
    }

    #[test]
    fn the_dev_build_updates_like_the_release_build() {
        // The dev config must point the native updater at Splitkick's feed,
        // with Splitkick's key: upstream and JeanZ builds use other keys.
        let dev: serde_json::Value =
            serde_json::from_str(include_str!("../../../src-tauri/tauri.conf.dev.json")).unwrap();
        let fork: serde_json::Value =
            serde_json::from_str(include_str!("../../../src-tauri/tauri.fork.conf.json")).unwrap();
        let updater = |config: &serde_json::Value| config["plugins"]["updater"].clone();
        assert_eq!(
            updater(&dev)["endpoints"][0].as_str(),
            Some(crate::brand::DESKTOP_MANIFEST_URL)
        );
        assert_eq!(updater(&dev)["pubkey"], updater(&fork)["pubkey"]);
    }

    #[test]
    fn the_desktop_feed_matches_the_native_updater() {
        // Both must read one feed, or Web Access and the app disagree about
        // whether an update exists.
        let overlay = include_str!("../../../src-tauri/tauri.fork.conf.json");
        assert!(
            overlay.contains(crate::brand::DESKTOP_MANIFEST_URL),
            "tauri.fork.conf.json no longer points its updater at {}",
            crate::brand::DESKTOP_MANIFEST_URL
        );
    }

    #[test]
    fn current_version_uses_host_override_not_library_crate() {
        // Regression: self-update used env!("CARGO_PKG_VERSION") from jean-core
        // (e.g. 0.1.67) while the server binary was already 0.1.68, so "update available"
        // never cleared after install.
        crate::set_app_version("9.9.9-host");
        assert_eq!(crate::app_version(), "9.9.9-host");
    }

    #[test]
    fn prerelease_servers_do_not_update_themselves() {
        let reason = prerelease_update_block("1.0.0-pre.1").expect("blocked");
        assert!(reason.contains("1.0.0-pre.1"), "{reason}");
        assert!(reason.contains("--version"), "{reason}");
        assert!(prerelease_update_block("v1.0.0-pre.2").is_some());
        assert!(prerelease_update_block("1.0.0").is_none());
        assert!(prerelease_update_block("1.0.0+build.5").is_none());
    }

    #[test]
    fn normalizes_sha256_lines() {
        let data = b"hello";
        let hash = format!("{:x}", Sha256::digest(data));
        assert!(verify_sha256(data, &hash).is_ok());
        assert!(verify_sha256(data, &format!("{hash}  splitkick-server.tar.gz")).is_ok());
        assert!(verify_sha256(data, "deadbeef").is_err());
    }

    #[test]
    fn extracts_splitkick_server_from_tar_gz() {
        let mut raw = Vec::new();
        {
            let enc = GzEncoder::new(&mut raw, Compression::default());
            let mut builder = Builder::new(enc);
            let mut header = tar::Header::new_gnu();
            let payload = b"#!/bin/sh\necho splitkick-server\n";
            header.set_size(payload.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder
                .append_data(
                    &mut header,
                    "splitkick-server-linux-amd64",
                    payload.as_slice(),
                )
                .unwrap();
            builder.into_inner().unwrap().finish().unwrap();
        }

        let extracted = extract_server_binary(&raw).unwrap();
        assert_eq!(extracted, b"#!/bin/sh\necho splitkick-server\n");
    }

    #[test]
    fn only_splitkick_server_binaries_are_accepted() {
        assert!(is_server_binary_name("splitkick-server"));
        assert!(is_server_binary_name("splitkick-server-linux-arm64"));
        assert!(!is_server_binary_name("jean-server"));
        assert!(!is_server_binary_name("jean-server-linux-amd64"));
        assert!(!is_server_binary_name("splitkick-server.sha256"));
    }

    #[test]
    fn server_feed_is_splitkick_not_upstream() {
        assert!(MANIFEST_URL.contains("azeitler/splitkick"));
        assert!(!MANIFEST_URL.contains("coollabsio"));
    }

    #[test]
    fn platform_key_is_linux_only_shape() {
        let key = current_platform_key();
        if cfg!(target_os = "linux") {
            let key = key.expect("linux arch should map");
            assert!(key == "linux-amd64" || key == "linux-arm64");
        }
    }

    #[test]
    fn manifest_deserializes_camel_case() {
        let json = r#"{
          "version": "0.1.70",
          "notes": "server fixes",
          "platforms": {
            "linux-amd64": {
              "url": "https://example.com/a.tar.gz",
              "sha256": "abc"
            }
          }
        }"#;
        let manifest: ServerUpdateManifest = serde_json::from_str(json).unwrap();
        assert_eq!(manifest.version, "0.1.70");
        assert_eq!(
            manifest.platforms["linux-amd64"].url,
            "https://example.com/a.tar.gz"
        );
    }

    #[test]
    fn desktop_manifest_deserializes_version() {
        let json = r#"{
          "version": "0.1.70",
          "notes": "",
          "pub_date": "2026-07-20T10:49:34.137Z",
          "platforms": {
            "darwin-aarch64": {
              "signature": "sig",
              "url": "https://example.com/Jean.app.tar.gz"
            }
          }
        }"#;
        let manifest: DesktopUpdateManifest = serde_json::from_str(json).unwrap();
        assert_eq!(manifest.version, "0.1.70");
    }

    #[test]
    fn status_defaults_channel_to_server_for_back_compat() {
        let json = r#"{
          "updateAvailable": true,
          "currentVersion": "0.1.0",
          "latestVersion": "0.1.1",
          "canUpdate": true
        }"#;
        let status: ServerUpdateStatus = serde_json::from_str(json).unwrap();
        assert_eq!(status.channel, HostUpdateChannel::Server);
    }

    #[test]
    fn headless_env_detection() {
        // Do not assert global env permanently — only that the helper is pure
        // logic over JEAN_HEADLESS when set for this process (may already be set).
        let before = std::env::var("JEAN_HEADLESS").ok();
        // SAFETY: test-only temporary env mutation in single-threaded unit test.
        unsafe {
            std::env::set_var("JEAN_HEADLESS", "1");
        }
        assert!(is_headless_host());
        unsafe {
            std::env::set_var("JEAN_HEADLESS", "false");
        }
        assert!(!is_headless_host());
        unsafe {
            match before {
                Some(value) => std::env::set_var("JEAN_HEADLESS", value),
                None => std::env::remove_var("JEAN_HEADLESS"),
            }
        }
    }
}
