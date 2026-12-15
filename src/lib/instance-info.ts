/**
 * Data of the sidebar's Servers tab: the server entries (Local + saved
 * remote connections) and what each one reports about itself
 * (`get_instance_info`, `jean-core/src/instance_info.rs`).
 *
 * - Local in the desktop app: the backend of this Mac, also in a window that
 *   shows a remote (`invokeLocalCore`).
 * - Web Access: one entry, the server the browser talks to (`invoke`).
 * - A remote connection: `POST /api/invoke` on that server (`remoteInvoke`).
 *
 * The server caches the info; `refresh` makes it collect again.
 */

import { useMemo } from 'react'
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { ATS_HTTP_WARNING, atsBlocksUrl } from '@/lib/ats'
import { isNativeApp } from '@/lib/environment'
import {
  LOCAL_CONNECTION_ID,
  useRemoteConnections,
  type RemoteConnection,
} from '@/lib/remote-connections'
import { remoteInvoke } from '@/lib/remote-invoke'
import {
  checkRemoteVersionCompatibility,
  fetchRemoteServerInfo,
  formatJeanVersionLabel,
  getLocalJeanVersion,
  isSsoProxyMessage,
  type RemoteInstanceStyle,
  type RemoteServerInfo,
} from '@/lib/remote-version'
import { invoke, invokeLocalCore } from '@/lib/transport'
import { compareVersions } from '@/lib/version-utils'

export interface InstanceInfo {
  collectedAt: number
  identity: {
    appVersion: string
    serverVersion: string | null
    instanceName: string
  }
  runtime: {
    osName: string
    osVersion: string | null
    arch: string
    hostname: string | null
    user: string | null
    dataDir: string | null
    startedAt: number
    runMode: 'desktop' | 'headless' | 'headless-systemd'
    webAccess: {
      running: boolean
      port: number | null
      bindHost: string | null
      localhostOnly: boolean | null
      tokenRequired: boolean | null
    }
    tailscale: {
      running: boolean
      state: string | null
      dnsName: string | null
      serveUrls: string[]
      funnel: boolean
      error: string | null
    } | null
  }
  backends: {
    id: string
    label: string
    installed: boolean
    version: string | null
    path: string | null
    source: string | null
    authenticated: boolean | null
    account: string | null
    error: string | null
  }[]
  claudeAccounts: {
    id: string
    label: string
    email: string | null
    active: boolean
  }[]
  github: {
    installed: boolean
    version: string | null
    source: string | null
    authenticated: boolean
    login: string | null
    error: string | null
  }
  linear: {
    keyConfigured: boolean
    viewer: string | null
    error: string | null
  }
  mcpServers: {
    name: string
    backend: string
    scope: string
    disabled: boolean
  }[]
  prerequisites: {
    gitVersion: string | null
    nodeVersion: string | null
    npmVersion: string | null
  }
  gitIdentity: { name: string | null; email: string | null }
}

/** One row of the Servers tab. `connection` is null for Local / this server. */
export interface ServerEntry {
  id: string
  name: string
  url: string | null
  connection: RemoteConnection | null
}

export function localServerEntry(native = isNativeApp()): ServerEntry {
  return {
    id: LOCAL_CONNECTION_ID,
    name: native ? 'Local' : 'This server',
    url: native ? null : window.location.origin,
    connection: null,
  }
}

/** Local first, then the saved remotes (desktop app only). */
export function buildServerEntries(
  connections: RemoteConnection[],
  native: boolean
): ServerEntry[] {
  const local = localServerEntry(native)
  if (!native) return [local]
  return [
    local,
    ...connections.map(connection => ({
      id: connection.id,
      name: connection.name,
      url: connection.url,
      connection,
    })),
  ]
}

export function useServerEntries(): ServerEntry[] {
  const connections = useRemoteConnections()
  return useMemo(
    () => buildServerEntries(connections, isNativeApp()),
    [connections]
  )
}

export async function fetchInstanceInfo(
  entry: ServerEntry,
  refresh: boolean
): Promise<InstanceInfo> {
  const args = { refresh }
  if (entry.connection) {
    return remoteInvoke<InstanceInfo>(
      entry.connection,
      'get_instance_info',
      args,
      { timeoutMs: 60_000 }
    )
  }
  return isNativeApp()
    ? invokeLocalCore<InstanceInfo>('get_instance_info', args)
    : invoke<InstanceInfo>('get_instance_info', args)
}

/** The server answers, but its version has no `get_instance_info` yet. */
export function isOutdatedServerError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /unknown command|too old/i.test(message)
}

export const instanceInfoKey = (id: string) => ['instance-info', id] as const
export const serverProbeKey = (id: string) => ['server-probe', id] as const

/** Details of one server. Collected once; `refresh` collects again. */
export function useInstanceInfo(entry: ServerEntry | undefined) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: instanceInfoKey(entry?.id ?? ''),
    queryFn: () => fetchInstanceInfo(entry as ServerEntry, false),
    enabled: !!entry,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const refresh = useMutation({
    mutationFn: () => fetchInstanceInfo(entry as ServerEntry, true),
    onSuccess: data => {
      if (entry) queryClient.setQueryData(instanceInfoKey(entry.id), data)
    },
  })
  return { query, refresh }
}

const INSTANCE_STYLES_KEY = 'splitkick-server-instance-styles'

function readInstanceStyles(): Record<string, RemoteInstanceStyle> {
  try {
    return JSON.parse(localStorage.getItem(INSTANCE_STYLES_KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

function rememberInstanceStyle(
  id: string,
  style: RemoteInstanceStyle | null
): void {
  const { [id]: _previous, ...others } = readInstanceStyles()
  try {
    localStorage.setItem(
      INSTANCE_STYLES_KEY,
      JSON.stringify(style ? { ...others, [id]: style } : others)
    )
  } catch {
    // Only a display cache: without storage the style comes from the probe.
  }
}

/**
 * The color, group and icon a server reported last. A server that is offline
 * or still being checked keeps its place and look in the list.
 */
export function rememberedInstanceStyle(
  id: string
): RemoteInstanceStyle | null {
  return readInstanceStyles()[id] ?? null
}

/**
 * The color, group and icon shown for a server: the user's override on this
 * machine (#187), else what the server reports (`probe`), else what it
 * reported last.
 */
export function effectiveInstanceStyle(
  entry: Pick<ServerEntry, 'id' | 'connection'>,
  probe: RemoteServerInfo | undefined
): RemoteInstanceStyle | null {
  if (entry.connection?.styleOverride) return entry.connection.styleOverride
  return probe ? (probe.instance ?? null) : rememberedInstanceStyle(entry.id)
}

export interface ServerWarning {
  kind: 'unreachable' | 'no-token' | 'version-mismatch'
  /** Fits one line of the sidebar row. */
  label: string
  /** The full text: the row's tooltip and the notice in the detail view. */
  message: string
}

/** What is wrong with a remote, worst first. Local has no warnings. */
export function serverWarnings(
  { connection }: ServerEntry,
  probe: { data?: RemoteServerInfo; isError: boolean; error?: unknown }
): ServerWarning[] {
  if (!connection) return []
  const warnings: ServerWarning[] = []
  if (probe.isError) {
    const message =
      probe.error instanceof Error
        ? probe.error.message
        : String(probe.error ?? 'The server does not answer.')
    warnings.push(
      atsBlocksUrl(connection.url)
        ? {
            kind: 'unreachable',
            label: 'HTTP blocked by macOS',
            message: ATS_HTTP_WARNING,
          }
        : {
            kind: 'unreachable',
            label: isSsoProxyMessage(message)
              ? 'Behind a login proxy'
              : connection.token && message.includes('Invalid access token')
                ? 'Access token rejected'
                : 'Unreachable',
            message,
          }
    )
  }
  if (!connection.token) {
    warnings.push({
      kind: 'no-token',
      label: 'No access token',
      message: 'No access token is saved for this server. Edit it to add one.',
    })
  }
  const version = probe.isError ? null : probe.data?.appVersion
  const check = checkRemoteVersionCompatibility(version)
  if (version && !check.compatible) {
    const age =
      compareVersions(version, getLocalJeanVersion()) < 0 ? 'Older' : 'Newer'
    warnings.push({
      kind: 'version-mismatch',
      label: `${age} app · ${formatJeanVersionLabel(version).slice(1)}`,
      message: check.message,
    })
  }
  return warnings
}

/**
 * Is a remote reachable, and which version does it run (`/api/auth`)?
 * Local needs no probe: it is the backend this app runs.
 */
function serverProbeOptions(entry: ServerEntry | undefined) {
  const connection = entry?.connection ?? null
  return {
    queryKey: serverProbeKey(entry?.id ?? ''),
    queryFn: async () => {
      const { id, url, token } = connection as RemoteConnection
      const info = await fetchRemoteServerInfo(url, token)
      rememberInstanceStyle(id, info.instance ?? null)
      return info
    },
    enabled: !!connection,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  }
}

export function useServerProbe(entry: ServerEntry | undefined) {
  return useQuery<RemoteServerInfo>(serverProbeOptions(entry))
}

/** `useServerProbe` for a list; same cache entries. */
export function useServerProbes(entries: ServerEntry[]) {
  return useQueries({
    queries: entries.map(entry => serverProbeOptions(entry)),
  })
}
