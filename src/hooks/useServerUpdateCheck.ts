/**
 * Host update check for remote / Web Access clients (user-triggered install).
 *
 * This is always about the **host** you are connected to, never about this
 * app. Two channels from `check_server_update`:
 * - **desktop**: host is native Jean (incl. macOS/Windows). It installs with
 *   its own Tauri updater after `apply_server_update` →
 *   `host:install-desktop-update`, reports progress back as
 *   `host:update-state`, and waits for this client to confirm the relaunch —
 *   nobody is sitting at the host machine.
 * - **server**: headless jean-server. Apply replaces the binary and restarts.
 *
 * Both render as the sticky title-bar host badge, so a host update can never be
 * mistaken for this app's own "Update available" (which stays in
 * `pendingUpdateVersion` / the update modal). While an install runs, a toast
 * walks its phases like the desktop update does: downloading, installing,
 * ready to restart, restarting, then the new version or the error (#195).
 * The phase also comes back with each check, so a client that reconnects after
 * missed events (the host restart drops every socket) reads it again.
 */

import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { invoke, listen } from '@/lib/transport'
import { isLocalBackend } from '@/lib/environment'
import { useBackendOffline } from '@/lib/backend-online'
import { logger } from '@/lib/logger'
import {
  useUIStore,
  type HostInstallPhase,
  type PendingServerUpdate,
} from '@/store/ui-store'
import { hostUpdateLabel } from '@/lib/host-update-badge'
import { PRODUCT_NAME } from '@/lib/build-info'
import { useFirstStartIdle } from '@/lib/first-start-gate'

export type { HostInstallPhase }
export type HostUpdateChannel = 'server' | 'desktop'

/** Re-check cadence, matching the native updater check in App.tsx. */
const RECHECK_INTERVAL_MS = 30 * 60 * 1000
/** Give the host a moment to pick up an apply request before re-checking. */
const RECHECK_AFTER_APPLY_MS = 20_000
/** While the host restarts, ask it for its version this often... */
const RESTART_POLL_MS = 3_000
/** ...and report a failure when it is not back on the new version by then. */
const RESTART_TIMEOUT_MS = 5 * 60 * 1000
/** One toast for the whole install, as on the desktop. */
export const HOST_UPDATE_TOAST_ID = 'host-update-progress'
/** Sonner merges the options of a toast it updates: clear what an earlier
 * phase set (a "Restart host" button must not stay on "Restarting"). */
const PROGRESS_TOAST = {
  id: HOST_UPDATE_TOAST_ID,
  description: undefined,
  action: undefined,
  duration: undefined,
}
/** The version a restarting host should come back on. Kept in session
 * storage: a native remote window reloads when its socket drops. */
const AWAITED_VERSION_KEY = 'splitkick:host-update-awaited-version'

export interface HostInstallState {
  phase: HostInstallPhase
  version?: string | null
  message?: string | null
}

export interface ServerUpdateStatus {
  updateAvailable: boolean
  currentVersion: string
  latestVersion?: string | null
  notes?: string | null
  canUpdate: boolean
  reason?: string | null
  channel?: HostUpdateChannel | null
  hostInstall?: HostInstallState | null
}

interface ServerUpdateApplyResult {
  success: boolean
  version: string
  message: string
  restartScheduled: boolean
}

function normalizeChannel(raw: unknown): HostUpdateChannel {
  const value = String(raw ?? 'server').toLowerCase()
  return value === 'desktop' ? 'desktop' : 'server'
}

const PHASES: HostInstallPhase[] = [
  'idle',
  'requested',
  'downloading',
  'installing',
  'ready',
  'restarting',
  'failed',
]

export function normalizeHostInstall(raw: unknown): HostInstallState {
  const value = (raw ?? {}) as Record<string, unknown>
  const phase = String(value.phase ?? 'idle').toLowerCase()
  return {
    phase: (PHASES as string[]).includes(phase)
      ? (phase as HostInstallPhase)
      : 'idle',
    version: (value.version ?? null) as string | null,
    message: (value.message ?? null) as string | null,
  }
}

export function normalizeStatus(
  raw: Record<string, unknown>
): ServerUpdateStatus {
  return {
    updateAvailable: Boolean(raw.updateAvailable ?? raw.update_available),
    currentVersion: String(raw.currentVersion ?? raw.current_version ?? ''),
    latestVersion: (raw.latestVersion ?? raw.latest_version ?? null) as
      | string
      | null,
    notes: (raw.notes ?? null) as string | null,
    canUpdate: Boolean(raw.canUpdate ?? raw.can_update),
    reason: (raw.reason ?? null) as string | null,
    channel: normalizeChannel(raw.channel),
    hostInstall: normalizeHostInstall(raw.hostInstall ?? raw.host_install),
  }
}

let refreshInFlight: Promise<void> | null = null

/** Run a fresh check and fold the answer into the sticky badge. */
export function refreshServerUpdate(): Promise<void> {
  refreshInFlight ??= (async () => {
    try {
      const raw = await invoke<Record<string, unknown>>('check_server_update')
      applyStatusToStore(normalizeStatus(raw ?? {}))
    } catch (error) {
      // Silent: offline / unsupported hosts / older servers without the command
      logger.debug('Server update re-check skipped', { error: String(error) })
    } finally {
      refreshInFlight = null
    }
  })()
  return refreshInFlight
}

function readAwaitedVersion(): string | null {
  try {
    return sessionStorage.getItem(AWAITED_VERSION_KEY)
  } catch {
    return null
  }
}

function writeAwaitedVersion(version: string | null): void {
  try {
    if (version) sessionStorage.setItem(AWAITED_VERSION_KEY, version)
    else sessionStorage.removeItem(AWAITED_VERSION_KEY)
  } catch {
    // No storage: the poll still runs while this page lives.
  }
}

let restartPoll: ReturnType<typeof setInterval> | null = null

/** Ask the restarting host for its version until it answers on the new one. */
function startRestartPoll(): void {
  if (restartPoll) return
  const startedAt = Date.now()
  restartPoll = setInterval(() => {
    if (Date.now() - startedAt > RESTART_TIMEOUT_MS) {
      const version = readAwaitedVersion() ?? ''
      stopRestartPoll()
      setHostInstallPhase(
        'failed',
        `The host did not come back on ${version}. Check the host.`
      )
      return
    }
    void refreshServerUpdate()
  }, RESTART_POLL_MS)
}

function stopRestartPoll(): void {
  writeAwaitedVersion(null)
  if (restartPoll) clearInterval(restartPoll)
  restartPoll = null
}

/** Store the offer, or clear it once the host is current. */
function applyStatusToStore(status: ServerUpdateStatus): void {
  const awaited = readAwaitedVersion()
  const install = status.hostInstall ?? { phase: 'idle' as HostInstallPhase }
  if (awaited) {
    if (!status.updateAvailable || status.currentVersion === awaited) {
      // Back on the new version: the end of the install.
      stopRestartPoll()
      useUIStore.getState().setPendingServerUpdate(null)
      toast.success(`Host updated to ${status.currentVersion || awaited}`, {
        ...PROGRESS_TOAST,
        duration: 10_000,
      })
      return
    }
    // Still the old process before it exits: keep waiting. A new process
    // starts idle, so idle on the old version means the update did not apply.
    if (install.phase === 'restarting') return
    if (install.phase === 'idle') {
      stopRestartPoll()
      install.phase = 'failed'
      install.message = `The host restarted on ${status.currentVersion}; ${awaited} was not applied.`
    }
  }
  const previous = useUIStore.getState().pendingServerUpdate
  if (!status.updateAvailable || !status.latestVersion) {
    useUIStore.getState().setPendingServerUpdate(null)
    // The host is current: an install toast left open has nothing to show.
    if (previous && previous.hostInstallPhase !== 'idle') {
      toast.dismiss(HOST_UPDATE_TOAST_ID)
    }
    return
  }
  const next = {
    latestVersion: status.latestVersion,
    currentVersion: status.currentVersion,
    canUpdate: status.canUpdate,
    reason: status.reason,
    channel: status.channel ?? 'server',
    hostInstallPhase: install.phase,
    hostInstallMessage: install.message ?? null,
  }
  useUIStore.getState().setPendingServerUpdate(next)
  // A phase this client has not shown yet (the event was missed).
  if (
    install.phase !== 'idle' &&
    previous?.hostInstallPhase !== install.phase
  ) {
    showHostInstallPhase(next)
  }
}

/** Move the running install to `phase` and show it. */
function setHostInstallPhase(
  phase: HostInstallPhase,
  message?: string | null
): void {
  const current = useUIStore.getState().pendingServerUpdate
  if (!current) return
  const next = {
    ...current,
    hostInstallPhase: phase,
    hostInstallMessage: message ?? null,
  }
  useUIStore.getState().setPendingServerUpdate(next)
  showHostInstallPhase(next)
}

/** A toast action that keeps its toast: the next phase replaces it. */
function keepToastAnd(action: () => Promise<void>) {
  return (event: { preventDefault: () => void }) => {
    event.preventDefault()
    void action()
  }
}

/**
 * The install toast, in the words of the desktop update: one toast that
 * changes from download to restart, so the user always sees where it is.
 */
function showHostInstallPhase(pending: PendingServerUpdate): void {
  const version = pending.latestVersion
  switch (pending.hostInstallPhase) {
    case 'requested':
      toast.loading(
        `Update ${version} requested on the host...`,
        PROGRESS_TOAST
      )
      break
    case 'downloading':
      toast.loading(
        `Downloading update ${version} on the host...${
          pending.hostInstallMessage ? ` ${pending.hostInstallMessage}` : ''
        }`,
        PROGRESS_TOAST
      )
      break
    case 'installing':
      toast.loading(
        `Installing update ${version} on the host...`,
        PROGRESS_TOAST
      )
      break
    case 'ready':
      toast.success(`${version} is ready on the host. Restart it to install.`, {
        ...PROGRESS_TOAST,
        duration: Infinity,
        action: {
          label: 'Restart host',
          onClick: keepToastAnd(() => applyServerUpdate(version)),
        },
      })
      break
    case 'restarting':
      writeAwaitedVersion(version)
      startRestartPoll()
      toast.loading(`Restarting the host to apply ${version}...`, {
        ...PROGRESS_TOAST,
        description: 'This page reconnects by itself.',
      })
      break
    case 'failed':
      toast.error(
        `Host update failed: ${pending.hostInstallMessage || 'unknown error'}`,
        {
          ...PROGRESS_TOAST,
          duration: Infinity,
          action: {
            label: 'Retry',
            onClick: keepToastAnd(() => applyServerUpdate(version)),
          },
        }
      )
      break
  }
}

/**
 * Apply a pending host update (title-bar badge or toast action).
 *
 * On a desktop host this only *requests* the install; the host answers with
 * `host:update-state` and the badge becomes "Restart host" when it is done.
 * Reporting success here would clear the badge before anything was installed,
 * and the next check would offer the same version again.
 */
export async function applyServerUpdate(version: string): Promise<void> {
  const pending = useUIStore.getState().pendingServerUpdate
  const isRestart = pending?.hostInstallPhase === 'ready'
  logger.info('Applying host update', { version, restart: isRestart })
  toast.dismiss('server-update-available')
  if (isRestart) setHostInstallPhase('restarting')
  else setHostInstallPhase('requested')
  try {
    const result = await invoke<ServerUpdateApplyResult>('apply_server_update')

    if (result.restartScheduled) {
      // Binary replaced (server) or host relaunching (desktop). The offer
      // ends when the host answers on the new version.
      setHostInstallPhase('restarting')
      return
    }

    if (pending?.channel !== 'desktop') {
      // A server without a restart: "Already running the latest version".
      useUIStore.getState().setPendingServerUpdate(null)
      toast.success(result.message, PROGRESS_TOAST)
      return
    }

    // Desktop host: the request reached the host shell, which reports its
    // phases on `host:update-state`. Re-check in case those events are lost.
    setTimeout(() => void refreshServerUpdate(), RECHECK_AFTER_APPLY_MS)
  } catch (error) {
    logger.error('Failed to apply host update', { error })
    // Keep the badge so the title-bar control stays for retry.
    setHostInstallPhase('failed', String(error).replace(/^Error: /, ''))
  }
}

export function useServerUpdateCheck() {
  const toastShownForVersionRef = useRef<string | null>(null)
  // The toast waits while the setup dialog or the feature tour runs; the
  // title-bar badge is set at once.
  const firstStartIdle = useFirstStartIdle()
  const firstStartIdleRef = useRef(firstStartIdle)
  const deferredStatusRef = useRef<ServerUpdateStatus | null>(null)

  const offerUpdate = useCallback((status: ServerUpdateStatus) => {
    if (!status.updateAvailable || !status.latestVersion) return

    if (!firstStartIdleRef.current) {
      deferredStatusRef.current = status
      return
    }

    // An install runs (or ran): its own toast shows the state.
    const phase = useUIStore.getState().pendingServerUpdate?.hostInstallPhase
    if (phase && phase !== 'idle') return

    const version = status.latestVersion
    const channel = status.channel ?? 'server'
    const target = hostUpdateLabel(channel)

    // One-shot toast per version (optional nudge). Closing it does not clear
    // pendingServerUpdate — the header badge remains.
    if (toastShownForVersionRef.current === version) return
    toastShownForVersionRef.current = version

    const title =
      channel === 'desktop'
        ? `Version ${version} is available on the host`
        : `${PRODUCT_NAME} server ${version} is available`

    if (!status.canUpdate) {
      toast.info(title, {
        id: 'server-update-available',
        description:
          status.reason ||
          'This host cannot self-update. Replace the binary or image manually.',
        duration: 12_000,
      })
      return
    }

    toast.info(title, {
      id: 'server-update-available',
      description: `${target} is on ${status.currentVersion}. A permanent control stays in the title bar if you dismiss this.`,
      duration: 12_000,
      action: {
        label: channel === 'desktop' ? 'Update host' : 'Update & restart',
        onClick: () => {
          void applyServerUpdate(version)
        },
      },
    })
  }, [])

  const presentUpdate = useCallback(
    (status: ServerUpdateStatus) => {
      applyStatusToStore(status)
      offerUpdate(status)
    },
    [offerUpdate]
  )

  useEffect(() => {
    firstStartIdleRef.current = firstStartIdle
    const deferred = deferredStatusRef.current
    if (!firstStartIdle || !deferred) return
    deferredStatusRef.current = null
    // Only the toast: the store already holds this status, or a newer one.
    offerUpdate(deferred)
  }, [firstStartIdle, offerUpdate])

  useEffect(() => {
    if (isLocalBackend()) {
      useUIStore.getState().setPendingServerUpdate(null)
      return
    }

    let cancelled = false

    const check = async () => {
      if (cancelled) return
      try {
        const raw = await invoke<Record<string, unknown>>('check_server_update')
        if (cancelled) return
        presentUpdate(normalizeStatus(raw ?? {}))
      } catch (error) {
        // Silent: offline / unsupported hosts / older servers without the command
        logger.debug('Server update check skipped', { error: String(error) })
      }
    }

    // The page reloaded while the host restarted: keep waiting for it.
    if (readAwaitedVersion()) startRestartPoll()

    // Wait for WebSocket/backend to be ready, then keep checking so the badge
    // disappears on its own once the host is current.
    const first = setTimeout(() => void check(), 8_000)
    const interval = setInterval(() => void check(), RECHECK_INTERVAL_MS)

    // Live progress of an install running on the host.
    let unlisten: (() => void) | undefined
    void listen<Record<string, unknown>>('host:update-state', event => {
      if (cancelled) return
      const install = normalizeHostInstall(event.payload)
      const current = useUIStore.getState().pendingServerUpdate
      if (!current) return
      if (install.phase === 'idle') {
        useUIStore.getState().setPendingServerUpdate({
          ...current,
          hostInstallPhase: 'idle',
          hostInstallMessage: null,
        })
        void check()
      } else if (
        current.hostInstallPhase !== install.phase ||
        // Download progress of a Sparkle host: the same phase, new percent
        (install.phase === 'downloading' &&
          (current.hostInstallMessage ?? null) !== install.message)
      ) {
        setHostInstallPhase(install.phase, install.message)
      }
    }).then(fn => {
      if (cancelled) fn()
      else unlisten = fn
    })

    return () => {
      cancelled = true
      clearTimeout(first)
      clearInterval(interval)
      unlisten?.()
    }
  }, [presentUpdate])

  // Events sent while the socket was down are not replayed (#193): read the
  // install phase again each time the backend is back.
  const offline = useBackendOffline()
  const wasOfflineRef = useRef(false)
  useEffect(() => {
    if (offline) {
      wasOfflineRef.current = true
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false
      if (!isLocalBackend()) void refreshServerUpdate()
    }
  }, [offline])
}
