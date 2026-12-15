use axum::serve::ListenerExt;
use axum::{
    body::Body,
    extract::{
        ws::WebSocketUpgrade, ConnectInfo, DefaultBodyLimit, Path as AxumPath, Query, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use if_addrs::get_if_addrs;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::Mutex;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

use super::assets;
use super::auth;
use super::websocket::{handle_ws_connection, WsCompression};
use super::EmitExt;
use super::WsBroadcaster;

/// Shared state for the Axum server.
#[derive(Clone)]
struct AppState {
    app: AppHandle,
    token: String,
    token_required: bool,
    localhost_only: bool,
    dist_path: std::path::PathBuf,
}

/// Server handle for shutdown coordination.
pub struct HttpServerHandle {
    pub shutdown_tx: tokio::sync::oneshot::Sender<()>,
    pub port: u16,
    pub token: String,
    pub url: String,
    pub bind_host: String,
    pub localhost_only: bool,
    pub token_required: bool,
}

/// Status response for the HTTP server.
#[derive(Serialize, Clone)]
pub struct ServerStatus {
    pub running: bool,
    pub url: Option<String>,
    pub token: Option<String>,
    pub port: Option<u16>,
    pub bind_host: Option<String>,
    pub localhost_only: Option<bool>,
}

#[derive(Deserialize)]
struct WsAuth {
    token: Option<String>,
    /// Browser-provided selected project id. Overrides `ui_state.selected_project_id`
    /// when the disk copy is stale. Used to scope the init payload to only the
    /// worktrees/sessions the user is currently viewing.
    selected_project: Option<String>,
    /// `gzip` when the client can decompress binary frames (see
    /// `websocket::WsCompression`). Old clients omit it and get text only.
    compress: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartCommitJobRequest {
    job_id: String,
    worktree_path: String,
    custom_prompt: Option<String>,
    push: bool,
    remote: Option<String>,
    pr_number: Option<u32>,
    model: Option<String>,
    custom_profile_name: Option<String>,
    reasoning_effort: Option<String>,
    specific_files: Option<Vec<String>>,
}

fn selected_project_id_for_init(
    selected_project: Option<&str>,
    ui_state: Option<&crate::UIState>,
) -> Option<String> {
    selected_project
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| {
            ui_state
                .and_then(|u| u.active_project_id.clone())
                .filter(|s| !s.is_empty())
        })
}

#[derive(Serialize, Clone)]
pub struct BindHostOption {
    pub host: String,
    pub label: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WebBuildInfo {
    web_build_id: String,
    app_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    git_sha: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    built_at: Option<String>,
}

impl Default for WebBuildInfo {
    fn default() -> Self {
        Self {
            web_build_id: env!("CARGO_PKG_VERSION").to_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            git_sha: None,
            built_at: None,
        }
    }
}

async fn read_web_build_info(dist_path: &std::path::Path) -> WebBuildInfo {
    let path = dist_path.join("jean-build.json");
    match tokio::fs::read_to_string(&path).await {
        Ok(contents) => serde_json::from_str::<WebBuildInfo>(&contents).unwrap_or_else(|e| {
            log::warn!("Failed to parse {}: {e}", path.display());
            WebBuildInfo::default()
        }),
        Err(e) => {
            log::debug!("No filesystem web build info at {}: {e}", path.display());
            assets::get("jean-build.json")
                .and_then(|data| serde_json::from_slice::<WebBuildInfo>(&data).ok())
                .unwrap_or_default()
        }
    }
}

/// Resolve the dist directory path at runtime.
/// Checks multiple locations for development and production scenarios.
/// App version of the web build this host serves: the same `appVersion` that
/// `/api/auth` reports. A headless host's own version is the server track.
pub(crate) async fn web_app_version(app: &AppHandle) -> Option<String> {
    let version = read_web_build_info(&resolve_dist_path(app))
        .await
        .app_version;
    (!version.is_empty()).then_some(version)
}

fn resolve_dist_path(app: &AppHandle) -> std::path::PathBuf {
    // Development: prefer local dist output first so `vite build --watch`
    // changes are served immediately instead of stale bundled resources.
    let dev_dist = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist");
    if cfg!(debug_assertions) && dev_dist.exists() && dev_dist.join("index.html").exists() {
        log::info!("Serving frontend from dev dist: {}", dev_dist.display());
        return dev_dist;
    }

    // 1. Check if app has a resource dir with dist/ (bundled via resources config)
    if let Ok(resource_dir) = app.path().resource_dir() {
        log::info!("Resource dir: {}", resource_dir.display());

        let dist = resource_dir.join("dist");
        if dist.exists() && dist.join("index.html").exists() {
            log::info!("Serving frontend from resource dir: {}", dist.display());
            return dist;
        }

        // 1b. Check resource dir itself (flat resources on some platforms)
        if resource_dir.join("index.html").exists() {
            log::info!(
                "Serving frontend from resource dir (flat): {}",
                resource_dir.display()
            );
            return resource_dir;
        }
    }

    // 2. Fallback to local dist path (also used in release if needed)
    if dev_dist.exists() && dev_dist.join("index.html").exists() {
        log::info!("Serving frontend from dev dist: {}", dev_dist.display());
        return dev_dist;
    }

    // 3. Fallback: relative to executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let dist = parent.join("dist");
            if dist.exists() && dist.join("index.html").exists() {
                log::info!(
                    "Serving frontend from exe-relative dist: {}",
                    dist.display()
                );
                return dist;
            }
        }
    }

    // Last resort: return dev path even if it doesn't exist yet
    log::warn!(
        "No dist directory found with index.html, using dev path: {}",
        dev_dist.display()
    );
    dev_dist
}

/// Start the HTTP + WebSocket server.
pub async fn start_server(
    app: AppHandle,
    port: u16,
    token: String,
    bind_host: String,
    token_required: bool,
) -> Result<HttpServerHandle, String> {
    let bind_ip = parse_bind_ip(&bind_host)?;
    let localhost_only = bind_ip.is_loopback();

    // Resolve the dist directory at runtime for static file serving
    let dist_path = resolve_dist_path(&app);

    // Fill the `/api/auth` instance cache now, so the first client does not
    // wait for the preferences file (#168).
    {
        let app = app.clone();
        tokio::spawn(async move {
            instance_info(&app).await;
        });
    }

    let state = AppState {
        app: app.clone(),
        token: token.clone(),
        token_required,
        localhost_only,
        dist_path: dist_path.clone(),
    };

    let cors = cors_layer_from_env();

    let router = Router::new()
        .route("/healthz", get(health_handler))
        .route("/readyz", get(ready_handler))
        .route("/ws", get(ws_handler))
        .route("/api/auth", get(auth_handler))
        .route("/api/commit-jobs", post(start_commit_job_handler))
        // Only this route takes large bodies: a transferred session carries its
        // run logs and pasted images. Axum's default limit is 2 MB.
        .route(
            "/api/invoke",
            post(invoke_handler).layer(DefaultBodyLimit::max(INVOKE_BODY_LIMIT)),
        )
        .route("/api/mcp/call", post(mcp_call_handler))
        .route("/api/init", get(init_handler))
        .route("/api/version", get(version_handler))
        .route("/api/files/{*filepath}", get(file_handler))
        .route("/api/project-files/{*filepath}", get(project_file_handler))
        .route("/preview/{root_id}/{sig}/", get(preview_index_handler))
        .route("/preview/{root_id}/{sig}/{*relpath}", get(preview_handler))
        .fallback(get(static_handler))
        .layer(CompressionLayer::new().br(true).gzip(true))
        .layer(cors)
        .layer(axum::middleware::from_fn(assets_vary_without_origin))
        .with_state(state);

    let addr = SocketAddr::new(bind_ip, port);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind to {bind_host}:{port}: {e}"))?;

    let local_addr = listener
        .local_addr()
        .map_err(|e| format!("Failed to get local address: {e}"))?;

    let url = format_http_url(&display_host_for_bind_ip(bind_ip), local_addr.port());

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
    let bind_host_for_log = bind_host.clone();

    // Enable WS broadcasting only while the server runs — otherwise every
    // emitted event pays serialization/replay-buffering cost for no clients.
    if let Some(ws) = app.try_state::<WsBroadcaster>() {
        ws.set_active(true);
    }

    // Spawn the server
    let app_for_shutdown = app.clone();
    tokio::spawn(async move {
        log::info!(
            "HTTP server listening on {local_addr} (bind_host: {bind_host_for_log}, localhost_only: {localhost_only})"
        );
        // Disable Nagle: a small frame (a response, a chat chunk) that follows
        // another unacknowledged one would otherwise wait for its ACK, up to
        // a round trip on a remote link.
        let listener = listener.tap_io(|tcp| {
            if let Err(e) = tcp.set_nodelay(true) {
                log::trace!("Failed to set TCP_NODELAY: {e}");
            }
        });
        // ConnectInfo gives handlers the TCP peer address ("sent by", see
        // `sender.rs`).
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async {
            let _ = shutdown_rx.await;
            log::info!("HTTP server shutting down");
        })
        .await
        .unwrap_or_else(|e| log::error!("HTTP server error: {e}"));
        if let Some(ws) = app_for_shutdown.try_state::<WsBroadcaster>() {
            ws.set_active(false);
        }
    });

    Ok(HttpServerHandle {
        shutdown_tx,
        port: local_addr.port(),
        token,
        url,
        bind_host,
        localhost_only,
        token_required,
    })
}

/// Static `/assets/*` files have content-hashed names and the same bytes
/// for every page. Drop the origin entries the CORS layer adds to `Vary`:
/// Chrome sends `Origin` with module scripts but not with `fetch`, so with
/// `Vary: origin` the start loader's download (scripts/web-start-loader.mjs)
/// missed the HTTP cache and every app file crossed the link twice.
/// `Vary: accept-encoding` stays.
async fn assets_vary_without_origin(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let is_asset = request.uri().path().starts_with("/assets/");
    let mut response = next.run(request).await;
    if is_asset {
        drop_origin_from_vary(response.headers_mut());
    }
    response
}

fn drop_origin_from_vary(headers: &mut HeaderMap) {
    const CORS_VARY: &[&str] = &[
        "origin",
        "access-control-request-method",
        "access-control-request-headers",
    ];
    let kept: Vec<String> = headers
        .get_all(header::VARY)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .filter(|name| !name.is_empty() && !CORS_VARY.contains(&name.to_ascii_lowercase().as_str()))
        .map(str::to_string)
        .collect();
    headers.remove(header::VARY);
    if !kept.is_empty() {
        if let Ok(value) = HeaderValue::from_str(&kept.join(", ")) {
            headers.insert(header::VARY, value);
        }
    }
}

fn cors_layer_from_env() -> CorsLayer {
    let mut layer = CorsLayer::new().allow_methods(Any).allow_headers(Any);
    let raw = std::env::var("JEAN_ALLOWED_ORIGINS").unwrap_or_default();
    let origins = cors_origins(&raw);

    if raw.trim() == "*" {
        layer = layer.allow_origin(AllowOrigin::any());
    } else {
        layer = layer.allow_origin(AllowOrigin::list(origins));
    }

    layer
}

fn cors_origins(raw: &str) -> Vec<HeaderValue> {
    const NATIVE_CLIENT_ORIGINS: &[&str] = &[
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "http://localhost:1420",
    ];

    raw.split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .chain(NATIVE_CLIENT_ORIGINS.iter().copied())
        .filter_map(|origin| match HeaderValue::from_str(origin) {
            Ok(value) => Some(value),
            Err(e) => {
                log::warn!("Ignoring invalid JEAN_ALLOWED_ORIGINS entry '{origin}': {e}");
                None
            }
        })
        .collect()
}

async fn health_handler() -> Response {
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn ready_handler(State(state): State<AppState>) -> Response {
    let broadcaster_ready = state.app.try_state::<WsBroadcaster>().is_some();
    let status = if broadcaster_ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    (
        status,
        Json(serde_json::json!({
            "ok": broadcaster_ready,
            "http": true,
            "websocket_broadcaster": broadcaster_ready,
        })),
    )
        .into_response()
}

/// WebSocket upgrade handler with token auth.
async fn ws_handler(
    ws: WebSocketUpgrade,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
) -> Response {
    // Validate token (skip if token not required)
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (StatusCode::UNAUTHORIZED, "Invalid token").into_response();
    }

    // Get broadcast receiver for this client
    let broadcaster = state.app.try_state::<WsBroadcaster>();
    let event_rx = match broadcaster {
        Some(b) => b.subscribe(),
        None => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Server not initialized").into_response();
        }
    };

    let app = state.app.clone();
    let compression = WsCompression::from_query(params.compress.as_deref());
    let peer = super::sender::connection_peer(peer);
    ws.on_upgrade(move |socket| handle_ws_connection(socket, app, event_rx, compression, peer))
}

/// Version of the headless `splitkick-server` binary, `None` on a desktop host.
///
/// The server has its own release track (`1.0.0-pre.N`), so its version says
/// nothing about compatibility. `appVersion` stays the version of the app
/// code (web build) the host runs; clients compare that one and only show
/// this one.
fn server_version() -> Option<&'static str> {
    crate::server_update::is_headless_host().then(crate::app_version)
}

/// Settings → Web Access identity of this instance (#167):
/// `{ name, color: "#RRGGBB" | null, group: string | null, icon: string | null }`.
///
/// `name` is the "Instance Name", else the computer name — the same value the
/// connection link carries. Clients use it as the default name when they add
/// this server, and color and group to tell several servers apart.
///
/// Kept in memory (#168): `load_preferences` per request made `/api/auth`
/// take seconds. `save_preferences` refreshes it through
/// [`refresh_instance_info`]; only the first call after start reads the file.
async fn instance_info(app: &AppHandle) -> serde_json::Value {
    if let Some(info) = app
        .try_state::<InstanceInfoCache>()
        .and_then(|cache| cache.0.read().ok()?.clone())
    {
        return info;
    }
    let prefs = crate::load_preferences(app.clone())
        .await
        .unwrap_or_default();
    refresh_instance_info(app, &prefs)
}

/// The cached `instance` object of `/api/auth`.
struct InstanceInfoCache(std::sync::RwLock<Option<serde_json::Value>>);

/// Store the `instance` object for `prefs`. Called whenever preferences are
/// saved, so `/api/auth` never reads the preferences file.
pub(crate) fn refresh_instance_info(
    app: &AppHandle,
    prefs: &crate::AppPreferences,
) -> serde_json::Value {
    let info = instance_json(prefs);
    match app.try_state::<InstanceInfoCache>() {
        Some(cache) => {
            if let Ok(mut slot) = cache.0.write() {
                *slot = Some(info.clone());
            }
        }
        None => {
            app.manage(InstanceInfoCache(std::sync::RwLock::new(Some(
                info.clone(),
            ))));
        }
    }
    info
}

fn instance_json(prefs: &crate::AppPreferences) -> serde_json::Value {
    serde_json::json!({
        "name": crate::session_backup::device_name(prefs),
        "color": instance_color(prefs),
        "group": instance_group(prefs),
        "icon": instance_icon(prefs),
    })
}

/// The instance's group, color and icon for its connect link (#189).
pub(crate) fn instance_style(prefs: &crate::AppPreferences) -> crate::onepassword::InstanceStyle {
    crate::onepassword::InstanceStyle {
        color: instance_color(prefs),
        group: instance_group(prefs),
        icon: instance_icon(prefs),
    }
}

/// The stored Lucide icon name when it is kebab-case (`server`,
/// `building-2`), else `None`. Clients ignore names they do not know.
fn instance_icon(prefs: &crate::AppPreferences) -> Option<String> {
    let icon = prefs.web_access_instance_icon.as_deref()?.trim();
    let valid = !icon.is_empty()
        && icon.len() <= 64
        && icon.split('-').all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        });
    valid.then(|| icon.to_string())
}

/// The stored color when it is a `#RRGGBB` hex, else `None`.
fn instance_color(prefs: &crate::AppPreferences) -> Option<String> {
    let color = prefs.web_access_instance_color.as_deref()?.trim();
    let hex = color.strip_prefix('#')?;
    (hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()))
        .then(|| format!("#{}", hex.to_ascii_uppercase()))
}

/// The stored group, trimmed and cut to 40 characters; `None` when empty.
fn instance_group(prefs: &crate::AppPreferences) -> Option<String> {
    let group: String = prefs
        .web_access_instance_group
        .as_deref()?
        .trim()
        .chars()
        .take(40)
        .collect();
    let group = group.trim_end();
    (!group.is_empty()).then(|| group.to_string())
}

/// Token validation endpoint. Returns 200 with { ok: true } on success,
/// or 401 with { ok: false, error: "..." } on failure.
async fn auth_handler(
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
) -> Response {
    let build_info = read_web_build_info(&state.dist_path).await;

    // If token not required, always return success
    if !state.token_required {
        let instance = instance_info(&state.app).await;
        return Json(serde_json::json!({
            "ok": true,
            "token_required": false,
            "webBuildId": build_info.web_build_id,
            "appVersion": build_info.app_version,
            "serverVersion": server_version(),
            "instanceName": instance["name"],
            "instance": instance,
        }))
        .into_response();
    }

    if request_is_authorized(params.token.as_deref(), &headers, &state.token) {
        // Never in the 401 answer: the instance identity is for authorized clients.
        let instance = instance_info(&state.app).await;
        Json(serde_json::json!({
            "ok": true,
            "webBuildId": build_info.web_build_id,
            "appVersion": build_info.app_version,
            "serverVersion": server_version(),
            "instanceName": instance["name"],
            "instance": instance,
        }))
        .into_response()
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "ok": false, "error": "Invalid token" })),
        )
            .into_response()
    }
}

async fn start_commit_job_handler(
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
    Json(request): Json<StartCommitJobRequest>,
) -> Response {
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (StatusCode::UNAUTHORIZED, "Invalid token").into_response();
    }

    match crate::projects::start_commit_job(
        state.app,
        request.worktree_path,
        request.custom_prompt,
        request.push,
        request.remote,
        request.pr_number,
        request.model,
        request.custom_profile_name,
        request.reasoning_effort,
        request.specific_files,
        Some(request.job_id),
    )
    .await
    {
        Ok(result) => (StatusCode::ACCEPTED, Json(result)).into_response(),
        Err(error) => (StatusCode::CONFLICT, error).into_response(),
    }
}

/// Body limit for `POST /api/invoke`.
const INVOKE_BODY_LIMIT: usize = 256 * 1024 * 1024;

#[derive(Deserialize)]
struct InvokeRequest {
    command: String,
    #[serde(default)]
    args: Value,
}

/// Run one dispatch command over plain HTTP: `POST /api/invoke?token=…` with
/// `{ command, args }`.
///
/// For callers that hold a connection's URL and token but no WebSocket to it, such
/// as a window that sends a session to another Jean (`src/lib/remote-invoke.ts`).
/// Same commands, args and auth as the WebSocket transport. Answers
/// `{ ok: true, data }`, or `{ ok: false, error }` with 401 (bad token) or 422
/// (the command failed).
async fn invoke_handler(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
    Json(request): Json<InvokeRequest>,
) -> Response {
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "ok": false, "error": "Invalid token" })),
        )
            .into_response();
    }

    // Same as the WebSocket path: dispatch targets do blocking work (file I/O,
    // git, `PROJECTS_LOCK`), so keep them off the async workers.
    let peer = super::sender::connection_peer(peer);
    let app = state.app.clone();
    let result = tokio::task::spawn_blocking(move || {
        tauri::async_runtime::block_on(super::sender::with_peer(
            peer,
            super::dispatch::dispatch_command(&app, &request.command, request.args),
        ))
    })
    .await;

    match result {
        Ok(Ok(data)) => Json(serde_json::json!({ "ok": true, "data": data })).into_response(),
        Ok(Err(error)) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "ok": false, "error": error })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "ok": false, "error": format!("Command panicked: {error}") })),
        )
            .into_response(),
    }
}

/// Run one MCP tool for another Splitkick instance: `POST /api/mcp/call` with
/// `{ tool, arguments, origin, hop, depth }` (issue #94).
///
/// Same auth as `/api/invoke`. The loop guard and the v1 refusals live in
/// `remote_instances::serve_remote_call`. Answers `{ ok: true, result }` with
/// the MCP tool result, or `{ ok: false, error, code }` with 401 (bad token)
/// or 422 (the tool failed or was refused).
async fn mcp_call_handler(
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
    Json(request): Json<crate::remote_instances::RemoteCallRequest>,
) -> Response {
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "ok": false, "error": "Invalid token" })),
        )
            .into_response();
    }

    // Like `/api/invoke`: tools do blocking work, keep them off the workers.
    let app = state.app.clone();
    let result = tokio::task::spawn_blocking(move || {
        tauri::async_runtime::block_on(crate::remote_instances::serve_remote_call(&app, request))
    })
    .await;

    match result {
        Ok(Ok(result)) => Json(serde_json::json!({ "ok": true, "result": result })).into_response(),
        Ok(Err(error)) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "ok": false, "error": error.message, "code": error.code })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "ok": false, "error": format!("Tool panicked: {error}") })),
        )
            .into_response(),
    }
}

async fn version_handler(
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
) -> Response {
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (StatusCode::UNAUTHORIZED, "Invalid token").into_response();
    }

    let build_info = read_web_build_info(&state.dist_path).await;
    let mut body = serde_json::to_value(build_info).unwrap_or_else(|_| serde_json::json!({}));
    // Backend login failures, so `list_instances` on another instance shows
    // them before it sends work here (#165).
    if let Some(errors) = crate::chat::backend_health::issues_json(&state.app) {
        body["errors"] = errors;
    }
    Json(body).into_response()
}

/// Maximum number of chat messages loaded per active session at init.
/// Older messages are fetched on-demand via `load_older_session_messages`
/// when the user scrolls up in the chat window. The same window as the
/// client's `useSession` (`INITIAL_RUN_LIMIT`).
const INIT_MESSAGE_WINDOW: usize = 25;

/// The open session of the active worktree, the one chat the first screen
/// shows. Sending the open session of every worktree of the project made the
/// preload most of a remote client's startup traffic; the others load when
/// opened.
fn focused_active_session_ids(
    ui_state: Option<&crate::UIState>,
    worktrees: &[crate::projects::types::Worktree],
) -> std::collections::HashMap<String, String> {
    let Some(ui) = ui_state else {
        return std::collections::HashMap::new();
    };
    ui.active_worktree_id
        .as_ref()
        .filter(|id| worktrees.iter().any(|wt| &wt.id == *id))
        .and_then(|id| {
            ui.active_session_ids
                .get(id)
                .map(|session_id| (id.clone(), session_id.clone()))
        })
        .into_iter()
        .collect()
}

/// Maximum number of buffered WebSocket events replayed per focused running
/// session at init. Plenty to reconstruct an in-flight turn; full stream
/// continues over the WebSocket connection.
const INIT_REPLAY_EVENT_CAP: usize = 200;

type WorktreesByProject = std::collections::HashMap<String, Vec<crate::projects::types::Worktree>>;
type SessionsByWorktree = std::collections::HashMap<String, crate::chat::types::WorktreeSessions>;

/// Load windowed chat history for focused sessions that belong to the given
/// worktrees. Runs independently of session-list loading so init can overlap both.
async fn load_active_sessions_windowed(
    app: AppHandle,
    worktrees: &[crate::projects::types::Worktree],
    active_session_ids: &std::collections::HashMap<String, String>,
) -> std::collections::HashMap<String, crate::chat::types::Session> {
    if active_session_ids.is_empty() || worktrees.is_empty() {
        return std::collections::HashMap::new();
    }

    let worktree_map: std::collections::HashMap<&str, &crate::projects::types::Worktree> =
        worktrees.iter().map(|wt| (wt.id.as_str(), wt)).collect();

    let session_futures: Vec<_> = active_session_ids
        .iter()
        .filter_map(|(worktree_id, session_id)| {
            worktree_map.get(worktree_id.as_str()).map(|wt| {
                let app = app.clone();
                let wt_id = worktree_id.clone();
                let wt_path = wt.path.clone();
                let sess_id = session_id.clone();
                async move {
                    match crate::chat::get_session(
                        app,
                        wt_id,
                        wt_path,
                        sess_id.clone(),
                        Some(INIT_MESSAGE_WINDOW),
                    )
                    .await
                    {
                        Ok(session) => Some((sess_id, session)),
                        Err(e) => {
                            log::warn!("Failed to load active session {sess_id}: {e}");
                            None
                        }
                    }
                }
            })
        })
        .collect();

    futures_util::future::join_all(session_futures)
        .await
        .into_iter()
        .flatten()
        .collect()
}

/// Initial data endpoint. Returns only the data needed to render the view the
/// user lands on (project list + currently-selected project's worktrees +
/// windowed messages for the focused session). Additional data is lazy-loaded
/// by the frontend via TanStack Query hooks when the user navigates.
async fn init_handler(
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
) -> Response {
    // Validate token (skip if token not required)
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (StatusCode::UNAUTHORIZED, "Invalid token").into_response();
    }

    // Fetch base (always-included) data in parallel
    let (projects_result, preferences_result, ui_state_result) = tokio::join!(
        crate::projects::list_projects(state.app.clone()),
        crate::load_preferences(state.app.clone()),
        crate::load_ui_state(state.app.clone()),
    );

    let mut response = serde_json::json!({});
    let build_info = read_web_build_info(&state.dist_path).await;
    response["webBuildId"] = Value::String(build_info.web_build_id.clone());
    response["appVersion"] = Value::String(build_info.app_version.clone());
    response["serverVersion"] = serde_json::to_value(server_version()).unwrap_or(Value::Null);
    response["serverPlatform"] = Value::String(crate::server_platform_name().to_string());
    response["nativeOpenAllowed"] = Value::Bool(crate::platform::native_open_allowed());

    let projects = match projects_result {
        Ok(projects) => projects,
        Err(e) => {
            log::error!("Failed to load projects for /api/init: {e}");
            vec![]
        }
    };

    let mut ui_state = match &ui_state_result {
        Ok(ui_state) => Some(ui_state.clone()),
        Err(_) => None,
    };

    // Resolve the "focused" project to scope the payload around.
    // Priority: browser override query param > ui_state.active_project_id.
    // Fall back to active_worktree_id's parent project if no active_project_id.
    let selected_project_id: Option<String> =
        selected_project_id_for_init(params.selected_project.as_deref(), ui_state.as_ref());

    // Validate the selected project exists and is a real project (not a folder).
    let selected_project = selected_project_id
        .as_deref()
        .and_then(|id| projects.iter().find(|p| p.id == id && !p.is_folder));

    // Fetch worktrees first (cheap JSON read), then overlap session lists with
    // windowed active-session messages so /api/init is one parallel disk phase.
    // Other projects stay lazy-loaded by the frontend on navigation.
    let (worktrees_by_project, sessions_by_worktree, mut active_sessions): (
        WorktreesByProject,
        SessionsByWorktree,
        std::collections::HashMap<String, crate::chat::types::Session>,
    ) = if let Some(project) = selected_project {
        let project_id = project.id.clone();
        let worktrees = crate::projects::list_worktrees(state.app.clone(), project_id.clone())
            .await
            .unwrap_or_default();

        let active_ids = focused_active_session_ids(ui_state.as_ref(), &worktrees);

        let sessions_future = {
            let app = state.app.clone();
            let worktrees = worktrees.clone();
            async move {
                let futures: Vec<_> =
                    worktrees
                        .into_iter()
                        .map(|wt| {
                            let app = app.clone();
                            async move {
                                let worktree_id = wt.id.clone();
                                let sessions = crate::chat::get_sessions(
                                    app,
                                    worktree_id.clone(),
                                    wt.path,
                                    None,
                                    Some(true),
                                )
                                .await
                                .unwrap_or_else(|_| crate::chat::types::WorktreeSessions {
                                    worktree_id: worktree_id.clone(),
                                    sessions: vec![],
                                    active_session_id: None,
                                    default_model: None,
                                    version: 2,
                                    branch_naming_completed: false,
                                });
                                (worktree_id, sessions)
                            }
                        })
                        .collect();
                futures_util::future::join_all(futures)
                    .await
                    .into_iter()
                    .collect::<SessionsByWorktree>()
            }
        };

        let active_future =
            load_active_sessions_windowed(state.app.clone(), &worktrees, &active_ids);

        let (sessions_by_worktree, active_sessions) = tokio::join!(sessions_future, active_future);

        let mut worktrees_by_project = std::collections::HashMap::new();
        worktrees_by_project.insert(project_id, worktrees);
        (worktrees_by_project, sessions_by_worktree, active_sessions)
    } else {
        (
            std::collections::HashMap::new(),
            std::collections::HashMap::new(),
            std::collections::HashMap::new(),
        )
    };

    // Only worktrees in the selected project are "known" for validation/cleanup.
    // Entries in ui_state.active_session_ids for worktrees outside this scope
    // are left untouched — we don't have the data to judge them.
    let is_active_session_valid = |worktree_id: &str, session_id: &str| {
        sessions_by_worktree
            .get(worktree_id)
            .map(|ws| {
                ws.sessions
                    .iter()
                    .any(|s| s.id == session_id && s.archived_at.is_none())
            })
            .unwrap_or(false)
    };
    let is_worktree_in_scope = |worktree_id: &str| sessions_by_worktree.contains_key(worktree_id);

    let mut cleaned_active_sessions: Vec<(String, Option<String>)> = Vec::new();

    // Clean up stale active_session_ids that reference deleted/archived sessions.
    // Only operates on worktrees inside the selected project's scope (where
    // we have authoritative session data). Out-of-scope entries are preserved.
    if let Some(ref mut ui) = ui_state {
        let stale_keys: Vec<String> = ui
            .active_session_ids
            .iter()
            .filter(|(worktree_id, session_id)| {
                is_worktree_in_scope(worktree_id)
                    && !is_active_session_valid(worktree_id, session_id)
            })
            .map(|(k, _)| k.clone())
            .collect();

        for worktree_id in stale_keys {
            let old_id = ui.active_session_ids.remove(&worktree_id);
            // Drop the invalid windowed payload if we raced it with session lists.
            if let Some(ref stale_id) = old_id {
                active_sessions.remove(stale_id);
            }
            let fallback_session_id = sessions_by_worktree
                .get(&worktree_id)
                .and_then(|ws| ws.sessions.iter().find(|s| s.archived_at.is_none()))
                .map(|fallback| fallback.id.clone());

            if let Some(ref fallback_id) = fallback_session_id {
                log::info!(
                    "Replacing stale active session {} with {} for worktree {worktree_id}",
                    old_id.as_deref().unwrap_or("?"),
                    fallback_id
                );
                ui.active_session_ids
                    .insert(worktree_id.clone(), fallback_id.clone());
            } else {
                log::info!(
                    "Removed stale active session {} for worktree {worktree_id} (no fallback)",
                    old_id.as_deref().unwrap_or("?")
                );
            }

            cleaned_active_sessions.push((worktree_id, fallback_session_id));
        }
    }

    // If cleanup replaced a stale id with a fallback, load that session now
    // (uncommon path — only when the focused session was deleted/archived).
    if !cleaned_active_sessions.is_empty() {
        let worktree_map: std::collections::HashMap<&str, &crate::projects::types::Worktree> =
            worktrees_by_project
                .values()
                .flat_map(|wts| wts.iter())
                .map(|wt| (wt.id.as_str(), wt))
                .collect();

        let fallback_futures: Vec<_> = cleaned_active_sessions
            .iter()
            .filter_map(|(worktree_id, fallback_id)| {
                let session_id = fallback_id.as_ref()?;
                let wt = worktree_map.get(worktree_id.as_str())?;
                let app = state.app.clone();
                let wt_path = wt.path.clone();
                let sess_id = session_id.clone();
                let wt_id = worktree_id.clone();
                Some(async move {
                    match crate::chat::get_session(
                        app,
                        wt_id,
                        wt_path,
                        sess_id.clone(),
                        Some(INIT_MESSAGE_WINDOW),
                    )
                    .await
                    {
                        Ok(session) => Some((sess_id, session)),
                        Err(e) => {
                            log::warn!("Failed to load fallback active session {sess_id}: {e}");
                            None
                        }
                    }
                })
            })
            .collect();

        for (sess_id, session) in futures_util::future::join_all(fallback_futures)
            .await
            .into_iter()
            .flatten()
        {
            active_sessions.insert(sess_id, session);
        }

        match crate::load_ui_state(state.app.clone()).await {
            Ok(mut latest_ui_state) => {
                let mut persisted_cleanup = false;

                for (worktree_id, fallback_session_id) in &cleaned_active_sessions {
                    let should_update = latest_ui_state
                        .active_session_ids
                        .get(worktree_id)
                        .map(|session_id| !is_active_session_valid(worktree_id, session_id))
                        .unwrap_or(false);

                    if !should_update {
                        continue;
                    }

                    persisted_cleanup = true;

                    if let Some(fallback_id) = fallback_session_id {
                        latest_ui_state
                            .active_session_ids
                            .insert(worktree_id.clone(), fallback_id.clone());
                    } else {
                        latest_ui_state.active_session_ids.remove(worktree_id);
                    }
                }

                if persisted_cleanup {
                    if let Err(e) = crate::save_ui_state(state.app.clone(), latest_ui_state).await {
                        log::error!("Failed to persist cleaned ui_state for /api/init: {e}");
                    } else if let Err(e) = state.app.emit_all(
                        "cache:invalidate",
                        &serde_json::json!({ "keys": ["ui-state"] }),
                    ) {
                        log::error!("Failed to emit cache:invalidate after ui_state cleanup: {e}");
                    }
                }
            }
            Err(e) => {
                log::error!(
                    "Failed to reload ui_state before persisting cleanup for /api/init: {e}"
                );
            }
        }
    }

    // Serialize projects (always included)
    if let Ok(val) = serde_json::to_value(&projects) {
        response["projects"] = val;
    }

    // Only emit worktrees/sessions keys when we actually have data.
    // Frontend checks `if (data.worktreesByProject)` etc. — omitting the key
    // signals lazy-load via TanStack Query hooks.
    if !worktrees_by_project.is_empty() {
        if let Ok(val) = serde_json::to_value(&worktrees_by_project) {
            response["worktreesByProject"] = val;
        }
    }

    if !sessions_by_worktree.is_empty() {
        if let Ok(val) = serde_json::to_value(&sessions_by_worktree) {
            response["sessionsByWorktree"] = val;
        }
    }

    if !active_sessions.is_empty() {
        if let Ok(val) = serde_json::to_value(&active_sessions) {
            response["activeSessions"] = val;
        }
    }

    if let Ok(app_data_dir) = state.app.path().app_data_dir() {
        response["appDataDir"] = Value::String(app_data_dir.to_string_lossy().to_string());
    }

    match preferences_result {
        Ok(preferences) => {
            if let Ok(val) = serde_json::to_value(&preferences) {
                response["preferences"] = val;
            }
        }
        Err(e) => {
            log::error!("Failed to load preferences for /api/init: {e}");
            response["preferences"] = Value::Null;
        }
    }

    let running_sessions = crate::chat::registry::get_running_sessions();
    response["runningSessions"] = serde_json::to_value(&running_sessions).unwrap_or_default();

    // Replay events: only for running sessions that are also focused (in
    // active_sessions), capped at the last N events per session. The WebSocket
    // fresh WebSocket continues to stream the live event flow.
    if !running_sessions.is_empty() && !active_sessions.is_empty() {
        let focused: std::collections::HashSet<&String> = running_sessions
            .iter()
            .filter(|id| active_sessions.contains_key(id.as_str()))
            .collect();

        if !focused.is_empty() {
            let mut replay_events: Vec<Value> = state
                .app
                .try_state::<WsBroadcaster>()
                .map(|broadcaster| {
                    let mut events: Vec<Value> = focused
                        .iter()
                        .flat_map(|session_id| {
                            let buffered = broadcaster.replay_events(session_id, 0);
                            let start = buffered.len().saturating_sub(INIT_REPLAY_EVENT_CAP);
                            buffered[start..].to_vec()
                        })
                        .filter_map(|(_, json)| serde_json::from_str::<Value>(&json).ok())
                        .collect();
                    events.sort_by_key(|event| {
                        event
                            .get("seq")
                            .and_then(|seq| seq.as_u64())
                            .unwrap_or_default()
                    });
                    events
                })
                .unwrap_or_default();

            replay_events.dedup_by(|a, b| {
                a.get("seq").and_then(|seq| seq.as_u64())
                    == b.get("seq").and_then(|seq| seq.as_u64())
            });

            if !replay_events.is_empty() {
                response["replayEvents"] = Value::Array(replay_events);
            }
        }
    }

    match ui_state {
        Some(cleaned_ui) => {
            if let Ok(val) = serde_json::to_value(&cleaned_ui) {
                response["uiState"] = val;
            }
        }
        None => {
            if let Err(e) = &ui_state_result {
                log::error!("Failed to load ui_state for /api/init: {e}");
            }
            response["uiState"] = Value::Null;
        }
    }

    Json(response).into_response()
}

/// Guess MIME type from file extension.
fn mime_from_extension(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("txt") => "text/plain; charset=utf-8",
        Some("json") => "application/json",
        Some("md") => "text/markdown; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Serve files from the app data directory (authenticated).
/// Used by the web view to load images, avatars, and other assets
/// that Tauri's asset:// protocol would serve in native mode.
async fn file_handler(
    AxumPath(filepath): AxumPath<String>,
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
) -> Response {
    // Validate token
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), &headers, &state.token)
    {
        return (StatusCode::UNAUTHORIZED, "Invalid token").into_response();
    }

    // Resolve app data directory
    let app_data_dir = match state.app.path().app_data_dir() {
        Ok(dir) => dir,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Cannot resolve app data dir",
            )
                .into_response()
        }
    };

    // Build requested path and canonicalize
    let requested = app_data_dir.join(&filepath);
    let canonical = match requested.canonicalize() {
        Ok(p) => p,
        Err(_) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };

    // Security: ensure path is within app data dir (prevents traversal)
    let canonical_base = match app_data_dir.canonicalize() {
        Ok(p) => p,
        Err(_) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Cannot resolve base dir").into_response()
        }
    };
    if !canonical.starts_with(&canonical_base) {
        return (StatusCode::FORBIDDEN, "Access denied").into_response();
    }

    // Only serve files, not directories
    if !canonical.is_file() {
        return (StatusCode::NOT_FOUND, "Not a file").into_response();
    }

    // Read and serve the file
    let mime = mime_from_extension(&canonical);
    match tokio::fs::read(&canonical).await {
        Ok(bytes) => Response::builder()
            .header("Content-Type", mime)
            .header("Cache-Control", "private, max-age=3600")
            .body(axum::body::Body::from(bytes))
            .unwrap()
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "Cannot read file").into_response(),
    }
}

fn validate_token(params: &WsAuth, headers: &HeaderMap, state: &AppState) -> Result<(), Response> {
    if state.token_required
        && !request_is_authorized(params.token.as_deref(), headers, &state.token)
    {
        return Err((StatusCode::UNAUTHORIZED, "Invalid token").into_response());
    }
    Ok(())
}

fn canonicalize_known_project_roots(app: &AppHandle) -> Result<Vec<std::path::PathBuf>, Response> {
    let data = crate::projects::storage::load_projects_data(app).map_err(|e| {
        log::warn!("Failed to load projects for project file request: {e}");
        (StatusCode::INTERNAL_SERVER_ERROR, "Cannot load projects").into_response()
    })?;

    let mut roots = Vec::new();
    for project in data.projects {
        if project.is_folder || project.path.is_empty() {
            continue;
        }
        if let Ok(path) = std::path::Path::new(&project.path).canonicalize() {
            roots.push(path);
        }
    }
    for worktree in data.worktrees {
        if let Ok(path) = std::path::Path::new(&worktree.path).canonicalize() {
            roots.push(path);
        }
    }

    Ok(roots)
}

fn path_is_in_known_roots(path: &std::path::Path, roots: &[std::path::PathBuf]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

/// Serve files from known project/worktree directories (authenticated).
/// Used by browser-mode clients for auto-detected project avatars, matching
/// the native asset protocol's project directory allowlist.
async fn project_file_handler(
    AxumPath(filepath): AxumPath<String>,
    headers: HeaderMap,
    Query(params): Query<WsAuth>,
    State(state): State<AppState>,
) -> Response {
    if let Err(response) = validate_token(&params, &headers, &state) {
        return response;
    }

    let requested = std::path::PathBuf::from(&filepath);
    if !requested.is_absolute() {
        return (StatusCode::BAD_REQUEST, "Expected absolute file path").into_response();
    }

    let canonical = match requested.canonicalize() {
        Ok(path) => path,
        Err(_) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };
    if !canonical.is_file() {
        return (StatusCode::NOT_FOUND, "Not a file").into_response();
    }

    let roots = match canonicalize_known_project_roots(&state.app) {
        Ok(roots) => roots,
        Err(response) => return response,
    };
    if !path_is_in_known_roots(&canonical, &roots) {
        return (StatusCode::FORBIDDEN, "Access denied").into_response();
    }

    let mime = mime_from_extension(&canonical);
    match tokio::fs::read(&canonical).await {
        Ok(bytes) => Response::builder()
            .header("Content-Type", mime)
            .header("Cache-Control", "private, max-age=3600")
            .body(Body::from(bytes))
            .unwrap()
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "Cannot read file").into_response(),
    }
}

async fn preview_index_handler(
    AxumPath((root_id, sig)): AxumPath<(String, String)>,
    State(state): State<AppState>,
) -> Response {
    serve_preview(&state, &root_id, &sig, "").await
}

/// Static preview of a project/worktree file for remote clients (see
/// `preview.rs`). Authorized by the per-root signature in the path.
async fn preview_handler(
    AxumPath((root_id, sig, relpath)): AxumPath<(String, String, String)>,
    State(state): State<AppState>,
) -> Response {
    serve_preview(&state, &root_id, &sig, &relpath).await
}

async fn serve_preview(state: &AppState, root_id: &str, sig: &str, relpath: &str) -> Response {
    use super::preview;

    if state.token_required && !preview::sig_is_valid(&state.token, root_id, sig) {
        return (StatusCode::UNAUTHORIZED, "Invalid preview link").into_response();
    }
    let Some(path) = preview::resolve_preview_file(&state.app, root_id, relpath) else {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    };
    match tokio::fs::read(&path).await {
        Ok(bytes) => Response::builder()
            .header("Content-Type", preview::preview_mime(&path))
            // Agents rewrite these files constantly.
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            // Opaque origin: the page shares an origin with the web UI and
            // must not read its stored token.
            .header(
                "Content-Security-Policy",
                "sandbox allow-scripts allow-forms allow-popups allow-modals",
            )
            .body(Body::from(bytes))
            .unwrap()
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "Cannot read file").into_response(),
    }
}

fn static_mime_from_extension(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("webmanifest") => "application/manifest+json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

async fn static_handler(uri: Uri, State(state): State<AppState>) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    if raw_path.split('/').any(|part| part == "..") {
        return (StatusCode::FORBIDDEN, "Access denied").into_response();
    }

    if let Some(response) = try_static_filesystem_response(raw_path, &state.dist_path).await {
        return response;
    }

    embedded_static_response(raw_path)
}

async fn try_static_filesystem_response(
    raw_path: &str,
    dist_path: &std::path::Path,
) -> Option<Response> {
    let index_path = dist_path.join("index.html");
    let requested_path = if raw_path.is_empty() {
        index_path.clone()
    } else {
        dist_path.join(raw_path)
    };

    let path = match tokio::fs::metadata(&requested_path).await {
        Ok(metadata) if metadata.is_file() => requested_path,
        Ok(metadata) if metadata.is_dir() => requested_path.join("index.html"),
        _ => index_path.clone(),
    };

    let canonical_base = match tokio::fs::canonicalize(dist_path).await {
        Ok(path) => path,
        Err(_) => return None,
    };
    let canonical_path = match tokio::fs::canonicalize(&path).await {
        Ok(path) => path,
        Err(_) => return None,
    };
    if !canonical_path.starts_with(canonical_base) {
        return Some((StatusCode::FORBIDDEN, "Access denied").into_response());
    }

    let bytes = match tokio::fs::read(&canonical_path).await {
        Ok(bytes) => bytes,
        Err(_) => return None,
    };

    let canonical_index = index_path.canonicalize().unwrap_or(index_path);
    let is_index = canonical_path == canonical_index;
    let file_name = canonical_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let cache_control = static_cache_control(is_index, file_name);

    Some(
        Response::builder()
            .header(
                header::CONTENT_TYPE,
                static_mime_from_extension(&canonical_path),
            )
            .header(header::CACHE_CONTROL, cache_control)
            .body(Body::from(bytes))
            .unwrap()
            .into_response(),
    )
}

/// Files at a fixed name that must reach the browser fresh on every load:
/// the build id, the service worker (a cached `sw.js` could never update
/// itself, #72) and the web app manifest. Everything else in the bundle has
/// a content-hashed name and is cached for a year.
const NO_STORE_STATIC_FILES: &[&str] = &["jean-build.json", "sw.js", "manifest.webmanifest"];

fn static_cache_control(is_index: bool, file_name: &str) -> &'static str {
    if is_index || NO_STORE_STATIC_FILES.contains(&file_name) {
        "no-store"
    } else {
        "public, max-age=31536000, immutable"
    }
}

fn embedded_asset_path_for_request(raw_path: &str) -> &str {
    if raw_path.is_empty() || !raw_path.contains('.') {
        "index.html"
    } else {
        raw_path
    }
}

fn embedded_static_response(raw_path: &str) -> Response {
    let asset_path = embedded_asset_path_for_request(raw_path);
    let data = assets::get(asset_path).or_else(|| assets::get("index.html"));

    let Some(data) = data else {
        return (
            StatusCode::NOT_FOUND,
            "Frontend assets not found. Run `bun run build` before building splitkick-server.",
        )
            .into_response();
    };

    let is_index = asset_path == "index.html";
    let cache_control = static_cache_control(is_index, asset_path);

    Response::builder()
        .header(
            header::CONTENT_TYPE,
            static_mime_from_extension(std::path::Path::new(asset_path)),
        )
        .header(header::CACHE_CONTROL, cache_control)
        .body(Body::from(data.into_owned()))
        .unwrap()
}

fn parse_bind_ip(host: &str) -> Result<IpAddr, String> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return Err("Bind address cannot be empty".to_string());
    }

    if trimmed.eq_ignore_ascii_case("localhost") {
        return Ok(IpAddr::V4(Ipv4Addr::LOCALHOST));
    }

    trimmed
        .parse::<IpAddr>()
        .map_err(|_| format!("Invalid bind address '{trimmed}'. Use an IP address or 'localhost'"))
}

pub(crate) fn validate_bind_host(host: &str) -> Result<String, String> {
    let trimmed = host.trim();
    parse_bind_ip(trimmed)?;

    if trimmed.eq_ignore_ascii_case("localhost") {
        Ok("localhost".to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn display_host_for_bind_ip(bind_ip: IpAddr) -> String {
    display_ip_for_bind_ip_with_candidates(
        bind_ip,
        get_if_addrs()
            .into_iter()
            .flatten()
            .map(|interface| interface.ip()),
    )
    .to_string()
}

fn display_ip_for_bind_ip_with_candidates(
    bind_ip: IpAddr,
    candidates: impl IntoIterator<Item = IpAddr>,
) -> IpAddr {
    if !bind_ip.is_unspecified() {
        return bind_ip;
    }

    let mut ipv4_candidate = None;
    let mut ipv6_candidate = None;

    for ip in candidates {
        if !is_displayable_bind_ip_candidate(ip) {
            continue;
        }

        match ip {
            IpAddr::V4(_) if ipv4_candidate.is_none() => ipv4_candidate = Some(ip),
            IpAddr::V6(_) if ipv6_candidate.is_none() => ipv6_candidate = Some(ip),
            _ => {}
        }
    }

    match bind_ip {
        IpAddr::V4(_) => ipv4_candidate.unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST)),
        IpAddr::V6(_) => ipv6_candidate
            .or(ipv4_candidate)
            .unwrap_or(IpAddr::V6(Ipv6Addr::LOCALHOST)),
    }
}

fn is_displayable_bind_ip_candidate(ip: IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }

    !matches!(ip, IpAddr::V6(v6) if v6.is_unicast_link_local())
}

fn format_http_url(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("http://[{host}]:{port}")
    } else {
        format!("http://{host}:{port}")
    }
}

fn token_from_query_or_bearer(query_token: Option<&str>, headers: &HeaderMap) -> Option<String> {
    if let Some(token) = query_token.filter(|token| !token.is_empty()) {
        return Some(token.to_string());
    }

    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    value
        .strip_prefix("Bearer ")
        .or_else(|| value.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(ToOwned::to_owned)
}

fn request_is_authorized(query_token: Option<&str>, headers: &HeaderMap, expected: &str) -> bool {
    token_from_query_or_bearer(query_token, headers)
        .as_deref()
        .is_some_and(|provided| auth::validate_token(provided, expected))
}

pub fn list_bind_host_options() -> Vec<BindHostOption> {
    let mut seen = HashSet::from([
        "127.0.0.1".to_string(),
        "0.0.0.0".to_string(),
        "::1".to_string(),
        "::".to_string(),
    ]);
    let mut options = vec![
        BindHostOption {
            host: "127.0.0.1".to_string(),
            label: "This device only (localhost)".to_string(),
        },
        BindHostOption {
            host: "0.0.0.0".to_string(),
            label: "All interfaces".to_string(),
        },
    ];
    let mut detected = Vec::new();

    if let Ok(interfaces) = get_if_addrs() {
        for interface in interfaces {
            let ip = interface.ip();
            if !is_displayable_bind_ip_candidate(ip) {
                continue;
            }

            let host = ip.to_string();
            if !seen.insert(host.clone()) {
                continue;
            }

            detected.push(BindHostOption {
                label: bind_host_option_label(&interface.name, ip),
                host,
            });
        }
    }

    detected.sort_by(|left, right| {
        bind_host_option_rank(&left.host)
            .cmp(&bind_host_option_rank(&right.host))
            .then_with(|| left.label.cmp(&right.label))
    });
    options.extend(detected);
    options
}

fn bind_host_option_label(interface_name: &str, ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) if is_tailscale_ipv4(v4) => format!("Tailscale ({v4})"),
        IpAddr::V6(v6) if is_tailscale_ipv6(v6) => format!("Tailscale ({v6})"),
        IpAddr::V4(v4) if v4.is_private() => format!("Local network ({interface_name}: {v4})"),
        IpAddr::V4(v4) => format!("{interface_name} ({v4})"),
        IpAddr::V6(v6) => format!("{interface_name} ({v6})"),
    }
}

fn bind_host_option_rank(host: &str) -> u8 {
    host.parse::<IpAddr>()
        .map(|ip| match ip {
            IpAddr::V4(v4) if is_tailscale_ipv4(v4) => 0,
            IpAddr::V6(v6) if is_tailscale_ipv6(v6) => 0,
            IpAddr::V4(v4) if v4.is_private() => 1,
            IpAddr::V4(_) => 2,
            IpAddr::V6(_) => 3,
        })
        .unwrap_or(4)
}

pub(crate) fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

pub(crate) fn is_tailscale_ipv6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    segments[0] == 0xfd7a && segments[1] == 0x115c && segments[2] == 0xa1e0
}

/// Get current server status. Called from dispatch.
/// Preview URL path (no host) for an absolute file path on this backend.
pub async fn get_preview_url(app: AppHandle, path: String) -> Result<String, String> {
    let token = match app.try_state::<Arc<Mutex<Option<HttpServerHandle>>>>() {
        Some(handle_state) => handle_state.lock().await.as_ref().map(|h| h.token.clone()),
        None => None,
    }
    .ok_or("HTTP server is not running")?;
    super::preview::preview_url_path(&app, &token, &path)
}

pub async fn get_server_status(app: AppHandle) -> ServerStatus {
    match app.try_state::<Arc<Mutex<Option<HttpServerHandle>>>>() {
        Some(handle_state) => {
            let handle = handle_state.lock().await;
            match handle.as_ref() {
                Some(h) => ServerStatus {
                    running: true,
                    url: Some(h.url.clone()),
                    token: Some(h.token.clone()),
                    port: Some(h.port),
                    bind_host: Some(h.bind_host.clone()),
                    localhost_only: Some(h.localhost_only),
                },
                None => ServerStatus {
                    running: false,
                    url: None,
                    token: None,
                    port: None,
                    bind_host: None,
                    localhost_only: None,
                },
            }
        }
        None => ServerStatus {
            running: false,
            url: None,
            token: None,
            port: None,
            bind_host: None,
            localhost_only: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::{
        bind_host_option_label, bind_host_option_rank, display_host_for_bind_ip,
        display_ip_for_bind_ip_with_candidates, embedded_asset_path_for_request, format_http_url,
        is_tailscale_ipv4, parse_bind_ip, path_is_in_known_roots, static_cache_control,
        token_from_query_or_bearer, validate_bind_host,
    };
    use axum::http::{HeaderMap, HeaderValue};
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

    #[test]
    fn static_cache_control_keeps_fixed_name_files_fresh() {
        for name in ["jean-build.json", "sw.js", "manifest.webmanifest"] {
            assert_eq!(static_cache_control(false, name), "no-store", "{name}");
        }
        assert_eq!(static_cache_control(true, "index.html"), "no-store");
        assert_eq!(
            static_cache_control(false, "assets/index-abc123.js"),
            "public, max-age=31536000, immutable"
        );
    }

    #[test]
    fn parse_bind_ip_accepts_localhost_and_ip_literals() {
        assert_eq!(
            parse_bind_ip("localhost").unwrap(),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );
        assert_eq!(
            parse_bind_ip("100.64.0.1").unwrap(),
            IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))
        );
        assert_eq!(
            parse_bind_ip("::1").unwrap(),
            IpAddr::V6(Ipv6Addr::LOCALHOST)
        );
    }

    #[test]
    fn token_auth_accepts_bearer_authorization_header() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            HeaderValue::from_static("Bearer secret-token"),
        );

        assert_eq!(
            token_from_query_or_bearer(None, &headers),
            Some("secret-token".to_string())
        );
    }

    #[test]
    fn token_auth_prefers_query_token_for_browser_compatibility() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            HeaderValue::from_static("Bearer header-token"),
        );

        assert_eq!(
            token_from_query_or_bearer(Some("query-token"), &headers),
            Some("query-token".to_string())
        );
    }

    #[test]
    fn parse_bind_ip_rejects_invalid_values() {
        let error = parse_bind_ip("tailscale").unwrap_err();
        assert!(error.contains("Invalid bind address"));

        let empty_error = parse_bind_ip("").unwrap_err();
        assert!(empty_error.contains("cannot be empty"));
    }

    #[test]
    fn validate_bind_host_trims_and_normalizes_localhost() {
        assert_eq!(validate_bind_host(" LOCALHOST ").unwrap(), "localhost");
        assert_eq!(
            validate_bind_host(" 100.110.76.47 ").unwrap(),
            "100.110.76.47"
        );
    }

    #[test]
    fn display_host_uses_specific_bind_ip_directly() {
        assert_eq!(
            display_host_for_bind_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))),
            "100.64.0.1"
        );
        assert_eq!(
            display_host_for_bind_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)),
            "::1"
        );
    }

    #[test]
    fn ipv4_wildcard_display_host_uses_first_valid_ipv4_candidate() {
        assert_eq!(
            display_ip_for_bind_ip_with_candidates(
                IpAddr::V4(Ipv4Addr::UNSPECIFIED),
                [
                    IpAddr::V6(Ipv6Addr::LOCALHOST),
                    IpAddr::V4(Ipv4Addr::new(192, 168, 1, 25)),
                    IpAddr::V6("fd7a:115c:a1e0::1".parse::<Ipv6Addr>().unwrap()),
                ],
            ),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 25))
        );
    }

    #[test]
    fn ipv6_wildcard_display_host_prefers_valid_ipv6_candidate() {
        assert_eq!(
            display_ip_for_bind_ip_with_candidates(
                IpAddr::V6(Ipv6Addr::UNSPECIFIED),
                [
                    IpAddr::V4(Ipv4Addr::new(192, 168, 1, 25)),
                    IpAddr::V6("fd7a:115c:a1e0::1".parse::<Ipv6Addr>().unwrap()),
                ],
            ),
            IpAddr::V6("fd7a:115c:a1e0::1".parse::<Ipv6Addr>().unwrap())
        );
    }

    #[test]
    fn ipv6_wildcard_display_host_falls_back_to_ipv4_when_needed() {
        assert_eq!(
            display_ip_for_bind_ip_with_candidates(
                IpAddr::V6(Ipv6Addr::UNSPECIFIED),
                [IpAddr::V4(Ipv4Addr::new(192, 168, 1, 25))],
            ),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 25))
        );
    }

    #[test]
    fn ipv6_wildcard_display_host_falls_back_to_ipv6_localhost_when_no_candidates() {
        assert_eq!(
            display_ip_for_bind_ip_with_candidates(IpAddr::V6(Ipv6Addr::UNSPECIFIED), []),
            IpAddr::V6(Ipv6Addr::LOCALHOST)
        );
    }

    #[test]
    fn format_http_url_wraps_ipv6_hosts() {
        assert_eq!(
            format_http_url("100.64.0.1", 3456),
            "http://100.64.0.1:3456"
        );
        assert_eq!(format_http_url("::1", 3456), "http://[::1]:3456");
    }

    #[test]
    fn embedded_asset_path_maps_root_and_spa_routes_to_index() {
        assert_eq!(embedded_asset_path_for_request(""), "index.html");
        assert_eq!(
            embedded_asset_path_for_request("projects/abc"),
            "index.html"
        );
    }

    #[test]
    fn embedded_asset_path_keeps_asset_paths() {
        assert_eq!(
            embedded_asset_path_for_request("assets/app.js"),
            "assets/app.js"
        );
    }

    #[test]
    fn wildcard_display_urls_never_use_unspecified_hosts() {
        let ipv6_url = format_http_url(
            &display_ip_for_bind_ip_with_candidates(
                IpAddr::V6(Ipv6Addr::UNSPECIFIED),
                [IpAddr::V6("fd7a:115c:a1e0::1".parse::<Ipv6Addr>().unwrap())],
            )
            .to_string(),
            3456,
        );
        assert_eq!(ipv6_url, "http://[fd7a:115c:a1e0::1]:3456");

        let fallback_url = format_http_url(
            &display_ip_for_bind_ip_with_candidates(IpAddr::V6(Ipv6Addr::UNSPECIFIED), [])
                .to_string(),
            3456,
        );
        assert_ne!(fallback_url, "http://[::]:3456");
        assert_eq!(fallback_url, "http://[::1]:3456");
    }

    #[test]
    fn tailscale_ipv4_detection_matches_cgnat_range() {
        assert!(is_tailscale_ipv4(Ipv4Addr::new(100, 110, 76, 47)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(100, 63, 0, 1)));
        assert!(!is_tailscale_ipv4(Ipv4Addr::new(192, 168, 1, 10)));
    }

    #[test]
    fn tailscale_ipv6_detection_matches_known_prefix() {
        assert!(super::is_tailscale_ipv6(
            "fd7a:115c:a1e0::1".parse::<Ipv6Addr>().unwrap()
        ));
        assert!(!super::is_tailscale_ipv6(
            "fd00::1".parse::<Ipv6Addr>().unwrap()
        ));
    }

    #[test]
    fn bind_host_labels_prioritize_tailscale_and_lan_ips() {
        assert_eq!(
            bind_host_option_label("utun4", IpAddr::V4(Ipv4Addr::new(100, 110, 76, 47))),
            "Tailscale (100.110.76.47)"
        );
        assert_eq!(
            bind_host_option_label("en0", IpAddr::V4(Ipv4Addr::new(192, 168, 18, 17))),
            "Local network (en0: 192.168.18.17)"
        );
        assert!(bind_host_option_rank("100.110.76.47") < bind_host_option_rank("192.168.18.17"));
    }

    #[test]
    fn bind_host_options_include_default_presets() {
        let options = super::list_bind_host_options();
        assert!(options.iter().any(|option| option.host == "127.0.0.1"));
        assert!(options.iter().any(|option| option.host == "0.0.0.0"));
    }

    #[test]
    fn asset_responses_vary_only_by_encoding() {
        let mut headers = HeaderMap::new();
        headers.append(
            axum::http::header::VARY,
            HeaderValue::from_static("accept-encoding"),
        );
        headers.append(
            axum::http::header::VARY,
            HeaderValue::from_static(
                "origin, access-control-request-method, access-control-request-headers",
            ),
        );

        super::drop_origin_from_vary(&mut headers);

        let vary: Vec<_> = headers.get_all(axum::http::header::VARY).iter().collect();
        assert_eq!(vary, [HeaderValue::from_static("accept-encoding")]);

        let mut cors_only = HeaderMap::new();
        cors_only.insert(axum::http::header::VARY, HeaderValue::from_static("Origin"));
        super::drop_origin_from_vary(&mut cors_only);
        assert!(cors_only.get(axum::http::header::VARY).is_none());
    }

    #[test]
    fn init_preloads_only_the_active_worktrees_session() {
        let worktree = |id: &str| -> crate::projects::types::Worktree {
            serde_json::from_value(serde_json::json!({
                "id": id, "project_id": "p1", "name": id, "path": format!("/tmp/{id}"),
                "branch": id, "created_at": 0,
            }))
            .unwrap()
        };
        let worktrees = vec![worktree("wt-1"), worktree("wt-2")];
        let mut ui_state = crate::UIState {
            active_worktree_id: Some("wt-2".to_string()),
            ..Default::default()
        };
        ui_state
            .active_session_ids
            .insert("wt-1".into(), "s-1".into());
        ui_state
            .active_session_ids
            .insert("wt-2".into(), "s-2".into());

        let ids = super::focused_active_session_ids(Some(&ui_state), &worktrees);
        assert_eq!(ids.len(), 1);
        assert_eq!(ids.get("wt-2").map(String::as_str), Some("s-2"));

        // The canvas (no worktree open) or a worktree of another project:
        // no chat is shown, so nothing is preloaded.
        ui_state.active_worktree_id = None;
        assert!(super::focused_active_session_ids(Some(&ui_state), &worktrees).is_empty());
        ui_state.active_worktree_id = Some("other".to_string());
        assert!(super::focused_active_session_ids(Some(&ui_state), &worktrees).is_empty());
        assert!(super::focused_active_session_ids(None, &worktrees).is_empty());
    }

    #[test]
    fn selected_project_id_for_init_prefers_browser_state() {
        let ui_state = crate::UIState {
            active_project_id: Some("disk-project".to_string()),
            ..Default::default()
        };

        assert_eq!(
            super::selected_project_id_for_init(Some("browser-project"), Some(&ui_state)),
            Some("browser-project".to_string())
        );
    }

    #[test]
    fn selected_project_id_for_init_falls_back_to_ui_state() {
        let ui_state = crate::UIState {
            active_project_id: Some("disk-project".to_string()),
            ..Default::default()
        };

        assert_eq!(
            super::selected_project_id_for_init(None, Some(&ui_state)),
            Some("disk-project".to_string())
        );
    }

    #[test]
    fn selected_project_id_for_init_ignores_empty_values() {
        let ui_state = crate::UIState {
            active_project_id: Some(String::new()),
            ..Default::default()
        };

        assert_eq!(
            super::selected_project_id_for_init(Some(""), Some(&ui_state)),
            None
        );
    }

    #[test]
    fn server_platform_name_matches_supported_frontend_values() {
        assert!(matches!(
            crate::server_platform_name(),
            "mac" | "windows" | "linux"
        ));
    }

    #[test]
    fn default_cors_origins_allow_native_jean_clients() {
        let origins: Vec<String> = super::cors_origins("")
            .into_iter()
            .map(|value| value.to_str().expect("valid origin").to_string())
            .collect();

        assert!(origins.contains(&"tauri://localhost".to_string()));
        assert!(origins.contains(&"http://tauri.localhost".to_string()));
        assert!(origins.contains(&"https://tauri.localhost".to_string()));
        assert!(origins.contains(&"http://localhost:1420".to_string()));
    }

    #[test]
    fn test_path_is_in_known_roots_allows_nested_project_file() {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = dir.path().join("project");
        let nested = root.join("public").join("favicon.png");
        std::fs::create_dir_all(nested.parent().expect("nested parent")).expect("create dirs");
        std::fs::write(&nested, "png").expect("write file");

        let canonical_root = root.canonicalize().expect("canonical root");
        let canonical_nested = nested.canonicalize().expect("canonical nested");

        assert!(path_is_in_known_roots(&canonical_nested, &[canonical_root]));
    }

    #[test]
    fn test_path_is_in_known_roots_rejects_sibling_prefix() {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = dir.path().join("project");
        let sibling = dir.path().join("project-other").join("favicon.png");
        std::fs::create_dir_all(&root).expect("create root");
        std::fs::create_dir_all(sibling.parent().expect("sibling parent")).expect("create sibling");
        std::fs::write(&sibling, "png").expect("write file");

        let canonical_root = root.canonicalize().expect("canonical root");
        let canonical_sibling = sibling.canonicalize().expect("canonical sibling");

        assert!(!path_is_in_known_roots(
            &canonical_sibling,
            &[canonical_root]
        ));
    }

    /// `POST /api/invoke` runs dispatch commands over plain HTTP: token checked,
    /// errors reported as JSON, and bodies above axum's 2 MB default accepted.
    #[tokio::test(flavor = "multi_thread")]
    async fn invoke_route_dispatches_commands_with_token_auth() {
        use reqwest::StatusCode;
        use serde_json::Value;

        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let handle = crate::http_server::server::start_server(
            app,
            0,
            "secret".to_string(),
            "127.0.0.1".to_string(),
            true,
        )
        .await
        .unwrap();
        let base = format!("http://127.0.0.1:{}/api/invoke", handle.port);
        let client = reqwest::Client::new();
        let post = |token: &str, body: Value| {
            client
                .post(format!("{base}?token={token}"))
                .json(&body)
                .send()
        };

        let denied = post(
            "wrong",
            serde_json::json!({ "command": "get_server_platform" }),
        )
        .await
        .unwrap();
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        let body: Value = denied.json().await.unwrap();
        assert_eq!(body["ok"], false);

        // 3 MB of padding: above axum's default limit, below the route's own.
        let padding = "x".repeat(3 * 1024 * 1024);
        let ok = post(
            "secret",
            serde_json::json!({ "command": "get_server_platform", "args": { "pad": padding } }),
        )
        .await
        .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        let body: Value = ok.json().await.unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(
            body["data"],
            Value::String(crate::server_platform_name().to_string())
        );

        let failed = post(
            "secret",
            serde_json::json!({ "command": "no_such_command" }),
        )
        .await
        .unwrap();
        assert_eq!(failed.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body: Value = failed.json().await.unwrap();
        assert_eq!(body["ok"], false);
        assert!(body["error"].as_str().unwrap().contains("no_such_command"));

        let _ = handle.shutdown_tx.send(());
    }
    /// The stored color and group are cleaned before a client sees them (#167).
    #[test]
    fn instance_json_reports_name_color_and_group() {
        let prefs = crate::AppPreferences {
            session_backup_device_name: Some(" Mac 1 ".to_string()),
            web_access_instance_color: Some("#ff5a1f".to_string()),
            web_access_instance_group: Some(format!("  Office{}", " ".repeat(5))),
            web_access_instance_icon: Some("building-2".to_string()),
            ..Default::default()
        };
        assert_eq!(
            super::instance_json(&prefs),
            serde_json::json!({
                "name": "Mac 1",
                "color": "#FF5A1F",
                "group": "Office",
                "icon": "building-2",
            })
        );

        for bad in [
            "Server",
            "building_2",
            "-server",
            "server-",
            "a--b",
            "",
            "../x",
        ] {
            let prefs = crate::AppPreferences {
                web_access_instance_icon: Some(bad.to_string()),
                ..Default::default()
            };
            assert_eq!(
                super::instance_json(&prefs)["icon"],
                serde_json::Value::Null,
                "{bad}"
            );
        }

        for bad in ["FF5A1F", "#FF5A1", "#GGGGGG", ""] {
            let prefs = crate::AppPreferences {
                web_access_instance_color: Some(bad.to_string()),
                ..Default::default()
            };
            assert_eq!(
                super::instance_json(&prefs)["color"],
                serde_json::Value::Null,
                "{bad}"
            );
        }

        let prefs = crate::AppPreferences {
            web_access_instance_group: Some("x".repeat(50)),
            ..Default::default()
        };
        assert_eq!(super::instance_json(&prefs)["group"], "x".repeat(40));

        let prefs = crate::AppPreferences {
            web_access_instance_group: Some("   ".to_string()),
            ..Default::default()
        };
        let json = super::instance_json(&prefs);
        assert_eq!(json["group"], serde_json::Value::Null);
        assert_eq!(json["color"], serde_json::Value::Null);
    }

    /// `GET /api/auth` reports the instance in every 200 answer, with and
    /// without token auth, and never in the 401 answer (#167).
    #[tokio::test(flavor = "multi_thread")]
    async fn auth_route_reports_instance_only_when_authorized() {
        use reqwest::StatusCode;
        use serde_json::{json, Value};

        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        crate::patch_preferences(
            app.clone(),
            json!({
                "session_backup_device_name": "Mac 1",
                "web_access_instance_color": "#3B82F6",
                "web_access_instance_group": "Office",
                "web_access_instance_icon": "server",
            }),
        )
        .await
        .unwrap();
        let expected = json!({
            "name": "Mac 1",
            "color": "#3B82F6",
            "group": "Office",
            "icon": "server",
        });

        for token_required in [true, false] {
            let handle = crate::http_server::server::start_server(
                app.clone(),
                0,
                "secret".to_string(),
                "127.0.0.1".to_string(),
                token_required,
            )
            .await
            .unwrap();
            let base = format!("http://127.0.0.1:{}/api/auth", handle.port);
            let get = |query: &str| reqwest::get(format!("{base}{query}"));

            let ok = get("?token=secret").await.unwrap();
            assert_eq!(ok.status(), StatusCode::OK);
            let body: Value = ok.json().await.unwrap();
            assert_eq!(
                body["instance"], expected,
                "token_required={token_required}"
            );
            assert_eq!(body["instanceName"], "Mac 1");

            let other = get("?token=wrong").await.unwrap();
            if token_required {
                assert_eq!(other.status(), StatusCode::UNAUTHORIZED);
                let body: Value = other.json().await.unwrap();
                assert_eq!(body["ok"], false);
                assert!(body.get("instance").is_none());
                assert!(body.get("instanceName").is_none());
            } else {
                assert_eq!(other.status(), StatusCode::OK);
                let body: Value = other.json().await.unwrap();
                assert_eq!(body["instance"], expected);
            }

            let _ = handle.shutdown_tx.send(());
        }
    }
    /// `/api/auth` answers from memory and does not read the preferences file
    /// per request; a save updates the answer at once (#168).
    #[tokio::test(flavor = "multi_thread")]
    async fn auth_route_serves_instance_from_memory() {
        use serde_json::{json, Value};

        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        crate::patch_preferences(
            app.clone(),
            json!({ "session_backup_device_name": "Mac 1" }),
        )
        .await
        .unwrap();
        let handle = crate::http_server::server::start_server(
            app.clone(),
            0,
            "secret".to_string(),
            "127.0.0.1".to_string(),
            true,
        )
        .await
        .unwrap();
        let url = format!("http://127.0.0.1:{}/api/auth?token=secret", handle.port);
        let instance = || async {
            let body: Value = reqwest::get(&url).await.unwrap().json().await.unwrap();
            body["instance"].clone()
        };
        assert_eq!(instance().await["name"], "Mac 1");

        // A file that does not parse would fall back to the computer name if
        // the handler read it; from memory the answer stays the same.
        let prefs_path = crate::get_preferences_path(&app).unwrap();
        let saved = std::fs::read_to_string(&prefs_path).unwrap();
        std::fs::write(&prefs_path, "not json").unwrap();
        assert_eq!(instance().await["name"], "Mac 1");
        std::fs::write(&prefs_path, saved).unwrap();

        crate::patch_preferences(
            app.clone(),
            json!({ "session_backup_device_name": "Mac 2", "web_access_instance_group": "Servers" }),
        )
        .await
        .unwrap();
        let after_save = instance().await;
        assert_eq!(after_save["name"], "Mac 2");
        assert_eq!(after_save["group"], "Servers");

        let started = std::time::Instant::now();
        for _ in 0..20 {
            instance().await;
        }
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "20 calls took {:?}",
            started.elapsed()
        );

        let _ = handle.shutdown_tx.send(());
    }
}
