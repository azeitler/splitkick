//! `get_instance_info`: what this Splitkick instance runs on and which
//! services and accounts it uses. The Servers tab shows it for Local and for
//! each remote connection (remotes answer through `POST /api/invoke`).
//!
//! Collecting runs many CLIs (`--version`, auth checks) and two network calls
//! (GitHub login, Linear viewer), so the result is cached in memory. Only the
//! first call and a call with `refresh: true` collect again. Cheap fields
//! (uptime base, Web Access state) are filled on every call.
//!
//! **No secret leaves this module.** The structs hold no token, API key or
//! MCP config/env value. Keep it that way when adding fields.

use std::future::Future;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::AppHandle;
use tokio::sync::Mutex;

/// Upper limit for one CLI version or auth check.
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
/// Upper limit for one network lookup (GitHub login, Linear viewer).
const NETWORK_TIMEOUT: Duration = Duration::from_secs(5);

static STARTED_AT: OnceLock<u64> = OnceLock::new();
static CACHE: Mutex<Option<InstanceInfo>> = Mutex::const_new(None);

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Note the process start. Called once from `initialize_runtime`.
pub fn mark_started() {
    STARTED_AT.get_or_init(now_secs);
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstanceInfo {
    pub collected_at: u64,
    pub identity: Identity,
    pub runtime: Runtime,
    pub backends: Vec<BackendInfo>,
    pub claude_accounts: Vec<ClaudeAccountInfo>,
    pub github: GithubInfo,
    pub linear: LinearInfo,
    pub mcp_servers: Vec<McpServerSummary>,
    pub prerequisites: Prerequisites,
    pub git_identity: GitIdentityInfo,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub app_version: String,
    pub server_version: Option<String>,
    pub instance_name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub os_name: String,
    pub os_version: Option<String>,
    pub arch: String,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub data_dir: Option<String>,
    /// Unix seconds of the process start; the client shows the uptime.
    pub started_at: u64,
    /// `desktop`, `headless` or `headless-systemd`.
    pub run_mode: String,
    pub web_access: WebAccess,
    pub tailscale: Option<TailscaleSummary>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WebAccess {
    pub running: bool,
    pub port: Option<u16>,
    pub bind_host: Option<String>,
    pub localhost_only: Option<bool>,
    pub token_required: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleSummary {
    pub running: bool,
    pub state: Option<String>,
    pub dns_name: Option<String>,
    /// HTTPS URLs that `tailscale serve` points at this instance.
    pub serve_urls: Vec<String>,
    pub funnel: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackendInfo {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    /// `jean` (Splitkick-managed) or `path`; `None` when the backend has no
    /// source setting.
    pub source: Option<String>,
    pub authenticated: Option<bool>,
    /// Signed-in account (email) when the CLI stores it locally.
    pub account: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeAccountInfo {
    pub id: String,
    pub label: String,
    pub email: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GithubInfo {
    pub installed: bool,
    pub version: Option<String>,
    pub source: Option<String>,
    pub authenticated: bool,
    pub login: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinearInfo {
    pub key_configured: bool,
    pub viewer: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSummary {
    pub name: String,
    pub backend: String,
    pub scope: String,
    pub disabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Prerequisites {
    pub git_version: Option<String>,
    pub node_version: Option<String>,
    pub npm_version: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitIdentityInfo {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// Cached instance info. `refresh` collects again.
pub async fn get_instance_info(app: AppHandle, refresh: bool) -> Result<InstanceInfo, String> {
    // Held while collecting, so two first calls collect once.
    let mut cache = CACHE.lock().await;
    let mut info = match cache.as_ref() {
        Some(info) if !refresh => info.clone(),
        _ => {
            let info = collect(&app).await;
            *cache = Some(info.clone());
            info
        }
    };
    drop(cache);
    info.runtime.started_at = STARTED_AT.get().copied().unwrap_or(info.collected_at);
    info.runtime.web_access = web_access(&app).await;
    Ok(info)
}

/// Run a blocking or slow future with a timeout; `None` on timeout.
async fn timed<T>(fut: impl Future<Output = T>, limit: Duration) -> Option<T> {
    tokio::time::timeout(limit, fut).await.ok()
}

async fn blocking<T: Send + 'static>(
    limit: Duration,
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    timed(tokio::task::spawn_blocking(f), limit)
        .await
        .and_then(|r| r.ok())
}

async fn collect(app: &AppHandle) -> InstanceInfo {
    let prefs = crate::load_preferences_sync(app).unwrap_or_default();
    let web = web_access(app).await;

    let tailscale_port = web.port;
    let (os_version, hostname, tailscale, backends, github, linear, prerequisites, git_identity) = tokio::join!(
        blocking(CHECK_TIMEOUT, os_version),
        blocking(CHECK_TIMEOUT, hostname),
        async move {
            let port = tailscale_port?;
            blocking(CHECK_TIMEOUT, move || {
                crate::http_server::tailscale::detect(port)
            })
            .await
            .map(tailscale_summary)
        },
        collect_backends(app, &prefs),
        collect_github(app, &prefs),
        collect_linear(prefs.linear_api_key.clone()),
        blocking(CHECK_TIMEOUT, || {
            let p = crate::prerequisites::check_system_prerequisites();
            Prerequisites {
                git_version: p
                    .git_version
                    .map(|v| v.trim_start_matches("git version ").to_string()),
                node_version: p.node_version,
                npm_version: p.npm_version,
            }
        }),
        timed(crate::projects::check_git_identity(), CHECK_TIMEOUT),
    );

    let mcp_servers = crate::chat::get_mcp_servers(app.clone(), None, None)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|s| McpServerSummary {
            name: s.name,
            backend: s.backend,
            scope: s.scope,
            disabled: s.disabled,
        })
        .collect();

    let active_claude = crate::claude_cli::accounts::active_account(&prefs);
    let claude_accounts = crate::claude_cli::accounts::all_accounts(&prefs)
        .into_iter()
        .map(|a| ClaudeAccountInfo {
            email: crate::claude_cli::read_claude_account_email(a.config_dir.as_deref()),
            active: a.id == active_claude.id,
            id: a.id,
            label: a.label,
        })
        .collect();

    let headless = crate::server_update::is_headless_host();
    InstanceInfo {
        collected_at: now_secs(),
        identity: Identity {
            app_version: crate::http_server::server::web_app_version(app)
                .await
                .unwrap_or_else(|| crate::app_version().to_string()),
            server_version: headless.then(|| crate::app_version().to_string()),
            instance_name: crate::session_backup::device_name(&prefs),
        },
        runtime: Runtime {
            os_name: os_name(std::env::consts::OS).to_string(),
            os_version: os_version.flatten(),
            arch: std::env::consts::ARCH.to_string(),
            hostname: hostname.flatten(),
            user: std::env::var("USER")
                .or_else(|_| std::env::var("USERNAME"))
                .ok()
                .filter(|u| !u.is_empty()),
            data_dir: crate::runtime::resolve_data_dir().map(|p| p.display().to_string()),
            started_at: 0,
            run_mode: run_mode(headless, std::env::var_os("INVOCATION_ID").is_some()).to_string(),
            web_access: web,
            tailscale,
        },
        backends,
        claude_accounts,
        github,
        linear,
        mcp_servers,
        prerequisites: prerequisites.unwrap_or_default(),
        git_identity: git_identity
            .and_then(|r| r.ok())
            .map(|g| GitIdentityInfo {
                name: g.name,
                email: g.email,
            })
            .unwrap_or_default(),
    }
}

async fn web_access(app: &AppHandle) -> WebAccess {
    use crate::http_server::server::HttpServerHandle;
    let Some(state) = app.try_state::<Arc<Mutex<Option<HttpServerHandle>>>>() else {
        return WebAccess::default();
    };
    let handle = state.lock().await;
    match handle.as_ref() {
        Some(h) => WebAccess {
            running: true,
            port: Some(h.port),
            bind_host: Some(h.bind_host.clone()),
            localhost_only: Some(h.localhost_only),
            token_required: Some(h.token_required),
        },
        None => WebAccess::default(),
    }
}

fn run_mode(headless: bool, systemd: bool) -> &'static str {
    match (headless, systemd) {
        (true, true) => "headless-systemd",
        (true, false) => "headless",
        _ => "desktop",
    }
}

fn os_name(os: &str) -> &str {
    match os {
        "macos" => "macOS",
        "linux" => "Linux",
        "windows" => "Windows",
        other => other,
    }
}

fn command_output(program: &str, args: &[&str]) -> Option<String> {
    let output = crate::platform::silent_command(program)
        .args(args)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (output.status.success() && !text.is_empty()).then_some(text)
}

fn os_version() -> Option<String> {
    if cfg!(target_os = "linux") {
        let raw = std::fs::read_to_string("/etc/os-release").ok()?;
        parse_os_release(&raw)
    } else if cfg!(target_os = "macos") {
        command_output("sw_vers", &["-productVersion"])
    } else if cfg!(windows) {
        command_output("cmd", &["/c", "ver"])
    } else {
        None
    }
}

/// `PRETTY_NAME` from `/etc/os-release`, quotes removed.
fn parse_os_release(raw: &str) -> Option<String> {
    raw.lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))
        .map(|v| v.trim().trim_matches('"').to_string())
        .filter(|v| !v.is_empty())
}

fn hostname() -> Option<String> {
    command_output("hostname", &[])
}

fn tailscale_summary(info: crate::http_server::tailscale::TailscaleInfo) -> TailscaleSummary {
    let ours: Vec<_> = info.serves.iter().filter(|s| s.serves_splitkick).collect();
    TailscaleSummary {
        running: info.running,
        state: info.state,
        dns_name: info.dns_name,
        serve_urls: ours.iter().map(|s| s.url.clone()).collect(),
        funnel: ours.iter().any(|s| s.funnel),
        error: info.error,
    }
}

/// Installed + auth check for one backend, both with a timeout.
macro_rules! backend {
    ($app:expr, $id:literal, $label:literal, $source:expr, $installed:expr, $auth:expr) => {{
        let app = $app.clone();
        async move {
            let mut info = BackendInfo {
                id: $id.to_string(),
                label: $label.to_string(),
                source: $source,
                ..BackendInfo::default()
            };
            match timed($installed(app.clone()), CHECK_TIMEOUT).await {
                Some(Ok(status)) => {
                    info.installed = status.installed;
                    info.version = status.version;
                    info.path = status.path;
                }
                Some(Err(error)) => info.error = Some(error),
                None => info.error = Some("Version check timed out".to_string()),
            }
            if info.installed {
                match timed($auth(app), CHECK_TIMEOUT).await {
                    Some(Ok(auth)) => {
                        info.authenticated = Some(auth.authenticated);
                        if info.error.is_none() {
                            info.error = auth.error;
                        }
                    }
                    Some(Err(error)) => info.error = Some(error),
                    None => info.error = Some("Login check timed out".to_string()),
                }
            }
            info
        }
    }};
}

async fn collect_backends(app: &AppHandle, prefs: &crate::AppPreferences) -> Vec<BackendInfo> {
    let src = |s: &str| Some(s.to_string());
    let (claude, codex, cursor, opencode, pi, commandcode, antigravity, grok, kimi) = tokio::join!(
        backend!(
            app,
            "claude",
            "Claude",
            src(&prefs.claude_cli_source),
            crate::claude_cli::check_claude_cli_installed,
            |app| crate::claude_cli::check_claude_cli_auth(app, None)
        ),
        backend!(
            app,
            "codex",
            "Codex",
            src(&prefs.codex_cli_source),
            crate::codex_cli::check_codex_cli_installed,
            crate::codex_cli::check_codex_cli_auth
        ),
        backend!(
            app,
            "cursor",
            "Cursor",
            None,
            crate::cursor_cli::check_cursor_cli_installed,
            crate::cursor_cli::check_cursor_cli_auth
        ),
        backend!(
            app,
            "opencode",
            "OpenCode",
            src(&prefs.opencode_cli_source),
            crate::opencode_cli::check_opencode_cli_installed,
            crate::opencode_cli::check_opencode_cli_auth
        ),
        backend!(
            app,
            "pi",
            "PI",
            src(&prefs.pi_cli_source),
            crate::pi_cli::check_pi_cli_installed,
            crate::pi_cli::check_pi_cli_auth
        ),
        backend!(
            app,
            "commandcode",
            "Command Code",
            src(&prefs.commandcode_cli_source),
            crate::commandcode_cli::check_commandcode_cli_installed,
            crate::commandcode_cli::check_commandcode_cli_auth
        ),
        backend!(
            app,
            "antigravity",
            "Antigravity",
            src(&prefs.antigravity_cli_source),
            crate::antigravity_cli::check_antigravity_cli_installed,
            crate::antigravity_cli::check_antigravity_cli_auth
        ),
        backend!(
            app,
            "grok",
            "Grok",
            src(&prefs.grok_cli_source),
            crate::grok_cli::check_grok_cli_installed,
            crate::grok_cli::check_grok_cli_auth
        ),
        backend!(
            app,
            "kimi",
            "Kimi",
            src(&prefs.kimi_cli_source),
            crate::kimi_cli::check_kimi_cli_installed,
            crate::kimi_cli::check_kimi_cli_auth
        ),
    );
    let mut list = vec![
        claude,
        codex,
        cursor,
        opencode,
        pi,
        commandcode,
        antigravity,
        grok,
        kimi,
    ];
    // Accounts that the CLIs keep in local files. No network call.
    let active = crate::claude_cli::accounts::active_account(prefs);
    let claude_email = crate::claude_cli::read_claude_account_email(active.config_dir.as_deref());
    let codex_email = blocking(CHECK_TIMEOUT, crate::codex_cli::codex_signed_in_email)
        .await
        .flatten();
    for b in &mut list {
        match b.id.as_str() {
            "claude" if b.installed => b.account = claude_email.clone(),
            "codex" if b.installed => b.account = codex_email.clone(),
            _ => {}
        }
    }
    list
}

async fn collect_github(app: &AppHandle, prefs: &crate::AppPreferences) -> GithubInfo {
    let mut info = GithubInfo {
        source: Some(prefs.gh_cli_source.clone()),
        ..GithubInfo::default()
    };
    match timed(
        crate::gh_cli::check_gh_cli_installed(app.clone()),
        CHECK_TIMEOUT,
    )
    .await
    {
        Some(Ok(status)) => {
            info.installed = status.installed;
            info.version = status.version;
        }
        Some(Err(error)) => info.error = Some(error),
        None => info.error = Some("Version check timed out".to_string()),
    }
    if !info.installed {
        return info;
    }
    match timed(crate::gh_cli::check_gh_cli_auth(app.clone()), CHECK_TIMEOUT).await {
        Some(Ok(auth)) => {
            info.authenticated = auth.authenticated;
            info.error = auth.error;
        }
        Some(Err(error)) => info.error = Some(error),
        None => info.error = Some("Login check timed out".to_string()),
    }
    if info.authenticated {
        let binary = crate::gh_cli::config::resolve_gh_binary(app)
            .to_string_lossy()
            .to_string();
        info.login = blocking(NETWORK_TIMEOUT, move || {
            let output = crate::platform::wsl_aware_command(&binary, None)
                .args(["api", "user", "--jq", ".login"])
                .output()
                .ok()?;
            let login = String::from_utf8_lossy(&output.stdout).trim().to_string();
            (output.status.success() && !login.is_empty()).then_some(login)
        })
        .await
        .flatten();
    }
    info
}

async fn collect_linear(key: Option<String>) -> LinearInfo {
    let Some(key) = key.filter(|k| !k.trim().is_empty()) else {
        return LinearInfo::default();
    };
    let mut info = LinearInfo {
        key_configured: true,
        ..LinearInfo::default()
    };
    match crate::projects::linear_viewer(&key, NETWORK_TIMEOUT).await {
        Ok(viewer) => info.viewer = Some(viewer),
        Err(error) => info.error = Some(error),
    }
    info
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_mode_maps_headless_and_systemd() {
        assert_eq!(run_mode(false, false), "desktop");
        assert_eq!(run_mode(false, true), "desktop");
        assert_eq!(run_mode(true, false), "headless");
        assert_eq!(run_mode(true, true), "headless-systemd");
    }

    #[test]
    fn parses_pretty_name_from_os_release() {
        let raw = "NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\nID=ubuntu\n";
        assert_eq!(parse_os_release(raw).as_deref(), Some("Ubuntu 24.04.1 LTS"));
        assert_eq!(parse_os_release("ID=x\n"), None);
    }

    #[test]
    fn tailscale_summary_keeps_only_our_serves() {
        use crate::http_server::tailscale::{TailscaleInfo, TailscaleServe};
        let info = TailscaleInfo {
            running: true,
            serves: vec![
                TailscaleServe {
                    url: "https://box.tail1234.ts.net".into(),
                    proxy_target: "http://127.0.0.1:3456".into(),
                    serves_splitkick: true,
                    funnel: false,
                },
                TailscaleServe {
                    url: "https://box.tail1234.ts.net:8443".into(),
                    proxy_target: "http://127.0.0.1:9000".into(),
                    serves_splitkick: false,
                    funnel: true,
                },
            ],
            ..TailscaleInfo::default()
        };
        let summary = tailscale_summary(info);
        assert_eq!(summary.serve_urls, vec!["https://box.tail1234.ts.net"]);
        assert!(!summary.funnel);
    }

    /// The MCP summary has no `config` (it holds env secrets), and no field
    /// name of the whole payload suggests a secret.
    #[test]
    fn serialized_info_has_no_secret_fields() {
        let info = InstanceInfo {
            collected_at: 1,
            identity: Identity {
                app_version: "1.0.0".into(),
                server_version: None,
                instance_name: "Mac 1".into(),
            },
            runtime: Runtime {
                os_name: "Linux".into(),
                os_version: None,
                arch: "x86_64".into(),
                hostname: None,
                user: None,
                data_dir: None,
                started_at: 0,
                run_mode: "desktop".into(),
                web_access: WebAccess::default(),
                tailscale: None,
            },
            backends: vec![BackendInfo::default()],
            claude_accounts: vec![],
            github: GithubInfo::default(),
            linear: LinearInfo::default(),
            mcp_servers: vec![McpServerSummary {
                name: "acme".into(),
                backend: "claude".into(),
                scope: "user".into(),
                disabled: false,
            }],
            prerequisites: Prerequisites::default(),
            git_identity: GitIdentityInfo::default(),
        };
        let json = serde_json::to_string(&info).unwrap().to_lowercase();
        for word in [
            "token\"",
            "apikey",
            "api_key",
            "secret",
            "password",
            "\"config\"",
            "\"env\"",
        ] {
            assert!(!json.contains(word), "{word} in {json}");
        }
    }
}
