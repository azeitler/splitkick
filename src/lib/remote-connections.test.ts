import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addRemoteConnection,
  clearConnectionSwitch,
  connectionLink,
  getActiveConnectionId,
  getActiveRemoteConnection,
  getRemoteConnections,
  isConnectionSwitchPending,
  markConnectionSwitch,
  parseConnectionLink,
  parseRemoteConnectionInput,
  removeRemoteConnection,
  selectConnection,
  updateRemoteConnection,
  useActiveRemoteConnection,
  withTokenFromUrl,
} from './remote-connections'

const tauriInvoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauriInvoke }))

describe('remote connections', () => {
  beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    // The list lives in module state: drop what an earlier test added.
    for (const connection of getRemoteConnections()) {
      await removeRemoteConnection(connection.id)
    }
    selectConnection('local')
  })

  it('extracts a token from a complete Web Access URL', () => {
    expect(
      parseRemoteConnectionInput('https://jean.example.com/?token=secret', '')
    ).toEqual({ url: 'https://jean.example.com', token: 'secret' })
  })

  it('accepts a separate token and normalizes the URL', () => {
    expect(
      parseRemoteConnectionInput('http://server.local:3456///', ' token ')
    ).toEqual({ url: 'http://server.local:3456', token: 'token' })
  })

  it('moves token= from a pasted link into the token field', () => {
    expect(
      withTokenFromUrl('https://jean.example.com/?token=secret', 'old')
    ).toEqual({ url: 'https://jean.example.com/', token: 'secret' })
    expect(
      withTokenFromUrl('https://jean.example.com/?a=1&token=secret', '')
    ).toEqual({ url: 'https://jean.example.com/?a=1', token: 'secret' })
  })

  it('keeps typed text and the current token when there is no token', () => {
    expect(withTokenFromUrl('https://jean.exa', 'tok')).toEqual({
      url: 'https://jean.exa',
      token: 'tok',
    })
    expect(withTokenFromUrl('jean.example', 'tok')).toEqual({
      url: 'jean.example',
      token: 'tok',
    })
  })

  it('round-trips a splitkick://connect link', () => {
    const link = connectionLink('http://mac-2:3456', 'se cret', 'mac-2')
    expect(link).toBe(
      'splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=se%20cret&name=mac-2'
    )
    expect(parseConnectionLink(link)).toEqual({
      name: 'mac-2',
      url: 'http://mac-2:3456',
      token: 'se cret',
    })
  })

  it('adds color without # and group to a connect link (#167)', () => {
    const link = connectionLink('http://mac-2:3456', 'tok', 'Mac 2', {
      color: '#3b82f6',
      group: '  Home Office ',
    })
    expect(link).toBe(
      'splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=Mac%202&color=3B82F6&group=Home%20Office'
    )
    expect(link).not.toContain('#')
    expect(link).not.toContain('%23')
    // The add form shows them until the server answers (#187).
    expect(parseConnectionLink(link)).toEqual({
      name: 'Mac 2',
      url: 'http://mac-2:3456',
      token: 'tok',
      instance: { color: '#3B82F6', group: 'Home Office', icon: null },
    })
    expect(new URL(link).searchParams.get('group')).toBe('Home Office')
  })

  it('adds a Lucide icon name to a connect link', () => {
    expect(
      connectionLink('http://mac-2:3456', 'tok', 'Mac 2', {
        color: '#3B82F6',
        group: 'Office',
        icon: 'building-2',
      })
    ).toBe(
      'splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=Mac%202&color=3B82F6&group=Office&icon=building-2'
    )
  })

  it('leaves out an empty or invalid color and an empty group', () => {
    const plain =
      'splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=Mac%202'
    expect(connectionLink('http://mac-2:3456', 'tok', 'Mac 2')).toBe(plain)
    expect(
      connectionLink('http://mac-2:3456', 'tok', 'Mac 2', {
        color: null,
        group: '   ',
      })
    ).toBe(plain)
    expect(
      connectionLink('http://mac-2:3456', 'tok', 'Mac 2', { color: 'red' })
    ).toBe(plain)
    for (const icon of [null, '', 'Server', 'a b', 'x--y']) {
      expect(
        connectionLink('http://mac-2:3456', 'tok', 'Mac 2', { icon })
      ).toBe(plain)
    }
  })

  it('keeps a literal + in a connect link value', () => {
    const link = connectionLink('http://mac-2:3456', 'a+b', 'C++ box')
    expect(link).toContain('token=a%2Bb&name=C%2B%2B%20box')
    expect(parseConnectionLink(link)).toMatchObject({
      token: 'a+b',
      name: 'C++ box',
    })
  })

  it('reads a token inside the url parameter of a connect link', () => {
    expect(
      parseConnectionLink(
        'splitkick://connect?url=' +
          encodeURIComponent('https://jean.example.com/?token=abc')
      )
    ).toEqual({ name: '', url: 'https://jean.example.com/', token: 'abc' })
  })

  it('ignores links that are not connect links', () => {
    expect(parseConnectionLink('splitkick://session/abc')).toBeNull()
    expect(parseConnectionLink('splitkick://connect')).toBeNull()
    expect(parseConnectionLink('not a link')).toBeNull()
  })

  it('rejects unsupported URL schemes', () => {
    expect(() => parseRemoteConnectionInput('ftp://server', 'token')).toThrow(
      'HTTP or HTTPS'
    )
  })

  it('persists CRUD operations and the active selection', async () => {
    const remote = await addRemoteConnection({
      name: 'Build server',
      url: 'https://jean.example.com?token=first',
      token: '',
    })

    expect(getRemoteConnections()).toEqual([remote])

    selectConnection(remote.id)
    expect(getActiveConnectionId()).toBe(remote.id)
    expect(getActiveRemoteConnection()).toEqual(remote)

    const updated = await updateRemoteConnection(remote.id, {
      name: 'Production',
      url: remote.url,
      token: 'second',
    })
    expect(getRemoteConnections()).toEqual([updated])

    await removeRemoteConnection(remote.id)
    expect(getRemoteConnections()).toEqual([])
    expect(getActiveConnectionId()).toBe('local')
  })

  it('marks an intentional switch so unload cleanup can be skipped', () => {
    markConnectionSwitch()
    expect(isConnectionSwitchPending()).toBe(true)

    clearConnectionSwitch()
    expect(isConnectionSwitchPending()).toBe(false)
  })

  it('persists optional SSH fields for remote editor open', async () => {
    const remote = await addRemoteConnection({
      name: 'Build server',
      url: 'https://jean.example.com?token=first',
      token: '',
      sshUser: 'ubuntu',
      sshHost: '192.168.1.50',
      sshPort: 2222,
    })

    expect(remote).toMatchObject({
      sshUser: 'ubuntu',
      sshHost: '192.168.1.50',
      sshPort: 2222,
    })
    expect(getRemoteConnections()[0]).toMatchObject({
      sshUser: 'ubuntu',
      sshHost: '192.168.1.50',
      sshPort: 2222,
    })

    const updated = await updateRemoteConnection(remote.id, {
      name: remote.name,
      url: remote.url,
      token: 'second',
      sshUser: 'deploy',
      sshHost: '192.168.1.50',
      sshPort: 22,
    })
    expect(updated.sshUser).toBe('deploy')
    // Default SSH port is not stored.
    expect(updated.sshPort).toBeUndefined()
  })

  it('reads color, group and icon from a connect link, and drops bad ones (#187)', () => {
    expect(
      parseConnectionLink(
        'splitkick://connect?url=https%3A%2F%2Fbox.example&color=22c55e&group=Office&icon=building-2'
      )?.instance
    ).toEqual({ color: '#22C55E', group: 'Office', icon: 'building-2' })
    expect(
      parseConnectionLink(
        'splitkick://connect?url=https%3A%2F%2Fbox.example&color=nope&icon=Bad%20Icon'
      )
    ).not.toHaveProperty('instance')
  })

  it('saves a style override, and removes it when the form sends none (#187)', async () => {
    const remote = await addRemoteConnection({
      name: 'Build server',
      url: 'https://jean.example.com',
      token: 't',
      styleOverride: { color: '#3b82f6', group: ' Office ', icon: 'server' },
    })
    expect(remote.styleOverride).toEqual({
      color: '#3B82F6',
      group: 'Office',
      icon: 'server',
    })
    expect(getRemoteConnections()[0]?.styleOverride).toEqual(
      remote.styleOverride
    )

    const reset = await updateRemoteConnection(remote.id, {
      name: remote.name,
      url: remote.url,
      token: 't',
    })
    expect(reset).not.toHaveProperty('styleOverride')
  })

  it('tracks the active remote connection reactively', async () => {
    const remote = await addRemoteConnection({
      name: 'Build server',
      url: 'https://jean.example.com',
      token: 'secret',
    })

    const { result } = renderHook(() => useActiveRemoteConnection())
    expect(result.current).toBeNull()

    act(() => selectConnection(remote.id))
    expect(result.current).toEqual(remote)

    await act(() => removeRemoteConnection(remote.id))
    expect(result.current).toBeNull()
  })
})

/**
 * The module reads the URL and the window label while it loads, so every case
 * needs a fresh import against a prepared `window`.
 */
describe('connection windows', () => {
  interface Internals {
    invoke?: () => void
    metadata?: { currentWindow?: { label?: string } }
  }

  // The shared test setup stubs localStorage with a getter that always
  // returns null. These cases turn on real storage behaviour.
  const store = new Map<string, string>()
  // The desktop backend's list, as `get_remote_connection_secrets` returns it.
  type Row = Record<string, unknown> & { id: string }
  interface Args {
    connections?: Row[]
    connection?: Row
    id?: string
  }
  let backend: Row[] = []

  beforeEach(() => {
    store.clear()
    tauriInvoke.mockReset()
    tauriInvoke.mockImplementation(
      async (command: string, payload?: { command?: string; args?: Args }) => {
        if (command === 'get_remote_connection_secrets') return backend
        if (command !== 'dispatch_core_command') throw new Error(command)
        const core = payload?.command
        const args = payload?.args ?? {}
        if (core === 'import_remote_connections') {
          for (const item of args.connections ?? []) {
            if (!backend.some(row => row.id === item.id)) backend.push(item)
          }
          return backend
        }
        if (core === 'save_remote_connection') {
          const saved = args.connection as Row
          backend = [...backend.filter(row => row.id !== saved.id), saved]
          return { ...saved, token: undefined, hasToken: true }
        }
        if (core === 'remove_remote_connection') {
          backend = backend.filter(row => row.id !== args.id)
          return null
        }
        throw new Error(String(core))
      }
    )
    vi.mocked(localStorage.getItem).mockImplementation(
      key => store.get(key) ?? null
    )
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
      store.set(key, value)
    })
    vi.mocked(localStorage.removeItem).mockImplementation(key => {
      store.delete(key)
    })
  })

  async function importPinned({
    search = '',
    label,
    native = true,
    saved,
    connections,
  }: {
    search?: string
    label?: string
    native?: boolean
    saved?: string
    connections?: { id: string; name: string; url: string; token: string }[]
  }) {
    vi.resetModules()
    backend = connections ? [...connections] : []
    store.clear()
    window.history.replaceState({}, '', `/${search}`)
    // Web Access keeps its list in localStorage; the desktop shell in its
    // backend (issue #94).
    if (connections && !native) {
      store.set('jean-remote-connections', JSON.stringify(connections))
    }
    if (saved) store.set('jean-active-connection', saved)

    const internals: Internals | undefined = native
      ? {
          invoke: () => undefined,
          metadata: { currentWindow: { label: label ?? 'main' } },
        }
      : undefined
    ;(
      window as unknown as { __TAURI_INTERNALS__?: Internals }
    ).__TAURI_INTERNALS__ = internals

    const mod = await import('./remote-connections')
    await mod.hydrateRemoteConnections()
    return mod
  }

  const REMOTE = {
    id: 'remote-1',
    name: 'Build server',
    url: 'https://build.example.com',
    token: 'build-token',
  }

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: Internals })
      .__TAURI_INTERNALS__
    window.history.replaceState({}, '', '/')
    vi.mocked(localStorage.getItem).mockReturnValue(null)
    vi.mocked(localStorage.setItem).mockReset()
    vi.mocked(localStorage.removeItem).mockReset()
  })

  it('pins the window to the connection in the URL', async () => {
    const mod = await importPinned({
      search: '?connection=remote-1',
      label: 'remote-remote-1',
      connections: [REMOTE],
    })

    expect(mod.isConnectionWindow()).toBe(true)
    expect(mod.getActiveConnectionId()).toBe('remote-1')
    expect(mod.getActiveRemoteConnection()?.url).toBe(REMOTE.url)
  })

  it('falls back to the window label when the query string is gone', async () => {
    const mod = await importPinned({
      label: 'remote-remote-1',
      connections: [REMOTE],
    })

    expect(mod.isConnectionWindow()).toBe(true)
    expect(mod.getActiveConnectionId()).toBe('remote-1')
  })

  it('keeps the pin when the connection was deleted', async () => {
    // Falling back to local here would let a remote window drive this machine.
    // App.tsx closes the window instead.
    const mod = await importPinned({ search: '?connection=remote-1' })

    expect(mod.isConnectionWindow()).toBe(true)
    expect(mod.getActiveConnectionId()).toBe('remote-1')
    expect(mod.getActiveRemoteConnection()).toBeNull()
  })

  it('never lets a connection window rewrite the shared active id', async () => {
    const mod = await importPinned({
      search: '?connection=remote-1',
      connections: [REMOTE],
    })

    mod.selectConnection('local')

    expect(mod.getActiveConnectionId()).toBe('remote-1')
    expect(localStorage.getItem('jean-active-connection')).toBeNull()
  })

  it('keeps the desktop main window on the local backend', async () => {
    const mod = await importPinned({ saved: 'remote-1', connections: [REMOTE] })

    expect(mod.isConnectionWindow()).toBe(false)
    expect(mod.getActiveConnectionId()).toBe('local')
  })

  it('still swaps the connection in place in Web Access', async () => {
    const mod = await importPinned({
      native: false,
      saved: 'remote-1',
      connections: [REMOTE],
    })

    expect(mod.isConnectionWindow()).toBe(false)
    expect(mod.getActiveConnectionId()).toBe('remote-1')
  })

  it('hands back the previously active remote once, then forgets it', async () => {
    const mod = await importPinned({ saved: 'remote-1', connections: [REMOTE] })

    expect(mod.takeMigratedRemoteConnectionId()).toBe('remote-1')
    expect(mod.takeMigratedRemoteConnectionId()).toBeNull()
    expect(localStorage.getItem('jean-active-connection')).toBeNull()
  })

  it('moves a localStorage list into the backend once, then drops it', async () => {
    vi.resetModules()
    backend = []
    store.set('jean-remote-connections', JSON.stringify([REMOTE]))
    ;(
      window as unknown as { __TAURI_INTERNALS__?: Internals }
    ).__TAURI_INTERNALS__ = {
      invoke: () => undefined,
      metadata: { currentWindow: { label: 'main' } },
    }
    const mod = await import('./remote-connections')
    expect(mod.getRemoteConnections()).toEqual([])

    await mod.hydrateRemoteConnections()

    expect(tauriInvoke).toHaveBeenCalledWith('dispatch_core_command', {
      command: 'import_remote_connections',
      args: {
        connections: [
          expect.objectContaining({ id: 'remote-1', token: 'build-token' }),
        ],
      },
    })
    expect(store.has('jean-remote-connections')).toBe(false)
    expect(mod.getRemoteConnections()).toEqual([REMOTE])

    // A second start finds nothing to move.
    tauriInvoke.mockClear()
    await mod.hydrateRemoteConnections()
    expect(tauriInvoke).toHaveBeenCalledTimes(1)
    expect(tauriInvoke).toHaveBeenCalledWith('get_remote_connection_secrets')
  })

  it('keeps the old list when the move fails', async () => {
    vi.resetModules()
    store.set('jean-remote-connections', JSON.stringify([REMOTE]))
    ;(
      window as unknown as { __TAURI_INTERNALS__?: Internals }
    ).__TAURI_INTERNALS__ = { invoke: () => undefined }
    tauriInvoke.mockRejectedValue(new Error('Unknown command'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const mod = await import('./remote-connections')

    await mod.hydrateRemoteConnections()

    expect(store.has('jean-remote-connections')).toBe(true)
    expect(mod.getRemoteConnections()).toEqual([REMOTE])
    warn.mockRestore()
  })

  it('writes desktop connections to the backend, never to localStorage', async () => {
    const mod = await importPinned({})

    const added = await mod.addRemoteConnection({
      name: 'mac-2',
      url: 'http://mac-2.tail1234.ts.net:3460',
      token: 'secret-token',
    })
    expect(backend).toEqual([
      expect.objectContaining({ id: added.id, token: 'secret-token' }),
    ])
    expect(mod.getRemoteConnections()).toEqual([added])

    await mod.updateRemoteConnection(added.id, {
      name: 'mac-2',
      url: added.url,
      token: 'new-token',
    })
    expect(backend[0]).toMatchObject({ token: 'new-token' })

    await mod.removeRemoteConnection(added.id)
    expect(backend).toEqual([])
    expect(mod.getRemoteConnections()).toEqual([])
    expect(store.has('jean-remote-connections')).toBe(false)
  })

  it('has nothing to migrate in a connection window', async () => {
    const mod = await importPinned({
      search: '?connection=remote-1',
      saved: 'remote-1',
      connections: [REMOTE],
    })

    expect(mod.takeMigratedRemoteConnectionId()).toBeNull()
    // The main window still needs to read it.
    expect(localStorage.getItem('jean-active-connection')).toBe('remote-1')
  })
})

describe('server URL matching (#190)', () => {
  it('normalizes like normalize_server_url in onepassword.rs', async () => {
    const { normalizeServerUrl } = await import('./remote-connections')
    expect(normalizeServerUrl(' HTTP://Box.tail1234.ts.net:80/ ')).toBe(
      'http://box.tail1234.ts.net'
    )
    expect(
      normalizeServerUrl('https://box.tail1234.ts.net/app/?token=x#y')
    ).toBe('https://box.tail1234.ts.net/app')
    expect(normalizeServerUrl('http://192.168.1.20:3456')).toBe(
      'http://192.168.1.20:3456'
    )
    expect(normalizeServerUrl('splitkick://connect?url=x')).toBeNull()
    expect(normalizeServerUrl('not a url')).toBeNull()
  })

  it('finds the saved connection for any of the URLs', async () => {
    const { findConnectionForUrls } = await import('./remote-connections')
    const saved = [
      { id: 'r1', name: 'Box', url: 'https://box.tail1234.ts.net', token: '' },
    ]
    expect(
      findConnectionForUrls(
        ['http://10.0.0.9:1', 'https://box.tail1234.ts.net/'],
        saved
      )?.id
    ).toBe('r1')
    expect(findConnectionForUrls(['http://10.0.0.9:1'], saved)).toBeNull()
    expect(findConnectionForUrls([], saved)).toBeNull()
  })
})
