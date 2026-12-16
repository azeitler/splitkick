import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@/store/ui-store'
import { RemoteConnectionsDialog } from './RemoteConnectionsDialog'
import type * as RemoteConnectionsModule from '@/lib/remote-connections'

const remoteInstall = vi.hoisted(() => ({ enabled: true }))
vi.mock('@/lib/remote-install', () => ({
  get REMOTE_INSTALL_ENABLED() {
    return remoteInstall.enabled
  },
}))

const {
  addRemoteConnection,
  selectConnection,
  fetchRemoteServerInfo,
  getLocalJeanVersion,
  warnRemoteVersionMismatch,
  invoke,
  isNativeApp,
  isLocalBackend,
  listenLocal,
  listenMenu,
  removeRemoteConnection,
  connections,
  windowState,
  toastMock,
} = vi.hoisted(() => ({
  isLocalBackend: vi.fn(() => false),
  toastMock: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
  listenMenu: vi.fn(async (_event: string, _handler: () => void) => () => {
    // no-op unsubscribe
  }),
  // The connection this window drives; `connectionWindow` marks a remote window.
  windowState: { activeId: 'local', connectionWindow: false },
  addRemoteConnection: vi.fn(
    async (): Promise<{ id: string }> => ({ id: 'remote-1' })
  ),
  removeRemoteConnection: vi.fn(async () => undefined),
  connections: {
    list: [] as { id: string; name: string; url: string; token: string }[],
  },
  selectConnection: vi.fn(),
  fetchRemoteServerInfo: vi.fn(async () => ({
    ok: true,
    appVersion: '0.1.69',
    webBuildId: '0.1.69-test',
  })),
  getLocalJeanVersion: vi.fn(() => '0.1.69'),
  warnRemoteVersionMismatch: vi.fn(() => false),
  invoke: vi.fn(),
  isNativeApp: vi.fn(() => false),
  listenLocal: vi.fn(async () => () => {
    // no-op unsubscribe
  }),
}))

vi.mock('@/lib/remote-connections', async importOriginal => ({
  findConnectionForUrls: (
    await importOriginal<typeof RemoteConnectionsModule>()
  ).findConnectionForUrls,
  parseConnectionLink: (link: string) => {
    const parsed = new URL(link)
    if (parsed.host !== 'connect') return null
    return {
      name: parsed.searchParams.get('name') ?? '',
      url: parsed.searchParams.get('url') ?? '',
      token: parsed.searchParams.get('token') ?? '',
    }
  },
  withTokenFromUrl: (rawUrl: string, currentToken: string) => {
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
  },
  getRemoteConnections: () => [],
  LOCAL_CONNECTION_ID: 'local',
  addRemoteConnection,
  getActiveConnectionId: () => windowState.activeId,
  isConnectionWindow: () => windowState.connectionWindow,
  removeRemoteConnection,
  markConnectionSwitch: vi.fn(),
  parseOptionalSshPort: (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const port = Number(trimmed)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('SSH port must be an integer between 1 and 65535.')
    }
    return port
  },
  parseRemoteConnectionInput: (url: string, token: string) => {
    const parsed = new URL(url)
    const resolvedToken =
      token.trim() || parsed.searchParams.get('token')?.trim() || ''
    parsed.search = ''
    return {
      url: parsed.toString().replace(/\/$/, ''),
      token: resolvedToken,
    }
  },
  selectConnection,
  updateRemoteConnection: vi.fn(),
  useRemoteConnections: () => connections.list,
}))

vi.mock('@/lib/remote-version', () => ({
  checkRemoteVersionCompatibility: (remote: string | null | undefined) => ({
    compatible: !remote || remote === '0.1.69',
    localVersion: '0.1.69',
    remoteVersion: remote ?? null,
    message: remote
      ? `This Jean app is v0.1.69, but the remote server is v${remote}.`
      : undefined,
  }),
  fetchRemoteServerInfo,
  formatJeanVersionLabel: (version: string | null | undefined) =>
    version ? `v${version.replace(/^v/, '')}` : 'version unknown',
  formatRemoteServerLabel: ({
    appVersion,
  }: {
    appVersion: string | null | undefined
  }) => (appVersion ? `v${appVersion.replace(/^v/, '')}` : 'version unknown'),
  getLocalJeanVersion,
  warnRemoteVersionMismatch,
}))

const clientPlatform = vi.hoisted(() => ({ mac: true }))
vi.mock('@/lib/platform', async importOriginal => ({
  ...(await importOriginal<object>()),
  get isClientMacOS() {
    return clientPlatform.mac
  },
}))

vi.mock('@/lib/environment', () => ({
  isNativeApp: () => isNativeApp(),
  isLocalBackend: () => isLocalBackend(),
}))

vi.mock('sonner', async importOriginal => ({
  ...(await importOriginal<object>()),
  toast: toastMock,
}))

vi.mock('@/lib/transport', () => ({
  invoke,
  listenLocal,
  listenMenu,
}))

/** "Add server" (sidebar, link): the dialog's add form. */
function openAdd() {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('open-remote-connections', { detail: { add: true } })
    )
  })
}

describe('RemoteConnectionsDialog', () => {
  beforeEach(() => {
    remoteInstall.enabled = true
    vi.clearAllMocks()
    invoke.mockReset()
    fetchRemoteServerInfo.mockResolvedValue({
      ok: true,
      appVersion: '0.1.69',
      webBuildId: '0.1.69-test',
    })
    warnRemoteVersionMismatch.mockReturnValue(false)
    isNativeApp.mockReturnValue(false)
    isLocalBackend.mockReturnValue(false)
    connections.list = []
    windowState.activeId = 'local'
    windowState.connectionWindow = false
    clientPlatform.mac = true
  })

  it('fills the token field from a pasted link with token=', () => {
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()

    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })

    expect(screen.getByLabelText('Web Access URL')).toHaveValue(
      'https://jean.example.com/'
    )
    expect(screen.getByLabelText('Access token')).toHaveValue('secret')
  })

  describe('in a connection window', () => {
    beforeEach(() => {
      isNativeApp.mockReturnValue(true)
      invoke.mockResolvedValue([])
      windowState.activeId = 'remote-a'
      windowState.connectionWindow = true
      connections.list = [
        {
          id: 'remote-a',
          name: 'Build box',
          url: 'https://a.example.com',
          token: 't',
        },
        {
          id: 'remote-b',
          name: 'Other box',
          url: 'https://b.example.com',
          token: 't',
        },
      ]
    })

    it('shows only the server of this window', async () => {
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )

      expect(
        screen.getByText('This window is connected to Build box.')
      ).toBeInTheDocument()
      const row = await screen.findByTestId('sidebar-server-row-remote-a')
      expect(row).toHaveTextContent('a.example.com')
      expect(screen.queryByTestId('sidebar-server-row-local')).toBeNull()
      expect(screen.queryByTestId('sidebar-server-row-remote-b')).toBeNull()

      // The button edits this window's connection (no Servers tab here).
      fireEvent.click(
        within(row).getByRole('button', { name: 'Details of Build box' })
      )
      expect(screen.getByLabelText('Web Access URL')).toHaveValue(
        'https://a.example.com'
      )
    })

    it('the row of this window only closes the dialog', async () => {
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      const row = await screen.findByTestId('sidebar-server-row-remote-a')
      fireEvent.click(within(row).getAllByRole('button')[0] as HTMLElement)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(invoke).not.toHaveBeenCalledWith(
        'open_connection_window',
        expect.anything()
      )
    })

    it('hands list management to the main window', async () => {
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      fireEvent.click(screen.getByRole('button', { name: 'Manage Servers' }))

      await waitFor(() => {
        expect(invoke).toHaveBeenCalledWith('focus_main_window', {
          openConnections: true,
        })
      })
      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: 'Manage Servers' })
        ).not.toBeInTheDocument()
      })
      // A connection window does not listen for the main window's request.
      expect(listenMenu).not.toHaveBeenCalled()
    })
  })

  it('opens the add form for the Servers tab', async () => {
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} showTrigger={false} />)
    act(() => {
      window.dispatchEvent(
        new CustomEvent('open-remote-connections', { detail: { add: true } })
      )
    })
    expect(await screen.findByLabelText('Access token')).toBeInTheDocument()
  })

  it('the footer button lists the servers as in the sidebar, with Manage Servers (#187)', async () => {
    isNativeApp.mockReturnValue(true)
    invoke.mockResolvedValue([])
    connections.list = [
      {
        id: 'remote-1',
        name: 'Acme box',
        url: 'https://box.example',
        token: 't',
      },
    ]
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    expect(
      await screen.findByTestId('sidebar-server-row-remote-1')
    ).toHaveTextContent('Acme box')
    expect(screen.getByTestId('sidebar-server-row-local')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add remote' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Manage Servers' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useUIStore.getState().activeServerId).toBe('local')
  })

  describe('a row and its button', () => {
    beforeEach(() => {
      isNativeApp.mockReturnValue(true)
      invoke.mockResolvedValue([])
      connections.list = [
        {
          id: 'remote-1',
          name: 'Acme box',
          url: 'https://box.example',
          token: 't',
        },
      ]
    })

    it('a row connects to that server and closes the dialog', async () => {
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      const row = await screen.findByTestId('sidebar-server-row-remote-1')
      fireEvent.click(within(row).getAllByRole('button')[0] as HTMLElement)
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('open_connection_window', {
          connectionId: 'remote-1',
          title: null,
        })
      )
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('Enter on a focused row connects', async () => {
      const user = userEvent.setup()
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      await user.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      const row = await screen.findByTestId('sidebar-server-row-remote-1')
      ;(within(row).getAllByRole('button')[0] as HTMLElement).focus()
      await user.keyboard('{Enter}')
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('open_connection_window', {
          connectionId: 'remote-1',
          title: null,
        })
      )
    })

    it('shows a failed connect and keeps the dialog open', async () => {
      invoke.mockImplementation(async (command: string) => {
        if (command === 'open_connection_window') throw new Error('no window')
        return []
      })
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      const row = await screen.findByTestId('sidebar-server-row-remote-1')
      fireEvent.click(within(row).getAllByRole('button')[0] as HTMLElement)
      expect(await screen.findByText('no window')).toBeInTheDocument()
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('the button opens the server details in the Servers tab', async () => {
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      const row = await screen.findByTestId('sidebar-server-row-remote-1')
      expect(within(row).queryByTestId('server-connect-remote-1')).toBeNull()
      fireEvent.click(
        within(row).getByRole('button', { name: 'Details of Acme box' })
      )
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(useUIStore.getState().activeServerId).toBe('remote-1')
      expect(invoke).not.toHaveBeenCalledWith(
        'open_connection_window',
        expect.anything()
      )
    })
  })

  it('Add server from a connect link: titled Add server, prefilled; Cancel closes it (#187)', async () => {
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} showTrigger={false} />)
    act(() => {
      window.dispatchEvent(
        new CustomEvent('open-remote-connections', {
          detail: {
            prefill: { name: 'Mac 2', url: 'http://mac-2:3456', token: 'tok' },
          },
        })
      )
    })
    expect(
      await screen.findByRole('heading', { name: 'Add server' })
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Web Access URL')).toHaveValue(
      'http://mac-2:3456'
    )
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('uses the title bar tooltip instead of the native browser tooltip', async () => {
    const user = userEvent.setup()
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: 'Server connections' })
    expect(trigger).not.toHaveAttribute('title')

    await user.hover(trigger)

    // Radix renders the tooltip twice: visible content and a11y announcement.
    const labels = await screen.findAllByText('Server connections', undefined, {
      timeout: 3000,
    })
    expect(labels.length).toBeGreaterThan(0)
  })

  it('adds and selects a remote from a complete Web Access URL', async () => {
    const reloadApp = vi.fn()
    render(<RemoteConnectionsDialog reloadApp={reloadApp} />)

    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Build server' },
    })
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    await waitFor(() => {
      expect(fetchRemoteServerInfo).toHaveBeenCalledWith(
        'https://jean.example.com',
        'secret'
      )
      expect(addRemoteConnection).toHaveBeenCalledWith({
        name: 'Build server',
        url: 'https://jean.example.com/',
        token: 'secret',
        sshUser: undefined,
        sshHost: undefined,
        sshPort: 22,
      })
      expect(selectConnection).toHaveBeenCalledWith('remote-1')
      expect(reloadApp).toHaveBeenCalled()
    })
  })

  // The desktop shell saves to its backend and the Keychain (#94); a failed
  // save must show, not leave a connection that only exists in memory.
  it('shows a failed save and does not connect', async () => {
    addRemoteConnection.mockRejectedValueOnce(
      new Error('Keychain write failed: denied')
    )
    const reloadApp = vi.fn()
    render(<RemoteConnectionsDialog reloadApp={reloadApp} />)

    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    expect(
      await screen.findByText('Keychain write failed: denied')
    ).toBeInTheDocument()
    expect(selectConnection).not.toHaveBeenCalled()
    expect(reloadApp).not.toHaveBeenCalled()
  })

  it('shows local version and still connects when remote mismatches', async () => {
    fetchRemoteServerInfo.mockResolvedValueOnce({
      ok: true,
      appVersion: '0.2.0',
      webBuildId: '0.2.0-test',
    })
    warnRemoteVersionMismatch.mockReturnValueOnce(true)

    const reloadApp = vi.fn()
    render(<RemoteConnectionsDialog reloadApp={reloadApp} />)

    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    await waitFor(() => {
      expect(warnRemoteVersionMismatch).toHaveBeenCalledWith('0.2.0')
      expect(addRemoteConnection).toHaveBeenCalled()
      expect(selectConnection).toHaveBeenCalledWith('remote-1')
      expect(reloadApp).toHaveBeenCalled()
    })
  })

  it('saves optional SSH fields when adding a remote URL', async () => {
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Build server' },
    })
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.change(screen.getByLabelText('SSH user'), {
      target: { value: 'ubuntu' },
    })
    fireEvent.change(screen.getByLabelText('SSH host'), {
      target: { value: '192.168.1.50' },
    })
    fireEvent.change(screen.getByLabelText('SSH port'), {
      target: { value: '2222' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    await waitFor(() => {
      expect(addRemoteConnection).toHaveBeenCalledWith({
        name: 'Build server',
        url: 'https://jean.example.com/',
        token: 'secret',
        sshUser: 'ubuntu',
        sshHost: '192.168.1.50',
        sshPort: 2222,
      })
    })
  })

  it('installs splitkick-server via SSH user and host in the native app', async () => {
    isNativeApp.mockReturnValue(true)
    invoke.mockResolvedValue({
      name: 'build-box',
      url: 'http://192.168.1.50:3460',
      token: 'tok-abc',
      alreadyInstalled: false,
      installMode: 'system',
      ready: true,
      log: 'ok',
    })
    const reloadApp = vi.fn()

    render(<RemoteConnectionsDialog reloadApp={reloadApp} />)

    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()

    expect(
      screen.getByRole('tab', { name: /Install via SSH/i })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('tab', { name: /Existing URL/i })
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'build-box' },
    })
    fireEvent.change(screen.getByLabelText('SSH user'), {
      target: { value: 'ubuntu' },
    })
    fireEvent.change(screen.getByLabelText('Host / IP'), {
      target: { value: '192.168.1.50' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Install & Connect/i }))

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('install_remote_jean_server', {
        name: 'build-box',
        user: 'ubuntu',
        host: '192.168.1.50',
        sshPort: 22,
        jeanPort: 3460,
        userInstall: null,
      })
    })

    await waitFor(() => {
      expect(addRemoteConnection).toHaveBeenCalledWith({
        name: 'build-box',
        url: 'http://192.168.1.50:3460',
        token: 'tok-abc',
        sshUser: 'ubuntu',
        sshHost: '192.168.1.50',
        sshPort: 22,
      })
    })

    // The native shell gives the new remote its own window instead of
    // reloading this one.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('open_connection_window', {
        connectionId: 'remote-1',
        title: null,
      })
    })
    expect(selectConnection).not.toHaveBeenCalled()
    expect(reloadApp).not.toHaveBeenCalled()

    // The dialog gets out of the way once the window is on its way.
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('can switch from install mode to existing URL mode', async () => {
    isNativeApp.mockReturnValue(true)
    invoke.mockResolvedValue([])
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    // Opening the dialog asks which connections already have a window.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('list_connection_windows')
    })
    openAdd()
    fireEvent.click(screen.getByRole('tab', { name: /Existing URL/i }))

    expect(screen.getByLabelText('Web Access URL')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Save & Connect' })
    ).toBeInTheDocument()
  })

  describe('plain HTTP to a domain name on macOS (issue #166)', () => {
    const ATS = /macOS blocks unencrypted HTTP to domain names/

    const openUrlForm = async (url: string) => {
      remoteInstall.enabled = false
      invoke.mockResolvedValue([])
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      openAdd()
      fireEvent.change(screen.getByLabelText('Web Access URL'), {
        target: { value: url },
      })
    }

    it('warns in the native macOS app and still lets the user save', async () => {
      isNativeApp.mockReturnValue(true)
      await openUrlForm('http://box.tail1234.ts.net:3460/?token=secret')

      expect(screen.getByRole('alert')).toHaveTextContent(ATS)
      expect(screen.getByRole('alert')).toHaveTextContent(
        'tailscale serve --bg 3460'
      )
      fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))
      await waitFor(() =>
        expect(addRemoteConnection).toHaveBeenCalledWith(
          expect.objectContaining({ url: 'http://box.tail1234.ts.net:3460/' })
        )
      )
    })

    it.each([
      'https://box.tail1234.ts.net',
      'http://100.64.1.2:3460',
      'http://box:3460',
      'http://box.local:3460',
    ])('does not warn for %s', async url => {
      isNativeApp.mockReturnValue(true)
      await openUrlForm(url)
      expect(screen.queryByText(ATS)).not.toBeInTheDocument()
    })

    it('does not warn on Windows or Linux', async () => {
      isNativeApp.mockReturnValue(true)
      clientPlatform.mac = false
      await openUrlForm('http://box.tail1234.ts.net:3460')
      expect(screen.queryByText(ATS)).not.toBeInTheDocument()
    })

    it('does not warn in web access', async () => {
      await openUrlForm('http://box.tail1234.ts.net:3460')
      expect(screen.queryByText(ATS)).not.toBeInTheDocument()
    })
  })

  it('offers only an existing URL while remote install is off', async () => {
    remoteInstall.enabled = false
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Server connections' }))
    openAdd()
    expect(screen.queryByText('Install via SSH')).toBeNull()
    expect(screen.queryByText('Install & Connect')).toBeNull()
  })

  it('opens the edit form without its button (connection recovery screen)', async () => {
    connections.list = [
      { id: 'remote-1', name: 'Lab', url: 'https://lab.example', token: 'tok' },
    ]
    render(<RemoteConnectionsDialog reloadApp={vi.fn()} showTrigger={false} />)
    expect(
      screen.queryByRole('button', { name: 'Server connections' })
    ).toBeNull()

    act(() => {
      window.dispatchEvent(
        new CustomEvent('open-remote-connections', {
          detail: { id: 'remote-1' },
        })
      )
    })

    expect(await screen.findByDisplayValue('Lab')).toBeInTheDocument()
    expect(screen.getByDisplayValue('https://lab.example')).toBeInTheDocument()
  })

  describe('From 1Password', () => {
    const TOKEN = 'SECRET-TOKEN-123'
    const ITEMS = {
      items: [
        { id: 'aa1', title: 'Splitkick – Mac 1', vault: 'Private' },
        { id: 'bb2', title: 'Splitkick – Mac 2', vault: 'Private' },
      ],
      notes: [],
    }
    const ONE_URL = {
      name: 'Mac 1',
      urls: [{ label: 'Web Access', href: 'http://192.168.1.20:3456' }],
      token: TOKEN,
    }

    /** Route `invoke` like the backend; an Error value makes the call fail
     * with its message as a string, like a Tauri command error. */
    function backend(answers: Record<string, unknown>) {
      invoke.mockImplementation(async (command: string) => {
        if (command in answers) {
          const answer = answers[command]
          if (answer instanceof Error) throw answer.message
          return answer
        }
        if (command === 'list_connection_windows') return []
        return null
      })
    }

    async function openFromOnePassword() {
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      openAdd()
      fireEvent.click(
        await screen.findByRole('tab', { name: /From 1Password/i })
      )
    }

    beforeEach(() => {
      remoteInstall.enabled = false
      isNativeApp.mockReturnValue(true)
      isLocalBackend.mockReturnValue(true)
    })

    it('is offered only with op and a local backend', async () => {
      backend({ get_onepassword_status: { installed: false } })
      const first = render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      openAdd()
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('get_onepassword_status')
      )
      expect(screen.queryByRole('tab', { name: /From 1Password/i })).toBeNull()
      first.unmount()

      // A remote window or a browser: someone else's 1Password, never asked.
      invoke.mockClear()
      isLocalBackend.mockReturnValue(false)
      backend({ get_onepassword_status: { installed: true } })
      render(<RemoteConnectionsDialog reloadApp={vi.fn()} />)
      fireEvent.click(
        screen.getByRole('button', { name: 'Server connections' })
      )
      openAdd()
      expect(screen.queryByRole('tab', { name: /From 1Password/i })).toBeNull()
      expect(invoke).not.toHaveBeenCalledWith('get_onepassword_status')
    })

    it('fills the form from the picked item and saves only on Save', async () => {
      const consoleSpies = (
        ['log', 'info', 'warn', 'error', 'debug'] as const
      ).map(method =>
        vi.spyOn(console, method).mockImplementation(() => undefined)
      )
      backend({
        get_onepassword_status: { installed: true },
        list_onepassword_connections: ITEMS,
        read_onepassword_connection: ONE_URL,
      })
      await openFromOnePassword()
      expect(
        screen.getByText(/Reads the 1Password app on this computer/)
      ).toBeInTheDocument()
      // The list call asks for no secret; only the picked item is read.
      expect(invoke).not.toHaveBeenCalledWith(
        'read_onepassword_connection',
        expect.anything()
      )
      fireEvent.click(
        await screen.findByRole('button', { name: /Splitkick – Mac 1/ })
      )

      await waitFor(() =>
        expect(screen.getByLabelText('Web Access URL')).toHaveValue(
          'http://192.168.1.20:3456'
        )
      )
      expect(invoke).toHaveBeenCalledWith('read_onepassword_connection', {
        itemId: 'aa1',
        account: null,
      })
      expect(screen.getByLabelText('Name')).toHaveValue('Mac 1')
      expect(screen.getByLabelText('Access token')).toHaveValue(TOKEN)
      expect(screen.getByText(/Filled in from 1Password/)).toBeInTheDocument()
      expect(addRemoteConnection).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))
      await waitFor(() =>
        expect(addRemoteConnection).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Mac 1',
            url: 'http://192.168.1.20:3456',
            token: TOKEN,
          })
        )
      )

      const shown = JSON.stringify([
        toastMock.mock.calls,
        toastMock.success.mock.calls,
        toastMock.error.mock.calls,
        toastMock.loading.mock.calls,
        toastMock.message.mock.calls,
        toastMock.warning.mock.calls,
        toastMock.info.mock.calls,
        ...consoleSpies.map(spy => spy.mock.calls),
      ])
      expect(shown).not.toContain(TOKEN)
      consoleSpies.forEach(spy => spy.mockRestore())
    })

    it('shows the item’s group, color and icon locked until the server answers (#189)', async () => {
      // The server does not answer yet.
      fetchRemoteServerInfo.mockReturnValue(new Promise(() => undefined))
      backend({
        get_onepassword_status: { installed: true },
        list_onepassword_connections: ITEMS,
        read_onepassword_connection: {
          ...ONE_URL,
          instance: { color: '#3B82F6', group: 'Office', icon: 'server' },
        },
      })
      await openFromOnePassword()
      fireEvent.click(
        await screen.findByRole('button', { name: /Splitkick – Mac 1/ })
      )
      await waitFor(() =>
        expect(screen.getByTestId('connection-style-group')).toHaveTextContent(
          'Office'
        )
      )
      expect(screen.getByTestId('connection-style')).toHaveAttribute(
        'data-locked',
        'true'
      )
      expect(screen.getByTestId('connection-style-color')).toHaveTextContent(
        'Blue'
      )
      expect(screen.getByTestId('connection-style-source')).toHaveTextContent(
        'From the 1Password item'
      )
    })

    it('lets the user choose a URL when the item has several', async () => {
      backend({
        get_onepassword_status: { installed: true },
        list_onepassword_connections: ITEMS,
        read_onepassword_connection: {
          ...ONE_URL,
          urls: [
            { label: 'Tailscale', href: 'https://box.tail1234.ts.net' },
            { label: 'Web Access', href: 'http://192.168.1.20:3456' },
          ],
        },
      })
      await openFromOnePassword()
      fireEvent.click(
        await screen.findByRole('button', { name: /Splitkick – Mac 1/ })
      )
      const primary = await screen.findByRole('radio', { name: /Tailscale/ })
      expect(primary).toBeChecked()
      fireEvent.click(screen.getByRole('radio', { name: /Web Access/ }))
      expect(screen.queryByLabelText('Access token')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Use this URL' }))
      expect(screen.getByLabelText('Web Access URL')).toHaveValue(
        'http://192.168.1.20:3456'
      )
      expect(addRemoteConnection).not.toHaveBeenCalled()
    })

    it.each([
      [
        'op is locked or signed out',
        {
          list_onepassword_connections: new Error(
            'You are not currently signed in. Unlock the 1Password app and turn on Settings → Developer → Integrate with 1Password CLI, or run `op signin` in a terminal.'
          ),
        },
        /not currently signed in/,
      ],
      [
        'several accounts',
        {
          list_onepassword_connections: new Error(
            'multiple accounts found. Several 1Password accounts are set up in the 1Password CLI.'
          ),
        },
        /Several 1Password accounts/,
      ],
      [
        'no items',
        { list_onepassword_connections: { items: [], notes: [] } },
        /No 1Password items have the tag “splitkick”/,
      ],
      [
        'an item without a URL',
        {
          list_onepassword_connections: ITEMS,
          read_onepassword_connection: new Error(
            'The 1Password item "Splitkick – Mac 1" has no URL.'
          ),
        },
        /has no URL/,
      ],
    ])('shows a message when %s', async (_case, answers, message) => {
      backend({ get_onepassword_status: { installed: true }, ...answers })
      await openFromOnePassword()
      if ('read_onepassword_connection' in answers) {
        fireEvent.click(
          await screen.findByRole('button', { name: /Splitkick – Mac 1/ })
        )
      }
      expect(await screen.findByText(message)).toBeInTheDocument()
      expect(addRemoteConnection).not.toHaveBeenCalled()
    })

    it('lists every account, marks added servers and notes a locked account (#190)', async () => {
      connections.list = [
        {
          id: 'remote-9',
          name: 'Box',
          url: 'https://box.tail1234.ts.net',
          token: TOKEN,
        },
      ]
      backend({
        get_onepassword_status: { installed: true },
        list_onepassword_connections: {
          items: [
            {
              id: 'aa1',
              title: 'Splitkick – Mac 1',
              vault: 'Vault B',
              vaultId: 'vb',
              account: 'AA',
              accountName: 'account-a.1password.com',
              urls: ['http://192.168.1.20:3456'],
            },
            {
              id: 'cc3',
              title: 'Splitkick – Box',
              vault: 'Vault C',
              vaultId: 'vc',
              account: 'AC',
              accountName: 'account-c.1password.com',
              urls: ['https://BOX.tail1234.ts.net/'],
            },
          ],
          notes: [
            'Could not read the 1Password account account-d.1password.com: 1Password app is locked.',
          ],
        },
        read_onepassword_connection: ONE_URL,
      })
      try {
        await openFromOnePassword()
        const added = await screen.findByRole('button', {
          name: /Splitkick – Box/,
        })
        expect(added).toBeDisabled()
        expect(added).toHaveTextContent('Already added')
        expect(added).toHaveAttribute(
          'title',
          'Already added as “Box”. Edit it in the server list.'
        )
        expect(added).toHaveTextContent('account-c.1password.com · Vault C')
        const fresh = screen.getByRole('button', { name: /Splitkick – Mac 1/ })
        expect(fresh).toBeEnabled()
        expect(fresh).not.toHaveTextContent('Already added')
        expect(
          screen.getByText(/account-d\.1password\.com: 1Password app is locked/)
        ).toBeInTheDocument()
        fireEvent.click(fresh)
        await waitFor(() =>
          expect(invoke).toHaveBeenCalledWith('read_onepassword_connection', {
            itemId: 'aa1',
            account: 'AA',
          })
        )
      } finally {
        connections.list = []
      }
    })

    it('tells the user when the item has no access token', async () => {
      backend({
        get_onepassword_status: { installed: true },
        list_onepassword_connections: ITEMS,
        read_onepassword_connection: { ...ONE_URL, token: null },
      })
      await openFromOnePassword()
      fireEvent.click(
        await screen.findByRole('button', { name: /Splitkick – Mac 1/ })
      )
      expect(
        await screen.findByText(/The item has no access token/)
      ).toBeInTheDocument()
      expect(screen.getByLabelText('Access token')).toHaveValue('')
    })
  })
})
