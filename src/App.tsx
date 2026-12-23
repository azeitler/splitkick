import { showClosedRunsNote, type ClosedRun } from '@/lib/background-notes'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  connectTransport,
  ingestBootstrapEvents,
  invoke,
  useWsConnectionStatus,
  useWsAuthError,
  preloadInitialData,
  refetchBootstrapData,
  setAppDataDir,
  hasPreloadedData,
  listen,
  onEstablishedWsDisconnect,
  usesWebSocketBackend,
  type InitialData,
} from '@/lib/transport'
import { takeWebviewRecovery } from '@/lib/webview-liveness'
import {
  isLocalBackend,
  isNativeApp,
  setNativeOpenAllowed,
} from '@/lib/environment'
import { useNativeWindowCloseGuard } from '@/hooks/useNativeWindowCloseGuard'
import { QuitConfirmationDialog } from '@/components/layout/QuitConfirmationDialog'
import { setServerPlatform } from '@/lib/platform'
import { useFirstStartIdle } from '@/lib/first-start-gate'
import { projectsQueryKeys } from '@/services/projects'
import { chatQueryKeys, fetchSessionWindow } from '@/services/chat'
import { mergeWorktreesPreservingOptimistic } from '@/lib/worktree-list-cache'
import type { Session, WorktreeSessions } from '@/types/chat'
import {
  isManualSessionStatus,
  type ManualSessionStatus,
} from '@/components/chat/session-card-utils'
import type { Worktree } from '@/types/projects'
import { initializeCommandSystem } from './lib/commands'
import { logger } from './lib/logger'
import { toast } from 'sonner'
import { cleanupOldFiles } from './lib/recovery'
import './App.css'
import MainWindow from './components/layout/MainWindow'
import { ThemeProvider } from './components/ThemeProvider'
import ErrorBoundary from './components/ErrorBoundary'
import {
  logGlobalError,
  shouldSurfaceGlobalError,
  isBenignBrowserError,
} from '@/lib/global-error-utils'
import {
  listenForNativeRelaunch,
  nativeUpdaterActive,
} from '@/lib/native-updater'
import { relaunchAfterUIStateSave } from '@/lib/ui-state-teardown'
import { useClaudeCliStatus, useClaudeCliAuth } from './services/claude-cli'
import {
  useCodexCliStatus,
  useCodexCliAuth,
  useCodexUsageUpdateListener,
} from './services/codex-cli'
import {
  useOpencodeCliStatus,
  useOpencodeCliAuth,
} from './services/opencode-cli'
import { useCursorCliStatus, useCursorCliAuth } from './services/cursor-cli'
import { usePiCliStatus, usePiCliAuth } from './services/pi-cli'
import {
  useCommandCodeCliStatus,
  useCommandCodeCliAuth,
} from './services/commandcode-cli'
import { useGrokCliStatus, useGrokCliAuth } from './services/grok-cli'
import { useKimiCliStatus, useKimiCliAuth } from './services/kimi-cli'
import { useUIStore } from './store/ui-store'
import type { HostInstallPhase } from './store/ui-store'
import {
  resolveInstallPendingAction,
  describeUpdateCheckFailure,
  markAppUpdateReady,
  offerAppUpdate,
  UPDATE_AVAILABLE_TOAST_ID,
  shouldOfferUpdateCheck,
  installAndRelaunch,
  updateChecksEnabledForThisApp,
} from './lib/app-update'
import type { AppPreferences } from './types/preferences'
import { useChatStore } from './store/chat-store'
import { useProjectsStore } from './store/projects-store'
import { useFontSettings } from './hooks/use-font-settings'
import { usePreventFileDropNavigation } from './hooks/usePreventFileDropNavigation'
import { useLinuxFileDrop } from './hooks/useLinuxFileDrop'
import { useZoom } from './hooks/use-zoom'
import { useExternalDisplayZoomTip } from './hooks/use-external-display-zoom-tip'
import { useImmediateSessionStateSave } from './hooks/useImmediateSessionStateSave'
import { useCliVersionCheck } from './hooks/useCliVersionCheck'
import { useClaudeLoginReminder } from './hooks/useClaudeLoginReminder'
import { useServerUpdateCheck } from './hooks/useServerUpdateCheck'
import { useQueueProcessor } from './hooks/useQueueProcessor'
import { useQueueResync } from './hooks/useQueueResync'
import { usePromptOutboxRecovery } from './hooks/usePromptOutboxRecovery'
import { useSendingReconcile } from './hooks/useSendingReconcile'
import { useBackgroundInvestigation } from './hooks/useBackgroundInvestigation'
import { useAutoArchiveOnMerge } from './hooks/useAutoArchiveOnMerge'
import { useMagicPromptAutoDefaults } from './hooks/useMagicPromptAutoDefaults'
import { usePreferences } from './services/preferences'
import useStreamingEvents from './components/chat/hooks/useStreamingEvents'
import { hydrateRunningSnapshot } from './lib/hydrate-running-snapshot'
import { preloadAllSounds } from './lib/sounds'
import {
  beginSessionStateHydration,
  endSessionStateHydration,
} from './lib/session-state-hydration'
import { scheduleIdleWork } from './lib/idle'
import { isWindows } from './lib/platform'
import {
  checkWebClientVersion,
  checkWebClientVersionFromOrigin,
} from './lib/web-client-version'
import { reloadApp } from './lib/web-reload-log'
import { requestPersistentStorage } from './lib/service-worker'
import { setAppSkeletonStep, setAppSkeletonVisible } from './lib/app-skeleton'
import {
  collectExecutionModes,
  collectWorktreePaths,
} from './lib/initial-data-cache'
import { useExternalLinkInterceptor } from './hooks/useExternalLinkInterceptor'
import { WebAccessAuthScreen } from './components/web/WebAccessAuthScreen'
import { peekWebDeviceView, webDeviceProjectId } from './lib/web-device-view'
import { useWebDeviceViewPersistence } from './hooks/useWebDeviceViewPersistence'
import {
  clearConnectionSwitch,
  getActiveRemoteConnection,
  isConnectionSwitchPending,
  isConnectionWindow,
  takeMigratedRemoteConnectionId,
} from './lib/remote-connections'
import { openConnectionWindow } from './lib/connection-windows'
import { RemoteConnectionRecovery } from './components/remote/RemoteConnectionRecovery'
import { getStartupOnboardingAction } from './lib/startup-onboarding'
import { dismissTransientUi } from './lib/dismiss-transient-ui'
import { useJeanImportPending } from './services/jean-import'

interface AutoFixStoppedEvent {
  projectId: string
  projectName: string
  backend: string
  error: string
}

function handleWsAuthTokenSubmit(token: string) {
  localStorage.setItem('jean-http-token', token)
  reloadApp('token')
}

/** Full-screen auth error overlay for web access mode. */
function WsAuthErrorOverlay({
  shellHasConnectionsDialog = false,
}: {
  shellHasConnectionsDialog?: boolean
}) {
  const authError = useWsAuthError()
  const remote = getActiveRemoteConnection()

  if (!authError) return null

  if (remote) {
    return (
      <RemoteConnectionRecovery
        connection={remote}
        error={authError}
        shellHasConnectionsDialog={shellHasConnectionsDialog}
      />
    )
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-background/90">
      <WebAccessAuthScreen
        authError={authError}
        onTokenSubmit={handleWsAuthTokenSubmit}
      />
    </div>
  )
}

function App() {
  const webBackend = usesWebSocketBackend()
  const wsAuthError = useWsAuthError()
  // Track preloading state for web view
  const [isPreloading, setIsPreloading] = useState(webBackend)
  // The server's build info from the preload. Checked once the main window
  // is up: its <Toaster> mounts with it, and a toast sent earlier is lost.
  const preloadedBuildInfoRef = useRef<
    Parameters<typeof checkWebClientVersion>[0] | null
  >(null)
  const [platformVersion, setPlatformVersion] = useState(0)
  const queryClient = useQueryClient()
  const { data: preferences } = usePreferences()
  const onboardingOpen = useUIStore(state => state.onboardingOpen)
  const featureTourOpen = useUIStore(state => state.featureTourOpen)
  const firstStartIdle = useFirstStartIdle()
  const updatePromptPending = useUIStore(
    state => state.updateModalVersion !== null
  )
  // The import-from-Jean offer comes first; onboarding waits for it.
  const jeanImportPending = useJeanImportPending()
  const jeanMcpIntroOpen = useUIStore(state => state.jeanMcpIntroOpen)
  const hasStartedTransportRef = useRef(false)

  // Keep quit working during preloading and server-switch overlays (MainWindow
  // may be unmounted). Production-only; uses destroy() so Windows cannot
  // silently ignore close while an async handler is registered.
  useNativeWindowCloseGuard()

  // Web Access keeps its own view across reloads and iOS process ends (#72).
  useWebDeviceViewPersistence()

  // Prevent a stray file drop from navigating the webview to file:// (which
  // would lock the whole window). Always-on catch-all for views without their
  // own drop handler.
  usePreventFileDropNavigation()

  // Linux: route OS file drops (intercepted in Rust) to a terminal or the chat.
  useLinuxFileDrop()

  // Holds the update object so the title bar indicator can trigger install later
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pendingUpdateRef = useRef<any>(null)
  // A found update waits here until the first start (setup dialog, feature
  // tour) is over: its toast must not cover the flow's buttons (#148).
  const [updateToOffer, setUpdateToOffer] = useState<string | null>(null)
  useEffect(() => {
    if (!updateToOffer || !firstStartIdle) return
    offerAppUpdate(updateToOffer)
    setUpdateToOffer(null)
  }, [updateToOffer, firstStartIdle])
  // Downloaded update, installed right before the relaunch
  const downloadedUpdateRef = useRef<{ install: () => Promise<void> } | null>(
    null
  )

  useEffect(() => {
    invoke<'mac' | 'windows' | 'linux'>('get_server_platform')
      .then(platform => {
        setServerPlatform(platform)
        setPlatformVersion(version => version + 1)
      })
      .catch(error => {
        logger.warn('Failed to load server platform', { error })
      })
  }, [webBackend])

  useEffect(() => {
    let unlisten: (() => void) | undefined
    listen<AutoFixStoppedEvent>('auto-fix:stopped', event => {
      const { projectName, backend, error } = event.payload
      toast.error(`Mr. Robot stopped for ${projectName}`, {
        description: `${backend}: ${error}`,
        duration: Infinity,
        closeButton: true,
      })
    }).then(fn => {
      unlisten = fn
    })
    return () => unlisten?.()
  }, [])

  const relaunchApp = useCallback(async () => {
    const { relaunchApp: relaunch } = await import('@/lib/relaunch')
    // Replace the app bundle only now. On macOS a process whose bundle was
    // replaced loses its privacy (TCC) identity: protected folders such as
    // iCloud Drive then fail with "Operation not permitted" until a restart.
    const downloaded = downloadedUpdateRef.current
    try {
      await relaunchAfterUIStateSave(() =>
        installAndRelaunch(downloaded, async () => {
          downloadedUpdateRef.current = null
          await relaunch()
        })
      )
    } catch (error) {
      logger.error(`Update installation failed: ${String(error)}`)
      toast.error(`Update failed: ${String(error)}`, { duration: 8000 })
    }
  }, [])

  /** Returns whether the package is on disk and the app can relaunch. */
  const installAppUpdate = useCallback(
    async (update: {
      version: string
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      download: (cb: (event: any) => void) => Promise<void>
      install: () => Promise<void>
    }): Promise<boolean> => {
      const ui = useUIStore.getState()

      // Already installed this session — only relaunch is needed (#507).
      if (ui.updateReadyVersion) {
        await relaunchApp()
        return true
      }
      if (ui.isUpdateInstalling) {
        return false
      }

      let totalBytes = 0
      let downloadedBytes = 0
      // The progress replaces the "available" toast.
      toast.dismiss(UPDATE_AVAILABLE_TOAST_ID)
      const toastId = toast.loading(`Downloading update ${update.version}...`)

      // Mark in-progress so auto-check cannot re-open the modal mid-download.
      // Keep pendingUpdateRef + version badge until success so retries work and
      // the title bar still shows progress (#507).
      ui.setIsUpdateInstalling(true)
      ui.setPendingUpdateVersion(update.version)
      ui.setUpdateModalVersion(null)

      try {
        await update.download(event => {
          switch (event.event) {
            case 'Started':
              totalBytes = event.data.contentLength ?? 0
              logger.info(`Downloading ${totalBytes} bytes`)
              break
            case 'Progress':
              downloadedBytes += event.data.chunkLength
              if (totalBytes > 0) {
                const percent = Math.round((downloadedBytes / totalBytes) * 100)
                toast.loading(`Downloading update... ${percent}%`, {
                  id: toastId,
                })
              }
              break
            case 'Finished':
              logger.info('Download complete')
              break
          }
        })

        // Jean-managed Codex 0.147+ needs a sibling code-mode host. Older Jean
        // versions did not install it, so repair only that missing helper after
        // updating Jean instead of downloading the full Codex CLI again.
        try {
          await invoke('install_missing_codex_code_mode_host')
        } catch (codexError) {
          logger.warn('Failed to install missing Codex code-mode host', {
            error: codexError,
          })
        }

        // Package is downloaded; relaunchApp installs it. Clear the offer
        // handle and record ready state so further UI actions relaunch
        // instead of re-downloading.
        downloadedUpdateRef.current = update
        pendingUpdateRef.current = null
        // The ready toast, toolbar button and tray item carry the restart (#135).
        toast.dismiss(toastId)
        markAppUpdateReady(update.version)
        return true
      } catch (updateError) {
        const errorStr = String(updateError)
        logger.error(`Update installation failed: ${errorStr}`)
        const store = useUIStore.getState()
        store.setIsUpdateInstalling(false)
        // Restore title-bar badge so the user can retry without waiting for re-check
        store.setPendingUpdateVersion(update.version)
        if (errorStr.includes('invalid updater binary format')) {
          toast.error(
            `Auto-update not supported for this installation type. Please update manually.`,
            { id: toastId, duration: 8000 }
          )
        } else {
          toast.error(`Update failed: ${errorStr}`, {
            id: toastId,
            duration: 8000,
          })
        }
        return false
      }
    },
    [relaunchApp]
  )

  /** Native shell: run Tauri updater when a web client requests desktop install. */
  const runNativeDesktopUpdateInstall = useCallback(async () => {
    if (!isNativeApp()) return
    // Sparkle listens for the same event in Rust (src-tauri/src/sparkle.rs)
    if (await nativeUpdaterActive()) return
    // The requester is on another machine and cannot see this app's toasts, so
    // every outcome goes back over the WebSocket as an install phase.
    const report = (
      phase: HostInstallPhase,
      version?: string,
      message?: string
    ) => {
      void invoke('report_host_update_state', {
        phase,
        version: version ?? null,
        message: message ?? null,
      }).catch(error => {
        logger.warn('Failed to report host update state', { error })
      })
    }
    try {
      // Already downloaded here: installAppUpdate would relaunch at once, and
      // the requester would never see a phase (#195). The restart waits for
      // its confirmation, as after a download.
      const readyVersion = useUIStore.getState().updateReadyVersion
      if (readyVersion) {
        report('ready', readyVersion)
        return
      }
      if (pendingUpdateRef.current) {
        const version = pendingUpdateRef.current.version as string
        report('downloading', version)
        const installed = await installAppUpdate(pendingUpdateRef.current)
        report(
          installed ? 'ready' : 'failed',
          version,
          installed ? undefined : 'The host could not install the update'
        )
        return
      }
      if (!(await updateChecksEnabledForThisApp())) {
        report('failed', undefined, 'This host is a development build')
        return
      }
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await check()
      if (!update) {
        toast.success('You are running the latest version')
        useUIStore.getState().setPendingUpdateVersion(null)
        useUIStore.getState().setUpdateModalVersion(null)
        report('idle')
        return
      }
      pendingUpdateRef.current = update
      report('downloading', update.version)
      const installed = await installAppUpdate(update)
      report(
        installed ? 'ready' : 'failed',
        update.version,
        installed ? undefined : 'The host could not install the update'
      )
    } catch (error) {
      // Only the check can fail here; installAppUpdate catches its own errors.
      const message = await describeUpdateCheckFailure(error)
      toast.error(`Update failed: ${message}`, { duration: 8000 })
      report('failed', undefined, message)
    }
  }, [installAppUpdate])

  // Seed TanStack Query cache and Zustand state from bulk initial data.
  const seedCache = useCallback(
    (data: InitialData) => {
      const runningSnapshotMessages: {
        sessionId: string
        message: Session['messages'][number]
      }[] = []

      if (data.serverPlatform) {
        setServerPlatform(data.serverPlatform)
      }
      if (typeof data.nativeOpenAllowed === 'boolean') {
        setNativeOpenAllowed(data.nativeOpenAllowed)
      }
      // Force a re-render so non-reactive environment helpers (platform,
      // canOpenNativeApps) update UI after /api/init.
      if (data.serverPlatform || typeof data.nativeOpenAllowed === 'boolean') {
        setPlatformVersion(version => version + 1)
      }

      // Seed projects into TanStack Query cache
      if (data.projects) {
        queryClient.setQueryData(projectsQueryKeys.list(), data.projects)
      }
      // Seed worktrees for each project (preserve in-flight pending/deleting)
      if (data.worktreesByProject) {
        for (const [projectId, worktrees] of Object.entries(
          data.worktreesByProject
        )) {
          const previous = queryClient.getQueryData<Worktree[]>(
            projectsQueryKeys.worktrees(projectId)
          )
          queryClient.setQueryData(
            projectsQueryKeys.worktrees(projectId),
            mergeWorktreesPreservingOptimistic(
              worktrees as Worktree[],
              previous
            )
          )
        }
      }
      const worktreePaths = collectWorktreePaths(data.worktreesByProject)
      if (Object.keys(worktreePaths).length > 0) {
        const currentState = useChatStore.getState()
        useChatStore.setState({
          worktreePaths: {
            ...currentState.worktreePaths,
            ...worktreePaths,
          },
        })
      }
      const executionModeUpdates = collectExecutionModes({
        sessionsByWorktree: data.sessionsByWorktree,
        activeSessions: data.activeSessions,
      })
      if (Object.keys(executionModeUpdates).length > 0) {
        beginSessionStateHydration()
        try {
          useChatStore.setState(state => ({
            executionModes: {
              ...state.executionModes,
              ...executionModeUpdates,
            },
          }))
        } finally {
          endSessionStateHydration()
        }
      }

      // Seed sessions for each worktree (WorktreeSessions struct)
      // Also restore Zustand state for reviewing/waiting status
      if (data.sessionsByWorktree) {
        const reviewingUpdates: Record<string, boolean> = {}
        const statusOverrideUpdates: Record<string, ManualSessionStatus> = {}
        const waitingUpdates: Record<string, boolean> = {}
        const sessionMappings: Record<string, string> = {}

        for (const [worktreeId, sessionsData] of Object.entries(
          data.sessionsByWorktree
        )) {
          queryClient.setQueryData(
            chatQueryKeys.sessions(worktreeId),
            sessionsData
          )
          // Also seed the 'with-counts' variant used by ProjectCanvasView.
          // The /api/init endpoint fetches with include_message_counts=true,
          // so this data is valid for both keys.
          queryClient.setQueryData(
            [...chatQueryKeys.sessions(worktreeId), 'with-counts'],
            sessionsData
          )

          // Extract session state for Zustand store
          const wts = sessionsData as WorktreeSessions
          for (const session of wts.sessions) {
            sessionMappings[session.id] = worktreeId
            const override = session.status_override
            if (isManualSessionStatus(override)) {
              statusOverrideUpdates[session.id] = override
              if (override === 'review') {
                reviewingUpdates[session.id] = true
              }
            } else if (session.is_reviewing) {
              reviewingUpdates[session.id] = true
              statusOverrideUpdates[session.id] = 'review'
            }
            // Mid-turn Codex/Claude approvals keep waiting_for_input true while
            // the turn is still running. Also treat pending approval queues as
            // waiting so remote reconnects keep indicators (issue #626).
            const hasPendingMidTurnApproval =
              (session.pending_codex_command_approval_requests?.length ?? 0) >
                0 ||
              (session.pending_codex_permission_requests?.length ?? 0) > 0 ||
              (session.pending_codex_user_input_requests?.length ?? 0) > 0 ||
              (session.pending_codex_mcp_elicitation_requests?.length ?? 0) >
                0 ||
              (session.pending_codex_dynamic_tool_call_requests?.length ?? 0) >
                0 ||
              (session.pending_permission_denials?.length ?? 0) > 0
            if (session.waiting_for_input || hasPendingMidTurnApproval) {
              waitingUpdates[session.id] = true
            }
          }
        }

        // Update Zustand store with session state
        const currentState = useChatStore.getState()
        const storeUpdates: Partial<ReturnType<typeof useChatStore.getState>> =
          {}

        if (Object.keys(sessionMappings).length > 0) {
          storeUpdates.sessionWorktreeMap = {
            ...currentState.sessionWorktreeMap,
            ...sessionMappings,
          }
        }
        // Clear stale waiting/reviewing state for sessions actively running a turn.
        // The server may still have previous-turn waiting flags on disk; a new
        // turn without pending approvals should not show approve buttons.
        // Keep waiting when the running turn itself is paused on mid-turn
        // approvals (Codex command/permission prompts — issue #626).
        if (data.runningSessions?.length) {
          const runningSessionIds = new Set(data.runningSessions)
          for (const sessionId of data.runningSessions) {
            runningSessionIds.add(sessionId)
          }
          const filteredReviewingUpdates = Object.fromEntries(
            Object.entries(reviewingUpdates).filter(
              ([sessionId]) => !runningSessionIds.has(sessionId)
            )
          )
          const filteredStatusOverrideUpdates = Object.fromEntries(
            Object.entries(statusOverrideUpdates).filter(
              ([sessionId]) => !runningSessionIds.has(sessionId)
            )
          )
          // waitingUpdates already includes mid-turn pending approvals; do not
          // strip those for running sessions.
          storeUpdates.reviewingSessions = filteredReviewingUpdates
          storeUpdates.sessionStatusOverrides = filteredStatusOverrideUpdates
          storeUpdates.waitingForInputSessionIds = waitingUpdates
        } else {
          storeUpdates.reviewingSessions = reviewingUpdates
          storeUpdates.sessionStatusOverrides = statusOverrideUpdates
          storeUpdates.waitingForInputSessionIds = waitingUpdates
        }
        // Replace (not merge) reviewing/waiting state — server is source of truth.
        // Merging would keep stale entries from sessions that changed while disconnected.
        if (Object.keys(storeUpdates).length > 0) {
          beginSessionStateHydration()
          try {
            useChatStore.setState(storeUpdates)
          } finally {
            endSessionStateHydration()
          }
        }
      }
      // Seed active sessions (with full chat history/messages).
      // Use a function updater to avoid overwriting cache that already has
      // more messages from an event or query response racing the bootstrap.
      if (data.activeSessions) {
        const activeReviewingUpdates: Record<string, boolean> = {}
        const activeStatusOverrideUpdates: Record<string, ManualSessionStatus> =
          {}
        const activeWaitingUpdates: Record<string, boolean> = {}

        for (const [sessionId, initSession] of Object.entries(
          data.activeSessions
        )) {
          const session = initSession as Session
          const override = session.status_override
          if (isManualSessionStatus(override)) {
            activeStatusOverrideUpdates[sessionId] = override
            if (override === 'review') {
              activeReviewingUpdates[sessionId] = true
            }
          } else if (session.is_reviewing) {
            activeReviewingUpdates[sessionId] = true
            activeStatusOverrideUpdates[sessionId] = 'review'
          }
          if (session.waiting_for_input) {
            activeWaitingUpdates[sessionId] = true
          }

          queryClient.setQueryData<Session>(
            chatQueryKeys.session(sessionId),
            old => {
              if (!old) return session
              const init = session
              if (old.messages.length > init.messages.length) {
                logger.warn('[seedCache] preserving cached messages', {
                  sessionId,
                  cachedCount: old.messages.length,
                  initCount: init.messages.length,
                })
                return { ...init, messages: old.messages }
              }
              return init
            }
          )

          const seededSession = queryClient.getQueryData<Session>(
            chatQueryKeys.session(sessionId)
          )
          const lastMsg = seededSession?.messages.at(-1)
          if (
            lastMsg?.role === 'assistant' &&
            lastMsg.id.startsWith('running-')
          ) {
            runningSnapshotMessages.push({ sessionId, message: lastMsg })
          }
        }

        if (
          Object.keys(activeReviewingUpdates).length > 0 ||
          Object.keys(activeStatusOverrideUpdates).length > 0 ||
          Object.keys(activeWaitingUpdates).length > 0
        ) {
          beginSessionStateHydration()
          try {
            useChatStore.setState(state => ({
              reviewingSessions:
                data.sessionsByWorktree === undefined
                  ? activeReviewingUpdates
                  : state.reviewingSessions,
              sessionStatusOverrides:
                data.sessionsByWorktree === undefined
                  ? activeStatusOverrideUpdates
                  : state.sessionStatusOverrides,
              waitingForInputSessionIds:
                data.sessionsByWorktree === undefined
                  ? activeWaitingUpdates
                  : state.waitingForInputSessionIds,
            }))
          } finally {
            endSessionStateHydration()
          }
        }
      }
      // Replace sendingSessionIds with exactly the server's running sessions.
      // This clears sessions that finished while the page was closed and restores
      // sessions that are still running — server is source of truth.
      const runningSendingIds: Record<string, boolean> = {}
      const runningSendStartedAt: Record<string, number> = {}
      if (data.runningSessions?.length) {
        for (const sessionId of data.runningSessions) {
          runningSendingIds[sessionId] = true
          const startedAt = data.sessionsByWorktree
            ? Object.values(data.sessionsByWorktree)
                .flatMap(ws => (ws as WorktreeSessions).sessions)
                .find(session => session.id === sessionId)?.last_run_started_at
            : undefined
          if (startedAt) {
            runningSendStartedAt[sessionId] = startedAt * 1000
          }
        }
      }
      useChatStore.setState(state => {
        const current = state.sendingSessionIds
        const currentSendStartedAt = state.sendStartedAt
        // Check if anything actually changed to avoid unnecessary re-renders
        const currentKeys = Object.keys(current)
        const newKeys = Object.keys(runningSendingIds)
        const currentStartKeys = Object.keys(currentSendStartedAt).filter(
          key => runningSendingIds[key]
        )
        const newStartKeys = Object.keys(runningSendStartedAt)
        if (
          currentKeys.length === newKeys.length &&
          newKeys.every(k => current[k]) &&
          currentStartKeys.length === newStartKeys.length &&
          newStartKeys.every(
            k => currentSendStartedAt[k] === runningSendStartedAt[k]
          )
        ) {
          return state
        }
        return {
          sendingSessionIds: runningSendingIds,
          sendStartedAt: {
            ...Object.fromEntries(
              Object.entries(currentSendStartedAt).filter(
                ([sessionId]) => !runningSendingIds[sessionId]
              )
            ),
            ...runningSendStartedAt,
          },
        }
      })

      for (const { sessionId, message } of runningSnapshotMessages) {
        hydrateRunningSnapshot(sessionId, message, {
          allowWhileSending: true,
          dedupeReplayedOutput: true,
        })
        queryClient.setQueryData<Session>(
          chatQueryKeys.session(sessionId),
          old =>
            old
              ? {
                  ...old,
                  messages: old.messages.filter(m => m.id !== message.id),
                }
              : old
        )
      }
      // Note: Git status is included in worktree cached_* fields, no separate cache needed
      // Seed preferences into cache
      if (data.preferences) {
        queryClient.setQueryData(['preferences'], data.preferences)
      }
      // Seed UI state into cache
      if (data.uiState) {
        queryClient.setQueryData(['ui-state'], data.uiState)
        const uiState = data.uiState as { active_project_id?: string | null }
        const activeProjectId = webDeviceProjectId(uiState.active_project_id)
        if (activeProjectId) {
          const { selectedProjectId, expandProject, selectProject } =
            useProjectsStore.getState()
          const { activeWorktreePath } = useChatStore.getState()
          const projects = Array.isArray(data.projects) ? data.projects : []
          const projectExists = projects.some(
            project =>
              typeof project === 'object' &&
              project !== null &&
              'id' in project &&
              project.id === activeProjectId &&
              (!('is_folder' in project) || !project.is_folder)
          )
          if (!selectedProjectId && !activeWorktreePath && projectExists) {
            logger.info('Restoring active project from initial UI state', {
              activeProjectId,
            })
            selectProject(activeProjectId)
            expandProject(activeProjectId)
          }
        }
      }
      // Cache app data dir for browser-mode file URL conversion
      if (data.appDataDir) {
        setAppDataDir(data.appDataDir)
      }
    },
    [queryClient]
  )

  // Preload initial data via HTTP while opening the WebSocket in parallel.
  // Previously these were sequential (HTTP → then WS), which doubled the
  // "Loading Jean..." wall time on web access.
  useEffect(() => {
    // Before the webBackend check, not after: the main window can delete this
    // connection while the window is open, and a connection window without one
    // has no web backend left. Behind that check this never ran, so the window
    // fell through to the local backend — a remote window must never drive the
    // local machine. Close it instead.
    if (isConnectionWindow() && !getActiveRemoteConnection()) {
      logger.warn('Connection window lost its connection — closing')
      void import('./lib/window-close').then(({ destroyAppWindow }) =>
        destroyAppWindow()
      )
      return
    }

    if (!webBackend) return

    if (!hasStartedTransportRef.current) {
      hasStartedTransportRef.current = true
      connectTransport()
    }

    const initialSelectedProjectId =
      peekWebDeviceView()?.projectId ??
      useProjectsStore.getState().selectedProjectId
    preloadInitialData(initialSelectedProjectId)
      .then(data => {
        if (data) {
          logger.info('Preloaded initial data via HTTP', {
            projects: Array.isArray(data.projects) ? data.projects.length : 0,
          })
          preloadedBuildInfoRef.current = data
          seedCache(data)
          // Logged in: ask iOS to keep the token, view and app cache (#72).
          void requestPersistentStorage()
          ingestBootstrapEvents(data.replayEvents ?? [])
        }
      })
      .catch(err => {
        logger.warn('Failed to preload initial data', { error: err })
      })
      .finally(() => {
        setIsPreloading(false)
      })
  }, [queryClient, seedCache, webBackend])

  // One-shot migration: before connection windows the desktop shell kept the
  // active remote in localStorage and swapped it into this window. Reopen that
  // remote in a window of its own so the first start after the update lands
  // where the user left off.
  useEffect(() => {
    const migrated = takeMigratedRemoteConnectionId()
    if (!migrated) return
    void openConnectionWindow(migrated).catch(error => {
      logger.warn('Failed to reopen the previously active remote', { error })
    })
  }, [])

  // Global safety net for uncaught async errors / promise rejections.
  // Without this, a thrown invoke() (e.g. auth/network failure) can leave the
  // app in a half-broken state until the next ErrorBoundary catches it.
  useEffect(() => {
    const truncate = (s: string, n: number) =>
      s.length > n ? `${s.slice(0, n)}…` : s

    const isAlreadySurfacedAuthError = (msg: string): boolean => {
      const lower = msg.toLowerCase()
      return (
        lower.includes('not authenticated') ||
        lower.includes('unauthorized') ||
        lower.includes('connection failed')
      )
    }

    const isTransientTransportError = (msg: string): boolean => {
      return msg.includes('WebSocket disconnected')
    }

    const handleRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason
      const message =
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : 'Unknown error'
      if (isBenignBrowserError(message)) {
        event.preventDefault()
        return
      }
      logGlobalError(
        'Unhandled promise rejection',
        message,
        reason instanceof Error ? reason.stack : undefined
      )
      if (
        shouldSurfaceGlobalError(message) &&
        !isAlreadySurfacedAuthError(message) &&
        !isTransientTransportError(message)
      ) {
        toast.error(`Unexpected error: ${truncate(message, 200)}`)
      }
      event.preventDefault()
    }

    const handleError = (event: ErrorEvent) => {
      const message = event.error?.message ?? event.message ?? 'Unknown error'
      if (isBenignBrowserError(message)) return
      logGlobalError(
        'Uncaught window error',
        message,
        event.error?.stack ?? event.filename
      )
      if (
        shouldSurfaceGlobalError(message) &&
        !isAlreadySurfacedAuthError(message) &&
        !isTransientTransportError(message)
      ) {
        toast.error(`Unexpected error: ${truncate(message, 200)}`)
      }
    }

    window.addEventListener('unhandledrejection', handleRejection)
    window.addEventListener('error', handleError)
    return () => {
      window.removeEventListener('unhandledrejection', handleRejection)
      window.removeEventListener('error', handleError)
    }
  }, [])

  // Ensure external anchors open in the OS/default browser instead of the current WebView.
  useExternalLinkInterceptor()

  // Apply font settings from preferences
  useFontSettings()

  // Apply zoom level from preferences + keyboard shortcuts
  useZoom()

  // One-time tip when non-100% zoom is used on a 1× external-style display
  useExternalDisplayZoomTip()

  // Save reviewing/waiting state immediately (no debounce) to ensure persistence on reload
  useImmediateSessionStateSave()

  // Check for CLI updates on startup (shows toast notification if updates available)
  useCliVersionCheck()

  // Headless jean-server binary updates (Web Access only)
  useServerUpdateCheck()

  // Reminder before a Claude login ends
  useClaudeLoginReminder()

  // Global streaming event listeners - must be at App level so they stay active
  // even when ChatWindow is unmounted (e.g., when viewing a different worktree)
  useStreamingEvents({ queryClient })

  // Keep Codex usage UI fresh when the app-server pushes account rate-limit updates.
  useCodexUsageUpdateListener()

  // Browser mode: WebSocket starts in parallel with HTTP preload (see above).
  // Bootstrap replay events are ingested into the transport buffer before live
  // listeners attach; WS buffers events until React listeners register.
  // Native remote clients keep the shell and show RemoteConnectionRecovery —
  // dismiss open overlays so they cannot trap pointer events (issue #623).
  // Pure web access recovers in place: a mobile browser drops the socket every
  // time it suspends a background tab, and reloading there would discard the
  // composer draft, the scroll position and every open modal whenever the user
  // switches app. The transport reconnects and the effect below re-bootstraps.
  // A full reload (iOS process end, the Reload toast) restores this browser's
  // own view from useWebDeviceViewPersistence.
  useEffect(() => {
    if (!webBackend) return

    return onEstablishedWsDisconnect(() => {
      if (isNativeApp()) {
        dismissTransientUi()
        return
      }
      logger.info('WebSocket disconnected, reconnecting web app in place')
    })
  }, [webBackend])

  // Global queue processor - must be at App level so queued messages execute
  // even when the worktree is not focused (ChatWindow unmounted)
  useQueueProcessor()

  // Prompt outbox: a submitted prompt is never lost (src/lib/prompt-outbox.ts)
  usePromptOutboxRecovery()

  // Queue changes missed while the backend was out of reach (#193)
  useQueueResync()

  // The host is the source of truth for running sessions (#163)
  useSendingReconcile()

  // Headless background investigation - starts investigations on background
  // worktrees (CMD+Click) without opening the session modal
  useBackgroundInvestigation()

  // Auto-archive worktrees when their PR is merged (if enabled in preferences)
  useAutoArchiveOnMerge()

  // One-time: detect installed backends and set magic prompt defaults accordingly
  useMagicPromptAutoDefaults()

  // The backend keeps long-running jobs and terminals alive across a dropped
  // socket, so recovery only has to refresh the client's view of them.
  const wsConnected = useWsConnectionStatus()
  const wsWasConnectedRef = useRef(false)
  useEffect(() => {
    if (!webBackend || !wsConnected) return

    // Reconnect after a suspended tab or a dropped socket. Re-run the HTTP
    // bootstrap for the events missed while the socket was down (replay is
    // deduplicated by sequence number) and refetch every query, which is the
    // in-memory equivalent of the page reload this used to do.
    if (wsWasConnectedRef.current) {
      logger.info('WebSocket reconnected, re-running bootstrap')
      refetchBootstrapData(useProjectsStore.getState().selectedProjectId)
        .then(data => {
          if (!data) return
          checkWebClientVersion(data)
          ingestBootstrapEvents(data.replayEvents ?? [])
        })
        .catch(error => {
          logger.warn('Failed to re-bootstrap after reconnect', { error })
        })
      queryClient.invalidateQueries()
      return
    }
    wsWasConnectedRef.current = true

    // First connect: invalidate non-preloaded queries. If the HTTP preload
    // failed, invalidate everything so it fetches over the open WebSocket.
    if (hasPreloadedData()) {
      logger.info('WebSocket connected, invalidating dynamic queries')
      queryClient.invalidateQueries({
        predicate: query => {
          const key = query.queryKey[0]
          return (
            key !== 'projects' &&
            key !== 'preferences' &&
            key !== 'ui-state' &&
            key !== 'chat'
          )
        },
      })
    } else {
      logger.warn(
        'WebSocket connected without preloaded data, invalidating all queries'
      )
      queryClient.invalidateQueries()
    }
  }, [wsConnected, queryClient, webBackend])

  // Add native-app class to body for desktop-only CSS (cursor, user-select, etc.)
  useEffect(() => {
    if (isNativeApp()) {
      document.body.classList.add('native-app')
    }
  }, [])

  // Pause animations when the desktop window loses focus to save GPU. Native
  // app only: a phone browser fires `blur` for the keyboard, overlays and app
  // switches and may not fire `focus` again, which froze every spinner.
  // Browsers already stop animations in hidden tabs.
  useEffect(() => {
    if (!isNativeApp()) return
    const onBlur = () => {
      // A click in a frame (PDF, HTML report) also fires `blur`, but the
      // window still has focus. Nothing fires `focus` when that frame closes.
      if (document.hasFocus()) return
      document.documentElement.classList.add('window-blurred')
    }
    const onFocus = () =>
      document.documentElement.classList.remove('window-blurred')
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  const [cliCheckReady, setCliCheckReady] = useState(false)
  useEffect(() => {
    if (!isNativeApp()) return
    return scheduleIdleWork(() => setCliCheckReady(true), 2000)
  }, [])

  // Check CLI installation status after the first paint.
  // Include every AI backend Jean supports so remote hosts that only have
  // Grok/Pi/etc. are not treated as "setup incomplete".
  const nativeCli = cliCheckReady && isNativeApp()
  const { data: claudeStatus, isLoading: isClaudeStatusLoading } =
    useClaudeCliStatus({ enabled: nativeCli })
  const { data: codexStatus, isLoading: isCodexStatusLoading } =
    useCodexCliStatus({ enabled: nativeCli })
  const { data: opencodeStatus, isLoading: isOpencodeStatusLoading } =
    useOpencodeCliStatus({ enabled: nativeCli })
  const { data: cursorStatus, isLoading: isCursorStatusLoading } =
    useCursorCliStatus({ enabled: nativeCli })
  const { data: piStatus, isLoading: isPiStatusLoading } = usePiCliStatus({
    enabled: nativeCli,
  })
  const { data: commandcodeStatus, isLoading: isCommandcodeStatusLoading } =
    useCommandCodeCliStatus({ enabled: nativeCli })
  const { data: grokStatus, isLoading: isGrokStatusLoading } = useGrokCliStatus(
    { enabled: nativeCli }
  )
  const { data: kimiStatus, isLoading: isKimiStatusLoading } = useKimiCliStatus(
    { enabled: nativeCli }
  )

  // Check CLI authentication status (only when installed)
  const { data: claudeAuth, isLoading: isClaudeAuthLoading } = useClaudeCliAuth(
    { enabled: nativeCli && !!claudeStatus?.installed }
  )
  const { data: codexAuth, isLoading: isCodexAuthLoading } = useCodexCliAuth({
    enabled: nativeCli && !!codexStatus?.installed,
  })
  const { data: opencodeAuth, isLoading: isOpencodeAuthLoading } =
    useOpencodeCliAuth({
      enabled: nativeCli && !!opencodeStatus?.installed,
    })
  const { data: cursorAuth, isLoading: isCursorAuthLoading } = useCursorCliAuth(
    {
      enabled: nativeCli && !!cursorStatus?.installed,
    }
  )
  const { data: piAuth, isLoading: isPiAuthLoading } = usePiCliAuth({
    enabled: nativeCli && !!piStatus?.installed,
  })
  const { data: commandcodeAuth, isLoading: isCommandcodeAuthLoading } =
    useCommandCodeCliAuth({
      enabled: nativeCli && !!commandcodeStatus?.installed,
    })
  const { data: grokAuth, isLoading: isGrokAuthLoading } = useGrokCliAuth({
    enabled: nativeCli && !!grokStatus?.installed,
  })
  const { data: kimiAuth, isLoading: isKimiAuthLoading } = useKimiCliAuth({
    enabled: nativeCli && !!kimiStatus?.installed,
  })

  // Show onboarding if no AI backend is ready. GitHub CLI is optional.
  // Only in native app - pure web access uses the host's already-setup CLIs.
  useEffect(() => {
    if (!isNativeApp()) return
    if (!cliCheckReady) return
    if (jeanImportPending) return

    const onboarding = useUIStore.getState()
    const prefs = queryClient.getQueryData<AppPreferences>(['preferences'])
    // WSL mode only applies to the local Windows shell, not remote servers.
    const requiresWslChoice = !!(
      isLocalBackend() &&
      isWindows &&
      prefs &&
      !prefs.wsl_mode_chosen
    )
    const action = getStartupOnboardingAction({
      aiStatuses: [
        claudeStatus,
        codexStatus,
        opencodeStatus,
        cursorStatus,
        piStatus,
        commandcodeStatus,
        grokStatus,
        kimiStatus,
      ],
      aiAuth: [
        claudeAuth,
        codexAuth,
        opencodeAuth,
        cursorAuth,
        piAuth,
        commandcodeAuth,
        grokAuth,
        kimiAuth,
      ],
      onboardingOpen: onboarding.onboardingOpen,
      onboardingDismissed: onboarding.onboardingDismissed,
      onboardingManuallyTriggered: onboarding.onboardingManuallyTriggered,
      onboardingEngaged: onboarding.onboardingEngaged,
      requiresWslChoice,
    })

    if (action === 'wait' || action === 'none') return

    if (action === 'ready') {
      if (prefs && !prefs.has_seen_feature_tour) {
        onboarding.setFeatureTourOpen(true)
      }
      return
    }

    if (action === 'close') {
      onboarding.setOnboardingOpen(false)
      if (prefs && !prefs.has_seen_feature_tour) {
        onboarding.setFeatureTourOpen(true)
      }
      return
    }

    if (requiresWslChoice) {
      logger.info('Windows WSL mode not chosen, showing onboarding')
      onboarding.setOnboardingOpen(true)
      return
    }

    logger.info('CLI setup needed, showing onboarding', {
      claudeInstalled: claudeStatus?.installed,
      codexInstalled: codexStatus?.installed,
      opencodeInstalled: opencodeStatus?.installed,
      cursorInstalled: cursorStatus?.installed,
      piInstalled: piStatus?.installed,
      commandcodeInstalled: commandcodeStatus?.installed,
      grokInstalled: grokStatus?.installed,
      kimiInstalled: kimiStatus?.installed,
      claudeAuth: claudeAuth?.authenticated,
      codexAuth: codexAuth?.authenticated,
      opencodeAuth: opencodeAuth?.authenticated,
      cursorAuth: cursorAuth?.authenticated,
      piAuth: piAuth?.authenticated,
      commandcodeAuth: commandcodeAuth?.authenticated,
      grokAuth: grokAuth?.authenticated,
      kimiAuth: kimiAuth?.authenticated,
    })
    onboarding.setOnboardingOpen(true)
  }, [
    claudeStatus,
    codexStatus,
    opencodeStatus,
    cursorStatus,
    piStatus,
    commandcodeStatus,
    grokStatus,
    kimiStatus,
    claudeAuth,
    codexAuth,
    opencodeAuth,
    cursorAuth,
    piAuth,
    commandcodeAuth,
    grokAuth,
    kimiAuth,
    isClaudeStatusLoading,
    isCodexStatusLoading,
    isOpencodeStatusLoading,
    isCursorStatusLoading,
    isPiStatusLoading,
    isCommandcodeStatusLoading,
    isGrokStatusLoading,
    isKimiStatusLoading,
    isClaudeAuthLoading,
    isCodexAuthLoading,
    isOpencodeAuthLoading,
    isCursorAuthLoading,
    isPiAuthLoading,
    isCommandcodeAuthLoading,
    isGrokAuthLoading,
    isKimiAuthLoading,
    cliCheckReady,
    jeanImportPending,
    platformVersion,
    queryClient,
  ])

  // Show the one-time Jean MCP announcement only after setup is complete.
  // This must never compete with first-run onboarding or the feature tour.
  useEffect(() => {
    if (!isNativeApp()) return
    if (!cliCheckReady || !preferences) return
    if (jeanImportPending) return
    if (preferences.has_seen_jean_mcp_intro) return
    if (onboardingOpen || featureTourOpen || jeanMcpIntroOpen) return
    // One dialog at a time: wait until the tour has closed and settled, and
    // until a pending update prompt is answered
    if (!firstStartIdle || updatePromptPending) return

    const aiStatuses = [
      claudeStatus,
      codexStatus,
      opencodeStatus,
      cursorStatus,
      piStatus,
      commandcodeStatus,
      grokStatus,
      kimiStatus,
    ]
    const aiAuth = [
      claudeAuth,
      codexAuth,
      opencodeAuth,
      cursorAuth,
      piAuth,
      commandcodeAuth,
      grokAuth,
      kimiAuth,
    ]
    if (aiStatuses.some(status => !status)) return

    const isLoading =
      isClaudeStatusLoading ||
      isCodexStatusLoading ||
      isOpencodeStatusLoading ||
      isCursorStatusLoading ||
      isPiStatusLoading ||
      isCommandcodeStatusLoading ||
      isGrokStatusLoading ||
      isKimiStatusLoading ||
      (claudeStatus?.installed && isClaudeAuthLoading) ||
      (codexStatus?.installed && isCodexAuthLoading) ||
      (opencodeStatus?.installed && isOpencodeAuthLoading) ||
      (cursorStatus?.installed && isCursorAuthLoading) ||
      (piStatus?.installed && isPiAuthLoading) ||
      (commandcodeStatus?.installed && isCommandcodeAuthLoading) ||
      (grokStatus?.installed && isGrokAuthLoading) ||
      (kimiStatus?.installed && isKimiAuthLoading)
    if (isLoading) return

    const hasAiBackendReady = aiStatuses.some(
      (status, index) => !!status?.installed && !!aiAuth[index]?.authenticated
    )

    // If setup is incomplete, onboarding owns the startup surface.
    if (!hasAiBackendReady) return

    // Existing first-run tour has priority; show MCP intro on a later tick/reload
    // after that preference has been marked seen.
    if (!preferences.has_seen_feature_tour) return

    useUIStore.getState().setJeanMcpIntroOpen(true)
  }, [
    preferences,
    onboardingOpen,
    featureTourOpen,
    firstStartIdle,
    updatePromptPending,
    jeanMcpIntroOpen,
    claudeStatus,
    codexStatus,
    opencodeStatus,
    cursorStatus,
    piStatus,
    commandcodeStatus,
    grokStatus,
    kimiStatus,
    claudeAuth,
    codexAuth,
    opencodeAuth,
    cursorAuth,
    piAuth,
    commandcodeAuth,
    grokAuth,
    kimiAuth,
    isClaudeStatusLoading,
    isCodexStatusLoading,
    isOpencodeStatusLoading,
    isCursorStatusLoading,
    isPiStatusLoading,
    isCommandcodeStatusLoading,
    isGrokStatusLoading,
    isKimiStatusLoading,
    isClaudeAuthLoading,
    isCodexAuthLoading,
    isOpencodeAuthLoading,
    isCursorAuthLoading,
    isPiAuthLoading,
    isCommandcodeAuthLoading,
    isGrokAuthLoading,
    isKimiAuthLoading,
    cliCheckReady,
    jeanImportPending,
  ])

  // Show feature tour after CLI onboarding completes (first launch or manual trigger)
  useEffect(() => {
    let wasOpen = useUIStore.getState().onboardingOpen
    const unsub = useUIStore.subscribe(state => {
      const isOpen = state.onboardingOpen
      const prevWasOpen = wasOpen
      wasOpen = isOpen // Update FIRST to prevent re-entrant loops from synchronous setState
      if (prevWasOpen && !isOpen) {
        const store = useUIStore.getState()
        // Don't show feature tour if user dismissed onboarding without completing setup
        if (store.onboardingDismissed) {
          store.setOnboardingManuallyTriggered(false)
        } else {
          const manuallyTriggered = store.onboardingManuallyTriggered
          const prefs = queryClient.getQueryData<AppPreferences>([
            'preferences',
          ])
          if (manuallyTriggered || (prefs && !prefs.has_seen_feature_tour)) {
            store.setOnboardingManuallyTriggered(false)
            setTimeout(() => {
              useUIStore.getState().setFeatureTourOpen(true)
            }, 300)
          }
        }
      }
    })
    return unsub
  }, [queryClient])

  // Kill all terminals on page refresh/close (backup for Rust-side cleanup)
  useEffect(() => {
    if (!isNativeApp() || webBackend) return

    const handleBeforeUnload = () => {
      if (isConnectionSwitchPending()) return
      // Best-effort sync cleanup for refresh scenarios
      // Note: async operations may not complete, but Rust-side RunEvent::Exit
      // will handle proper cleanup on app quit
      invoke('kill_all_terminals').catch(() => {
        /* noop */
      })
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [webBackend])

  // Stable install/relaunch for event listeners — always latest without re-subscribing.
  const onInstallAppUpdate = useEffectEvent(
    (update: NonNullable<typeof pendingUpdateRef.current>) => {
      void installAppUpdate(update)
    }
  )
  const onRelaunchApp = useEffectEvent(() => {
    void relaunchApp()
  })

  // Initialize command system and cleanup on app startup
  useEffect(() => {
    logger.info('🚀 Frontend application starting up')
    initializeCommandSystem()
    logger.debug('Command system initialized')

    // Example of logging with context
    logger.info('App environment', {
      isDev: import.meta.env.DEV,
      mode: import.meta.env.MODE,
    })

    // Auto-updater logic - check for updates 5 seconds after app loads
    // (native shell only; web clients use useServerUpdateCheck → host check)
    const checkForUpdates = async () => {
      if (!isNativeApp()) return
      // Sparkle runs its own daily check
      if (await nativeUpdaterActive()) return
      if (!(await updateChecksEnabledForThisApp())) return
      const ui = useUIStore.getState()
      // Don't re-offer while deferred, downloading, or already installed (#507)
      if (
        !shouldOfferUpdateCheck({
          pendingUpdateVersion: ui.pendingUpdateVersion,
          updateReadyVersion: ui.updateReadyVersion,
          isUpdateInstalling: ui.isUpdateInstalling,
        })
      ) {
        return
      }

      try {
        const { check } = await import('@tauri-apps/plugin-updater')

        const update = await check()
        if (update) {
          // Re-check guards after the async network call — install may have started
          const after = useUIStore.getState()
          if (
            !shouldOfferUpdateCheck({
              pendingUpdateVersion: after.pendingUpdateVersion,
              updateReadyVersion: after.updateReadyVersion,
              isUpdateInstalling: after.isUpdateInstalling,
            })
          ) {
            try {
              await update.close?.()
            } catch {
              // Resource may already be released
            }
            return
          }

          logger.info(`Update available: ${update.version}`)
          pendingUpdateRef.current = update
          // A toast, not a modal over the work. The toolbar's "Update
          // available" stays after the toast is dismissed (#135); Check for
          // Updates opens the prompt. Offered once the first start is idle.
          setUpdateToOffer(update.version)
        }
      } catch (checkError) {
        // Silent fail for update checks - don't bother user with network
        // issues. The cause still goes to the log (#113).
        void describeUpdateCheckFailure(checkError)
      }
    }

    // Listen for install trigger from title bar indicator / modal
    const handleInstallPending = () => {
      const ui = useUIStore.getState()
      const action = resolveInstallPendingAction({
        updateReadyVersion: ui.updateReadyVersion,
        isUpdateInstalling: ui.isUpdateInstalling,
        hasPendingUpdateObject: Boolean(pendingUpdateRef.current),
      })
      if (action === 'relaunch') {
        onRelaunchApp()
        return
      }
      if (action === 'install' && pendingUpdateRef.current) {
        onInstallAppUpdate(pendingUpdateRef.current)
        return
      }
      // Already downloading — ignore duplicate install triggers (#507).
      // Host updates never reach here: they live in `pendingServerUpdate` and
      // are applied from the host-update badge, not this app-update state.
      if (!ui.isUpdateInstalling) {
        logger.warn(
          'install-pending-update fired with no version or update object'
        )
      }
    }
    window.addEventListener('install-pending-update', handleInstallPending)

    // "Restart to update" in the menu bar (tray) menu (#135). A new window
    // has no downloaded package, so it clears a stale entry first.
    let unlistenTrayRestart: (() => void) | undefined
    if (isNativeApp() && !isConnectionWindow()) {
      invoke('set_tray_update_ready', { version: null }).catch(() => {
        // The icon may be off or missing (Linux)
      })
      listen('tray-restart-to-update', () => {
        window.dispatchEvent(new Event('install-pending-update'))
      }).then(fn => {
        unlistenTrayRestart = fn
      })
    }

    // Listen for update object from manual "Check for Updates" menu
    const handleUpdateAvailable = (e: Event) => {
      pendingUpdateRef.current = (e as CustomEvent).detail
    }
    window.addEventListener('update-available', handleUpdateAvailable)

    interface ResumableSession {
      session_id: string
      worktree_id: string
      run_id: string
      user_message: string
      resumable: boolean
      execution_mode: string | null
      started_at: number
    }

    const cancelIdleStartupWork = scheduleIdleWork(() => {
      // Preload notification sounds after the shell is interactive.
      const prefs = queryClient.getQueryData<AppPreferences>(['preferences'])
      preloadAllSounds({
        webAccessSoundsEnabled: prefs?.web_access_sounds_enabled ?? true,
      })

      if (isNativeApp() && !webBackend && !isConnectionSwitchPending()) {
        // Kill any orphaned terminals from previous native app session/reload.
        // Web access clients must not kill server-owned terminals when their
        // browser tab reloads, sleeps, or is discarded. Nor does a reload the
        // shell made to recover an empty window: it would stop the user's
        // run environments and shells (#97).
        takeWebviewRecovery()
          .then(note => (note ? 0 : invoke<number>('kill_all_terminals')))
          .then(killed => {
            if (killed > 0) {
              logger.info(
                `Cleaned up ${killed} orphaned terminal(s) from previous session`
              )
            }
          })
          .catch(error => {
            logger.warn('Failed to cleanup orphaned terminals', { error })
          })
      }

      // Clean up old recovery files on startup.
      cleanupOldFiles().catch(error => {
        logger.warn('Failed to cleanup old recovery files', { error })
      })

      // Check for and resume any detached sessions that are still running.
      invoke<ResumableSession[]>('check_resumable_sessions')
        .then(async resumable => {
          if (!hasPreloadedData()) {
            queryClient.invalidateQueries({ queryKey: chatQueryKeys.all })
          }

          const { sendingSessionIds, removeSendingSession } =
            useChatStore.getState()
          const resumableIds = new Set(resumable.map(r => r.session_id))
          // Web bootstrap already restored the registry's authoritative running
          // set. Recovery can omit a live run when its metadata snapshot is
          // temporarily unavailable, so only reconcile stale local state here.
          if (!webBackend) {
            for (const sessionId of Object.keys(sendingSessionIds)) {
              if (!resumableIds.has(sessionId)) {
                removeSendingSession(sessionId)
              }
            }
          }

          // Once per process: runs that kept going while the app was closed.
          // After the recovery above, which records them.
          if (isNativeApp() && !isConnectionWindow()) {
            void invoke<ClosedRun[]>('take_closed_run_recovery')
              .then(showClosedRunsNote)
              .catch(error => {
                logger.warn('Failed to read the runs that continued', {
                  error,
                })
              })
          }

          if (resumable.length === 0) return

          logger.info('Found resumable sessions', { count: resumable.length })

          // All at once, before the slow loads below: this ends the wait of
          // the queue processor, which must see every running session (#197).
          for (const session of resumable) {
            useChatStore
              .getState()
              .addSendingSession(session.session_id, session.started_at * 1000)
          }
          useChatStore.getState().setRunRecoveryDone()

          for (const session of resumable) {
            logger.info('Resuming session', {
              session_id: session.session_id,
              worktree_id: session.worktree_id,
            })
            const store = useChatStore.getState()

            let sessionSnapshot = queryClient.getQueryData<Session>(
              chatQueryKeys.session(session.session_id)
            )
            let worktreePath = store.getWorktreePath(session.worktree_id)
            if (!worktreePath) {
              try {
                const worktree = await invoke<{ path: string }>(
                  'get_worktree',
                  {
                    worktreeId: session.worktree_id,
                  }
                )
                if (worktree.path) {
                  worktreePath = worktree.path
                  store.registerWorktreePath(session.worktree_id, worktree.path)
                }
              } catch (error) {
                logger.warn(
                  'Failed to resolve worktree path for resumable run',
                  {
                    session_id: session.session_id,
                    worktree_id: session.worktree_id,
                    error,
                  }
                )
              }
            }
            if (worktreePath) {
              try {
                // The snapshot only needs the running turn; a full load of
                // a long session took seconds on every reconnect.
                sessionSnapshot = await fetchSessionWindow(
                  queryClient,
                  session.session_id,
                  session.worktree_id,
                  worktreePath
                )
                queryClient.setQueryData(
                  chatQueryKeys.session(session.session_id),
                  sessionSnapshot
                )
              } catch (error) {
                logger.warn(
                  'Failed to load session snapshot for resumable run',
                  {
                    session_id: session.session_id,
                    error,
                  }
                )
              }
            }

            const lastMsg = sessionSnapshot?.messages.at(-1)
            if (
              lastMsg?.role === 'assistant' &&
              lastMsg.id.startsWith('running-')
            ) {
              let snapshotContent = lastMsg.content
              if (!snapshotContent && lastMsg.content_blocks?.length) {
                const textParts: string[] = []
                for (const block of lastMsg.content_blocks) {
                  if (block.type === 'text') {
                    textParts.push(block.text)
                  }
                }
                snapshotContent = textParts.join('')
              }

              if (snapshotContent) {
                const existingContent =
                  store.streamingContents[session.session_id] ?? ''
                if (!existingContent.startsWith(snapshotContent)) {
                  store.setStreamingContent(
                    session.session_id,
                    snapshotContent + existingContent
                  )
                }
              }

              // All backends need snapshot dedupe: Grok/Pi/Kimi re-emit tool
              // updates and resume tails from the start of the run log. Without
              // this, web reconnect while a turn is running doubles the stream.
              hydrateRunningSnapshot(session.session_id, lastMsg, {
                allowWhileSending: true,
                dedupeReplayedOutput: true,
              })

              queryClient.setQueryData<Session>(
                chatQueryKeys.session(session.session_id),
                old =>
                  old
                    ? {
                        ...old,
                        messages: old.messages.filter(m => m.id !== lastMsg.id),
                      }
                    : old
              )
            }

            if (session.execution_mode) {
              store.setExecutingMode(
                session.session_id,
                session.execution_mode as 'plan' | 'build' | 'yolo'
              )
            }
            invoke('resume_session', {
              sessionId: session.session_id,
              worktreeId: session.worktree_id,
            }).catch(error => {
              logger.error('Failed to resume session', {
                session_id: session.session_id,
                error,
              })
              useChatStore.getState().removeSendingSession(session.session_id)
            })
          }
        })
        .catch(error => {
          logger.error('Failed to check resumable sessions', { error })
        })
        // Nothing to resume, or the check failed: the backend still refuses a
        // second run for a busy session.
        .finally(() => useChatStore.getState().setRunRecoveryDone())

      clearConnectionSwitch()
    }, 2500)

    // Check for updates 5 seconds after app loads, then every 30 minutes
    const updateTimer = setTimeout(checkForUpdates, 5000)
    const updateInterval = setInterval(checkForUpdates, 30 * 60 * 1000)
    return () => {
      cancelIdleStartupWork()
      clearTimeout(updateTimer)
      clearInterval(updateInterval)
      window.removeEventListener('install-pending-update', handleInstallPending)
      window.removeEventListener('update-available', handleUpdateAvailable)
      unlistenTrayRestart?.()
    }
  }, [webBackend])

  // Web clients request desktop install via apply_server_update → this event.
  // Only the *host* native shell should run Tauri's updater (not a remote client
  // that happens to receive the same event over the WebSocket).
  useEffect(() => {
    if (!isNativeApp()) return
    let unlisten: (() => void) | undefined
    listen<{ version?: string }>('host:install-desktop-update', () => {
      if (!isLocalBackend()) return
      void runNativeDesktopUpdateInstall()
    }).then(fn => {
      unlisten = fn
    })
    return () => unlisten?.()
  }, [runNativeDesktopUpdateInstall])

  // The download finished on this host and the remote client confirmed the
  // restart. Nobody is here to click "Restart", so apply it now.
  useEffect(() => {
    if (!isNativeApp()) return
    let unlisten: (() => void) | undefined
    listen<{ version?: string }>('host:relaunch-after-update', () => {
      if (!isLocalBackend()) return
      void nativeUpdaterActive().then(active => {
        if (!active) void relaunchApp()
      })
    }).then(fn => {
      unlisten = fn
    })
    return () => unlisten?.()
  }, [relaunchApp])

  // Sparkle restarts this app: the main window saves its state first.
  useEffect(() => {
    if (!isNativeApp() || isConnectionWindow()) return
    let unlisten: (() => void) | undefined
    void listenForNativeRelaunch().then(fn => {
      unlisten = fn
    })
    return () => unlisten?.()
  }, [])

  // Show loading screen while preloading initial data (web view only).
  // QuitConfirmationDialog stays mounted so X/quit can still confirm or
  // destroy the native window while the overlay is up.
  //
  // When HTTP preload succeeds we render the shell immediately — invokes queue
  // until the WebSocket finishes connecting (started in parallel). Only block
  // on WS when preload failed and we have nothing to show.
  const blockOnWs =
    webBackend && !wsConnected && !wsAuthError && !hasPreloadedData()
  const startGateClosed = isPreloading || blockOnWs

  // The start skeleton from index.html covers the app until it is up (#72).
  useEffect(() => {
    setAppSkeletonVisible(startGateClosed)
    if (startGateClosed) {
      setAppSkeletonStep(isPreloading ? 'loadingProjects' : 'connecting')
    }
  }, [startGateClosed, isPreloading])

  // The start version check, once the gate is open: MainWindow and its
  // <Toaster> are mounted then (child effects run first). A toast sent
  // earlier is lost, and checkWebClientVersion warns only once per build.
  // Without a preload (the server was down; the app may be an older copy
  // from the app cache, #72) check against this page's own server.
  const startVersionCheckedRef = useRef(false)
  useEffect(() => {
    if (!webBackend || startGateClosed || startVersionCheckedRef.current) return
    startVersionCheckedRef.current = true
    const buildInfo = preloadedBuildInfoRef.current
    preloadedBuildInfoRef.current = null
    if (buildInfo) checkWebClientVersion(buildInfo)
    else void checkWebClientVersionFromOrigin()
  }, [webBackend, startGateClosed])

  if (startGateClosed) {
    return (
      <>
        {webBackend && <WsAuthErrorOverlay />}
        {isNativeApp() && <QuitConfirmationDialog />}
      </>
    )
  }

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <MainWindow />
        {/* MainWindow mounts the Server connections dialog on the desktop. */}
        {webBackend && (
          <WsAuthErrorOverlay shellHasConnectionsDialog={isNativeApp()} />
        )}
        {/* App-level dialog so quit confirmation wins over loading overlay
            even if MainWindow's copy is covered / not yet mounted. */}
        {isNativeApp() && <QuitConfirmationDialog />}
      </ThemeProvider>
    </ErrorBoundary>
  )
}

export default App
