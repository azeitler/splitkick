/**
 * App auto-update lifecycle helpers.
 *
 * States:
 * - available / deferred: user postponed install (`pendingUpdateVersion` badge)
 * - installing: download in progress
 * - ready: package downloaded; it is installed right before the relaunch
 *   (a bundle replaced under the running process loses macOS folder access)
 *
 * After a successful download the running binary is still the old version, so
 * `check()` continues to report an update. Without the ready/installing guards
 * the UI re-offers "Update available" and can re-download in a loop (#507).
 */

import { PRODUCT_NAME } from '@/lib/build-info'
import { isNativeApp } from '@/lib/environment'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'
import { logNativeError, logNativeInfo } from '@/lib/native-log'
import { nativeUpdaterActive } from '@/lib/native-updater'
import { notify } from '@/lib/notifications'
import { invoke } from '@/lib/transport'
import { useUIStore } from '@/store/ui-store'

/** Bundle identifier of the released app (`src-tauri/tauri.fork.conf.json`). */
export const RELEASE_IDENTIFIER = 'app.splitkick.desktop'

/**
 * Only the released app checks for updates. Dev builds, test builds with their
 * own identifier (`app.splitkick.desktop.rel76`) and builds from upstream's
 * base config would otherwise offer, download and install a release over
 * themselves. `import.meta.env.DEV` is not enough: a debug build with a built
 * frontend has it set to false.
 */
export function isUpdateCheckEnabled(identifier: string): boolean {
  return identifier === RELEASE_IDENTIFIER
}

let updateCheckEnabled: Promise<boolean> | null = null

/** `isUpdateCheckEnabled` for this app; false when the identifier is unknown. */
export function updateChecksEnabledForThisApp(): Promise<boolean> {
  updateCheckEnabled ??= import('@tauri-apps/api/app')
    .then(({ getIdentifier }) => getIdentifier())
    .then(isUpdateCheckEnabled)
    .catch(() => false)
  return updateCheckEnabled
}

export interface AppUpdateGuardState {
  pendingUpdateVersion: string | null
  updateReadyVersion: string | null
  isUpdateInstalling: boolean
}

/** Whether auto / menu update checks should surface a new offer. */
export function shouldOfferUpdateCheck(state: AppUpdateGuardState): boolean {
  if (state.isUpdateInstalling) return false
  if (state.updateReadyVersion) return false
  if (state.pendingUpdateVersion) return false
  return true
}

export type InstallPendingAction = 'relaunch' | 'install' | 'noop'

/**
 * Resolve what clicking the title-bar badge / "Update Now" should do.
 * Prefer relaunch once the package is already installed.
 */
export function resolveInstallPendingAction(state: {
  updateReadyVersion: string | null
  isUpdateInstalling: boolean
  hasPendingUpdateObject: boolean
}): InstallPendingAction {
  if (state.isUpdateInstalling) return 'noop'
  if (state.updateReadyVersion) return 'relaunch'
  if (state.hasPendingUpdateObject) return 'install'
  return 'noop'
}

/** localStorage key: the last version the "ready" notification was sent for. */
export const READY_NOTIFIED_KEY = 'splitkick.update-ready-notified'

/** Toast id of the "update is available" toast. */
export const UPDATE_AVAILABLE_TOAST_ID = 'app-update-available'

/**
 * The background check found an update. Mark it pending, so the toolbar shows
 * "Update available" (it stays after the toast is dismissed, #135), and show
 * a toast with Update. No modal over the work; Check for Updates still opens
 * the "Update Available" prompt.
 */
export function offerAppUpdate(version: string): void {
  useUIStore.getState().setPendingUpdateVersion(version)
  logNativeInfo(`Update ${version} found; update toast shown`)
  toast.info(`${PRODUCT_NAME} ${version} is available.`, {
    id: UPDATE_AVAILABLE_TOAST_ID,
    duration: Infinity,
    action: {
      label: 'Update',
      // Same path as Update Now: download, then the ready toast.
      onClick: () => {
        window.dispatchEvent(new Event('install-pending-update'))
      },
    },
  })
}

/** Toast id of the "update is ready" toast, so a second download replaces it. */
export const UPDATE_READY_TOAST_ID = 'app-update-ready'

/**
 * The download finished. Record the ready state and show a toast with a
 * Restart button; it does not interrupt the work with a modal.
 *
 * The restart must never depend on the toast alone: from 1.5.9 to 1.5.14
 * every toast of the desktop app was off screen, so the only Restart button
 * could not be seen and no update was applied (#135). The ready state also
 * shows "Restart to update" in the window toolbar, adds it to the menu bar
 * (tray) menu, and sends a native notification once per version. Check for
 * Updates opens the "Update Ready" prompt for a downloaded update.
 */
export function markAppUpdateReady(version: string): void {
  const store = useUIStore.getState()
  store.setIsUpdateInstalling(false)
  store.setUpdateReadyVersion(version)
  store.setPendingUpdateVersion(null)
  store.setUpdateModalVersion(null)
  logNativeInfo(`Update ${version} downloaded; restart toast shown`)
  toast.success(`${PRODUCT_NAME} ${version} is ready. Restart to install it.`, {
    id: UPDATE_READY_TOAST_ID,
    duration: Infinity,
    action: {
      label: 'Restart',
      // Same path as Restart Now: install the package, then relaunch.
      onClick: () => {
        window.dispatchEvent(new Event('install-pending-update'))
      },
    },
  })

  if (readNotifiedVersion() !== version) {
    writeNotifiedVersion(version)
    void notify(
      `${PRODUCT_NAME} ${version} is ready`,
      'Restart to install it.',
      { native: true }
    )
  }
  void invoke('set_tray_update_ready', { version }).catch(error => {
    logger.warn('Failed to add the update to the menu bar icon', {
      error: String(error),
    })
  })
}

function readNotifiedVersion(): string | null {
  try {
    return localStorage.getItem(READY_NOTIFIED_KEY)
  } catch {
    return null
  }
}

function writeNotifiedVersion(version: string): void {
  try {
    localStorage.setItem(READY_NOTIFIED_KEY, version)
  } catch {
    // Storage may be unavailable; at worst the notification comes again
  }
}

/**
 * Install a downloaded update, then relaunch. Called only at relaunch time,
 * so the bundle is never replaced under a process that keeps running. When
 * the install fails, the app does not relaunch.
 *
 * The backend first lets starting messages get their CLI process: on Windows
 * `install()` ends the app itself (#183).
 */
export async function installAndRelaunch(
  downloaded: { install: () => Promise<void> } | null,
  relaunch: () => Promise<void>
): Promise<void> {
  await invoke('prepare_restart')
  try {
    if (downloaded) await downloaded.install()
    await relaunch()
  } catch (error) {
    await invoke('cancel_restart')
    throw error
  }
}

/**
 * The error text of a failed updater check, plus its cause, and log both.
 *
 * tauri-plugin-updater reports a non-2xx feed answer only as "Could not fetch
 * a valid release JSON from the remote" (#113). The Rust side fetches the
 * feed once more and names the host, HTTP status, parse error, missing
 * platform key, or network/TLS/proxy error.
 */
export async function describeUpdateCheckFailure(
  error: unknown
): Promise<string> {
  let message = String(error)
  try {
    const cause = await invoke<string>('diagnose_update_check')
    if (cause) message = `${message} (${cause})`
  } catch (diagnosisError) {
    message = `${message} (diagnosis failed: ${String(diagnosisError)})`
  }
  logNativeError(`Update check failed: ${message}`)
  return message
}

/**
 * The manual "Check for Updates…" action. Shared by the macOS menu bar
 * (`menu-check-updates`) and the sidebar's more menu, which is the only entry
 * on Windows and Linux (#100). Native desktop app only.
 */
/** A manual check that gets no answer ends with an error, not in silence. */
export const MANUAL_CHECK_TIMEOUT_MS = 30_000

/**
 * A result of the manual check, in an in-app dialog. The user asked, so the
 * answer must be seen and stay until it is closed: a toast can be missed
 * (#135). The dialog uses the app's own style, like "Update Available".
 */
function showCheckResult(text: string, kind: 'info' | 'error' = 'info') {
  useUIStore.getState().setUpdateCheckResult({ text, kind })
}

export async function checkForUpdatesManually(): Promise<void> {
  if (!isNativeApp()) return
  if (await nativeUpdaterActive()) {
    logNativeInfo('Update check (manual): Sparkle')
    try {
      if (!(await invoke<boolean>('check_native_update'))) {
        showCheckResult(
          'An update that a connected device asked for is being installed.'
        )
      }
    } catch (error) {
      showCheckResult(`The update check failed: ${String(error)}`, 'error')
    }
    return
  }
  if (!(await updateChecksEnabledForThisApp())) {
    logNativeInfo('Update check (manual): off for this build')
    showCheckResult('Updates are off in development builds.')
    return
  }
  const ui = useUIStore.getState()
  // Package already downloaded this session: show the restart prompt, no new download
  if (ui.updateReadyVersion) {
    logNativeInfo(
      `Update check (manual): ${ui.updateReadyVersion} already downloaded`
    )
    // Open the restart prompt again: a dismissed prompt must come back
    // when the user asks (a toast alone had no Restart button).
    ui.setUpdateModalVersion(ui.updateReadyVersion)
    return
  }
  if (ui.isUpdateInstalling) {
    logNativeInfo('Update check (manual): download already running')
    showCheckResult(
      'An update is downloading. Splitkick asks you to restart when it is ready.'
    )
    return
  }
  // Visible at once, and every result is logged: a click that shows nothing
  // could not be told apart from a check that found nothing (the tester, 1.5.9).
  logNativeInfo('Update check (manual): started')
  const checking = toast.loading('Checking for updates…')
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const update = await check({ timeout: MANUAL_CHECK_TIMEOUT_MS })
    toast.dismiss(checking)
    if (update) {
      logNativeInfo(`Update check (manual): ${update.version} available`)
      // Pass update object to App.tsx for installation handling
      window.dispatchEvent(
        new CustomEvent('update-available', { detail: update })
      )
      // Show the update modal (same as auto-check on startup)
      useUIStore.getState().setUpdateModalVersion(update.version)
    } else {
      logNativeInfo('Update check (manual): no newer version')
      const { getVersion } = await import('@tauri-apps/api/app')
      const version = await getVersion().catch(() => '')
      showCheckResult(
        version
          ? `You are running the latest version (${version}).`
          : 'You are running the latest version.'
      )
    }
  } catch (error) {
    toast.dismiss(checking)
    const message = await describeUpdateCheckFailure(error)
    showCheckResult(`The update check failed: ${message}`, 'error')
  }
}
