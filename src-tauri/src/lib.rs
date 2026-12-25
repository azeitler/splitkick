use quit_policy::ExitAction;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

mod app_menu;
mod artifact_preview;
mod background;
mod browser;
mod connection_window;
mod crash_log;
mod deep_link;
mod desktop_commands;
mod dock;
mod http_server;
mod installed_apps;
mod memory_log;
mod native_update;
mod platform;
mod quit_policy;
mod remote_install;
#[cfg(target_os = "macos")]
mod sparkle;
#[cfg(any(target_os = "macos", windows))]
mod tray;
#[cfg(not(any(target_os = "macos", windows)))]
#[path = "tray_stub.rs"]
mod tray;
#[cfg(all(test, not(windows)))]
mod updater_signed_version_tests;
mod webview_watchdog;

pub(crate) struct CoreRuntime(pub jean_core::RuntimeContext);

#[tauri::command]
async fn dispatch_core_command(
    runtime: State<'_, CoreRuntime>,
    command: String,
    args: Option<Value>,
) -> Result<Value, String> {
    let app = runtime.0.clone();
    let args = args.unwrap_or_else(|| Value::Object(Default::default()));
    // Terminal input keeps its old path: its chunks must not race each other
    // on separate threads (see `command_must_run_in_ws_order` in jean-core).
    if command == "terminal_write" {
        return jean_core::http_server::dispatch::dispatch_command(&app, &command, args).await;
    }
    run_off_async_workers(move || async move {
        jean_core::http_server::dispatch::dispatch_command(&app, &command, args).await
    })
    .await
}

/// Run a command future on the blocking pool, as the WebSocket server does.
///
/// Many core commands are `async fn`s that block inside: git and CLI
/// processes, file I/O, std locks. Awaited on the async workers, a few of them
/// (a `git fetch` waits up to 30 s) held every worker, and unrelated reads
/// such as `list_projects` hit the 60 s read timeout.
async fn run_off_async_workers<T, F, Fut>(make: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || handle.block_on(make()))
        .await
        .map_err(|e| format!("Command task failed: {e}"))?
}

/// The background mode this process runs in, or `None` for the window app.
fn server_role() -> Option<&'static str> {
    const SERVER_ARGS: &[&str] = &[
        "--headless",
        "--help",
        "-h",
        "--version",
        "-V",
        "--jean-mcp-stdio",
        "--jean-pi-rpc-host",
        "--jean-grok-acp-host",
        "--jean-kimi-acp-host",
        "--splitkick-browser-mcp",
    ];
    if let Some(role) = std::env::args().find_map(|argument| {
        SERVER_ARGS
            .iter()
            .copied()
            .find(|known| *known == argument.as_str())
    }) {
        return Some(role);
    }
    std::env::var("JEAN_HEADLESS")
        .is_ok_and(|value| value != "0" && value != "false")
        .then_some("headless")
}

#[cfg(target_os = "macos")]
fn fix_macos_path() {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let output = std::process::Command::new(shell)
        .args(["-l", "-i", "-c", "/usr/bin/printenv PATH"])
        .output();
    if let Ok(output) = output {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout)
                .trim()
                .split(':')
                .filter(|entry| !entry.contains("/Volumes/"))
                .collect::<Vec<_>>()
                .join(":");
            if !path.is_empty() {
                std::env::set_var("PATH", path);
            }
        }
    }
}

// The early return is only needless when the macOS step below is compiled out.
#[cfg_attr(not(target_os = "macos"), allow(clippy::needless_return))]
fn apply_pending_import(identifier: &str) {
    let Some(data_dir) = jean_core::resolve_data_dir_for(identifier) else {
        return;
    };
    if !jean_core::jean_import::apply_staged_import(&data_dir) {
        return;
    }
    #[cfg(target_os = "macos")]
    platform::webkit_import::import_app_stores(identifier, &data_dir);
}

fn initialize_core(app: &mut tauri::App) -> Result<jean_core::RuntimeContext, String> {
    // Not `path().app_data_dir()`: `jean_core::resolve_data_dir_for` also
    // honors the data-dir env override and keeps the development build apart.
    let app_data_dir = jean_core::resolve_data_dir_for(&app.config().identifier)
        .ok_or_else(|| "Unable to resolve the data directory".to_string())?;
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?;
    let product_name = app.config().product_name.clone();
    log::info!("Starting as product {product_name:?}");
    // The bundle version, which only exists in the Tauri config CI builds
    // with — never in Cargo.toml. The
    // Web Access host-update check compares it against the release feed.
    jean_core::set_release_version(app.package_info().version.to_string());
    // The feed the native updater reads (`plugins.updater` in the Tauri
    // config, which the dev and fork overlays replace). The Web Access update
    // check reads the same one, so both agree on which releases exist.
    if let Some(feed) = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("endpoints"))
        .and_then(|endpoints| endpoints.get(0))
        .and_then(|endpoint| endpoint.as_str())
    {
        jean_core::set_desktop_release_feed(feed);
    }
    let core =
        jean_core::RuntimeContext::new_with_product_name(app_data_dir, resource_dir, product_name)?;
    let event_app = app.handle().clone();
    core.set_event_sink(move |event, payload| {
        let payload: Value = serde_json::from_str(payload)
            .map_err(|error| format!("Invalid core event payload: {error}"))?;
        event_app
            .emit(event, payload)
            .map_err(|error| error.to_string())
    });
    tauri::async_runtime::block_on(async {
        jean_core::async_runtime::set(tokio::runtime::Handle::current());
    });
    jean_core::initialize_runtime(&core)?;
    Ok(core)
}

fn allow_project_assets(app: &AppHandle, core: &jean_core::RuntimeContext) {
    let projects =
        tauri::async_runtime::block_on(jean_core::http_server::dispatch::dispatch_command(
            core,
            "list_projects",
            Value::Object(Default::default()),
        ));
    let Ok(Value::Array(projects)) = projects else {
        return;
    };
    for project in projects {
        for key in ["path", "worktrees_dir"] {
            if let Some(path) = project.get(key).and_then(Value::as_str) {
                let _ = app.asset_protocol_scope().allow_directory(path, true);
            }
        }
    }
    // `~/jean` holds worktrees imported from a Jean install; they stay where they are.
    if let Some(home) = dirs::home_dir() {
        for dir in [jean_core::brand::WORKTREES_DIR_NAME, "jean"] {
            let _ = app
                .asset_protocol_scope()
                .allow_directory(home.join(dir), true);
        }
    }
    // `$APPDATA` in tauri.conf.json resolves through the bundle identifier, so
    // a flavor's scope would miss the shared data directory that holds project
    // avatars and pasted images. Grant it by its real path.
    if let Some(data_dir) = jean_core::resolve_data_dir_for(&app.config().identifier) {
        let _ = app.asset_protocol_scope().allow_directory(data_dir, true);
    }
}

#[cfg(target_os = "linux")]
fn install_linux_file_drop(window: &tauri::WebviewWindow) {
    let drop_app = window.app_handle().clone();
    let result = window.with_webview(move |webview| {
        use gtk::prelude::WidgetExt;
        use std::cell::Cell;
        use std::rc::Rc;
        use webkit2gtk::glib;
        use webkit2gtk::glib::object::ObjectExt;

        let webview: webkit2gtk::WebView = webview.inner();
        let is_dropping = Rc::new(Cell::new(false));
        let drop_flag = is_dropping.clone();
        webview.connect_drag_drop(move |webview, context, _x, _y, time| {
            let target = gtk::gdk::Atom::intern("text/uri-list");
            if !context.list_targets().contains(&target) {
                return false;
            }
            drop_flag.set(true);
            webview.drag_get_data(context, &target, time);
            true
        });

        webview.connect_drag_data_received(move |webview, _context, _x, _y, data, _info, _time| {
            use gtk::gdk::prelude::SeatExt;

            if !is_dropping.replace(false) {
                return;
            }
            webview.stop_signal_emission_by_name("drag-data-received");
            let paths: Vec<String> = data
                .uris()
                .iter()
                .filter_map(|uri| glib::filename_from_uri(uri).ok())
                .map(|(path, _)| path.to_string_lossy().into_owned())
                .collect();
            if paths.is_empty() {
                return;
            }
            let (x, y) = webview
                .window()
                .and_then(|window| {
                    webview.display().default_seat().and_then(|seat| {
                        seat.pointer().map(|pointer| {
                            let (_, x, y, _) = window.device_position(&pointer);
                            (x, y)
                        })
                    })
                })
                .unwrap_or((0, 0));
            let _ = drop_app.emit(
                "linux-file-drop",
                serde_json::json!({ "paths": paths, "x": x, "y": y }),
            );
        });
    });
    if let Err(error) = result {
        log::warn!("Failed to install Linux file-drop handler: {error}");
    }
}

/// Last known `window_vibrancy` preference, so a window opened later starts
/// with the same material as the one the user is looking at. Preferences live
/// on whichever backend a window talks to, and a connection window reads its
/// remote's preferences, so this is a starting value and not the final word.
static WINDOW_VIBRANCY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn set_window_vibrancy_preference(enabled: bool) {
    WINDOW_VIBRANCY.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

pub(crate) fn window_vibrancy_preference() -> bool {
    WINDOW_VIBRANCY.load(std::sync::atomic::Ordering::Relaxed)
}

/// Everything a Jean window needs beyond what its builder or `tauri.conf.json`
/// already set. Runs for the config-created `main` window during setup and for
/// every connection window right after it is built.
pub(crate) fn configure_app_window(window: &tauri::WebviewWindow) {
    connection_window::ensure_usable_geometry(&window.as_ref().window());
    #[cfg(target_os = "linux")]
    {
        let _ = window.set_decorations(false);
        install_linux_file_drop(window);
    }
    if let Err(error) =
        desktop_commands::apply_window_vibrancy(window, window_vibrancy_preference())
    {
        log::warn!("Failed to apply window vibrancy: {error}");
    }
}

fn setup_runtime(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    deep_link::setup(app);
    let core = initialize_core(app).map_err(std::io::Error::other)?;
    allow_project_assets(app.handle(), &core);
    app.manage(CoreRuntime(core.clone()));

    let services = core.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = jean_core::start_runtime_services(services).await {
            log::warn!("Failed to start shared runtime services: {error}");
        }
    });

    // Window materials: production config starts opaque (no sidebar effects).
    // Apply the saved window_vibrancy preference once prefs load. Default is
    // false so text stays sharp; vibrancy remains an explicit opt-in.
    let http = core.clone();
    let desktop_app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let preferences = jean_core::http_server::dispatch::dispatch_command(
            &http,
            "load_preferences",
            Value::Object(Default::default()),
        )
        .await;
        let preferences = preferences.ok();
        let vibrancy = preferences
            .as_ref()
            .and_then(|value| value.get("window_vibrancy").and_then(Value::as_bool))
            .unwrap_or(false);
        set_window_vibrancy_preference(vibrancy);
        if let Some(window) = desktop_app.get_webview_window(connection_window::MAIN_WINDOW) {
            if let Err(error) = desktop_commands::apply_window_vibrancy(&window, vibrancy) {
                log::warn!("Failed to apply window vibrancy preference: {error}");
            }
        }
        let should_start = preferences
            .as_ref()
            .and_then(|value| value.get("http_server_auto_start").and_then(Value::as_bool))
            .unwrap_or(false);
        if should_start {
            if let Err(error) = jean_core::start_http_server(http, None).await {
                log::warn!("Failed to auto-start HTTP server: {error}");
            }
        }
    });

    // The main window comes from `tauri.conf.json`, so it misses the runtime
    // setup that `open_connection_window` applies to a window it builds itself.
    if let Some(window) = app.get_webview_window(connection_window::MAIN_WINDOW) {
        configure_app_window(&window);
    }

    #[cfg(target_os = "macos")]
    {
        app_menu::create_app_menu(app)?;
        app_menu::install_menu_events(app);
        dock::install(app.handle());
        sparkle::start(app.handle());
    }

    #[cfg(not(target_os = "windows"))]
    desktop_commands::install_notification_click(app.handle());
    desktop_commands::install_schedule_notifier(app.handle().clone());

    #[cfg(any(target_os = "macos", windows))]
    if let Err(error) = tray::install(app.handle()) {
        log::warn!("Failed to add the menu bar icon: {error}");
    }

    // Recover from WebView2 process death on Windows (issue #575 — blank /
    // "invisible" window after the browser process exits). No-op elsewhere.
    platform::install_process_failed_recovery(app);

    // Liveness pings, resume detection and the memory log line (issue #97).
    webview_watchdog::install(app.handle());

    Ok(())
}

/// Size at which the app log rotates, and how many old files are kept.
const LOG_FILE_BYTES: u128 = 5 * 1024 * 1024;
const LOG_FILES_KEPT: usize = 5;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Product version is the bundle version (the Splitkick version from
    // tauri.fork.conf.json), not the upstream version in Cargo.toml.
    let context = tauri::generate_context!();
    let version: &'static str =
        Box::leak(context.package_info().version.to_string().into_boxed_str());
    jean_core::set_app_version(version);
    let role = server_role();
    // First thing after the version is known: every later panic leaves a
    // crash file (issue #110), also in the background modes below.
    crash_log::install(
        crash_log::log_dir_for(&context.config().identifier),
        version,
        role.unwrap_or("app"),
    );

    if role.is_some() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("failed to create server runtime");
        if let Err(error) = runtime.block_on(jean_core::run_server()) {
            // Not `eprintln!`: it panics when stderr is gone. An MCP stdio
            // child whose Claude CLI died fails exactly so (stdout and stderr
            // are both broken pipes), and the panic aborted it (issue #110).
            use std::io::Write;
            let _ = writeln!(std::io::stderr(), "Server failed: {error}");
            std::process::exit(1);
        }
        return;
    }

    #[cfg(target_os = "macos")]
    fix_macos_path();

    // Must run before tauri::Builder creates the WebKitGTK webview.
    // Policy: DMABUF off by default; full software compositing is opt-in
    // via JEAN_SAFE_GRAPHICS=1 (see platform/linux_webkit.rs, issue #129).
    #[cfg(target_os = "linux")]
    platform::apply_linux_webkit_env();

    let log_targets = vec![
        tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
        tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
        tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: None }),
    ];

    // An import from Jean is staged by the running app and applied here, on
    // the next start: before anything reads the data folder, and before the
    // main window (with its WebView) exists. See jean_core::jean_import.
    apply_pending_import(&context.config().identifier);

    let builder = tauri::Builder::default();
    // Replaces Tauri's default reload, which gives up silently (issue #97).
    #[cfg(target_os = "macos")]
    let builder = builder
        .on_web_content_process_terminate(webview_watchdog::on_web_content_process_terminate);

    // Must be the first plugin. Windows and Linux start a second process for
    // a splitkick:// link; it hands its arguments to this one and quits. The
    // deep-link feature turns them into `on_open_url` events.
    //
    // macOS too: `open -n` started a second process on the same data folder,
    // and every schedule fired twice. The plugin's socket is keyed by the
    // bundle identifier, which maps 1:1 to the data folder, so an isolated
    // profile (`SPLITKICK_DATA_DIR`) on the same identifier skips the guard.
    #[cfg(not(target_os = "macos"))]
    let single_instance = true;
    #[cfg(target_os = "macos")]
    let single_instance = std::env::var_os(jean_core::brand::DATA_DIR_ENV).is_none()
        && std::env::var_os(jean_core::brand::LEGACY_DATA_DIR_ENV).is_none();
    let builder = if single_instance {
        builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            let _ = connection_window::show_main_window(app);
        }))
    } else {
        builder
    };

    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .level_for("reqwest", log::LevelFilter::Warn)
                // The default keeps one 40 KB file and deletes it when full,
                // which lost the log of every crashed run (issue #110).
                .max_file_size(LOG_FILE_BYTES)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(LOG_FILES_KEPT))
                .targets(log_targets)
                .build(),
        )
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        // Not VISIBLE: windows hidden to keep running sessions alive would
        // otherwise come back hidden — present, but impossible to reach.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .on_window_event(|window, event| {
            // Catches a window raised from the macOS Window menu, which AppKit
            // handles without going through `focus_main_window` and friends.
            if let tauri::WindowEvent::Focused(true) = event {
                connection_window::ensure_usable_geometry(window);
                // Activation after a suspend: check the page still answers.
                webview_watchdog::ping_window(window.app_handle(), window.label(), "focus");
            }
            // The main window marks its title while other windows are open
            // (`use-other-app-windows.ts`). Tauri's own `tauri://destroyed`
            // only reaches the window that closed.
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() != connection_window::MAIN_WINDOW {
                    let _ = window.emit_to(
                        connection_window::MAIN_WINDOW,
                        "app-window:destroyed",
                        window.label(),
                    );
                }
            }
        })
        .setup(setup_runtime)
        .invoke_handler(tauri::generate_handler![
            dispatch_core_command,
            // Origin of HTML artifact previews (#76 and #82).
            artifact_preview::get_artifact_frame_url,
            desktop_commands::set_window_vibrancy,
            app_menu::set_menu_accelerators,
            dock::set_dock_badge,
            dock::set_dock_sessions,
            tray::refresh_tray,
            tray::set_tray_update_ready,
            background::take_background_resume,
            desktop_commands::get_open_at_login,
            desktop_commands::set_open_at_login,
            desktop_commands::send_native_notification,
            desktop_commands::relaunch_app,
            desktop_commands::prepare_restart,
            desktop_commands::cancel_restart,
            native_update::native_updater_active,
            native_update::check_native_update,
            native_update::native_update_prepared,
            desktop_commands::read_clipboard_image,
            desktop_commands::write_clipboard_text,
            desktop_commands::read_clipboard_text,
            desktop_commands::save_dropped_image,
            desktop_commands::open_file_in_default_app,
            desktop_commands::open_worktree_in_finder,
            desktop_commands::open_full_disk_access_settings,
            desktop_commands::reveal_path_in_file_manager,
            desktop_commands::open_path_in_default_app,
            desktop_commands::open_log_directory,
            desktop_commands::open_project_worktrees_folder,
            desktop_commands::open_worktree_in_terminal,
            desktop_commands::open_worktree_in_editor,
            desktop_commands::open_worktree_in_git_client,
            desktop_commands::detect_installed_apps,
            desktop_commands::open_project_on_github,
            desktop_commands::open_branch_on_github,
            desktop_commands::set_project_avatar,
            desktop_commands::start_http_server,
            desktop_commands::stop_http_server,
            desktop_commands::install_remote_jean_server,
            desktop_commands::get_remote_connection_secrets,
            desktop_commands::set_browser_engine,
            desktop_commands::save_browser_extension_token,
            desktop_commands::test_browser_connection,
            desktop_commands::install_playwright_mcp,
            webview_watchdog::webview_liveness_pong,
            webview_watchdog::take_webview_recovery,
            connection_window::open_connection_window,
            connection_window::focus_main_window,
            deep_link::take_pending_connection_link,
            connection_window::close_connection_window,
            connection_window::list_connection_windows,
            browser::browser_create,
            browser::browser_navigate,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::browser_stop,
            browser::browser_set_bounds,
            browser::browser_set_visible,
            browser::browser_set_focus,
            browser::browser_pause_media,
            browser::browser_get_url,
            browser::browser_close,
            browser::browser_report_title,
            browser::browser_enable_grab,
            browser::browser_report_grab_context,
            browser::get_active_browser_tabs,
            browser::has_active_browser_tab,
        ])
        .build(context)
        .expect("error building Tauri application")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                jean_core::shutdown_runtime(&app.state::<CoreRuntime>().0);
            }
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                let action = quit_policy::exit_action(
                    code,
                    background::quit_authorised(),
                    background::background_requested(),
                    jean_core::has_nonsurvivable_running_sessions(),
                    background::keep_running_on_close(app),
                );
                if action == ExitAction::StayInBackground {
                    // No window is left. Schedules fire from the backend, and
                    // the tray or the Dock brings a window back (#119).
                    api.prevent_exit();
                    background::enter(app);
                } else if action == ExitAction::HideForSessions {
                    api.prevent_exit();
                    // Hide every window, not just `main` — the last one closed
                    // may have been a connection window, and `main` may be
                    // gone. Keeping a hidden window means the user can get the
                    // app back.
                    let windows = app.windows();
                    for window in windows.values() {
                        let _ = window.hide();
                    }
                    if windows.is_empty() {
                        if let Err(error) = connection_window::recreate_main_window(app) {
                            log::warn!("Failed to keep a window for the running sessions: {error}");
                        }
                    }
                } else {
                    jean_core::shutdown_runtime(&app.state::<CoreRuntime>().0);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                let windows = app.windows();
                if windows.is_empty() {
                    if let Err(error) = connection_window::recreate_main_window(app) {
                        log::warn!("Failed to reopen the main window: {error}");
                    }
                } else {
                    for window in windows.values() {
                        let _ = window.show();
                    }
                    let focus_target = app
                        .get_window(connection_window::MAIN_WINDOW)
                        .or_else(|| windows.values().next().cloned());
                    if let Some(window) = focus_target {
                        let _ = window.set_focus();
                    }
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod dispatch_tests {
    use super::run_off_async_workers;
    use std::time::{Duration, Instant};

    /// The async runtime has one thread here; a command blocks inside its
    /// future (as a `git fetch` does). A second command must still answer at
    /// once instead of after the first one.
    #[test]
    fn a_blocking_command_does_not_hold_up_the_next() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let started = Instant::now();
            let slow = tokio::spawn(run_off_async_workers(|| async {
                std::thread::sleep(Duration::from_millis(1500));
                Ok::<_, String>("slow")
            }));
            tokio::task::yield_now().await;
            let fast = tokio::spawn(run_off_async_workers(|| async { Ok::<_, String>("fast") }))
                .await
                .unwrap();
            assert_eq!(fast, Ok("fast"));
            assert!(
                started.elapsed() < Duration::from_millis(700),
                "fast command waited {:?}",
                started.elapsed()
            );
            assert_eq!(slow.await.unwrap(), Ok("slow"));
        });
    }
}
