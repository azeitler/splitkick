import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@/test/test-utils'
import { useProjectsStore } from '@/store/projects-store'
import { useChatStore } from '@/store/chat-store'
import { useUIStore } from '@/store/ui-store'
import type { AllSessionsEntry, Session } from '@/types/chat'
import {
  SIDEBAR_RECENT_LIMIT,
  SidebarRecentSessions,
} from './SidebarRecentSessions'

const mocks = vi.hoisted(() => ({
  entries: [] as AllSessionsEntry[],
  isError: false,
  refetch: vi.fn(),
  navigateToSession: vi.fn(),
  preferences: undefined as { sidebar_recent_limit: number } | undefined,
}))

vi.mock('@/services/chat', async importOriginal => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  ...(await importOriginal<typeof import('@/services/chat')>()),
  useAllSessions: () =>
    mocks.isError
      ? { data: undefined, isError: true, refetch: mocks.refetch }
      : { data: { entries: mocks.entries }, refetch: mocks.refetch },
  useRenameSession: () => ({ mutate: vi.fn() }),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useCloseSession: () => ({ mutate: vi.fn() }),
}))

vi.mock('@/services/preferences', async importOriginal => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  ...(await importOriginal<typeof import('@/services/preferences')>()),
  usePreferences: () => ({ data: mocks.preferences }),
}))

vi.mock('@/lib/navigate-to-session', async importOriginal => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  ...(await importOriginal<typeof import('@/lib/navigate-to-session')>()),
  navigateToSession: mocks.navigateToSession,
}))

const HOUR = 60 * 60 * 1000

function session(
  id: string,
  name: string,
  activityAt: number,
  extra: Partial<Session> = {}
) {
  return {
    id,
    name,
    order: 0,
    created_at: activityAt,
    updated_at: activityAt,
    messages: [],
    ...extra,
  } as unknown as Session
}

const listedNames = () =>
  within(screen.getByTestId('sidebar-recent-sessions'))
    .getAllByRole('button')
    .map(row => row.textContent ?? '')

function entry(project: string, worktree: string, sessions: Session[]) {
  return {
    project_id: `id-${project}`,
    project_name: project,
    worktree_id: `id-${worktree}`,
    worktree_name: worktree,
    worktree_path: `/tmp/${worktree}`,
    sessions,
  }
}

describe('SidebarRecentSessions', () => {
  beforeEach(() => {
    mocks.navigateToSession.mockClear()
    mocks.isError = false
    mocks.refetch.mockClear()
    mocks.preferences = undefined
    const now = Date.now()
    mocks.entries = [
      entry('Jean', 'main', [
        session('s-old', 'Old work', now - 10 * 24 * HOUR),
      ]),
      entry('Coolify', 'feat/deploy', [
        session('s-new', 'Deploy pipeline', now - 60_000),
      ]),
    ]
    useProjectsStore.setState({
      selectedWorktreeId: null,
      starredSessions: [],
      projectCanvasSettings: {},
    })
    useChatStore.setState({ sessionLabels: {}, activeSessionIds: {} })
    useUIStore.setState({ recentStateFilter: 'open' })
  })

  it('lists sessions newest first with project / worktree on each row', () => {
    render(<SidebarRecentSessions />)

    const rows = within(screen.getByTestId('sidebar-recent-sessions'))
      .getAllByRole('button')
      .map(row => row.textContent)
    expect(rows[0]).toContain('Deploy pipeline')
    expect(rows[0]).toContain('Coolify / feat/deploy')
    expect(rows[1]).toContain('Old work')
    expect(rows[1]).toContain('Jean / main')
  })

  it('groups rows under day headings', () => {
    render(<SidebarRecentSessions />)

    expect(screen.getByRole('region', { name: 'Today' })).toHaveTextContent(
      'Deploy pipeline'
    )
    expect(screen.getByRole('region', { name: 'Earlier' })).toHaveTextContent(
      'Old work'
    )
    expect(screen.queryByRole('region', { name: 'Yesterday' })).toBeNull()
  })

  // #60: the Projects tree follows in the background, so the session is in
  // view when the user switches tabs. Recent stays the active tab.
  it('opens a session and reveals it in the Projects tree', async () => {
    render(<SidebarRecentSessions />)

    await userEvent.click(screen.getByText('Deploy pipeline'))
    expect(mocks.navigateToSession).toHaveBeenCalledWith({
      projectId: 'id-Coolify',
      worktreeId: 'id-feat/deploy',
      sessionId: 's-new',
    })
  })

  it('highlights the open session', () => {
    useProjectsStore.setState({ selectedWorktreeId: 'id-feat/deploy' })
    useChatStore.setState({ activeSessionIds: { 'id-feat/deploy': 's-new' } })
    render(<SidebarRecentSessions />)

    // The macOS source-list pill (sidebar-row-styles.ts), inset and rounded.
    const row = screen.getByText('Deploy pipeline').closest('button')
    expect(row).toHaveClass('bg-foreground/10', 'rounded-md', 'mx-2')
    expect(screen.getByText('Old work').closest('button')).not.toHaveClass(
      'bg-foreground/10'
    )
  })

  it(`caps the list at ${SIDEBAR_RECENT_LIMIT} sessions`, () => {
    const now = Date.now()
    mocks.entries = [
      entry(
        'Jean',
        'main',
        Array.from({ length: SIDEBAR_RECENT_LIMIT + 5 }, (_, i) =>
          session(`s-${i}`, `Session ${i}`, now - i * 1000)
        )
      ),
    ]
    render(<SidebarRecentSessions />)

    expect(
      within(screen.getByTestId('sidebar-recent-sessions')).getAllByRole(
        'button'
      )
    ).toHaveLength(SIDEBAR_RECENT_LIMIT)
  })

  it('caps the list at the sidebar_recent_limit preference', () => {
    const now = Date.now()
    mocks.preferences = { sidebar_recent_limit: 10 }
    mocks.entries = [
      entry(
        'Jean',
        'main',
        Array.from({ length: 15 }, (_, i) =>
          session(`s-${i}`, `Session ${i}`, now - i * 1000)
        )
      ),
    ]
    render(<SidebarRecentSessions />)

    expect(
      within(screen.getByTestId('sidebar-recent-sessions')).getAllByRole(
        'button'
      )
    ).toHaveLength(10)
  })

  describe('state filter', () => {
    beforeEach(() => {
      const now = Date.now()
      mocks.entries = [
        entry('Jean', 'main', [
          session('s-run', 'Running work', now - 1000),
          session('s-done', 'Done work', now - 2000, {
            status_override: 'completed',
          }),
          session('s-review', 'Review work', now - 3000, {
            status_override: 'review',
          }),
          session('s-cancel', 'Cancelled work', now - 4000, {
            last_run_status: 'cancelled',
          }),
        ]),
      ]
    })

    it('defaults to Open: completed and cancelled sessions are hidden', () => {
      render(<SidebarRecentSessions />)

      const names = listedNames()
      expect(names).toHaveLength(2)
      expect(names.join()).toContain('Running work')
      expect(names.join()).toContain('Review work')
      expect(names.join()).not.toContain('Done work')
      expect(names.join()).not.toContain('Cancelled work')
      expect(screen.getByTestId('session-state-filter-open')).toHaveAttribute(
        'data-state',
        'on'
      )
    })

    it('shows a count on each segment', () => {
      render(<SidebarRecentSessions />)

      expect(screen.getByTestId('session-state-filter-all')).toHaveTextContent(
        'All4'
      )
      expect(screen.getByTestId('session-state-filter-open')).toHaveTextContent(
        'Open2'
      )
      expect(
        screen.getByTestId('session-state-filter-needs_me')
      ).toHaveTextContent('Needs me1')
    })

    it('says how many done sessions are hidden; Show switches to All', async () => {
      render(<SidebarRecentSessions />)

      expect(
        screen.getByTestId('session-state-filter-hidden')
      ).toHaveTextContent('2 done sessions hidden · Show')
      await userEvent.click(screen.getByRole('button', { name: 'Show' }))

      expect(useUIStore.getState().recentStateFilter).toBe('all')
      expect(listedNames()).toHaveLength(4)
      expect(screen.queryByTestId('session-state-filter-hidden')).toBeNull()
    })

    it('Needs me lists only the sessions that wait for the user', async () => {
      render(<SidebarRecentSessions />)

      await userEvent.click(screen.getByTestId('session-state-filter-needs_me'))

      expect(useUIStore.getState().recentStateFilter).toBe('needs_me')
      const names = listedNames()
      expect(names).toHaveLength(1)
      expect(names[0]).toContain('Review work')
      expect(
        screen.getByTestId('session-state-filter-hidden')
      ).toHaveTextContent('3 other sessions hidden · Show')
    })

    it('keeps the selection when the selected segment is pressed again', async () => {
      render(<SidebarRecentSessions />)

      await userEvent.click(screen.getByTestId('session-state-filter-open'))
      expect(useUIStore.getState().recentStateFilter).toBe('open')
    })

    it('shows an empty state, not "No sessions yet", when the filter hides all', () => {
      mocks.entries = [
        entry('Jean', 'main', [
          session('s-done', 'Done work', Date.now(), {
            status_override: 'completed',
          }),
        ]),
      ]
      render(<SidebarRecentSessions />)

      expect(screen.getByText('No open sessions')).toBeInTheDocument()
      expect(screen.queryByText('No sessions yet')).toBeNull()
      expect(
        screen.getByTestId('session-state-filter-hidden')
      ).toHaveTextContent('1 done session hidden')
    })

    it('applies the limit after the filter, so the list stays full', () => {
      const now = Date.now()
      mocks.preferences = { sidebar_recent_limit: 5 }
      mocks.entries = [
        entry('Jean', 'main', [
          // The five newest are done; five open ones follow.
          ...Array.from({ length: 5 }, (_, i) =>
            session(`d-${i}`, `Done ${i}`, now - i * 1000, {
              status_override: 'completed',
            })
          ),
          ...Array.from({ length: 6 }, (_, i) =>
            session(`o-${i}`, `Open ${i}`, now - (10 + i) * 1000)
          ),
        ]),
      ]
      render(<SidebarRecentSessions />)

      const names = listedNames()
      expect(names).toHaveLength(5)
      expect(names.every(name => name.startsWith('Open'))).toBe(true)
    })
  })

  it('says so when there are no sessions', () => {
    mocks.entries = []
    render(<SidebarRecentSessions />)
    expect(screen.getByText('No sessions yet')).toBeInTheDocument()
  })

  it('reports a failed load with a retry, not as "no sessions"', async () => {
    mocks.isError = true
    render(<SidebarRecentSessions />)

    expect(screen.getByText('Could not load sessions')).toBeInTheDocument()
    expect(screen.queryByText('No sessions yet')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mocks.refetch).toHaveBeenCalled()
  })
})
