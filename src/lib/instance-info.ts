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
import { isNativeApp } from '@/lib/environment'
import {
  LOCAL_CONNECTION_ID,
  useRemoteConnections,
  type RemoteConnection,
} from '@/lib/remote-connections'
import { remoteInvoke } from '@/lib/remote-invoke'
import {
  fetchRemoteServerInfo,
  type RemoteServerInfo,
} from '@/lib/remote-version'
import { invoke, invokeLocalCore } from '@/lib/transport'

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

/**
 * Is a remote reachable, and which version does it run (`/api/auth`)?
 * Local needs no probe: it is the backend this app runs.
 */
function serverProbeOptions(entry: ServerEntry | undefined) {
  const connection = entry?.connection ?? null
  return {
    queryKey: serverProbeKey(entry?.id ?? ''),
    queryFn: () =>
      fetchRemoteServerInfo(
        (connection as RemoteConnection).url,
        (connection as RemoteConnection).token
      ),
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
