import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { FALLBACK_APP_VERSION } from './app-version'

const setWsConnectedMock = vi.fn()

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: MockWebSocket[] = []

  readyState = MockWebSocket.CONNECTING
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  send = vi.fn()
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.(new Event('close'))
  })

  constructor(public url: string) {
    MockWebSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN
      this.onopen?.(new Event('open'))
    })
  }

  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent)
  }
}

/** A promise executor that never resolves or rejects. */
function neverSettle(): void {
  // Intentionally empty
}

/** A fetch into a dead connection: it settles only when aborted. */
function hangingFetch(_url: string, init?: RequestInit): Promise<never> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () =>
      reject(new DOMException('Aborted', 'AbortError'))
    )
  })
}

async function flushAsync() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function getWs(index: number): MockWebSocket {
  const ws = MockWebSocket.instances[index]
  if (!ws) throw new Error(`Expected websocket instance ${index}`)
  return ws
}

async function loadTransportModule() {
  vi.resetModules()
  vi.doMock('./environment', () => ({
    isNativeApp: () => false,
    isNativeOpenAllowed: () => false,
    setWsConnected: setWsConnectedMock,
    setWebAccessEnabled: vi.fn(),
  }))
  return import('./transport')
}

async function loadNativeTransportModule(
  tauriInvoke: ReturnType<typeof vi.fn>
) {
  vi.resetModules()
  vi.doMock('./environment', () => ({
    isNativeApp: () => true,
    isNativeOpenAllowed: () => false,
    setWsConnected: setWsConnectedMock,
    setWebAccessEnabled: vi.fn(),
  }))
  vi.doMock('@tauri-apps/api/core', () => ({ invoke: tauriInvoke }))
  return import('./transport')
}

async function loadRemoteNativeTransportModule(
  remote?: {
    id: string
    name: string
    url: string
    token: string
    sshUser?: string
    sshHost?: string
    sshPort?: number
  },
  tauriInvoke?: ReturnType<typeof vi.fn>,
  options?: { nativeOpenAllowed?: boolean }
) {
  vi.resetModules()
  const nativeOpenAllowed = options?.nativeOpenAllowed ?? false
  vi.doMock('./environment', () => ({
    isNativeApp: () => true,
    isNativeOpenAllowed: () => nativeOpenAllowed,
    setWsConnected: setWsConnectedMock,
    setWebAccessEnabled: vi.fn(),
  }))
  vi.doMock('./remote-connections', () => ({
    getActiveRemoteConnection: () =>
      remote ?? {
        id: 'remote-1',
        name: 'Server',
        url: 'https://jean.example.com',
        token: 'secret',
      },
  }))
  if (tauriInvoke) {
    vi.doMock('@tauri-apps/api/core', () => ({ invoke: tauriInvoke }))
  }
  return import('./transport')
}

describe('transport bootstrap', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    MockWebSocket.instances = []
    localStorage.clear()
    vi.stubGlobal('WebSocket', MockWebSocket)
    // Auth responses include the local package version so native remote
    // version checks pass unless a test intentionally mismatches.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ok: true,
          appVersion: FALLBACK_APP_VERSION,
        }),
      })
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.doUnmock('./environment')
    vi.doUnmock('@tauri-apps/api/core')
    vi.doUnmock('@tauri-apps/api/event')
    vi.doUnmock('./remote-connections')
  })

  it('reloads a remote window once the dropped server answers again', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    const transport = await loadRemoteNativeTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()
    await waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    await flushAsync()

    vi.useFakeTimers()
    getWs(0).close()
    // A short drop shows no error screen.
    expect(result.current).toBeNull()

    await vi.advanceTimersByTimeAsync(
      transport.REMOTE_DROP_PROBE_DELAYS_MS[0] ?? 0
    )
    expect(reload).toHaveBeenCalledTimes(1)
    expect(result.current).toBeNull()
  })

  it('shows the recovery screen when the dropped server stays away', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    const transport = await loadRemoteNativeTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()
    await waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    await flushAsync()

    vi.useFakeTimers()
    vi.mocked(fetch).mockRejectedValue(new Error('offline'))
    getWs(0).close()
    const total = transport.REMOTE_DROP_PROBE_DELAYS_MS.reduce(
      (sum, delay) => sum + delay,
      0
    )
    await vi.advanceTimersByTimeAsync(total)

    expect(reload).not.toHaveBeenCalled()
    expect(result.current).toBe(
      'Connection to the selected Splitkick server was lost.'
    )
  })

  it('routes native shared commands to the selected remote Jean', async () => {
    const transport = await loadRemoteNativeTransportModule()

    transport.connectTransport()
    await waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    await flushAsync()
    const ws = getWs(0)
    expect(ws.url).toBe('wss://jean.example.com/ws?token=secret&compress=gzip')

    const request = transport.invoke('list_projects')
    await waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith(
        expect.stringContaining('"command":"list_projects"')
      )
    )

    expect(fetch).toHaveBeenCalledWith(
      'https://jean.example.com/api/auth?token=secret',
      expect.objectContaining({ signal: expect.anything() })
    )
    const sent = JSON.parse(String(ws.send.mock.calls.at(-1)?.[0]))
    ws.receive({ type: 'response', id: sent.id, data: [] })
    await request
  })

  // Large responses arrive gzipped as binary frames. Decompression is async,
  // so a text event received after the frame must still be handled after it.
  it('decodes gzip frames and keeps the receive order', async () => {
    const { gzipSync } = await import('node:zlib')
    const tauriListen = vi.fn().mockResolvedValue(() => {
      /* noop cleanup */
    })
    vi.doMock('@tauri-apps/api/event', () => ({ listen: tauriListen }))
    const transport = await loadRemoteNativeTransportModule()
    transport.connectTransport()
    await waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    await flushAsync()
    const ws = getWs(0)

    const order: string[] = []
    await transport.listen<string>('test:event', () => order.push('event'))
    const request = transport
      .invoke<{ rows: number[] }>('list_all_sessions')
      .then(data => {
        order.push('response')
        return data
      })
    await waitFor(() => expect(ws.send).toHaveBeenCalled())
    const sent = JSON.parse(String(ws.send.mock.calls.at(-1)?.[0]))

    const rows = Array.from({ length: 5000 }, (_, i) => i)
    const zipped = gzipSync(
      JSON.stringify({ type: 'response', id: sent.id, data: { rows } })
    )
    const frame = zipped.buffer.slice(
      zipped.byteOffset,
      zipped.byteOffset + zipped.byteLength
    )
    ws.onmessage?.({ data: frame } as MessageEvent)
    ws.receive({ type: 'event', event: 'test:event', payload: 'x' })

    await expect(request).resolves.toEqual({ rows })
    await waitFor(() => expect(order).toEqual(['response', 'event']))
  })

  it('keeps native menu listeners on the local shell for remote connections', async () => {
    const tauriListen = vi.fn().mockResolvedValue(() => {
      /* noop cleanup */
    })
    vi.doMock('@tauri-apps/api/event', () => ({ listen: tauriListen }))
    const transport = await loadRemoteNativeTransportModule()
    const handler = vi.fn()

    await transport.listenLocal('menu-quick-menu', handler)

    expect(tauriListen).toHaveBeenCalledWith('menu-quick-menu', handler)
    expect(MockWebSocket.instances).toHaveLength(0)
  })

  it('makes native listener cleanup idempotent and contains teardown errors', async () => {
    const cleanup = vi
      .fn()
      .mockRejectedValue(new Error('listener already gone'))
    const tauriListen = vi.fn().mockResolvedValue(cleanup)
    vi.doMock('@tauri-apps/api/event', () => ({ listen: tauriListen }))
    const transport = await loadNativeTransportModule(vi.fn())

    const unlisten = await transport.listen('chat:chunk', vi.fn())

    expect(unlisten()).toBeUndefined()
    expect(unlisten()).toBeUndefined()
    await flushAsync()
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('explains how to troubleshoot a reachable remote rejected by the desktop client', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Load failed'))
    const transport = await loadRemoteNativeTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()

    await waitFor(() =>
      expect(result.current).toBe(
        "Splitkick could not reach the server's authentication endpoint. Check that the server is running and the URL and port are correct. If the address opens in a browser but not here, the server either needs an update and a restart so it allows desktop connections (CORS), or it sits behind an SSO login proxy such as Cloudflare Access, which the desktop app cannot sign in to."
      )
    )
    expect(result.current).not.toContain('secret')
  })

  it.each([
    ['http://box.tail1234.ts.net:3460', true],
    ['http://box:3460', false],
  ])(
    'names macOS ATS first when %s fails on a Mac (issue #166): %s',
    async (url, ats) => {
      vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Load failed'))
      vi.doMock('./platform', async importOriginal => ({
        ...(await importOriginal<object>()),
        isClientMacOS: true,
      }))
      onTestFinished(() => {
        vi.doUnmock('./platform')
      })
      const transport = await loadRemoteNativeTransportModule({
        id: 'remote-1',
        name: 'Server',
        url,
        token: 'secret',
      })
      const { result } = renderHook(() => transport.useWsAuthError())

      transport.connectTransport()

      await waitFor(() => expect(result.current).toBeTruthy())
      if (ats) {
        expect(result.current).toBe(
          `Splitkick could not connect to ${url}. macOS blocks unencrypted HTTP to domain names, so this connection will fail in the app. Use HTTPS instead: for example, run "tailscale serve --bg 3460" on the host and connect to https://<host>.<tailnet>.ts.net.`
        )
      } else {
        expect(result.current).toContain('(CORS)')
        expect(result.current).not.toContain('macOS')
      }
    }
  )

  it('reports an SSO login proxy instead of looping on the socket (issue #15)', async () => {
    // Cloudflare Access answers /api/auth with its sign-in page: a redirect to
    // another origin that lands on 200 text/html.
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      redirected: true,
      url: 'https://team.cloudflareaccess.com/cdn-cgi/access/login',
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      json: async () => {
        throw new SyntaxError("Unexpected token '<'")
      },
    } as unknown as Response)

    const transport = await loadRemoteNativeTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()

    await waitFor(() => expect(result.current).toContain('SSO login proxy'))
    expect(result.current).toContain('Cloudflare Access')
    // The upgrade could never authenticate, so no socket is opened at all.
    expect(MockWebSocket.instances.length).toBe(0)
    expect(result.current).not.toContain('secret')
  })

  it('still connects native remotes when appVersion mismatches', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, appVersion: '9.9.9' }),
    } as Response)

    const transport = await loadRemoteNativeTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()

    // Mismatch only warns; auth error stays null and the socket still opens.
    await waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    expect(result.current).toBeNull()
  })

  it('fails a native read whose answer never arrives', async () => {
    vi.useFakeTimers()
    try {
      // Never settles, like an answer the IPC dropped.
      const tauriInvoke = vi.fn(() => new Promise(neverSettle))
      const transport = await loadNativeTransportModule(tauriInvoke)

      const read = transport.invoke('list_recent_activity')
      const failed = expect(read).rejects.toThrow(
        "Command 'list_recent_activity' timed out after 60s"
      )
      await vi.advanceTimersByTimeAsync(transport.NATIVE_READ_TIMEOUT_MS)
      await failed
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not time out a queued GitHub list read', async () => {
    vi.useFakeTimers()
    try {
      const tauriInvoke = vi.fn(() => new Promise(neverSettle))
      const transport = await loadNativeTransportModule(tauriInvoke)

      const onSettled = vi.fn()
      transport.invoke('list_workflow_runs').then(onSettled, onSettled)
      await vi.advanceTimersByTimeAsync(transport.NATIVE_READ_TIMEOUT_MS * 2)

      expect(onSettled).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not time out a native write', async () => {
    vi.useFakeTimers()
    try {
      const tauriInvoke = vi.fn(() => new Promise(neverSettle))
      const transport = await loadNativeTransportModule(tauriInvoke)

      const onSettled = vi.fn()
      transport.invoke('create_worktree').then(onSettled, onSettled)
      await vi.advanceTimersByTimeAsync(transport.NATIVE_READ_TIMEOUT_MS * 2)

      expect(onSettled).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('routes shared native commands through the jean-core dispatcher', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue([{ id: 'project-1' }])
    const transport = await loadNativeTransportModule(tauriInvoke)

    await transport.invoke('list_projects')

    expect(tauriInvoke).toHaveBeenCalledWith('dispatch_core_command', {
      command: 'list_projects',
      args: {},
    })
  })

  it('keeps desktop-only commands on their native Tauri handlers', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    const transport = await loadNativeTransportModule(tauriInvoke)

    await transport.invoke('set_window_vibrancy', { enabled: true })

    expect(tauriInvoke).toHaveBeenCalledWith('set_window_vibrancy', {
      enabled: true,
    })
  })

  // A command registered only in src-tauri's generate_handler! must reach its
  // own handler. Routed through dispatch_core_command, jean-core answered
  // "Unknown command: relaunch_app", and every update restart failed (1.0.9).
  it('routes every desktop shell command to its own native handler', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const libRs = readFileSync(
      resolve(process.cwd(), 'src-tauri/src/lib.rs'),
      'utf8'
    )
    const handler = /generate_handler!\[([\s\S]*?)\]/.exec(libRs)?.[1] ?? ''
    const commands = [...handler.matchAll(/(?:\w+::)*(\w+)\s*,/g)]
      .map(match => match[1] as string)
      .filter(name => name !== 'dispatch_core_command')
    expect(commands).toContain('relaunch_app')

    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    const transport = await loadNativeTransportModule(tauriInvoke)
    for (const command of commands) {
      await transport.invoke(command)
    }

    const routed = tauriInvoke.mock.calls.map(([name]) => name)
    expect(routed).toEqual(commands)
  })

  it('relaunches the local app from a remote window', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    const transport = await loadRemoteNativeTransportModule(
      undefined,
      tauriInvoke
    )

    await transport.invoke('relaunch_app')

    expect(tauriInvoke).toHaveBeenCalledWith('relaunch_app', undefined)
  })

  // Through dispatch_core_command the native-open guard refused it while Web
  // Access was off, so "Open System Settings" only showed an error.
  it('opens Full Disk Access settings on this Mac, also from a remote window', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue('denied')
    const transport = await loadRemoteNativeTransportModule(
      undefined,
      tauriInvoke
    )

    await transport.invoke('open_full_disk_access_settings')
    await transport.invoke('get_full_disk_access_status')

    expect(tauriInvoke).toHaveBeenCalledWith(
      'open_full_disk_access_settings',
      undefined
    )
    expect(tauriInvoke).toHaveBeenCalledWith('dispatch_core_command', {
      command: 'get_full_disk_access_status',
      args: {},
    })
  })

  // The preview frame is served by this app's loopback listener. A remote
  // server does not know the command, so the preview showed "unavailable".
  it('asks this app for the HTML preview frame, also from a remote window', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue('http://127.0.0.1:1234/')
    const transport = await loadRemoteNativeTransportModule(
      undefined,
      tauriInvoke
    )

    await expect(transport.invoke('get_artifact_frame_url')).resolves.toBe(
      'http://127.0.0.1:1234/'
    )
    expect(tauriInvoke).toHaveBeenCalledWith('get_artifact_frame_url', undefined)
  })

  it('opens remote worktrees in local Zed via ssh:// targets', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    const transport = await loadRemoteNativeTransportModule(
      {
        id: 'remote-1',
        name: 'Server',
        url: 'https://jean.example.com',
        token: 'secret',
        sshUser: 'ubuntu',
        sshHost: '192.168.1.50',
      },
      tauriInvoke
    )

    await transport.invoke('open_worktree_in_editor', {
      worktreePath: '/home/ubuntu/jean/app/feature',
      editor: 'zed',
    })

    expect(tauriInvoke).toHaveBeenCalledWith('open_worktree_in_editor', {
      worktreePath: 'ssh://ubuntu@192.168.1.50/home/ubuntu/jean/app/feature',
      editor: 'zed',
    })
  })

  it('prefers backend native-open over ssh:// remap when the remote allows it', async () => {
    // WSL/--allow-native-open headless: editor must go through WebSocket
    // dispatch (same as Finder/Terminal), not local Windows-side ssh://.
    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    const transport = await loadRemoteNativeTransportModule(
      {
        id: 'remote-1',
        name: 'WSL Jean',
        url: 'http://127.0.0.1:3456',
        token: 'secret',
      },
      tauriInvoke,
      { nativeOpenAllowed: true }
    )

    transport.connectTransport()
    await waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    await flushAsync()
    const ws = getWs(0)

    const request = transport.invoke('open_worktree_in_editor', {
      worktreePath: '/home/ubuntu/jean/app/feature',
      editor: 'zed',
    })
    await waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith(
        expect.stringContaining('"command":"open_worktree_in_editor"')
      )
    )
    // Resolve the pending WS invoke so it does not leak.
    const sent = JSON.parse(String(ws.send.mock.calls.at(-1)?.[0]))
    ws.receive({ type: 'response', id: sent.id, data: null })
    await request

    expect(tauriInvoke).not.toHaveBeenCalled()
  })

  it('rejects non-Zed remote editor opens with a clear error', async () => {
    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    const transport = await loadRemoteNativeTransportModule(
      {
        id: 'remote-1',
        name: 'Server',
        url: 'https://jean.example.com',
        token: 'secret',
        sshUser: 'ubuntu',
        sshHost: '192.168.1.50',
      },
      tauriInvoke
    )

    await expect(
      transport.invoke('open_worktree_in_editor', {
        worktreePath: '/tmp',
        editor: 'vscode',
      })
    ).rejects.toThrow(/Zed/)
    expect(tauriInvoke).not.toHaveBeenCalled()
  })

  it('does not open websocket until bootstrap explicitly connects it', async () => {
    const transport = await loadTransportModule()

    await transport.listen('chat:chunk', vi.fn())
    expect(MockWebSocket.instances).toHaveLength(0)

    transport.connectTransport()
    await flushAsync()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(MockWebSocket.instances).toHaveLength(1)
    expect(setWsConnectedMock).toHaveBeenCalledWith(true)
  })

  it('retries while establishing the initial connection', async () => {
    const fetchMock = vi.mocked(fetch)
    fetchMock
      .mockRejectedValueOnce(new Error('server starting'))
      .mockResolvedValueOnce({ ok: true } as Response)
    const transport = await loadTransportModule()

    transport.connectTransport()
    await flushAsync()
    expect(MockWebSocket.instances).toHaveLength(0)

    await new Promise(resolve => setTimeout(resolve, 150))
    await flushAsync()

    expect(MockWebSocket.instances).toHaveLength(1)
    expect(setWsConnectedMock).toHaveBeenCalledWith(true)
  })

  it('keeps the wrong-token error when a later listener connects again (#179)', async () => {
    window.history.replaceState({}, '', '/?token=wrong')
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 401 } as Response)
    const transport = await loadTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()
    await waitFor(() => expect(result.current).toMatch(/Invalid access token/))

    await transport.listen('chat:chunk', vi.fn())
    await flushAsync()

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current).toMatch(/Invalid access token/)
  })

  it('asks for a token when none was given', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 401 } as Response)
    const transport = await loadTransportModule()
    const { result } = renderHook(() => transport.useWsAuthError())

    transport.connectTransport()

    await waitFor(() =>
      expect(result.current).toMatch(/No access token provided/)
    )
  })

  it('buffers bootstrap replay events before listeners connect and replays them in seq order', async () => {
    const transport = await loadTransportModule()
    const handler = vi.fn()

    transport.ingestBootstrapEvents([
      {
        type: 'event',
        event: 'chat:chunk',
        payload: { session_id: 'session-1', content: 'second' },
        seq: 2,
      },
      {
        type: 'event',
        event: 'chat:chunk',
        payload: { session_id: 'session-1', content: 'first' },
        seq: 1,
      },
    ])

    await transport.listen('chat:chunk', handler)

    expect(handler.mock.calls).toEqual([
      [{ payload: { session_id: 'session-1', content: 'first' } }],
      [{ payload: { session_id: 'session-1', content: 'second' } }],
    ])
    expect(MockWebSocket.instances).toHaveLength(0)
  })

  it('dedupes terminal replay events by terminal sequence number', async () => {
    const transport = await loadTransportModule()
    const handler = vi.fn()

    await transport.listen('terminal:output', handler)
    transport.connectTransport()
    await flushAsync()

    const ws = getWs(0)
    ws.receive({
      type: 'event',
      event: 'terminal:output',
      payload: { terminal_id: 'term-1', data: 'first' },
      seq: 10,
    })
    ws.receive({
      type: 'event',
      event: 'terminal:output',
      payload: { terminal_id: 'term-1', data: 'duplicate' },
      seq: 10,
    })
    ws.receive({
      type: 'event',
      event: 'terminal:output',
      payload: { terminal_id: 'term-1', data: 'second' },
      seq: 11,
    })

    expect(handler.mock.calls).toEqual([
      [{ payload: { terminal_id: 'term-1', data: 'first' } }],
      [{ payload: { terminal_id: 'term-1', data: 'second' } }],
    ])
  })

  it('ignores app-level heartbeat messages without dispatching events', async () => {
    const transport = await loadTransportModule()
    const handler = vi.fn()

    await transport.listen('heartbeat', handler)
    transport.connectTransport()
    await flushAsync()

    getWs(0).receive({ type: 'heartbeat' })

    expect(handler).not.toHaveBeenCalled()
  })

  it('keeps idle websocket alive when app-level heartbeats arrive', async () => {
    vi.useFakeTimers()
    const transport = await loadTransportModule()

    transport.connectTransport()
    await flushAsync()

    const ws = getWs(0)
    vi.advanceTimersByTime(49_000)
    expect(ws.close).not.toHaveBeenCalled()

    ws.receive({ type: 'heartbeat' })
    vi.advanceTimersByTime(40_000)
    expect(ws.close).not.toHaveBeenCalled()

    vi.advanceTimersByTime(11_000)
    expect(ws.close).toHaveBeenCalledTimes(1)

    vi.useRealTimers()
  })

  it('replaces a stale websocket immediately when the page returns', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    })
    const transport = await loadTransportModule()

    transport.connectTransport()
    await flushAsync()
    const ws = getWs(0)

    vi.advanceTimersByTime(51_000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(ws.close).toHaveBeenCalledTimes(1)
  })

  // #182: `close()` on a dead socket waits for an answer that never comes.
  // Until `onclose` the app showed an old chat as current.
  it('is offline at once when the page returns to a dead websocket', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    })
    const transport = await loadTransportModule()
    transport.connectTransport()
    await flushAsync()
    const ws = getWs(0)
    ws.close = vi.fn()
    expect(transport.isTransportConnected()).toBe(true)

    vi.advanceTimersByTime(49_000)
    vi.setSystemTime(Date.now() + 600_000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(transport.isTransportConnected()).toBe(false)
    const { getConnection } = await import('./connection-state')
    expect(Date.now() - getConnection().lostAt).toBeGreaterThan(600_000)

    await vi.advanceTimersByTimeAsync(200)
    expect(transport.isTransportConnected()).toBe(true)
    expect(getConnection().count).toBe(2)
    // The old socket ends late: it must not close the new connection.
    ws.onclose?.(new Event('close'))
    expect(transport.isTransportConnected()).toBe(true)
  })

  it('uses extended timeout for terminal lifecycle commands', async () => {
    vi.useFakeTimers()
    const transport = await loadTransportModule()

    let rejected = false
    const request = transport
      .invoke('terminal_write', { terminalId: 'term-1', data: 'echo hi\r' })
      .catch(() => {
        rejected = true
      })

    vi.advanceTimersByTime(60_001)
    await flushAsync()

    expect(rejected).toBe(false)

    vi.advanceTimersByTime(30 * 60_000)
    await request

    expect(rejected).toBe(true)

    vi.useRealTimers()
  })

  it('can explicitly request terminal replay from seq zero after full page reload', async () => {
    const transport = await loadTransportModule()

    transport.connectTransport()
    await flushAsync()

    const ws = getWs(0)
    transport.requestTerminalReplay('term-restored', 0)

    expect(ws.send).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'terminal_replay',
        terminal_id: 'term-restored',
        last_seq: 0,
      })
    )
  })

  it('uses highest known sequence for explicit terminal replay requests', async () => {
    const transport = await loadTransportModule()

    transport.connectTransport()
    await flushAsync()

    const ws = getWs(0)
    ws.receive({
      type: 'event',
      event: 'terminal:output',
      payload: { terminal_id: 'term-1', data: 'running' },
      seq: 21,
    })

    transport.requestTerminalReplay('term-1', 0)

    expect(ws.send).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'terminal_replay',
        terminal_id: 'term-1',
        last_seq: 21,
      })
    )
  })

  it('reopens the socket in browser web access after an established close', async () => {
    // A mobile browser drops the socket whenever it suspends a background tab.
    // Reconnecting in place is what keeps the page from reloading there.
    const transport = await loadTransportModule()

    transport.connectTransport()
    // Wait for the connection to be *established* — before that a retry is
    // expected regardless, so it would not prove anything.
    await waitFor(() => expect(transport.isTransportConnected()).toBe(true))

    getWs(0).close()
    await waitFor(() =>
      expect(MockWebSocket.instances.length).toBeGreaterThan(1)
    )
  })

  it('does not reopen the socket for a native remote client', async () => {
    // Native remotes keep the shell and show RemoteConnectionRecovery instead.
    const transport = await loadRemoteNativeTransportModule()

    transport.connectTransport()
    await waitFor(() => expect(transport.isTransportConnected()).toBe(true))

    getWs(0).close()
    await new Promise(resolve => setTimeout(resolve, 200))
    await flushAsync()

    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('reconnects when the auth check hangs after a drop (#64)', async () => {
    // A Home Screen app resumed by iOS can send the auth check into a dead
    // connection. Without a timeout it never settled, `_connecting` stayed
    // true and the page never reconnected, so every load stayed "Loading".
    vi.useFakeTimers()
    const transport = await loadTransportModule()
    transport.connectTransport()
    await vi.advanceTimersByTimeAsync(10)
    expect(transport.isTransportConnected()).toBe(true)

    const answer = {
      ok: true,
      json: async () => ({ ok: true, appVersion: FALLBACK_APP_VERSION }),
    }
    const fetchMock = vi.fn(hangingFetch)
    vi.stubGlobal('fetch', fetchMock)

    getWs(0).close()
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValue(answer as never)
    await vi.advanceTimersByTimeAsync(15_000)

    expect(fetchMock.mock.calls.length).toBeGreaterThan(1)
    expect(MockWebSocket.instances.length).toBe(2)
    expect(transport.isTransportConnected()).toBe(true)
  })

  it('does not send a queued command after it timed out (#64)', async () => {
    // A read that already failed must not run later, and a write must not
    // run twice (the caller's retry is the second run).
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(hangingFetch))
    const transport = await loadTransportModule()
    transport.connectTransport()
    await vi.advanceTimersByTimeAsync(10)

    const failed = transport.invoke('get_session', { sessionId: 's1' })
    const caught = failed.catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(String(await caught)).toContain('timed out')

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    )
    await vi.advanceTimersByTimeAsync(31_000)
    const ws = MockWebSocket.instances.at(-1)
    expect(ws?.readyState).toBe(MockWebSocket.OPEN)
    const sent = (ws?.send.mock.calls ?? []).map(([data]) => String(data))
    expect(sent.some(data => data.includes('get_session'))).toBe(false)
  })

  it('notifies established disconnect listeners synchronously', async () => {
    const transport = await loadTransportModule()
    const onDisconnect = vi.fn()

    transport.onEstablishedWsDisconnect(onDisconnect)
    transport.connectTransport()
    await flushAsync()

    getWs(0).close()

    expect(onDisconnect).toHaveBeenCalledOnce()
    // Let the browser transport finish its reconnect here. Left pending, its
    // retry timer fires in the next test and opens a socket there.
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(2))
    await waitFor(() => expect(transport.isTransportConnected()).toBe(true))
  })
})
