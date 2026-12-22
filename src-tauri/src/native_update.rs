//! Commands of the system's own updater: Sparkle on macOS (`sparkle.rs`).
//! Without it (Windows, Linux, dev and local builds) `native_updater_active`
//! is false and the frontend keeps the Tauri updater.

use tauri::AppHandle;

/// Whether Sparkle does the update checks of this app.
#[tauri::command]
pub(crate) fn native_updater_active() -> bool {
    #[cfg(target_os = "macos")]
    return crate::sparkle::is_active();
    #[cfg(not(target_os = "macos"))]
    false
}

/// "Check for Updates…": Sparkle shows its own window. False when an update
/// that a connected device asked for runs now, so no window can open.
#[tauri::command]
pub(crate) async fn check_native_update(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(crate::sparkle::check_local());
        })
        .map_err(|error| error.to_string())?;
        rx.await.map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("This build has no native updater".to_string())
    }
}

/// The main window saved its state; the restart for the update can go on.
#[tauri::command]
pub(crate) fn native_update_prepared(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    app.run_on_main_thread(crate::sparkle::continue_relaunch)
        .map_err(|error| error.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(())
}
