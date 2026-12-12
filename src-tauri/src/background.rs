//! The app running with no window (#119): entering and leaving that state,
//! the messages around it, and every Quit path. The rules themselves are the
//! pure functions in `quit_policy.rs`.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::quit_policy::{self, QuitDecision, QuitQuestion, QuitSource};
use crate::CoreRuntime;

/// The app runs with no window because the user closed it or chose "Keep
/// running in background". Cleared when a main window asks for the note.
static IN_BACKGROUND: AtomicBool = AtomicBool::new(false);
/// Unix time the app went to the background.
static SINCE: AtomicU64 = AtomicU64::new(0);
/// The user chose "Keep running in background": the next `ExitRequested`
/// stays, whatever the preference says.
static BACKGROUND_REQUESTED: AtomicBool = AtomicBool::new(false);
/// A Quit that already passed its checks, or a relaunch: nothing keeps the
/// app running.
static QUIT_AUTHORISED: AtomicBool = AtomicBool::new(false);
/// Scheduled runs that ended while the app was in the background.
static FINISHED: Mutex<Vec<ResumedRun>> = Mutex::new(Vec::new());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResumedRun {
    pub title: String,
    pub project_id: String,
    pub worktree_id: String,
    pub session_id: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackgroundResume {
    /// Unix time the app went to the background; `None` = it did not.
    pub since: Option<u64>,
    pub runs: Vec<ResumedRun>,
}

pub(crate) fn in_background() -> bool {
    IN_BACKGROUND.load(Ordering::SeqCst)
}

pub(crate) fn quit_authorised() -> bool {
    QUIT_AUTHORISED.load(Ordering::SeqCst)
}

pub(crate) fn background_requested() -> bool {
    BACKGROUND_REQUESTED.load(Ordering::SeqCst)
}

fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

/// One preference, read straight from the file. `load_preferences` also
/// probes the installed CLIs, too heavy for a quit or a window close.
fn preference(app: &AppHandle, key: &str) -> Option<Value> {
    let core = app.try_state::<CoreRuntime>()?;
    let path = jean_core::get_preferences_path(&core.0).ok()?;
    let contents = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<Value>(&contents)
        .ok()?
        .get(key)
        .cloned()
}

fn string_preference(app: &AppHandle, key: &str) -> Option<String> {
    preference(app, key).and_then(|value| value.as_str().map(str::to_string))
}

fn patch_preference(app: &AppHandle, key: &'static str, value: Value) {
    let core = app.state::<CoreRuntime>().0.clone();
    tauri::async_runtime::spawn(async move {
        let result = jean_core::http_server::dispatch::dispatch_command(
            &core,
            "patch_preferences",
            serde_json::json!({ "patch": { key: value } }),
        )
        .await;
        if let Err(error) = result {
            log::warn!("Failed to save the {key} preference: {error}");
        }
    });
}

/// Whether closing the last window keeps the app running.
pub(crate) fn keep_running_on_close(app: &AppHandle) -> bool {
    quit_policy::stays_in_background(
        string_preference(app, "close_window_action").as_deref(),
        jean_core::has_enabled_schedules(),
        crate::tray::has_way_back(),
    )
}

/// Whether web access (the HTTP server) runs, for the status lines.
pub(crate) async fn remote_access_on(app: &AppHandle) -> bool {
    let core = app.state::<CoreRuntime>().0.clone();
    jean_core::http_server::server::get_server_status(core)
        .await
        .running
}

/// The notice text. `schedules` is the count of enabled schedules.
pub(crate) fn notice_text(product: &str, schedules: usize, remote_access: bool) -> String {
    let mut parts = vec![format!("{product} runs in the background")];
    match schedules {
        0 => {}
        1 => parts.push("1 schedule active".to_string()),
        n => parts.push(format!("{n} schedules active")),
    }
    parts.push(format!(
        "remote access {}",
        if remote_access { "on" } else { "off" }
    ));
    let quit_from = if cfg!(target_os = "macos") {
        "Quit from the menu bar."
    } else {
        "Quit from the tray icon."
    };
    format!("{}. {quit_from}", parts.join(" · "))
}

fn product_name(app: &AppHandle) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| app.package_info().name.clone())
}

/// The app now runs with no window.
pub(crate) fn enter(app: &AppHandle) {
    if IN_BACKGROUND.swap(true, Ordering::SeqCst) {
        return;
    }
    SINCE.store(now_unix(), Ordering::SeqCst);
    log::info!("Running in the background");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        crate::tray::refresh_soon(&app);
        // None = the first time: notify once, then only when asked for.
        let notice = preference(&app, "background_notice").and_then(|v| v.as_bool());
        if notice == Some(false) {
            return;
        }
        let body = notice_text(
            &product_name(&app),
            jean_core::enabled_schedules().len(),
            remote_access_on(&app).await,
        );
        let title = format!("{} is still running", product_name(&app));
        if let Err(error) = crate::desktop_commands::send_native_notification(
            app.clone(),
            title,
            Some(body),
            None,
            None,
        )
        .await
        {
            log::warn!("Background notification failed: {error}");
        }
        if notice.is_none() {
            patch_preference(&app, "background_notice", Value::Bool(false));
        }
    });
}

/// A scheduled run ended. Kept for the note when the window comes back.
pub(crate) fn record_finished(notice: &jean_core::ScheduledRunNotice) {
    if !in_background() {
        return;
    }
    if let Ok(mut finished) = FINISHED.lock() {
        finished.push(ResumedRun {
            title: run_label(&notice.title, &notice.body),
            project_id: notice.project_id.clone(),
            worktree_id: notice.worktree_id.clone(),
            session_id: notice.session_id.clone(),
        });
    }
}

/// "Morning report: failed". `title` is the notice title ("Scheduled run
/// finished"), `body` the schedule's name or prompt.
fn run_label(title: &str, body: &str) -> String {
    let outcome = title
        .strip_prefix("Scheduled run ")
        .unwrap_or(title)
        .to_string();
    let name = body.lines().next().unwrap_or_default().trim();
    if name.is_empty() {
        title.to_string()
    } else {
        format!("{name}: {outcome}")
    }
}

fn leave(app: &AppHandle) -> BackgroundResume {
    BACKGROUND_REQUESTED.store(false, Ordering::SeqCst);
    if !IN_BACKGROUND.swap(false, Ordering::SeqCst) {
        return BackgroundResume::default();
    }
    log::info!("Back from the background");
    crate::tray::refresh_soon(app);
    BackgroundResume {
        since: Some(SINCE.load(Ordering::SeqCst)),
        runs: FINISHED
            .lock()
            .map(|mut finished| std::mem::take(&mut *finished))
            .unwrap_or_default(),
    }
}

/// A main window asks once, when it loads: did the app come back from the
/// background, and which scheduled runs ended meanwhile?
#[tauri::command]
pub(crate) fn take_background_resume(app: AppHandle) -> BackgroundResume {
    leave(&app)
}

/// Quit for real: nothing keeps the app running after this.
pub(crate) fn quit_now(app: &AppHandle) {
    QUIT_AUTHORISED.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Mark the next exit as a relaunch, so nothing stops it.
pub(crate) fn authorise_relaunch() {
    QUIT_AUTHORISED.store(true, Ordering::SeqCst);
}

/// Close every window and keep running. Windows are destroyed, not closed,
/// so the window's own close check does not ask a second time.
pub(crate) fn go_to_background(app: &AppHandle) {
    BACKGROUND_REQUESTED.store(true, Ordering::SeqCst);
    let windows = app.windows();
    if windows.is_empty() {
        enter(app);
        return;
    }
    for window in windows.values() {
        let _ = window.destroy();
    }
}

/// Quit from the app menu (Cmd+Q) or the tray.
pub(crate) fn request_quit(app: &AppHandle, source: QuitSource) {
    let remembered = string_preference(app, "quit_with_schedules");
    let decision = quit_policy::quit_decision(
        source,
        jean_core::has_enabled_schedules(),
        jean_core::has_nonsurvivable_running_sessions(),
        remembered.as_deref(),
        crate::tray::has_way_back(),
    );
    match decision {
        QuitDecision::Quit => quit_now(app),
        QuitDecision::GoToBackground => go_to_background(app),
        QuitDecision::Ask(question) => ask(app, question),
    }
}

/// The answer to the quit dialog.
#[derive(Debug, PartialEq)]
enum Answer {
    Quit,
    /// Offered only for the app menu's Quit, which is macOS-only.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Background,
    Cancel,
}

fn apply_answer(app: &AppHandle, answer: Answer, remember: bool, question: &QuitQuestion) {
    if remember && question.offer_background && answer != Answer::Cancel {
        let value = if answer == Answer::Quit {
            quit_policy::QUIT
        } else {
            quit_policy::BACKGROUND
        };
        patch_preference(app, "quit_with_schedules", Value::String(value.to_string()));
    }
    match answer {
        Answer::Quit => quit_now(app),
        Answer::Background => go_to_background(app),
        Answer::Cancel => {}
    }
}

/// A native alert: it works with no window, and has a "Don't ask again"
/// checkbox (`NSAlert` suppression button).
#[cfg(target_os = "macos")]
fn ask(app: &AppHandle, question: QuitQuestion) {
    let handle = app.clone();
    let result = app.run_on_main_thread(move || {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{
            NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSApplication,
        };
        use objc2_foundation::NSString;

        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let (title, text) = quit_policy::question_text(&question, &product_name(&handle));
        let alert = NSAlert::new(mtm);
        alert.setMessageText(&NSString::from_str(&title));
        alert.setInformativeText(&NSString::from_str(&text));
        let quit_label = if question.schedules {
            "Quit"
        } else {
            "Quit Anyway"
        };
        alert.addButtonWithTitle(&NSString::from_str(quit_label));
        if question.offer_background {
            alert.addButtonWithTitle(&NSString::from_str("Keep running in background"));
            alert.setShowsSuppressionButton(true);
            if let Some(checkbox) = alert.suppressionButton() {
                checkbox.setTitle(&NSString::from_str("Don't ask again"));
            }
        }
        alert.addButtonWithTitle(&NSString::from_str("Cancel"));
        // From the tray the app may not be active; the alert must come to
        // the front.
        #[allow(deprecated)]
        NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
        let response = alert.runModal();
        let answer = if response == NSAlertFirstButtonReturn {
            Answer::Quit
        } else if question.offer_background && response == NSAlertSecondButtonReturn {
            Answer::Background
        } else {
            Answer::Cancel
        };
        let remember = alert
            .suppressionButton()
            .is_some_and(|checkbox| checkbox.state() == 1);
        apply_answer(&handle, answer, remember, &question);
    });
    if let Err(error) = result {
        log::warn!("Failed to show the quit dialog: {error}");
    }
}

/// Windows: only the tray quits (no app menu), and it never offers
/// "Keep running", so Quit and Cancel are enough.
#[cfg(not(target_os = "macos"))]
fn ask(app: &AppHandle, question: QuitQuestion) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

    let (title, text) = quit_policy::question_text(&question, &product_name(app));
    let handle = app.clone();
    app.dialog()
        .message(text)
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Quit".to_string(),
            "Cancel".to_string(),
        ))
        .show(move |quit| {
            let answer = if quit { Answer::Quit } else { Answer::Cancel };
            apply_answer(&handle, answer, false, &question);
        });
}

#[cfg(test)]
mod tests {
    use super::{notice_text, run_label};

    #[test]
    fn a_resumed_run_is_named_by_its_schedule_and_outcome() {
        assert_eq!(
            run_label("Scheduled run finished", "Morning report"),
            "Morning report: finished"
        );
        assert_eq!(
            run_label("Scheduled run needs your input", "Check\nmore"),
            "Check: needs your input"
        );
        assert_eq!(
            run_label("Scheduled run failed", ""),
            "Scheduled run failed"
        );
    }

    #[test]
    fn the_notice_counts_schedules_and_names_remote_access() {
        let text = notice_text("Splitkick", 2, true);
        assert!(text.starts_with(
            "Splitkick runs in the background · 2 schedules active · remote access on."
        ));
        assert!(
            notice_text("Splitkick", 1, false).contains("1 schedule active · remote access off")
        );
        assert!(!notice_text("Splitkick", 0, false).contains("schedule"));
    }
}
