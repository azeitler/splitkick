use base64::Engine;
use serde_json::{json, Value};
use std::io::Cursor;
use std::process::Command;
#[cfg(target_os = "macos")]
use std::process::Stdio;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::CoreRuntime;

async fn core_command(runtime: &CoreRuntime, command: &str, args: Value) -> Result<Value, String> {
    jean_core::http_server::dispatch::dispatch_command(&runtime.0, command, args).await
}

fn spawn(command: &str, args: &[String]) -> Result<(), String> {
    Command::new(command)
        .args(args)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Failed to launch {command}: {error}"))
}

fn open_url(url: String) -> Result<(), String> {
    // Shared helper applies CREATE_NO_WINDOW on Windows so the cmd.exe
    // intermediary for `start` never flashes a console (issue #588).
    jean_core::open_url_in_browser(&url)
}

/// Toggle macOS window vibrancy (translucent sidebar material) on one window.
///
/// Jean starts **opaque by default** (`transparent: false`, no window effects
/// in `tauri.conf.json`) so text stays sharp on external monitors. Enabling
/// vibrancy is an explicit Appearance preference that opts into translucent
/// compositing at runtime.
///
/// Takes the window, not the app handle: a remote connection window must apply
/// the preference to itself and leave the other windows alone.
pub fn apply_window_vibrancy(window: &tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSColor, NSWindow};
        use tauri::window::Effect;

        let ns_window = window.ns_window().map_err(|error| error.to_string())?;
        if ns_window.is_null() {
            return Err("ns_window pointer is null".to_string());
        }
        let pointer = ns_window as usize;
        window
            .run_on_main_thread(move || unsafe {
                let ns_window: &NSWindow = &*(pointer as *const NSWindow);
                ns_window.setOpaque(!enabled);
                let color = if enabled {
                    NSColor::clearColor()
                } else {
                    NSColor::windowBackgroundColor()
                };
                ns_window.setBackgroundColor(Some(&color));
            })
            .map_err(|error| error.to_string())?;

        if enabled {
            window
                .set_effects(tauri::utils::config::WindowEffectsConfig {
                    effects: vec![Effect::Sidebar],
                    radius: Some(12.0),
                    state: Some(tauri::window::EffectState::Active),
                    color: None,
                    ..Default::default()
                })
                .map_err(|error| error.to_string())?;
        } else {
            window
                .set_effects(None)
                .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, enabled);
    Ok(())
}

/// Apply the vibrancy preference to the window that asked for it.
#[tauri::command]
pub async fn set_window_vibrancy(
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<(), String> {
    // Record it too, or a window opened after the toggle starts with the
    // material read at launch instead of the one on screen.
    crate::set_window_vibrancy_preference(enabled);
    apply_window_vibrancy(&window, enabled)
}

#[tauri::command]
pub async fn send_native_notification(
    app: AppHandle,
    title: String,
    body: Option<String>,
    session: Option<crate::dock::SessionTarget>,
    request_attention: Option<bool>,
) -> Result<(), String> {
    // One dock bounce (macOS) or taskbar flash: the session waits for the user.
    if request_attention == Some(true) {
        if let Some(window) = app.get_window(crate::connection_window::MAIN_WINDOW) {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }

    #[cfg(target_os = "windows")]
    {
        let _ = session;
        crate::platform::notifications::show_notification(&app, title, body)
    }

    #[cfg(not(target_os = "windows"))]
    {
        use tauri_plugin_notification::NotificationExt;

        let mut notification = app.notification().builder().title(title);
        if let Some(body) = body {
            notification = notification.body(body);
        }
        if let Some(session) = session {
            // Comes back with the click; see `install_notification_click`.
            notification = notification.extra(NOTIFICATION_SESSION_KEY, session);
        }
        notification.show().map_err(|error| error.to_string())
    }
}

#[cfg(not(target_os = "windows"))]
const NOTIFICATION_SESSION_KEY: &str = "jeanSession";

/// A scheduled run (#38) that ends while no webview window exists shows a
/// native notification; a click opens the session. With a window, also a
/// hidden one, the frontend's notification path shows it instead, so this
/// never notifies twice.
/// Whether the OS starts Splitkick at login (#119).
#[tauri::command]
pub(crate) fn get_open_at_login(app: AppHandle) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn set_open_at_login(app: AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let autostart = app.autolaunch();
    if enabled {
        autostart.enable()
    } else {
        autostart.disable()
    }
    .map_err(|e| e.to_string())
}

pub(crate) fn install_schedule_notifier(app: AppHandle) {
    jean_core::set_run_notifier(move |notice: jean_core::ScheduledRunNotice| {
        crate::background::record_finished(&notice);
        if !app.windows().is_empty() {
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let session = crate::dock::SessionTarget {
                project_id: notice.project_id,
                worktree_id: notice.worktree_id,
                session_id: notice.session_id,
            };
            if let Err(error) =
                send_native_notification(app, notice.title, Some(notice.body), Some(session), None)
                    .await
            {
                log::warn!("Scheduled run notification failed: {error}");
            }
        });
    });
}

/// A click on a session notification opens that session in the main window.
/// Windows toasts are not shown through the plugin; see
/// `platform/notifications.rs`.
#[cfg(not(target_os = "windows"))]
pub(crate) fn install_notification_click(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;

    let handle = app.clone();
    let _ = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let session = performed
            .notification()
            .and_then(|notification| notification.extra().get(NOTIFICATION_SESSION_KEY))
            .and_then(|value| {
                serde_json::from_value::<crate::dock::SessionTarget>(value.clone()).ok()
            });
        match session {
            Some(session) => crate::dock::open_session(&handle, &session),
            None => {
                if let Err(error) = crate::connection_window::recreate_main_window(&handle) {
                    log::warn!("Failed to show the main window: {error}");
                }
            }
        }
    });
}

#[tauri::command]
pub async fn read_clipboard_image(
    runtime: State<'_, CoreRuntime>,
) -> Result<Option<Value>, String> {
    let encoded = tokio::task::spawn_blocking(|| -> Result<Option<String>, String> {
        let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
        let image = match clipboard.get_image() {
            Ok(image) => image,
            Err(arboard::Error::ContentNotAvailable) => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        if image.width.saturating_mul(image.height) > 50_000_000 {
            return Err(format!(
                "Clipboard image too large: {}x{}",
                image.width, image.height
            ));
        }
        let rgba = image::RgbaImage::from_raw(
            image.width as u32,
            image.height as u32,
            image.bytes.into_owned(),
        )
        .ok_or_else(|| "Invalid clipboard image data".to_string())?;
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(rgba)
            .write_to(&mut png, image::ImageFormat::Png)
            .map_err(|error| error.to_string())?;
        Ok(Some(
            base64::engine::general_purpose::STANDARD.encode(png.into_inner()),
        ))
    })
    .await
    .map_err(|error| error.to_string())??;

    match encoded {
        Some(data) => core_command(
            &runtime,
            "save_pasted_image",
            json!({ "data": data, "mimeType": "image/png" }),
        )
        .await
        .map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn write_clipboard_text(text: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
        clipboard.set_text(text).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_clipboard_text() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
        match clipboard.get_text() {
            Ok(text) => Ok(text),
            Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
            Err(error) => Err(error.to_string()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_dropped_image(
    runtime: State<'_, CoreRuntime>,
    source_path: String,
) -> Result<Value, String> {
    jean_core::save_dropped_image_from_path(runtime.0.clone(), source_path).await
}

#[tauri::command]
pub async fn open_file_in_default_app(
    path: String,
    editor: Option<String>,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<(), String> {
    // Delegate to jean-core so VS Code / VSCodium / Cursor get -g goto args,
    // macOS `open -a` fallbacks, and Windows .cmd wrappers (code.cmd / codium.cmd).
    jean_core::open_file_in_default_app(path, editor, line, column).await
}

/// System Settings → Privacy & Security → Full Disk Access. Not through
/// `dispatch_core_command`: its native-open guard is for Web Access clients and
/// is off until Web Access starts, so the button failed in the desktop app.
#[tauri::command]
pub async fn open_full_disk_access_settings() -> Result<(), String> {
    jean_core::open_full_disk_access_settings()
}

#[tauri::command]
pub async fn open_worktree_in_finder(worktree_path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        spawn("open", &[worktree_path])
    }
    #[cfg(target_os = "windows")]
    {
        spawn("explorer", &[worktree_path])
    }
    #[cfg(target_os = "linux")]
    {
        spawn("xdg-open", &[worktree_path])
    }
}

#[tauri::command]
pub async fn reveal_path_in_file_manager(path: String) -> Result<(), String> {
    // Delegate to jean-core so the per-platform reveal flags (`open -R`,
    // `explorer /select,`, WSL explorer.exe fallback) stay in one place.
    jean_core::reveal_path_in_file_manager(path).await
}

#[tauri::command]
pub async fn open_path_in_default_app(path: String) -> Result<(), String> {
    // Shell-association open. Unlike `open_file_in_default_app`, which always
    // launches a code editor, this hands the path to the OS.
    jean_core::open_path_in_default_app(path).await
}

#[tauri::command]
pub async fn open_log_directory(app: AppHandle) -> Result<(), String> {
    let path = app
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?
        .to_string_lossy()
        .into_owned();
    open_worktree_in_finder(path).await
}

/// The log file `tauri_plugin_log` writes now. Rotation leaves older files
/// beside it with a time stamp in the name, so take the newest `.log`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // Help menu is macOS-only
pub(crate) fn newest_log_file(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "log"))
        // Crash files share the folder and the extension.
        .filter(|entry| !crate::crash_log::is_crash_file(&entry.file_name().to_string_lossy()))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

/// Help → Show Log: open the current log file in the default app (Console on
/// macOS), or the log folder when there is no file yet.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // Help menu is macOS-only
pub(crate) async fn show_log_file(app: &AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?;
    match newest_log_file(&dir) {
        Some(file) => open_path_in_default_app(file.to_string_lossy().into_owned()).await,
        None => open_worktree_in_finder(dir.to_string_lossy().into_owned()).await,
    }
}

/// Help → Show Crash Reports: open the newest crash file (issue #110), or the
/// log folder, which holds all of them, when there is none.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // Help menu is macOS-only
pub(crate) async fn show_crash_reports(app: &AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?;
    match crate::crash_log::newest_crash_file(&dir) {
        Some(file) => open_path_in_default_app(file.to_string_lossy().into_owned()).await,
        None => open_worktree_in_finder(dir.to_string_lossy().into_owned()).await,
    }
}

#[tauri::command]
pub async fn open_project_worktrees_folder(
    runtime: State<'_, CoreRuntime>,
    project_id: String,
) -> Result<(), String> {
    let path = jean_core::get_project_worktrees_folder(&runtime.0, &project_id)?;
    open_worktree_in_finder(path.to_string_lossy().into_owned()).await
}

#[tauri::command]
pub async fn open_worktree_in_terminal(
    worktree_path: String,
    terminal: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let _ = terminal;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let terminal = terminal.unwrap_or_else(|| "terminal".to_string());
    #[cfg(target_os = "macos")]
    {
        let application = match terminal.as_str() {
            "warp" => "Warp",
            "ghostty" => "Ghostty",
            "iterm2" => "iTerm",
            _ => "Terminal",
        };
        spawn(
            "open",
            &["-a".to_string(), application.to_string(), worktree_path],
        )
    }
    #[cfg(target_os = "windows")]
    {
        spawn("wt", &["-d".to_string(), worktree_path])
    }
    #[cfg(target_os = "linux")]
    {
        let binary = if terminal == "ghostty" {
            "ghostty"
        } else {
            "x-terminal-emulator"
        };
        Command::new(binary)
            .current_dir(worktree_path)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub async fn open_worktree_in_editor(
    worktree_path: String,
    editor: Option<String>,
) -> Result<(), String> {
    // Use the worktree-specific launcher (jean.json template seed, editor
    // binary mapping including vscodium/`codium`, platform fallbacks).
    jean_core::open_worktree_in_editor(worktree_path, editor).await
}

/// Tool ids (editors, terminals, git clients) installed on this Mac.
/// `None` on other platforms: there the frontend shows every option.
#[tauri::command]
pub async fn detect_installed_apps() -> Result<Option<Vec<String>>, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(Some(crate::installed_apps::installed_tool_ids(
            crate::installed_apps::is_bundle_installed,
        )))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

#[tauri::command]
pub async fn open_worktree_in_git_client(
    worktree_path: String,
    git_client: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let git_client = git_client.unwrap_or_else(|| "tower".to_string());
        if git_client == "tower" {
            // Tower's CLI takes the repository folder. GUI apps often lack
            // /usr/local/bin in PATH, so try the install location too.
            for binary in ["gittower", "/usr/local/bin/gittower"] {
                if Command::new(binary).arg(&worktree_path).spawn().is_ok() {
                    return Ok(());
                }
            }
        }
        let bundle_id = crate::installed_apps::bundle_id_for(&git_client)
            .ok_or_else(|| format!("Unknown git client: {git_client}"))?;
        spawn(
            "open",
            &["-b".to_string(), bundle_id.to_string(), worktree_path],
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (worktree_path, git_client);
        Err("Git clients are only supported on macOS".to_string())
    }
}

#[tauri::command]
pub async fn open_project_on_github(
    runtime: State<'_, CoreRuntime>,
    project_id: String,
) -> Result<(), String> {
    open_url(jean_core::get_project_github_url(&runtime.0, &project_id)?)
}

#[tauri::command]
pub async fn open_branch_on_github(
    runtime: State<'_, CoreRuntime>,
    repo_path: String,
    branch: String,
) -> Result<(), String> {
    let url = core_command(
        &runtime,
        "get_github_branch_url",
        json!({ "repoPath": repo_path, "branch": branch }),
    )
    .await?
    .as_str()
    .ok_or_else(|| "Invalid GitHub branch URL".to_string())?
    .to_string();
    open_url(url)
}

#[tauri::command]
pub async fn set_project_avatar(
    app: AppHandle,
    runtime: State<'_, CoreRuntime>,
    project_id: String,
) -> Result<Value, String> {
    let source_path = app
        .dialog()
        .file()
        .add_filter("Images", &["png", "jpg", "jpeg", "webp", "gif"])
        .set_title("Select Project Avatar")
        .blocking_pick_file()
        .ok_or_else(|| "No file selected".to_string())?
        .into_path()
        .map_err(|error| error.to_string())?;
    jean_core::set_project_avatar_from_path(runtime.0.clone(), project_id, source_path).await
}

#[tauri::command]
pub async fn start_http_server(
    runtime: State<'_, CoreRuntime>,
    port: Option<u16>,
) -> Result<jean_core::http_server::server::ServerStatus, String> {
    jean_core::start_http_server(runtime.0.clone(), port).await
}

#[tauri::command]
pub async fn stop_http_server(runtime: State<'_, CoreRuntime>) -> Result<(), String> {
    jean_core::stop_http_server(runtime.0.clone()).await
}

/// Install splitkick-server on a remote Linux host over SSH, verify readiness, and
/// return connection details for the remote connections dialog.
#[tauri::command]
pub async fn install_remote_jean_server(
    app: AppHandle,
    name: Option<String>,
    user: String,
    host: String,
    ssh_port: Option<u16>,
    jean_port: Option<u16>,
    user_install: Option<bool>,
) -> Result<crate::remote_install::InstallRemoteResult, String> {
    let input = crate::remote_install::InstallRemoteInput {
        name,
        user,
        host,
        ssh_port,
        jean_port,
        user_install,
    };
    tokio::task::spawn_blocking(move || {
        crate::remote_install::install_remote_jean_server(app, input)
    })
    .await
    .map_err(|error| format!("Remote install task failed: {error}"))?
}

/// Relaunch helper: `$1` old pid, `$2` app bundle, `$3` bundle id, `$4` log.
///
/// Waits until the old process has ended and LaunchServices has let go of it
/// (an `open` before that only activates the dying instance), opens the
/// bundle like a launch from the Dock, and checks that the app runs again,
/// with up to three tries. If the old process outlives a minute it does not
/// open at all, for the same reason. Every step goes to `$4`, so a failed
/// restart can be read back.
#[cfg(target_os = "macos")]
const RELAUNCH_SCRIPT: &str = r#"
log="$4"
say() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$log"; }
say "waiting for pid $1 to end"
i=0
while kill -0 "$1" 2>/dev/null; do
  if [ "$i" -ge 600 ]; then say "pid $1 still runs after 60 s; not relaunching"; exit 1; fi
  sleep 0.1; i=$((i+1))
done
i=0
while [ -n "$(/usr/bin/lsappinfo find pid="$1")" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i+1)); done
for try in 1 2 3; do
  say "open, try $try: $2"
  /usr/bin/open "$2" >> "$log" 2>&1
  j=0
  while [ "$j" -lt 50 ]; do
    if [ -n "$(/usr/bin/lsappinfo find bundleid="$3")" ]; then say "relaunched"; exit 0; fi
    sleep 0.1; j=$((j+1))
  done
done
say "the app did not start after 3 tries"
exit 1
"#;

/// `.../Splitkick.app` for a binary at `.../Splitkick.app/Contents/MacOS/Splitkick`.
#[cfg(any(target_os = "macos", test))]
fn macos_bundle_root(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let named = |dir: &std::path::Path, name: &str| dir.file_name().is_some_and(|n| n == name);
    let macos_dir = exe.parent().filter(|dir| named(dir, "MacOS"))?;
    let contents = macos_dir.parent().filter(|dir| named(dir, "Contents"))?;
    let bundle = contents.parent()?;
    let is_app = bundle
        .extension()
        .is_some_and(|extension| extension == "app");
    is_app.then(|| bundle.to_path_buf())
}

/// Relaunch the app, e.g. to apply an update.
///
/// Tauri 2.12 relaunches a macOS app with `open -n`, which starts a second
/// instance while this one still runs: the Dock shows two tiles, and the
/// pinned tile stays with the old process. A helper waits for this process
/// to end and opens the bundle once, so the new process gets the pinned tile.
/// Dev builds and other platforms use Tauri's own relaunch.
#[tauri::command]
pub fn relaunch_app(app: AppHandle) -> Result<(), String> {
    // A restart (to update) never asks and never stays in the background.
    crate::background::authorise_relaunch();
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        if let Some(bundle) = macos_bundle_root(&exe) {
            use std::os::unix::process::CommandExt;
            let log_dir = app
                .path()
                .app_log_dir()
                .map_err(|error| error.to_string())?;
            let _ = std::fs::create_dir_all(&log_dir);
            Command::new("/bin/sh")
                .arg("-c")
                .arg(RELAUNCH_SCRIPT)
                .arg("relaunch")
                .arg(std::process::id().to_string())
                .arg(&bundle)
                .arg(&app.config().identifier)
                .arg(log_dir.join("relaunch.log"))
                // Its own process group: a signal to this app's group during
                // shutdown must not take the helper with it.
                .process_group(0)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|error| format!("Failed to start the relaunch helper: {error}"))?;
            app.exit(0);
            return Ok(());
        }
    }
    restart_now(&app)
}

/// `AppHandle::restart` ends the process on the main thread without an exit
/// event, so the wait for starting sends (#183) happens here.
pub(crate) fn restart_now(app: &AppHandle) -> ! {
    jean_core::finish_pending_sends_blocking(&app.state::<CoreRuntime>().0);
    app.restart()
}

/// Before the Tauri updater installs: on Windows its installer ends this
/// process at once, without an exit event (#183).
#[tauri::command]
pub async fn prepare_restart(runtime: State<'_, CoreRuntime>) -> Result<(), String> {
    jean_core::finish_pending_sends(runtime.0.clone()).await;
    Ok(())
}

/// The install failed after `prepare_restart`: the app keeps running.
#[tauri::command]
pub async fn cancel_restart(runtime: State<'_, CoreRuntime>) -> Result<(), String> {
    let context = runtime.0.clone();
    tauri::async_runtime::spawn_blocking(move || jean_core::resume_sends(&context))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{macos_bundle_root, newest_log_file};
    use std::fs::{self, File, FileTimes};
    use std::path::Path;
    use std::time::{Duration, SystemTime};

    fn write(dir: &std::path::Path, name: &str, age_secs: u64) {
        let file = File::create(dir.join(name)).expect("create");
        let modified = SystemTime::now() - Duration::from_secs(age_secs);
        file.set_times(FileTimes::new().set_modified(modified))
            .expect("set mtime");
    }

    #[test]
    fn picks_the_newest_log_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(dir.path(), "Splitkick_2026-10-16_10-00-00.log", 600);
        write(dir.path(), "Splitkick.log", 5);
        write(dir.path(), "notes.txt", 0);
        // A crash file is newer, but it is not the run log.
        write(dir.path(), "crash-20261107-142847-80400.log", 0);

        assert_eq!(
            newest_log_file(dir.path()),
            Some(dir.path().join("Splitkick.log"))
        );
    }

    #[test]
    fn none_without_log_files_or_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("notes.txt"), "x").expect("write");
        assert_eq!(newest_log_file(dir.path()), None);
        assert_eq!(newest_log_file(&dir.path().join("missing")), None);
    }

    #[test]
    fn bundle_root_is_the_app_folder_of_a_bundled_binary() {
        let exe = Path::new("/Applications/Splitkick.app/Contents/MacOS/Splitkick");
        assert_eq!(
            macos_bundle_root(exe).as_deref(),
            Some(Path::new("/Applications/Splitkick.app"))
        );
    }

    #[test]
    fn bundle_root_is_none_outside_a_bundle() {
        assert_eq!(
            macos_bundle_root(Path::new("/repo/target/debug/jean")),
            None
        );
        assert_eq!(
            macos_bundle_root(Path::new("/tmp/Not.app/MacOS/Splitkick")),
            None
        );
    }
}

/// Remote connections with their tokens, for this desktop shell's windows
/// (issue #94). Desktop IPC only: it is not in the WebSocket dispatch, so a
/// Web Access client can never read a stored token.
#[tauri::command]
pub async fn get_remote_connection_secrets(
    runtime: State<'_, CoreRuntime>,
) -> Result<Vec<jean_core::remote_instances::RemoteConnectionSecret>, String> {
    let app = runtime.0.clone();
    tokio::task::spawn_blocking(move || {
        jean_core::remote_instances::remote_connection_secrets(&app)
    })
    .await
    .map_err(|error| format!("Failed to read remote connections: {error}"))?
}

// Browser for agents (#104). Desktop IPC only: not in the WebSocket dispatch,
// so Web Access shows the setting read-only and never sends a token.

#[tauri::command]
pub async fn set_browser_engine(
    runtime: State<'_, CoreRuntime>,
    engine: jean_core::agent_browser::playwright::BrowserEngine,
    backends: Option<Vec<String>>,
    take_over: Option<bool>,
) -> Result<Vec<jean_core::agent_browser::playwright::EngineApplyResult>, String> {
    jean_core::agent_browser::playwright::set_browser_engine(
        runtime.0.clone(),
        engine,
        backends,
        take_over.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn save_browser_extension_token(
    runtime: State<'_, CoreRuntime>,
    token: String,
) -> Result<bool, String> {
    jean_core::agent_browser::playwright::save_browser_extension_token(runtime.0.clone(), token)
        .await
}

#[tauri::command]
pub async fn test_browser_connection(
    runtime: State<'_, CoreRuntime>,
    extension: bool,
    token: Option<String>,
) -> Result<String, String> {
    jean_core::agent_browser::playwright::test_browser_connection(
        runtime.0.clone(),
        extension,
        token,
    )
    .await
}

#[tauri::command]
pub async fn install_playwright_mcp(
    runtime: State<'_, CoreRuntime>,
) -> Result<jean_core::agent_browser::playwright::BrowserEngineStatus, String> {
    jean_core::agent_browser::playwright::install_playwright_mcp(runtime.0.clone()).await
}
