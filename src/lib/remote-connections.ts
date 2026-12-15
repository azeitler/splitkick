import { useSyncExternalStore } from 'react'
import { generateId } from './uuid'
import type { RemoteInstanceStyle } from './remote-version'

export const LOCAL_CONNECTION_ID = 'local'

const CONNECTIONS_KEY = 'jean-remote-connections'
const ACTIVE_CONNECTION_KEY = 'jean-active-connection'
const SWITCHING_CONNECTION_KEY = 'jean-switching-connection-at'

export interface RemoteConnection {
  id: string
  name: string
  url: string
  token: string
  /** SSH user for local editors that open remote paths (Zed `ssh://`). */
  sshUser?: string
  /** SSH host/IP; falls back to Web Access URL hostname when omitted. */
  sshHost?: string
  /** SSH port (default 22 when omitted). */
  sshPort?: number
  /** Color, group and icon the user set on this machine (#187). Wins over
   * the server's; absent follows the server. */
  styleOverride?: RemoteInstanceStyle
}

export interface RemoteConnectionInput {
  name: string
  url: string
  token: string
  sshUser?: string
  sshHost?: string
  sshPort?: number
  styleOverride?: RemoteInstanceStyle
}

const STYLE_COLOR = /^#[0-9a-f]{6}$/i
const STYLE_ICON = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** A style in the shape the clients expect; `undefined` for anything else.
 * Same rules as `parseInstanceStyle` (`remote-version.ts`). */
export function normalizeInstanceStyle(
  value: unknown
): RemoteInstanceStyle | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const color = normalizeOptionalString(record.color)
  const icon = normalizeOptionalString(record.icon)
  return {
    color: color && STYLE_COLOR.test(color) ? color.toUpperCase() : null,
    group: normalizeOptionalString(record.group)?.slice(0, 40) ?? null,
    icon: icon && STYLE_ICON.test(icon) ? icon : null,
  }
}

/** Parse a user-entered SSH port string; empty → undefined. Throws on invalid. */
export function parseOptionalSshPort(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const port = Number(trimmed)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SSH port must be an integer between 1 and 65535.')
  }
  return port
}

/** Label prefix of a connection window. Mirrors `REMOTE_LABEL_PREFIX` in
 * `src-tauri/src/connection_window.rs`. */
export const CONNECTION_WINDOW_LABEL_PREFIX = 'remote-'

/**
 * The connection this window is pinned to, or null in the main window.
 *
 * Rust opens a connection window at `index.html?connection=<id>`. This value
 * has to be readable synchronously while the module loads, because
 * `getActiveRemoteConnection()` is called from synchronous call sites all over
 * the app — a query parameter is the only channel that qualifies.
 *
 * The window label is a second source, so the pin survives a
 * `history.replaceState` (`transport.ts` uses one to strip `?token=`). Losing
 * the pin would point a remote window at the local backend.
 */
function readWindowConnection(): string | null {
  if (typeof window === 'undefined') return null
  const search = window.location?.search
  const fromUrl = search ? new URLSearchParams(search).get('connection') : null
  if (fromUrl) return fromUrl
  const label = (
    window as unknown as {
      __TAURI_INTERNALS__?: {
        metadata?: { currentWindow?: { label?: string } }
      }
    }
  ).__TAURI_INTERNALS__?.metadata?.currentWindow?.label
  return typeof label === 'string' &&
    label.startsWith(CONNECTION_WINDOW_LABEL_PREFIX)
    ? label.slice(CONNECTION_WINDOW_LABEL_PREFIX.length)
    : null
}

const subscribers = new Set<() => void>()
// The desktop shell keeps the list in its backend, tokens in the Keychain
// (issue #94); `hydrateRemoteConnections()` loads it before the first render.
// Web Access keeps its own list in this browser's localStorage.
let connectionsSnapshot: RemoteConnection[] = isNativeShell()
  ? []
  : readConnections()
const windowConnection = readWindowConnection()

/** Whether this window was opened for one remote connection. */
export function isConnectionWindow(): boolean {
  return windowConnection !== null
}

/** Inlined rather than imported from `environment.ts`, which imports this file. */
function isNativeShell(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } })
      .__TAURI_INTERNALS__?.invoke === 'function'
  )
}

function initialActiveConnection(): string {
  // The desktop shell gives every remote a window of its own, so the main
  // window is always local and never reads the saved id. Web Access has no
  // windows to open and still swaps the connection in place.
  if (isNativeShell()) return LOCAL_CONNECTION_ID
  const saved = storage()?.getItem(ACTIVE_CONNECTION_KEY) || LOCAL_CONNECTION_ID
  return saved === LOCAL_CONNECTION_ID ||
    connectionsSnapshot.some(connection => connection.id === saved)
    ? saved
    : LOCAL_CONNECTION_ID
}

// A pinned id is deliberately not checked against the saved list. Falling back
// to `local` would make a window whose connection was deleted drive the local
// machine; `App.tsx` closes the window instead.
let activeConnectionSnapshot = windowConnection ?? initialActiveConnection()

function storage(): Storage | null {
  return typeof window === 'undefined' ? null : window.localStorage
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function normalizeOptionalPort(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  if (value < 1 || value > 65535) return undefined
  return value
}

function normalizeConnection(item: unknown): RemoteConnection | null {
  if (!item || typeof item !== 'object') return null
  const record = item as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    typeof record.name !== 'string' ||
    typeof record.url !== 'string' ||
    typeof record.token !== 'string'
  ) {
    return null
  }

  const connection: RemoteConnection = {
    id: record.id,
    name: record.name,
    url: record.url,
    token: record.token,
  }

  const sshUser = normalizeOptionalString(record.sshUser)
  const sshHost = normalizeOptionalString(record.sshHost)
  const sshPort = normalizeOptionalPort(record.sshPort)
  if (sshUser) connection.sshUser = sshUser
  if (sshHost) connection.sshHost = sshHost
  if (sshPort) connection.sshPort = sshPort
  const styleOverride = normalizeInstanceStyle(record.styleOverride)
  if (styleOverride) connection.styleOverride = styleOverride

  return connection
}

function readConnections(): RemoteConnection[] {
  const raw = storage()?.getItem(CONNECTIONS_KEY)
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(normalizeConnection)
      .filter((item): item is RemoteConnection => item !== null)
  } catch {
    return []
  }
}

function sshFieldsFromInput(
  input: RemoteConnectionInput
): Partial<RemoteConnection> {
  const fields: Partial<RemoteConnection> = {}
  const sshUser = normalizeOptionalString(input.sshUser)
  const sshHost = normalizeOptionalString(input.sshHost)
  const sshPort = normalizeOptionalPort(input.sshPort)
  if (sshUser) fields.sshUser = sshUser
  if (sshHost) fields.sshHost = sshHost
  // Only persist non-default ports; 22 is implied when omitted.
  if (sshPort && sshPort !== 22) fields.sshPort = sshPort
  const styleOverride = normalizeInstanceStyle(input.styleOverride)
  if (styleOverride) fields.styleOverride = styleOverride
  return fields
}

function setSnapshot(connections: RemoteConnection[]): void {
  connectionsSnapshot = connections
  for (const subscriber of subscribers) subscriber()
}

function writeConnections(connections: RemoteConnection[]): void {
  storage()?.setItem(CONNECTIONS_KEY, JSON.stringify(connections))
  setSnapshot(connections)
}

/** Desktop-only command: the list with tokens. Not in the WebSocket dispatch. */
const SECRETS_COMMAND = 'get_remote_connection_secrets'

/**
 * A core command on this desktop shell's own backend.
 *
 * Not `invoke` from `transport.ts`: in a connection window that one talks to
 * the remote, and the connections belong to this machine.
 */
async function invokeShell<T>(
  command: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  if (command === SECRETS_COMMAND) return invoke<T>(command)
  return invoke<T>('dispatch_core_command', { command, args })
}

function toBackendInput(connection: RemoteConnection) {
  return {
    id: connection.id,
    name: connection.name,
    url: connection.url,
    token: connection.token,
    sshUser: connection.sshUser ?? null,
    sshHost: connection.sshHost ?? null,
    sshPort: connection.sshPort ?? null,
    styleOverride: connection.styleOverride ?? null,
  }
}

async function saveConnection(
  connection: RemoteConnection,
  next: RemoteConnection[]
): Promise<void> {
  if (isNativeShell()) {
    await invokeShell('save_remote_connection', {
      connection: toBackendInput(connection),
    })
    setSnapshot(next)
    return
  }
  writeConnections(next)
}

/**
 * Load the desktop shell's connections before the first render.
 *
 * Once: moves a list left in localStorage by an older version into the
 * backend, then removes it from localStorage, so no token stays there. On a
 * failed move the old list stays and is used for this run.
 */
export async function hydrateRemoteConnections(): Promise<void> {
  if (!isNativeShell()) return
  const legacy = readConnections()
  if (legacy.length > 0) {
    try {
      await invokeShell('import_remote_connections', {
        connections: legacy.map(toBackendInput),
      })
      storage()?.removeItem(CONNECTIONS_KEY)
    } catch (error) {
      console.warn('Could not move remote connections to the backend', error)
      setSnapshot(legacy)
      return
    }
  }
  const stored = await invokeShell<unknown[]>(SECRETS_COMMAND)
  setSnapshot(
    stored
      .map(normalizeConnection)
      .filter((item): item is RemoteConnection => item !== null)
  )
}

/**
 * URL and token fields after the user typed or pasted `rawUrl`. A link with
 * `token=` (the one Web Access shows) loses the token from the URL field, and
 * the token goes into the token field. Text that is no URL yet, or has no
 * token, stays as typed and keeps `currentToken`.
 */
export function withTokenFromUrl(
  rawUrl: string,
  currentToken: string
): { url: string; token: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return { url: rawUrl, token: currentToken }
  }
  const token = parsed.searchParams.get('token')?.trim()
  if (!token) return { url: rawUrl, token: currentToken }
  parsed.searchParams.delete('token')
  return { url: parsed.toString(), token }
}

/** Fields a `splitkick://connect` link fills into "Add remote". */
export interface ConnectionLinkPrefill {
  name: string
  url: string
  token: string
  /** The link's `color`, `group` and `icon`; absent when it has none. */
  instance?: RemoteInstanceStyle
}

/** Instance color and group a connect link carries for remote clients (#167). */
export interface ConnectionLinkInstance {
  /** `#RRGGBB`; written to the link without `#`. */
  color?: string | null
  group?: string | null
  /** Lucide icon name in kebab-case (`server`, `building-2`). */
  icon?: string | null
}

/**
 * A link that opens "Add remote" filled in on another machine:
 * `splitkick://connect?url=<Web Access URL>&token=<token>[&name=<name>][&color=<RRGGBB>][&group=<group>][&icon=<name>]`.
 * The OS hands it to Splitkick (src-tauri/src/deep_link.rs). The add form
 * shows `color`, `group` and `icon` until the server answers (#187).
 */
export function connectionLink(
  url: string,
  token: string,
  name?: string,
  instance: ConnectionLinkInstance = {}
) {
  const params = new URLSearchParams({ url })
  if (token) params.set('token', token)
  if (name) params.set('name', name)
  // Without `#`: in a query a `#` would have to be `%23`.
  const color = instance.color?.trim().replace(/^#/, '')
  if (color && /^[0-9a-f]{6}$/i.test(color))
    params.set('color', color.toUpperCase())
  const group = instance.group?.trim()
  if (group) params.set('group', group)
  const icon = instance.icon?.trim()
  if (icon && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(icon)) params.set('icon', icon)
  // `%20`, not `+`, for a space: iOS `URLComponents` reads `+` literally.
  // A literal `+` is already `%2B`, so every `+` left here is a space.
  return `splitkick://connect?${params.toString().replace(/\+/g, '%20')}`
}

/** Read a connect link. `null` for any other link or a link without a URL. */
export function parseConnectionLink(
  link: string
): ConnectionLinkPrefill | null {
  let parsed: URL
  try {
    parsed = new URL(link)
  } catch {
    return null
  }
  // A custom scheme puts `connect` in the host, or in the path when the
  // engine treats the URL as opaque (`splitkick:connect?…`).
  const target = (parsed.host || parsed.pathname.replace(/^\/+/, ''))
    .replace(/\/+$/, '')
    .toLowerCase()
  if (target !== 'connect') return null
  const rawUrl = parsed.searchParams.get('url')?.trim()
  if (!rawUrl) return null
  // A Web Access URL with its own ?token= works too.
  const fields = withTokenFromUrl(
    rawUrl,
    parsed.searchParams.get('token')?.trim() ?? ''
  )
  const prefill: ConnectionLinkPrefill = {
    name: parsed.searchParams.get('name')?.trim() ?? '',
    url: fields.url,
    token: fields.token,
  }
  const rawColor = parsed.searchParams.get('color')?.trim()
  const instance = normalizeInstanceStyle({
    color: rawColor ? `#${rawColor.replace(/^#/, '')}` : null,
    group: parsed.searchParams.get('group'),
    icon: parsed.searchParams.get('icon'),
  })
  if (instance && (instance.color || instance.group || instance.icon)) {
    prefill.instance = instance
  }
  return prefill
}

export function parseRemoteConnectionInput(
  rawUrl: string,
  rawToken: string
): { url: string; token: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error('Enter a valid HTTP or HTTPS URL.')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Enter an HTTP or HTTPS URL.')
  }

  const token =
    rawToken.trim() || parsed.searchParams.get('token')?.trim() || ''
  parsed.search = ''
  parsed.hash = ''
  parsed.pathname = parsed.pathname.replace(/\/+$/, '')

  return { url: parsed.toString().replace(/\/$/, ''), token }
}

/**
 * `scheme://host[:port]/path` without query, fragment, default port and
 * trailing slash, so two spellings of one server compare equal. Same rules
 * as `normalize_server_url()` in jean-core `onepassword.rs`. Null for
 * anything but an HTTP(S) URL.
 */
export function normalizeServerUrl(raw: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!parsed.hostname) return null
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}`
}

/** The saved connection for one of `urls`, if any. */
export function findConnectionForUrls(
  urls: readonly string[],
  connections: readonly RemoteConnection[]
): RemoteConnection | null {
  const wanted = new Set(
    urls.map(normalizeServerUrl).filter((url): url is string => url !== null)
  )
  if (wanted.size === 0) return null
  return (
    connections.find(connection => {
      const url = normalizeServerUrl(connection.url)
      return url !== null && wanted.has(url)
    }) ?? null
  )
}

export function getRemoteConnections(): RemoteConnection[] {
  return connectionsSnapshot
}

export async function addRemoteConnection(
  input: RemoteConnectionInput
): Promise<RemoteConnection> {
  const normalized = parseRemoteConnectionInput(input.url, input.token)
  const connection: RemoteConnection = {
    id: generateId(),
    name: input.name.trim() || new URL(normalized.url).hostname,
    ...normalized,
    ...sshFieldsFromInput(input),
  }
  await saveConnection(connection, [...getRemoteConnections(), connection])
  return connection
}

export async function updateRemoteConnection(
  id: string,
  input: RemoteConnectionInput
): Promise<RemoteConnection> {
  const normalized = parseRemoteConnectionInput(input.url, input.token)
  const updated: RemoteConnection = {
    id,
    name: input.name.trim() || new URL(normalized.url).hostname,
    ...normalized,
    ...sshFieldsFromInput(input),
  }
  const connections = getRemoteConnections()
  if (!connections.some(connection => connection.id === id)) {
    throw new Error('Remote connection not found.')
  }
  await saveConnection(
    updated,
    connections.map(connection => (connection.id === id ? updated : connection))
  )
  return updated
}

export async function removeRemoteConnection(id: string): Promise<void> {
  const remaining = getRemoteConnections().filter(
    connection => connection.id !== id
  )
  if (isNativeShell()) {
    await invokeShell('remove_remote_connection', { id })
    setSnapshot(remaining)
  } else {
    writeConnections(remaining)
  }
  if (getActiveConnectionId() === id) selectConnection(LOCAL_CONNECTION_ID)
}

export function getActiveConnectionId(): string {
  return activeConnectionSnapshot
}

export function getActiveRemoteConnection(): RemoteConnection | null {
  const activeId = getActiveConnectionId()
  if (activeId === LOCAL_CONNECTION_ID) return null
  return (
    getRemoteConnections().find(connection => connection.id === activeId) ??
    null
  )
}

export function selectConnection(id: string): void {
  // A connection window is pinned by its URL. It must never rewrite the key
  // that decides which backend the main window talks to.
  if (windowConnection !== null) return
  const selected =
    id === LOCAL_CONNECTION_ID ||
    getRemoteConnections().some(connection => connection.id === id)
      ? id
      : LOCAL_CONNECTION_ID
  activeConnectionSnapshot = selected
  storage()?.setItem(ACTIVE_CONNECTION_KEY, selected)
  for (const subscriber of subscribers) subscriber()
}

export function markConnectionSwitch(): void {
  if (typeof window !== 'undefined') {
    window.sessionStorage.setItem(SWITCHING_CONNECTION_KEY, String(Date.now()))
  }
}

export function isConnectionSwitchPending(): boolean {
  if (typeof window === 'undefined') return false
  const switchedAt = Number(
    window.sessionStorage.getItem(SWITCHING_CONNECTION_KEY) ?? 0
  )
  return switchedAt > 0 && Date.now() - switchedAt < 30_000
}

export function clearConnectionSwitch(): void {
  if (typeof window !== 'undefined') {
    window.sessionStorage.removeItem(SWITCHING_CONNECTION_KEY)
  }
}

export function useRemoteConnections(): RemoteConnection[] {
  return useSyncExternalStore(
    callback => {
      subscribers.add(callback)
      return () => subscribers.delete(callback)
    },
    () => connectionsSnapshot,
    () => []
  )
}

/**
 * The active remote connection, or null while the backend is local.
 *
 * Safe as a `useSyncExternalStore` snapshot: `getRemoteConnections()` returns
 * the cached array, so the found connection keeps a stable reference until a
 * write notifies the subscribers.
 */
export function useActiveRemoteConnection(): RemoteConnection | null {
  return useSyncExternalStore(
    callback => {
      subscribers.add(callback)
      return () => subscribers.delete(callback)
    },
    getActiveRemoteConnection,
    () => null
  )
}

/**
 * The remote the desktop shell was on before connection windows existed.
 *
 * Read and cleared once, so the first start after the update reopens that
 * remote in a window of its own instead of dropping the user on local.
 */
export function takeMigratedRemoteConnectionId(): string | null {
  if (!isNativeShell() || windowConnection !== null) return null
  const saved = storage()?.getItem(ACTIVE_CONNECTION_KEY)
  storage()?.removeItem(ACTIVE_CONNECTION_KEY)
  return saved && saved !== LOCAL_CONNECTION_ID ? saved : null
}
