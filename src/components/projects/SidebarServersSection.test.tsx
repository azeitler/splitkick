import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen, waitFor, within } from '@/test/test-utils'
import type * as InstanceInfoModule from '@/lib/instance-info'
import type * as RemoteConnectionsModule from '@/lib/remote-connections'
import { SidebarServersSection, serverMatches } from './SidebarServersSection'

const LOCAL_VERSION = '1.7.0'

vi.mock('@/lib/app-version', () => ({ FALLBACK_APP_VERSION: '1.7.0' }))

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
  openServerView: mocks.openServerView,
  openAddServer: mocks.openAddServer,
}))

describe('SidebarServersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(localStorage.getItem).mockReturnValue(null)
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
    expect(screen.getByTestId('sidebar-server-window-r2')).toHaveTextContent(
      'Open'
    )
    expect(screen.queryByTestId('sidebar-server-window-r1')).toBeNull()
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
    expect(screen.getByTestId('sidebar-server-warning-r1')).toHaveTextContent(
      'Unreachable'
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

  it('matches a server by name, address or group (#187)', () => {
    const entry = { name: 'Acme box', url: 'https://box.example' }
    expect(serverMatches('', entry, null)).toBe(true)
    expect(serverMatches('ACME', entry, null)).toBe(true)
    expect(serverMatches('box.ex', entry, null)).toBe(true)
    expect(serverMatches('lab', entry, 'Lab')).toBe(true)
    expect(serverMatches('nope', entry, 'Lab')).toBe(false)
  })

  it('has no filter with 8 servers or fewer (#187)', async () => {
    render(<SidebarServersSection />)
    expect(screen.queryByTestId('server-filter')).toBeNull()
  })

  it('filters many servers; Escape clears the filter (#187)', async () => {
    mocks.connections = Array.from({ length: 9 }, (_, n) => ({
      id: `r${n}`,
      name: n === 4 ? 'Acme box' : `Server ${n}`,
      url: `https://s${n}.example`,
      token: 't',
    }))
    render(<SidebarServersSection />)
    const filter = screen.getByTestId('server-filter')
    await userEvent.type(filter, 'acme')
    expect(screen.getByTestId('sidebar-server-row-r4')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-server-row-r1')).toBeNull()
    expect(screen.queryByTestId('sidebar-server-row-local')).toBeNull()

    await userEvent.type(filter, 'zzz')
    expect(screen.getByTestId('server-filter-empty')).toHaveTextContent(
      'No matching servers'
    )
    await userEvent.type(filter, '{Escape}')
    expect(filter).toHaveValue('')
    expect(screen.getByTestId('sidebar-server-row-r1')).toBeInTheDocument()
  })

  it('opens the add dialog', async () => {
    render(<SidebarServersSection />)
    await userEvent.click(screen.getByTestId('sidebar-servers-add'))
    expect(mocks.openAddServer).toHaveBeenCalled()
  })

  it('shows two lines: the name and the address, version in the tooltip', () => {
    mocks.probeData = {
      r1: { ok: true, appVersion: LOCAL_VERSION, serverVersion: '1.0.3' },
    }
    render(<SidebarServersSection />)
    const row = screen.getByTestId('sidebar-server-row-r1')
    expect(row.textContent).toBe('AAcme boxbox.example')
    expect(within(row).getByText('Acme box').closest('button')).toHaveAttribute(
      'title',
      'https://box.example\nSplitkick server · 1.0.3'
    )
    expect(screen.queryByTestId('sidebar-server-warning-r1')).toBeNull()
    expect(screen.getByTestId('sidebar-server-row-local')).toHaveTextContent(
      `Splitkick app · ${LOCAL_VERSION}`
    )
  })

  it('shows the worst warning in place of the address and counts the rest', () => {
    mocks.connections = [
      { id: 'r1', name: 'Acme box', url: 'https://box.example', token: 't' },
      { id: 'r2', name: 'Build box', url: 'https://build.example', token: '' },
    ]
    mocks.probeData = {
      r1: { ok: true, appVersion: '1.0.0', serverVersion: null },
      r2: { ok: true, appVersion: '99.0.0', serverVersion: null },
    }
    render(<SidebarServersSection />)
    const older = screen.getByTestId('sidebar-server-warning-r1')
    expect(older).toHaveTextContent('Older app · 1.0.0')
    const token = screen.getByTestId('sidebar-server-warning-r2')
    expect(token).toHaveTextContent('No access token')
    expect(token).toHaveTextContent('+1')
    expect(token.closest('button')?.title).toContain('v99.0.0')
    expect(screen.getByTestId('sidebar-server-row-r2')).not.toHaveTextContent(
      'build.example'
    )
  })

  it('keeps an offline server in its last known group', () => {
    vi.mocked(localStorage.getItem).mockReturnValue(
      JSON.stringify({ r1: { color: '#3B82F6', group: 'Office', icon: null } })
    )
    mocks.probeError = true
    render(<SidebarServersSection />)
    const groups = screen.getAllByTestId('sidebar-servers-group')
    expect(groups).toHaveLength(2)
    expect(groups[1]).toHaveTextContent('Office')
    expect(groups[1]).toHaveTextContent('Acme box')
    expect(groups[1]).toHaveTextContent('Unreachable')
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
