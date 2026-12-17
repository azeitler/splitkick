/**
 * Update another server from the server list, without opening its window.
 *
 * The list talks to each remote over its own authenticated HTTP route
 * (`remoteInvoke` → `POST /api/invoke`), the same `dispatch_command` a window
 * of that server uses. It runs the host update commands of
 * `jean-core/src/server_update/mod.rs` there:
 * - `check_server_update`: is an update available, can the host install it?
 * - `apply_server_update`: a headless server installs and restarts itself; a
 *   desktop host downloads with its own updater (`hostInstall` phases) and
 *   waits for a second apply to relaunch. Both refuse while sessions run.
 *
 * This file holds the "outdated" decision, the per-server progress (a small
 * store, so the row and the details page show the same state) and the run.
 * The local app is never updated from here: it has no connection.
 */

import { create } from 'zustand'
import { useQueries, type QueryClient } from '@tanstack/react-query'
import {
  instanceInfoKey,
  serverProbeKey,
  type ServerEntry,
} from '@/lib/instance-info'
import { remoteInvoke, type RemoteInvokeTarget } from '@/lib/remote-invoke'
import {
  fetchRemoteServerInfo,
  type RemoteServerInfo,
} from '@/lib/remote-version'
import {
  normalizeStatus,
  type ServerUpdateStatus,
} from '@/hooks/useServerUpdateCheck'

/** Same text as the title-bar host badge and toast when a host cannot. */
export const CANNOT_SELF_UPDATE =
  'This host cannot self-update. Replace the binary or image manually.'

/** What the list offers for one server. */
export interface ServerUpdateOffer {
  latestVersion: string
  currentVersion: string
  canUpdate: boolean
  /** Why it cannot update (only when `canUpdate` is false). */
  reason: string | null
  channel: 'server' | 'desktop'
  /** A desktop host already downloaded it and waits for a restart. */
  readyToRestart: boolean
}

/**
 * The "outdated" decision: an update is available per the server's own
 * `check_server_update`. Local (no connection) never gets an offer.
 */
export function serverUpdateOffer(
  entry: Pick<ServerEntry, 'connection'>,
  check: ServerUpdateStatus | undefined
): ServerUpdateOffer | null {
  if (!entry.connection || !check) return null
  if (!check.updateAvailable || !check.latestVersion) return null
  return {
    latestVersion: check.latestVersion,
    currentVersion: check.currentVersion,
    canUpdate: check.canUpdate,
    reason: check.canUpdate ? null : check.reason || CANNOT_SELF_UPDATE,
    channel: check.channel ?? 'server',
    readyToRestart: check.hostInstall?.phase === 'ready',
  }
}

export type RemoteUpdatePhase =
  | 'updating'
  | 'installing'
  | 'ready'
  | 'restarting'
  | 'updated'
  | 'error'

export interface RemoteUpdateState {
  phase: RemoteUpdatePhase
  version: string | null
  message?: string | null
}

/** Busy phases: no button, the row shows the progress. */
export function isUpdateBusy(state: RemoteUpdateState | undefined): boolean {
  return (
    state?.phase === 'updating' ||
    state?.phase === 'installing' ||
    state?.phase === 'restarting'
  )
}

/** One line for the row and the details page. */
export function updateStateLabel(state: RemoteUpdateState): string {
  const v = state.version ? ` ${state.version}` : ''
  switch (state.phase) {
    case 'updating':
      return `Updating to${v}…`
    case 'installing':
      return `Installing${v} on the host…`
    case 'ready':
      return `${v.trim() || 'Update'} installed · restart to apply`
    case 'restarting':
      return 'Restarting…'
    case 'updated':
      return `Updated to${v}`
    case 'error':
      return `Update failed: ${state.message || 'unknown error'}`
  }
}

interface RemoteUpdateStore {
  states: Record<string, RemoteUpdateState>
  setState: (id: string, state: RemoteUpdateState | null) => void
}

export const useRemoteUpdateStore = create<RemoteUpdateStore>(set => ({
  states: {},
  setState: (id, state) =>
    set(current => {
      if (!state) {
        if (!(id in current.states)) return current
        const { [id]: _removed, ...rest } = current.states
        return { states: rest }
      }
      return { states: { ...current.states, [id]: state } }
    }),
}))

export const serverUpdateCheckKey = (id: string) =>
  ['server-update-check', id] as const

/** Same cadence as the title-bar host check. */
const CHECK_STALE_MS = 30 * 60 * 1000

async function fetchUpdateCheck(
  target: RemoteInvokeTarget
): Promise<ServerUpdateStatus> {
  const raw = await remoteInvoke<Record<string, unknown>>(
    target,
    'check_server_update'
  )
  return normalizeStatus(raw ?? {})
}

/**
 * `check_server_update` of every reachable remote. A server that does not
 * answer, or is too old for the command, simply gets no offer.
 */
export function useServerUpdateChecks(
  entries: ServerEntry[],
  reachable: boolean[]
) {
  return useQueries({
    queries: entries.map((entry, index) => ({
      queryKey: serverUpdateCheckKey(entry.id),
      queryFn: () => fetchUpdateCheck(entry.connection as RemoteInvokeTarget),
      enabled: !!entry.connection && (reachable[index] ?? false),
      staleTime: CHECK_STALE_MS,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  })
}

export interface UpdateRunDeps {
  invoke: <T>(
    target: RemoteInvokeTarget,
    command: string,
    options?: { timeoutMs?: number }
  ) => Promise<T>
  probe: (target: RemoteInvokeTarget) => Promise<RemoteServerInfo>
  sleep: (ms: number) => Promise<void>
}

const defaultDeps: UpdateRunDeps = {
  invoke: (target, command, options) =>
    remoteInvoke(target, command, {}, options),
  probe: target => fetchRemoteServerInfo(target.url, target.token),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
}

/** A headless server downloads and installs before it answers. */
const APPLY_TIMEOUT_MS = 5 * 60 * 1000
const POLL_MS = 3_000
/** The restart, and a desktop host's download, take at most this long. */
const RESTART_WAIT_MS = 3 * 60 * 1000
const INSTALL_WAIT_MS = 15 * 60 * 1000

interface ApplyResult {
  success: boolean
  version: string
  message: string
  restartScheduled: boolean
}

function hostVersion(info: RemoteServerInfo): string | null {
  return info.serverVersion || info.appVersion
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Update one remote (or confirm the restart of a desktop host that is
 * ready). Progress goes to `useRemoteUpdateStore`; the queries of that server
 * are refreshed at the end. Never throws.
 */
export async function runRemoteServerUpdate(
  entry: ServerEntry,
  offer: Pick<ServerUpdateOffer, 'latestVersion' | 'readyToRestart'> | null,
  queryClient: QueryClient | null,
  deps: UpdateRunDeps = defaultDeps
): Promise<RemoteUpdateState> {
  const target = entry.connection
  const { setState } = useRemoteUpdateStore.getState()
  const set = (state: RemoteUpdateState) => {
    setState(entry.id, state)
    return state
  }
  if (!target) {
    return set({ phase: 'error', version: null, message: 'Not a remote' })
  }

  const previous = useRemoteUpdateStore.getState().states[entry.id]
  const restart = previous?.phase === 'ready' || !!offer?.readyToRestart
  let version = offer?.latestVersion ?? previous?.version ?? null
  try {
    set({ phase: restart ? 'restarting' : 'updating', version })
    const before = hostVersion(await deps.probe(target))
    const result = await deps.invoke<ApplyResult>(target, 'apply_server_update', {
      timeoutMs: APPLY_TIMEOUT_MS,
    })
    version = result.version || version

    if (!result.restartScheduled) {
      if (/already running the latest/i.test(result.message)) {
        return finish(set({ phase: 'updated', version }))
      }
      // Desktop host: it downloads with its own updater; follow its phases.
      set({ phase: 'installing', version })
      const ready = await waitForHostInstall(target, deps)
      if (ready.phase !== 'ready') return finish(set(ready))
      // Same rule as the title-bar badge: the user confirms the relaunch.
      return finish(set({ phase: 'ready', version: ready.version ?? version }))
    }

    set({ phase: 'restarting', version })
    const after = await waitForNewVersion(target, before, deps)
    if (!after) {
      return finish(
        set({
          phase: 'error',
          version,
          message: 'The server did not come back with a new version in time.',
        })
      )
    }
    return finish(set({ phase: 'updated', version: after }))
  } catch (error) {
    return finish(set({ phase: 'error', version, message: errorMessage(error) }))
  }

  function finish(state: RemoteUpdateState): RemoteUpdateState {
    if (queryClient) {
      for (const key of [
        serverProbeKey(entry.id),
        serverUpdateCheckKey(entry.id),
        instanceInfoKey(entry.id),
      ]) {
        void queryClient.invalidateQueries({ queryKey: key })
      }
    }
    return state
  }
}

async function waitForHostInstall(
  target: RemoteInvokeTarget,
  deps: UpdateRunDeps
): Promise<RemoteUpdateState> {
  for (let waited = 0; waited < INSTALL_WAIT_MS; waited += POLL_MS) {
    await deps.sleep(POLL_MS)
    let status: ServerUpdateStatus
    try {
      status = normalizeStatus(
        (await deps.invoke<Record<string, unknown>>(
          target,
          'check_server_update'
        )) ?? {}
      )
    } catch {
      continue
    }
    const install = status.hostInstall
    const version = install?.version ?? status.latestVersion ?? null
    if (install?.phase === 'ready') return { phase: 'ready', version }
    if (install?.phase === 'failed') {
      return {
        phase: 'error',
        version,
        message: install.message || 'The host install failed.',
      }
    }
    if (!status.updateAvailable) {
      return { phase: 'updated', version: status.currentVersion }
    }
  }
  return {
    phase: 'error',
    version: null,
    message: 'The host did not finish the install in time.',
  }
}

/** Poll until the server answers with another version than `before`. */
async function waitForNewVersion(
  target: RemoteInvokeTarget,
  before: string | null,
  deps: UpdateRunDeps
): Promise<string | null> {
  for (let waited = 0; waited < RESTART_WAIT_MS; waited += POLL_MS) {
    await deps.sleep(POLL_MS)
    try {
      const now = hostVersion(await deps.probe(target))
      if (now && now !== before) return now
    } catch {
      // Restarting: not answering yet.
    }
  }
  return null
}
