//! Contract tests for the `splitkick-server` binary.
//!
//! Each test spawns the real binary on a free port with its own temp HOME and
//! data dir, and talks to it over HTTP and WebSocket like a client does. No
//! AI CLI and no web build are needed. Run: `bun run test:server`.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio_tungstenite::tungstenite::{self, Message};

const BINARY: &str = env!("CARGO_BIN_EXE_splitkick-server");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const TOKEN: &str = "contract-test-token";
const ALLOWED_ORIGIN: &str = "http://allowed.example.test";

/// Sealed folders for one server: HOME and data dir live in one temp root.
struct Sandbox {
    root: TempDir,
}

impl Sandbox {
    fn new() -> Self {
        let root = tempfile::Builder::new()
            .prefix("sk-contract-")
            .tempdir()
            .unwrap();
        std::fs::create_dir_all(root.path().join("home")).unwrap();
        std::fs::create_dir_all(root.path().join("data")).unwrap();
        Self { root }
    }

    fn home(&self) -> PathBuf {
        self.root.path().join("home")
    }

    fn data(&self) -> PathBuf {
        self.root.path().join("data")
    }

    /// The binary with a sealed environment. Callers add the flags.
    fn command(&self) -> Command {
        let mut cmd = Command::new(BINARY);
        cmd.env_clear()
            .env("PATH", std::env::var("PATH").unwrap_or_default())
            // The Linux build reads PATH from `$SHELL -l -i`; keep it quick.
            .env("SHELL", "/bin/sh")
            .env("HOME", self.home())
            .env("SPLITKICK_DATA_DIR", self.data())
            .env(
                "SPLITKICK_IMPORT_SOURCE",
                self.root.path().join("no-import"),
            )
            .env("SPLITKICK_REMOTE_TOKEN_STORE", "file")
            .env("JEAN_ALLOWED_ORIGINS", ALLOWED_ORIGIN)
            // Debug builds overflow the default stack on some commands.
            .env("RUST_MIN_STACK", "33554432")
            .current_dir(self.home());
        // Windows sockets do not start without it (os error 10106, #179).
        if let Some(root) = std::env::var_os("SystemRoot") {
            cmd.env("SystemRoot", root);
        }
        cmd
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command().args(args).output().unwrap()
    }

    /// A git repo with one commit, to add as a project.
    fn repo(&self, name: &str) -> PathBuf {
        let path = self.root.path().join(name);
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("README.md"), "# Acme\n").unwrap();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["add", "README.md"],
            vec![
                "-c",
                "user.name=E2E",
                "-c",
                "user.email=e2e@example.invalid",
                "commit",
                "-q",
                "-m",
                "init",
            ],
        ] {
            let status = Command::new("git")
                .args(&args)
                .current_dir(&path)
                .env("HOME", self.home())
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        }
        path
    }
}

/// A running server. Killed when dropped.
struct Server {
    child: Child,
    port: u16,
}

impl Server {
    async fn start(sandbox: &Sandbox, extra: &[&str]) -> Self {
        let port = free_port();
        let mut args = vec![
            "--host".to_string(),
            "127.0.0.1".into(),
            "--port".into(),
            port.to_string(),
        ];
        args.extend(extra.iter().map(|arg| arg.to_string()));
        let log =
            std::fs::File::create(sandbox.root.path().join(format!("server-{port}.log"))).unwrap();
        let child = sandbox
            .command()
            .args(&args)
            .stdout(Stdio::from(log.try_clone().unwrap()))
            .stderr(Stdio::from(log))
            .spawn()
            .unwrap();
        let mut server = Self { child, port };
        server.wait_ready(sandbox.root.path()).await;
        server
    }

    async fn wait_ready(&mut self, root: &Path) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            if let Some(status) = self.child.try_wait().unwrap() {
                // The folder is deleted with the sandbox, so show the log here.
                let log = root.join(format!("server-{}.log", self.port));
                let log = std::fs::read_to_string(log).unwrap_or_default();
                panic!("server exited with {status}:\n{log}");
            }
            if let Ok(res) = reqwest::get(self.url("/readyz")).await {
                if res.status().is_success() {
                    return;
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        panic!("server did not start in 30 s");
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    fn ws_url(&self, token: Option<&str>) -> String {
        match token {
            Some(token) => format!("ws://127.0.0.1:{}/ws?token={token}", self.port),
            None => format!("ws://127.0.0.1:{}/ws", self.port),
        }
    }

    async fn invoke(&self, token: Option<&str>, command: &str, args: Value) -> (u16, Value) {
        let mut req = reqwest::Client::new()
            .post(self.url("/api/invoke"))
            .json(&json!({ "command": command, "args": args }));
        if let Some(token) = token {
            req = req.bearer_auth(token);
        }
        let res = req.send().await.unwrap();
        let status = res.status().as_u16();
        (status, res.json().await.unwrap_or(Value::Null))
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn status(url: String) -> u16 {
    reqwest::get(url).await.unwrap().status().as_u16()
}

#[test]
fn version_flag_prints_the_crate_version() {
    let out = Sandbox::new().run(&["--version"]);
    assert!(out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        format!("Splitkick {VERSION}")
    );
}

#[test]
fn unsafe_flag_combinations_fail() {
    let sandbox = Sandbox::new();
    let both = sandbox.run(&[
        "--port",
        &free_port().to_string(),
        "--token",
        "x",
        "--no-token",
    ]);
    assert_eq!(
        both.status.code(),
        Some(1),
        "--token with --no-token must fail"
    );

    let open = sandbox.run(&[
        "--host",
        "0.0.0.0",
        "--port",
        &free_port().to_string(),
        "--no-token",
    ]);
    assert_eq!(
        open.status.code(),
        Some(1),
        "all interfaces without a token must fail without --allow-unsafe-no-token"
    );
}

#[tokio::test]
async fn health_routes_need_no_token() {
    let sandbox = Sandbox::new();
    let server = Server::start(&sandbox, &["--token", TOKEN]).await;
    assert_eq!(status(server.url("/healthz")).await, 200);
    let ready: Value = reqwest::get(server.url("/readyz"))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ready["ok"], true);
    assert_eq!(ready["websocket_broadcaster"], true);
}

#[tokio::test]
async fn auth_route_checks_the_token() {
    let sandbox = Sandbox::new();
    let server = Server::start(&sandbox, &["--token", TOKEN]).await;
    let client = reqwest::Client::new();

    assert_eq!(status(server.url("/api/auth")).await, 401);
    assert_eq!(status(server.url("/api/auth?token=wrong")).await, 401);
    let wrong_bearer = client
        .get(server.url("/api/auth"))
        .bearer_auth("wrong")
        .send()
        .await
        .unwrap();
    assert_eq!(wrong_bearer.status().as_u16(), 401);

    let ok = client
        .get(server.url("/api/auth"))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status().as_u16(), 200);
    let body: Value = ok.json().await.unwrap();
    assert_eq!(body["ok"], true);
    assert_eq!(body["serverVersion"], VERSION);

    assert_eq!(
        status(server.url(&format!("/api/auth?token={TOKEN}"))).await,
        200
    );
}

#[tokio::test]
async fn invoke_route_runs_commands() {
    let sandbox = Sandbox::new();
    let server = Server::start(&sandbox, &["--token", TOKEN]).await;

    let (code, body) = server
        .invoke(Some(TOKEN), "get_server_platform", json!({}))
        .await;
    assert_eq!(code, 200, "{body}");
    assert_eq!(body["ok"], true);
    assert!(body["data"].is_string(), "{body}");

    let (code, body) = server
        .invoke(Some(TOKEN), "no_such_command", json!({}))
        .await;
    assert_eq!(code, 422);
    assert!(
        body["error"]
            .as_str()
            .unwrap_or("")
            .contains("Unknown command"),
        "{body}"
    );

    let (code, _) = server.invoke(None, "get_server_platform", json!({})).await;
    assert_eq!(code, 401);
    let (code, _) = server
        .invoke(Some("wrong"), "get_server_platform", json!({}))
        .await;
    assert_eq!(code, 401);
}

#[tokio::test]
async fn websocket_runs_commands_and_pushes_events() {
    let sandbox = Sandbox::new();
    let server = Server::start(&sandbox, &["--token", TOKEN]).await;

    match tokio_tungstenite::connect_async(server.ws_url(None)).await {
        Err(tungstenite::Error::Http(res)) => assert_eq!(res.status().as_u16(), 401),
        other => panic!("upgrade without token must fail with 401, got {other:?}"),
    }
    assert!(
        tokio_tungstenite::connect_async(server.ws_url(Some("wrong")))
            .await
            .is_err()
    );

    let (mut ws, _) = tokio_tungstenite::connect_async(server.ws_url(Some(TOKEN)))
        .await
        .unwrap();
    let mut send = async |id: &str, command: &str, args: Value| {
        let frame = json!({ "type": "invoke", "id": id, "command": command, "args": args });
        ws.send(Message::text(frame.to_string())).await.unwrap();
    };
    send("1", "get_server_platform", json!({})).await;
    send("2", "no_such_command", json!({})).await;
    let repo = sandbox.repo("acme");
    send(
        "3",
        "add_project",
        json!({ "path": repo.to_string_lossy() }),
    )
    .await;

    let (mut platform, mut unknown, mut added, mut invalidated) = (None, None, None, false);
    let deadline = Instant::now() + Duration::from_secs(20);
    while !(platform.is_some() && unknown.is_some() && added.is_some() && invalidated) {
        let left = deadline.saturating_duration_since(Instant::now());
        let frame = tokio::time::timeout(left, ws.next())
            .await
            .expect("timed out waiting for WebSocket frames")
            .expect("WebSocket closed")
            .unwrap();
        let Message::Text(text) = frame else { continue };
        let msg: Value = serde_json::from_str(&text).unwrap();
        match (msg["type"].as_str(), msg["id"].as_str()) {
            (Some("response"), Some("1")) => platform = Some(msg),
            (Some("error"), Some("2")) => unknown = Some(msg),
            (Some("response"), Some("3")) => added = Some(msg),
            (Some("error"), Some("3")) => panic!("add_project failed: {msg}"),
            (Some("event"), _) if msg["event"] == "cache:invalidate" => {
                let keys = msg["payload"]["keys"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                invalidated |= keys.contains(&json!("projects"));
            }
            _ => {}
        }
    }
    assert!(platform.unwrap()["data"].is_string());
    assert!(unknown.unwrap()["error"]
        .as_str()
        .unwrap()
        .contains("Unknown command"));
    assert!(added.unwrap()["data"]["id"].is_string());

    // The project is saved, not only answered.
    let (_, list) = server.invoke(Some(TOKEN), "list_projects", json!({})).await;
    let paths: Vec<_> = list["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["path"].clone())
        .collect();
    assert!(
        paths
            .iter()
            .any(|p| p.as_str().is_some_and(|p| p.ends_with("acme"))),
        "{list}"
    );
}

#[tokio::test]
async fn cors_allows_only_listed_origins() {
    let sandbox = Sandbox::new();
    let server = Server::start(&sandbox, &["--token", TOKEN]).await;
    let client = reqwest::Client::new();
    let preflight = |origin: &'static str| {
        client
            .request(reqwest::Method::OPTIONS, server.url("/api/invoke"))
            .header("Origin", origin)
            .header("Access-Control-Request-Method", "POST")
            .header(
                "Access-Control-Request-Headers",
                "authorization,content-type",
            )
            .send()
    };

    let allowed = preflight(ALLOWED_ORIGIN).await.unwrap();
    assert_eq!(
        allowed
            .headers()
            .get("access-control-allow-origin")
            .map(|v| v.to_str().unwrap()),
        Some(ALLOWED_ORIGIN)
    );

    // No server-side Origin rejection exists: a foreign origin just gets no
    // CORS headers, so the browser blocks the response.
    let foreign = preflight("http://foreign.example.test").await.unwrap();
    assert!(foreign
        .headers()
        .get("access-control-allow-origin")
        .is_none());
}

#[tokio::test]
async fn generated_token_survives_a_restart() {
    let sandbox = Sandbox::new();
    let token = {
        let _server = Server::start(&sandbox, &[]).await;
        let prefs: Value = serde_json::from_str(
            &std::fs::read_to_string(sandbox.data().join("preferences.json")).unwrap(),
        )
        .unwrap();
        prefs["http_server_token"]
            .as_str()
            .expect("token saved to preferences")
            .to_string()
    };
    assert!(token.len() >= 16);

    let server = Server::start(&sandbox, &[]).await;
    let (code, _) = server
        .invoke(Some(&token), "get_server_platform", json!({}))
        .await;
    assert_eq!(code, 200, "the saved token must work after a restart");
}
