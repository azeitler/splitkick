import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteSetupStep } from './RemoteSetupStep'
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
  warnRemoteVersionMismatch,
  invoke,
  isNativeApp,
  isLocalBackend,
  listenLocal,
  markConnectionSwitch,
} = vi.hoisted(() => ({
  isLocalBackend: vi.fn(() => false),
  addRemoteConnection: vi.fn(() => ({ id: 'remote-1' })),
  selectConnection: vi.fn(),
  fetchRemoteServerInfo: vi.fn(async () => ({
    ok: true,
    appVersion: '0.1.69',
    webBuildId: '0.1.69-test',
  })),
  warnRemoteVersionMismatch: vi.fn(() => false),
  invoke: vi.fn(),
  isNativeApp: vi.fn(() => true),
  listenLocal: vi.fn(async () => () => {
    // no-op unsubscribe
  }),
  markConnectionSwitch: vi.fn(),
}))

vi.mock('@/lib/remote-connections', async importOriginal => ({
  findConnectionForUrls: (
    await importOriginal<typeof RemoteConnectionsModule>()
  ).findConnectionForUrls,
  useRemoteConnections: () => [],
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
  markConnectionSwitch,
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
}))

vi.mock('@/lib/remote-version', () => ({
  fetchRemoteServerInfo,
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

vi.mock('@/lib/transport', () => ({
  invoke,
  listenLocal,
}))

describe('RemoteSetupStep', () => {
  beforeEach(() => {
    remoteInstall.enabled = true
    vi.clearAllMocks()
    isNativeApp.mockReturnValue(true)
    isLocalBackend.mockReturnValue(false)
    clientPlatform.mac = true
    fetchRemoteServerInfo.mockResolvedValue({
      ok: true,
      appVersion: '0.1.69',
      webBuildId: '0.1.69-test',
    })
  })

  it('installs splitkick-server via SSH and connects', async () => {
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
    render(<RemoteSetupStep reloadApp={reloadApp} />)

    expect(
      screen.getByRole('tab', { name: /Install via SSH/i })
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('SSH user'), {
      target: { value: 'ubuntu' },
    })
    fireEvent.change(screen.getByLabelText('Host / IP'), {
      target: { value: '192.168.1.50' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Install & Connect/i }))

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('install_remote_jean_server', {
        name: null,
        user: 'ubuntu',
        host: '192.168.1.50',
        sshPort: 22,
        jeanPort: 3460,
        userInstall: null,
      })
      expect(addRemoteConnection).toHaveBeenCalled()
    })

    // The native shell gives the remote its own window; onboarding stays here.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('open_connection_window', {
        connectionId: 'remote-1',
        title: null,
      })
    })
    expect(selectConnection).not.toHaveBeenCalled()
    expect(reloadApp).not.toHaveBeenCalled()
  })

  it('names the connection after the server Instance Name when the name is empty', async () => {
    fetchRemoteServerInfo.mockResolvedValue({
      ok: true,
      appVersion: '0.1.69',
      webBuildId: '0.1.69-test',
      instanceName: 'Mac 2',
    } as never)
    render(<RemoteSetupStep reloadApp={vi.fn()} />)

    fireEvent.click(screen.getByRole('tab', { name: /Existing URL/i }))
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    await waitFor(() => {
      expect(addRemoteConnection).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Mac 2' })
      )
    })
  })

  it('connects with an existing Web Access URL', async () => {
    const reloadApp = vi.fn()
    render(<RemoteSetupStep reloadApp={reloadApp} />)

    fireEvent.click(screen.getByRole('tab', { name: /Existing URL/i }))
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Build server' },
    })
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    await waitFor(() => {
      expect(addRemoteConnection).toHaveBeenCalledWith({
        name: 'Build server',
        url: 'https://jean.example.com/',
        token: 'secret',
        sshUser: undefined,
        sshHost: undefined,
        sshPort: 22,
      })
    })

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('open_connection_window', {
        connectionId: 'remote-1',
        title: null,
      })
    })
    expect(selectConnection).not.toHaveBeenCalled()
    expect(reloadApp).not.toHaveBeenCalled()
  })

  it('swaps the connection in place in Web Access, which has no windows', async () => {
    isNativeApp.mockReturnValue(false)
    const reloadApp = vi.fn()
    render(<RemoteSetupStep reloadApp={reloadApp} />)

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Build server' },
    })
    fireEvent.change(screen.getByLabelText('Web Access URL'), {
      target: { value: 'https://jean.example.com/?token=secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Connect' }))

    await waitFor(() => {
      expect(selectConnection).toHaveBeenCalledWith('remote-1')
      expect(reloadApp).toHaveBeenCalled()
    })
    expect(invoke).not.toHaveBeenCalledWith(
      'open_connection_window',
      expect.anything()
    )
  })

  it('offers only an existing URL while remote install is off', () => {
    remoteInstall.enabled = false
    render(<RemoteSetupStep reloadApp={vi.fn()} />)
    expect(screen.queryByText('Install via SSH')).toBeNull()
    expect(screen.queryByText('Install & Connect')).toBeNull()
  })

  it('fills the form from a 1Password item and saves only on Save & Connect', async () => {
    remoteInstall.enabled = false
    isLocalBackend.mockReturnValue(true)
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_onepassword_status') return { installed: true }
      if (command === 'list_onepassword_connections')
        return {
          items: [{ id: 'aa1', title: 'Splitkick – Mac 1', vault: null }],
          notes: [],
        }
      if (command === 'read_onepassword_connection')
        return {
          name: 'Mac 1',
          urls: [{ label: 'Web Access', href: 'http://192.168.1.20:3456' }],
          token: 'SECRET-TOKEN-123',
        }
      return null
    })
    render(<RemoteSetupStep reloadApp={vi.fn()} />)
    fireEvent.click(await screen.findByRole('tab', { name: /From 1Password/i }))
    fireEvent.click(
      await screen.findByRole('button', { name: /Splitkick – Mac 1/ })
    )
    await waitFor(() =>
      expect(screen.getByLabelText('Web Access URL')).toHaveValue(
        'http://192.168.1.20:3456'
      )
    )
    expect(screen.getByLabelText('Access token')).toHaveValue(
      'SECRET-TOKEN-123'
    )
    expect(addRemoteConnection).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Save & Connect/i }))
    await waitFor(() =>
      expect(addRemoteConnection).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Mac 1', token: 'SECRET-TOKEN-123' })
      )
    )
  })

  it('does not offer 1Password without a local backend', async () => {
    remoteInstall.enabled = false
    invoke.mockResolvedValue({ installed: true })
    render(<RemoteSetupStep reloadApp={vi.fn()} />)
    expect(screen.queryByRole('tab', { name: /From 1Password/i })).toBeNull()
    expect(invoke).not.toHaveBeenCalledWith('get_onepassword_status')
  })

  describe('plain HTTP to a domain name on macOS (issue #166)', () => {
    const ATS = /macOS blocks unencrypted HTTP to domain names/

    const typeUrl = (url: string) => {
      remoteInstall.enabled = false
      render(<RemoteSetupStep reloadApp={vi.fn()} />)
      fireEvent.change(screen.getByLabelText('Web Access URL'), {
        target: { value: url },
      })
    }

    it('warns in the native macOS app and keeps Save enabled', () => {
      typeUrl('http://box.tail1234.ts.net:3460')
      expect(screen.getByText(ATS)).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: /Save & Connect|Connect/ })
      ).toBeEnabled()
    })

    it.each(['https://box.tail1234.ts.net', 'http://box:3460'])(
      'does not warn for %s',
      url => {
        typeUrl(url)
        expect(screen.queryByText(ATS)).not.toBeInTheDocument()
      }
    )

    it('does not warn on Windows or Linux', () => {
      clientPlatform.mac = false
      typeUrl('http://box.tail1234.ts.net:3460')
      expect(screen.queryByText(ATS)).not.toBeInTheDocument()
    })
  })
})
