import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen, waitFor, within } from '@/test/test-utils'
import type * as InstanceInfoModule from '@/lib/instance-info'
import type * as RemoteConnectionsModule from '@/lib/remote-connections'
import { SidebarServersSection } from './SidebarServersSection'

const mocks = vi.hoisted(() => ({
  native: true,
  connections: [] as { id: string; name: string; url: string; token: string }[],
  openWindows: [] as string[],
  openServerView: vi.fn(),
  openAddServer: vi.fn(),
  activateConnection: vi.fn(async () => undefined),
  probeError: false,
  probeData: {} as Record<string, unknown>,
}))

vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isNativeApp: () => mocks.native,
}))
vi.mock('@/lib/instance-info', async importOriginal => {
  const actual = await importOriginal<typeof InstanceInfoModule>()
  return {
    ...actual,
    useServerEntries: () =>
      actual.buildServerEntries(mocks.connections, mocks.native),
    useServerProbes: (entries: { id: string; connection: unknown }[]) =>
      entries.map(entry =>
        !entry.connection
          ? { isError: false, data: undefined }
          : mocks.probeError
            ? { isError: true, data: undefined }
            : {
                isError: false,
                data: mocks.probeData[entry.id] ?? {
                  ok: true,
                  appVersion: '1.6.6',
                  serverVersion: null,
                },
              }
      ),
  }
})
vi.mock('@/lib/remote-connections', async importOriginal => ({
  ...(await importOriginal<typeof RemoteConnectionsModule>()),
  getActiveConnectionId: () => 'local',
}))
vi.mock('@/lib/connection-windows', () => ({
  listConnectionWindows: async () => mocks.openWindows,
  activateConnection: mocks.activateConnection,
}))
vi.mock('@/lib/servers-view', () => ({
  NEW_SERVER_ID: 'new-server',
  openServerView: mocks.openServerView,
  openAddServer: mocks.openAddServer,
}))

describe('SidebarServersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.native = true
    mocks.probeError = false
    mocks.probeData = {}
    mocks.openWindows = []
    mocks.connections = [
      { id: 'r1', name: 'Acme box', url: 'https://box.example', token: 't' },
      { id: 'r2', name: 'Build box', url: 'https://build.example', token: 't' },
    ]
  })

  it('lists Local and the remotes; a click opens the detail', async () => {
    render(<SidebarServersSection />)
    const local = screen.getByTestId('sidebar-server-row-local')
    expect(local).toHaveTextContent('Local')
    expect(local).toHaveTextContent('This window')
    const row = screen.getByTestId('sidebar-server-row-r1')
    expect(row).toHaveAttribute('data-state', 'ok')
    await userEvent.click(within(row).getByText('Acme box'))
    expect(mocks.openServerView).toHaveBeenCalledWith('r1')
  })

  it('offers Connect, or Show when the server has a window', async () => {
    mocks.openWindows = ['r2']
    render(<SidebarServersSection />)
    // Local is this (main) window: no button.
    expect(screen.queryByTestId('server-connect-local')).toBeNull()
    expect(screen.getByTestId('server-connect-r1')).toHaveAttribute(
      'data-action',
      'connect'
    )
    await waitFor(() =>
      expect(screen.getByTestId('server-connect-r2')).toHaveAttribute(
        'data-action',
        'show'
      )
    )
    await userEvent.click(screen.getByTestId('server-connect-r1'))
    expect(mocks.activateConnection).toHaveBeenCalledWith('r1')
    // The button does not also open the detail.
    expect(mocks.openServerView).not.toHaveBeenCalled()
  })

  it('marks an unreachable remote', () => {
    mocks.probeError = true
    render(<SidebarServersSection />)
    expect(screen.getByTestId('sidebar-server-row-r1')).toHaveAttribute(
      'data-state',
      'error'
    )
  })

  it('shows only this server, no Add and no Connect in Web Access', () => {
    mocks.native = false
    render(<SidebarServersSection />)
    expect(screen.getByTestId('sidebar-server-row-local')).toHaveTextContent(
      'This server'
    )
    expect(screen.queryByTestId('sidebar-server-row-r1')).toBeNull()
    expect(screen.queryByTestId('sidebar-servers-add')).toBeNull()
    expect(screen.queryByTestId('server-connect-local')).toBeNull()
  })

  it('opens the add form in the main area', async () => {
    render(<SidebarServersSection />)
    await userEvent.click(screen.getByTestId('sidebar-servers-add'))
    expect(mocks.openAddServer).toHaveBeenCalled()
  })

  it('shows the host kind and version, and a missing token', () => {
    mocks.connections = [
      { id: 'r1', name: 'Acme box', url: 'https://box.example', token: 't' },
      { id: 'r2', name: 'Build box', url: 'https://build.example', token: '' },
    ]
    mocks.probeData = {
      r1: { ok: true, appVersion: '1.6.6', serverVersion: '1.0.3' },
    }
    render(<SidebarServersSection />)
    const server = screen.getByTestId('sidebar-server-row-r1')
    expect(server).toHaveTextContent('box.example')
    expect(server).toHaveTextContent('Splitkick server · 1.0.3')
    const app = screen.getByTestId('sidebar-server-row-r2')
    expect(app).toHaveTextContent('Splitkick app · 1.6.6')
    expect(app).toHaveTextContent('No access token')
    expect(server).not.toHaveTextContent('No access token')
  })

  it('groups servers by the instance group, ungrouped first', () => {
    mocks.probeData = {
      r1: {
        ok: true,
        appVersion: '1.6.6',
        serverVersion: null,
        instance: { color: '#3B82F6', group: 'Office', icon: null },
      },
    }
    render(<SidebarServersSection />)
    const groups = screen.getAllByTestId('sidebar-servers-group')
    expect(groups).toHaveLength(2)
    expect(groups[0]).toHaveTextContent('Local')
    expect(groups[0]).toHaveTextContent('Build box')
    expect(groups[1]).toHaveTextContent('Office')
    expect(groups[1]).toHaveTextContent('Acme box')
  })
})
