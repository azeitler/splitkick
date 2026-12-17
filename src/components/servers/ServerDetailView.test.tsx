import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen } from '@/test/test-utils'
import type { InstanceInfo, ServerEntry } from '@/lib/instance-info'
import type * as InstanceInfoModule from '@/lib/instance-info'
import type * as EnvironmentModule from '@/lib/environment'
import type * as RemoteVersionModule from '@/lib/remote-version'
import type * as RemoteConnectionsModule from '@/lib/remote-connections'
import type * as ConfirmDialogModule from '@/components/ui/confirm-dialog'
import { useUIStore } from '@/store/ui-store'
import { ServerDetailView, formatUptime } from './ServerDetailView'

const info: InstanceInfo = {
  collectedAt: Math.floor(Date.now() / 1000) - 120,
  identity: {
    appVersion: '1.6.6',
    serverVersion: '1.0.0-pre.1',
    instanceName: 'Acme box',
  },
  runtime: {
    osName: 'Linux',
    osVersion: 'Ubuntu 24.04 LTS',
    arch: 'x86_64',
    hostname: 'box',
    user: 'me',
    dataDir: '/home/me/.local/share/app.splitkick.desktop',
    startedAt: Math.floor(Date.now() / 1000) - 3 * 3600,
    runMode: 'headless-systemd',
    webAccess: {
      running: true,
      port: 3460,
      bindHost: '127.0.0.1',
      localhostOnly: true,
      tokenRequired: true,
    },
    tailscale: {
      running: true,
      state: 'Running',
      dnsName: 'box.tail1234.ts.net',
      serveUrls: ['https://box.tail1234.ts.net'],
      funnel: false,
      error: null,
    },
  },
  backends: [
    {
      id: 'claude',
      label: 'Claude',
      installed: true,
      version: '2.1.0',
      path: '/usr/bin/claude',
      source: 'jean',
      authenticated: true,
      account: 'me@example.com',
      error: null,
    },
  ],
  claudeAccounts: [],
  github: {
    installed: true,
    version: '2.60.0',
    source: 'path',
    authenticated: true,
    login: 'octocat',
    error: null,
  },
  linear: { keyConfigured: false, viewer: null, error: null },
  mcpServers: [
    { name: 'acme-docs', backend: 'claude', scope: 'user', disabled: false },
  ],
  prerequisites: {
    gitVersion: '2.43.0',
    nodeVersion: '22.0.0',
    npmVersion: '10.0.0',
  },
  gitIdentity: { name: 'Me', email: 'me@example.com' },
}

const mocks = vi.hoisted(() => ({
  entries: [] as ServerEntry[],
  probe: {} as Record<string, unknown>,
  query: {} as Record<string, unknown>,
  mutate: vi.fn(),
  activateConnection: vi.fn(async () => undefined),
  addRemoteConnection: vi.fn(async (input: { name: string }) => ({
    id: 'r-new',
    ...input,
  })),
  updateRemoteConnection: vi.fn(
    async (id: string, input: Record<string, unknown>) => ({ id, ...input })
  ),
  removeRemoteConnection: vi.fn(async () => undefined),
  check: undefined as Record<string, unknown> | undefined,
}))

vi.mock('@/lib/remote-server-update', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useServerUpdateChecks: () => [{ data: mocks.check }],
}))

vi.mock('@/lib/instance-info', async importOriginal => ({
  ...(await importOriginal<typeof InstanceInfoModule>()),
  useServerEntries: () => mocks.entries,
  useServerProbe: () => mocks.probe,
  useInstanceInfo: () => ({
    query: mocks.query,
    refresh: { mutate: mocks.mutate, isPending: false },
  }),
}))
vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<typeof EnvironmentModule>()),
  isNativeApp: () => true,
}))
vi.mock('@/lib/remote-version', async importOriginal => ({
  ...(await importOriginal<typeof RemoteVersionModule>()),
  getLocalJeanVersion: () => '1.6.6',
  fetchRemoteServerInfo: async () => ({
    ok: true,
    appVersion: '1.6.6',
    serverVersion: null,
    instanceName: 'Acme box',
  }),
}))

vi.mock('@/lib/connection-windows', () => ({
  listConnectionWindows: async () => [],
  activateConnection: mocks.activateConnection,
  closeConnectionWindow: vi.fn(),
  openConnectionWindow: vi.fn(),
}))
vi.mock('@/components/ui/confirm-dialog', async importOriginal => ({
  ...(await importOriginal<typeof ConfirmDialogModule>()),
  confirmAction: async () => true,
}))
vi.mock('@/components/remote/OnePasswordConnectionPicker', () => ({
  useOnePasswordImportAvailable: () => false,
  OnePasswordConnectionPicker: () => null,
}))
vi.mock('@/lib/remote-connections', async importOriginal => ({
  ...(await importOriginal<typeof RemoteConnectionsModule>()),
  getActiveConnectionId: () => 'local',
  addRemoteConnection: mocks.addRemoteConnection,
  updateRemoteConnection: mocks.updateRemoteConnection,
  removeRemoteConnection: mocks.removeRemoteConnection,
}))

const remoteEntry: ServerEntry = {
  id: 'r1',
  name: 'Acme box',
  url: 'https://box.tail1234.ts.net',
  connection: {
    id: 'r1',
    name: 'Acme box',
    url: 'https://box.tail1234.ts.net',
    token: 'very-secret-token',
  },
}

describe('ServerDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.entries = [remoteEntry]
    mocks.probe = {
      data: { ok: true, appVersion: '1.6.6', serverVersion: '1.0.0-pre.1' },
      isError: false,
      refetch: vi.fn(),
    }
    mocks.query = { data: info, isLoading: false, isError: false }
    mocks.check = undefined
  })

  it('offers Update when the server reports one', () => {
    mocks.check = {
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.0.1',
      canUpdate: true,
      channel: 'server',
    }
    render(<ServerDetailView serverId="r1" />)
    expect(screen.getByTestId('server-update-r1')).toHaveTextContent('Update')
    expect(screen.getByTestId('server-detail-update')).toHaveTextContent(
      'Update 1.0.1 available'
    )
  })

  it('shows why a server cannot update, without a button', () => {
    mocks.check = {
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.0.1',
      canUpdate: false,
      reason: 'Runs in a container',
    }
    render(<ServerDetailView serverId="r1" />)
    expect(screen.queryByTestId('server-update-r1')).not.toBeInTheDocument()
    expect(screen.getByTestId('server-detail-update')).toHaveTextContent(
      'Runs in a container'
    )
  })

  it('shows runtime, CLIs, accounts and services, never the token', () => {
    render(<ServerDetailView serverId="r1" />)
    expect(screen.getByText('Linux Ubuntu 24.04 LTS')).toBeInTheDocument()
    expect(
      screen.getByText('Headless server (systemd service)')
    ).toBeInTheDocument()
    expect(
      screen.getByText('me@example.com', { selector: 'td' })
    ).toBeInTheDocument()
    expect(screen.getByText(/logged in as octocat/)).toBeInTheDocument()
    expect(
      screen.getByText(/tailscale serve: https:\/\/box/)
    ).toBeInTheDocument()
    expect(screen.getByText(/acme-docs \(claude, user\)/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('very-secret-token')
  })

  it('refresh asks the server to collect again', async () => {
    render(<ServerDetailView serverId="r1" />)
    await userEvent.click(screen.getByTestId('server-detail-refresh'))
    expect(mocks.mutate).toHaveBeenCalled()
  })

  it('warns about a version mismatch and an unreachable server', () => {
    mocks.probe = {
      data: undefined,
      isError: true,
      error: new Error('connection refused or host not found'),
      refetch: vi.fn(),
    }
    mocks.query = { data: undefined, isLoading: false, isError: false }
    render(<ServerDetailView serverId="r1" />)
    expect(screen.getByTestId('server-detail-unreachable')).toHaveTextContent(
      'connection refused'
    )
  })

  it('asks to update a server without get_instance_info', () => {
    mocks.probe = {
      data: { ok: true, appVersion: '1.5.0', serverVersion: null },
      isError: false,
      refetch: vi.fn(),
    }
    mocks.query = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('Unknown command: get_instance_info'),
    }
    render(<ServerDetailView serverId="r1" />)
    expect(screen.getByTestId('server-detail-outdated')).toBeInTheDocument()
    expect(
      screen.getByTestId('server-detail-version-mismatch')
    ).toBeInTheDocument()
  })

  it('formats the uptime', () => {
    const now = 1_000_000 * 1000
    expect(formatUptime(1_000_000 - 3 * 86_400 - 4 * 3600, now)).toBe('3d 4h')
    expect(formatUptime(1_000_000 - 2 * 3600 - 5 * 60, now)).toBe('2h 5m')
    expect(formatUptime(1_000_000 - 240, now)).toBe('4m')
  })

  it('edits a connection in place and saves it', async () => {
    render(<ServerDetailView serverId="r1" />)
    await userEvent.click(screen.getByTestId('server-detail-edit'))
    const name = screen.getByLabelText('Name')
    expect(name).toHaveValue('Acme box')
    expect(screen.getByLabelText('Access token')).toHaveValue(
      'very-secret-token'
    )
    await userEvent.clear(name)
    await userEvent.type(name, 'Acme build')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(mocks.updateRemoteConnection).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ name: 'Acme build' })
    )
    expect(await screen.findByTestId('server-detail')).toBeInTheDocument()
  })

  it('deletes a connection and selects Local', async () => {
    useUIStore.setState({ activeServerId: 'r1' })
    render(<ServerDetailView serverId="r1" />)
    await userEvent.click(screen.getByTestId('server-detail-delete'))
    expect(mocks.removeRemoteConnection).toHaveBeenCalledWith('r1')
    expect(useUIStore.getState().activeServerId).toBe('local')
  })
})
