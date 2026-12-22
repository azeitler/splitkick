import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen, within } from '@/test/test-utils'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import { useChatStore } from '@/store/chat-store'
import type { AllSessionsResponse, Session } from '@/types/chat'
import type { Project } from '@/types/projects'
import { MobileTabShell } from './MobileTabShell'

const mocks = vi.hoisted(() => ({
  sessions: { entries: [] } as AllSessionsResponse,
  navigateToSession: vi.fn(),
  navigateToProject: vi.fn(),
}))

vi.mock('@/services/chat', () => ({
  useAllSessions: () => ({ data: mocks.sessions, isLoading: false }),
}))

vi.mock('@/services/projects', () => ({
  useAppDataDir: () => ({ data: '' }),
}))

vi.mock('@/lib/navigate-to-session', () => ({
  navigateToSession: mocks.navigateToSession,
  navigateToProject: mocks.navigateToProject,
}))

// Usage has its own tests; here only its place on the Settings tab matters.
vi.mock('@/components/preferences/panes/UsagePane', async importOriginal => ({
  ...(await importOriginal<object>()),
  UsagePane: () => <div data-testid="usage-pane-stub" />,
}))

vi.mock('@/components/titlebar/UsagePopover', async importOriginal => ({
  ...(await importOriginal<object>()),
  usePeakUsage: () => null,
}))

vi.mock('@/components/dashboard/ProjectCanvasView', () => ({
  ProjectCanvasView: () => <div data-testid="canvas-stub" />,
}))

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    name: id,
    order: 0,
    created_at: 1,
    updated_at: 1,
    messages: [],
    ...extra,
  } as unknown as Session
}

function withSessions(sessions: Session[]) {
  mocks.sessions = {
    entries: [
      {
        project_id: 'p1',
        project_name: 'jean',
        worktree_id: 'wt-1',
        worktree_name: 'main',
        worktree_path: '/tmp/main',
        sessions,
      },
    ],
  }
}

const projects: Project[] = [
  { id: 'jean', name: 'jean' },
  { id: 'clients', name: 'Clients', is_folder: true },
  { id: 'acme', name: 'acme', parent_id: 'clients' },
] as unknown as Project[]

function renderShell() {
  return render(<MobileTabShell projects={projects} />)
}

describe('MobileTabShell', () => {
  beforeEach(() => {
    mocks.sessions = { entries: [] }
    mocks.navigateToSession.mockClear()
    mocks.navigateToProject.mockClear()
    useUIStore.setState({
      mobileActiveTab: 'home',
      mobileHomeSegment: 'sessions',
    })
    useProjectsStore.setState({ selectedProjectId: null, starredSessions: [] })
  })

  it('shows the persisted tab', () => {
    useUIStore.setState({ mobileActiveTab: 'history' })
    renderShell()

    expect(screen.getByTestId('mobile-tab-history')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-tab-home')).toBeNull()
  })

  it('mounts only the active tab', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole('tab', { name: 'Starred' }))

    expect(screen.getByTestId('mobile-tab-starred')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-tab-home')).toBeNull()
  })

  describe('Home', () => {
    it('puts Continue first, above the Sessions and Projects switch', () => {
      withSessions([session('latest', { last_opened_at: 900 })])
      renderShell()

      const continueRow = screen.getByTestId('mobile-home-continue')
      const segments = screen.getByTestId('mobile-home-segments')
      expect(
        continueRow.compareDocumentPosition(segments) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    })

    it('offers the opened session with the newest activity to continue', () => {
      // `older` was viewed last; viewing alone must not make it the one to
      // continue.
      withSessions([
        session('older', { last_message_at: 100, last_opened_at: 900 }),
        session('latest', { last_message_at: 900, last_opened_at: 100 }),
      ])
      renderShell()

      const row = screen.getByTestId('mobile-home-continue')
      expect(within(row).getByText('latest')).toBeInTheDocument()
      expect(within(row).queryByText('older')).toBeNull()
    })

    it('has no Continue row before anything was opened', () => {
      withSessions([session('never')])
      renderShell()

      expect(screen.queryByTestId('mobile-home-continue')).toBeNull()
    })

    it('switches between Sessions and Projects', async () => {
      const user = userEvent.setup()
      renderShell()

      expect(screen.getByRole('tab', { name: 'Sessions' })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      expect(screen.queryByTestId('mobile-home-projects')).toBeNull()

      await user.click(screen.getByRole('tab', { name: 'Projects' }))

      expect(screen.getByTestId('mobile-home-projects')).toBeInTheDocument()
      expect(useUIStore.getState().mobileHomeSegment).toBe('projects')
    })

    it('keeps the chosen list when coming back to Home', () => {
      // Tabs unmount, so the choice lives in the store.
      useUIStore.setState({ mobileHomeSegment: 'projects' })
      renderShell()
      expect(screen.getByTestId('mobile-home-projects')).toBeInTheDocument()
    })

    describe('Sessions', () => {
      it('lists unread sessions first, as the desktop bell does', () => {
        withSessions([
          session('finished', {
            last_run_status: 'completed',
            updated_at: 500,
            last_opened_at: 100,
          }),
          session('seen', {
            last_run_status: 'completed',
            updated_at: 500,
            last_opened_at: 900,
          }),
        ])
        renderShell()

        const list = screen.getByTestId('mobile-home-unread')
        expect(within(list).getByText('finished')).toBeInTheDocument()
        expect(within(list).queryByText('seen')).toBeNull()
      })

      it('lists every other session under Recent, without repeating rows', () => {
        withSessions([
          session('continue-me', { last_message_at: 900, last_opened_at: 900 }),
          session('finished', {
            last_run_status: 'completed',
            updated_at: 500,
            last_opened_at: 100,
          }),
          session('quiet', { last_message_at: 300 }),
        ])
        renderShell()

        const recent = screen.getByTestId('mobile-home-recent')
        expect(within(recent).getByText('quiet')).toBeInTheDocument()
        // Already shown as Continue and in Unread.
        expect(within(recent).queryByText('continue-me')).toBeNull()
        expect(within(recent).queryByText('finished')).toBeNull()
      })

      it('says when there is nothing else to show', () => {
        renderShell()
        expect(screen.getByText('No other sessions')).toBeInTheDocument()
      })
    })

    describe('Projects', () => {
      beforeEach(() => {
        useUIStore.setState({ mobileHomeSegment: 'projects' })
      })

      it('groups projects by folder', () => {
        renderShell()

        const list = screen.getByTestId('mobile-home-projects')
        expect(within(list).getByText('Clients')).toBeInTheDocument()
        expect(within(list).getByText('jean')).toBeInTheDocument()
        expect(within(list).getByText('acme')).toBeInTheDocument()
      })

      it('opens a project on its home page', async () => {
        const user = userEvent.setup()
        renderShell()

        await user.click(screen.getByRole('button', { name: /acme/ }))

        expect(mocks.navigateToProject).toHaveBeenCalledWith('acme')
        expect(useUIStore.getState().pendingProjectHomeId).toBe('acme')
      })

      it('keeps the drawer footer actions', () => {
        renderShell()

        expect(
          screen.getByRole('button', { name: 'Add project' })
        ).toBeInTheDocument()
        expect(
          screen.getByRole('button', { name: 'Archived' })
        ).toBeInTheDocument()
      })
    })
  })

  describe('Starred', () => {
    beforeEach(() => {
      useUIStore.setState({ mobileActiveTab: 'starred' })
    })

    it('lists stars in star order, not activity order', () => {
      // `alpha` is newer, but `bravo` was starred first.
      withSessions([
        session('alpha', { last_message_at: 900 }),
        session('bravo', { last_message_at: 100 }),
      ])
      useProjectsStore.setState({
        starredSessions: [
          { projectId: 'p1', worktreeId: 'wt-1', sessionId: 'bravo' },
          { projectId: 'p1', worktreeId: 'wt-1', sessionId: 'alpha' },
        ],
      })
      renderShell()

      const names = within(screen.getByTestId('mobile-starred-sessions'))
        .getAllByRole('button')
        .map(button => button.textContent ?? '')
      expect(names).toHaveLength(2)
      expect(names[0]).toContain('bravo')
      expect(names[1]).toContain('alpha')
    })

    it('says how to star when nothing is starred', () => {
      renderShell()
      expect(screen.getByText('No starred sessions')).toBeInTheDocument()
    })

    it('does not claim nothing is starred when stars have no session', () => {
      // Stars are never pruned; their sessions can be archived or deleted.
      useProjectsStore.setState({
        starredSessions: [
          { projectId: 'p1', worktreeId: 'wt-1', sessionId: 'gone' },
        ],
      })
      renderShell()

      expect(screen.getByText('Starred sessions not found')).toBeInTheDocument()
    })

    it('opens a starred session', async () => {
      withSessions([session('alpha')])
      useProjectsStore.setState({
        starredSessions: [
          { projectId: 'p1', worktreeId: 'wt-1', sessionId: 'alpha' },
        ],
      })
      const user = userEvent.setup()
      renderShell()

      await user.click(
        within(screen.getByTestId('mobile-starred-sessions')).getByRole(
          'button'
        )
      )

      expect(mocks.navigateToSession).toHaveBeenCalledWith({
        projectId: 'p1',
        worktreeId: 'wt-1',
        sessionId: 'alpha',
      })
    })
  })

  describe('History', () => {
    beforeEach(() => {
      useUIStore.setState({
        mobileActiveTab: 'history',
        recentStateFilter: 'open',
      })
    })

    const historyNames = () =>
      within(screen.getByTestId('mobile-history-sessions'))
        .getAllByRole('button')
        .map(button => button.textContent ?? '')

    function withStatefulHistory() {
      withSessions([
        session('running', { last_message_at: 400, last_opened_at: 1 }),
        session('finished', {
          last_message_at: 300,
          last_opened_at: 1,
          status_override: 'completed',
        }),
        session('to-review', {
          last_message_at: 200,
          last_opened_at: 1,
          status_override: 'review',
        }),
        session('dropped', {
          last_message_at: 100,
          last_opened_at: 1,
          last_run_status: 'cancelled',
        }),
      ])
    }

    it('hides done sessions by default, keeping activity order', () => {
      withStatefulHistory()
      renderShell()

      const names = historyNames()
      expect(names).toHaveLength(2)
      expect(names[0]).toContain('running')
      expect(names[1]).toContain('to-review')
      expect(screen.getByTestId('session-state-filter-open')).toHaveTextContent(
        'Open2'
      )
      expect(
        screen.getByTestId('session-state-filter-hidden')
      ).toHaveTextContent('2 done sessions hidden · Show')
    })

    it('shares the stored filter with the sidebar Recent tab', async () => {
      withStatefulHistory()
      useUIStore.setState({ recentStateFilter: 'needs_me' })
      const user = userEvent.setup()
      renderShell()

      expect(historyNames()).toHaveLength(1)
      expect(historyNames()[0]).toContain('to-review')

      await user.click(screen.getByTestId('session-state-filter-all'))
      expect(useUIStore.getState().recentStateFilter).toBe('all')
      expect(historyNames()).toHaveLength(4)
    })

    it('says why the list is empty when the filter hides every session', async () => {
      withSessions([
        session('finished', {
          last_opened_at: 1,
          status_override: 'completed',
        }),
      ])
      const user = userEvent.setup()
      renderShell()

      expect(screen.getByText('No open sessions')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Show' }))
      expect(historyNames()).toHaveLength(1)
    })

    it('lists every session, new ones too, newest activity first', () => {
      // `first` was viewed last, but `second` has the newer activity. `new`
      // was never opened (made on another device or by an agent).
      withSessions([
        session('first', { last_message_at: 100, last_opened_at: 200 }),
        session('second', { last_message_at: 200, last_opened_at: 100 }),
        session('new', { last_message_at: 300 }),
      ])
      renderShell()

      const list = screen.getByTestId('mobile-history-sessions')
      const names = within(list)
        .getAllByRole('button')
        .map(button => button.textContent ?? '')
      expect(names[0]).toContain('new')
      expect(names[1]).toContain('second')
      expect(names[2]).toContain('first')
      expect(names).toHaveLength(3)
    })

    it("shows each session's status dot and label", () => {
      withSessions([
        session('labeled', {
          last_opened_at: 200,
          label: { name: 'Needs QA', color: '#e11d48' },
        }),
        session('reviewed', { last_opened_at: 100, status_override: 'review' }),
      ])
      useChatStore.setState({
        sessionLabels: { labeled: { name: 'Needs QA', color: '#e11d48' } },
      })
      renderShell()

      const list = screen.getByTestId('mobile-history-sessions')
      expect(within(list).getByText('Needs QA')).toBeInTheDocument()
      const row = within(list).getByRole('button', { name: /reviewed/ })
      // The indicator has no size of its own; without one it renders 0×0.
      expect(within(row).getByRole('img')).toHaveClass('h-2', 'w-2')
    })

    it('explains an empty history', () => {
      renderShell()
      expect(screen.getByText('No history yet')).toBeInTheDocument()
    })

    it('filters a long history', async () => {
      withSessions(
        Array.from({ length: 7 }, (_, i) =>
          session(`session-${i}`, { last_opened_at: 100 + i })
        )
      )
      const user = userEvent.setup()
      renderShell()

      await user.type(screen.getByLabelText('Filter history'), 'session-3')

      const list = screen.getByTestId('mobile-history-sessions')
      expect(within(list).getAllByRole('button')).toHaveLength(1)
    })
  })

  describe('Usage', () => {
    it('is plan usage only', () => {
      useUIStore.setState({ mobileActiveTab: 'usage' })
      renderShell()

      const page = screen.getByTestId('mobile-tab-usage')
      expect(within(page).getByTestId('usage-pane-stub')).toBeInTheDocument()
      // No preferences, updates or About on this tab any more.
      expect(within(page).queryByText('Appearance')).toBeNull()
      expect(within(page).queryByText('Version')).toBeNull()
    })
  })

  describe('Settings, from the Home gear', () => {
    beforeEach(() => {
      useUIStore.setState({
        mobileActiveTab: 'home',
        preferencesOpen: false,
        availableCliUpdates: [],
        pendingServerUpdate: null,
        pendingUpdateVersion: null,
        updateReadyVersion: null,
        isUpdateInstalling: false,
      })
    })

    async function openSettings() {
      const user = userEvent.setup()
      renderShell()
      await user.click(screen.getByRole('button', { name: /^Settings/ }))
      return user
    }

    it('sits top right on Home and pushes the Settings page', async () => {
      await openSettings()

      expect(screen.getByTestId('mobile-settings-page')).toBeInTheDocument()
      expect(
        screen.getByRole('heading', { name: 'Settings' })
      ).toBeInTheDocument()
    })

    it('is only on Home', () => {
      useUIStore.setState({ mobileActiveTab: 'starred' })
      renderShell()
      expect(screen.queryByTestId('mobile-home-settings')).toBeNull()
    })

    it('goes back to Home', async () => {
      const user = await openSettings()

      await user.click(
        within(screen.getByTestId('mobile-settings-page')).getByRole('button', {
          name: 'Back',
        })
      )

      expect(screen.queryByTestId('mobile-settings-page')).toBeNull()
      expect(screen.getByTestId('mobile-tab-home')).toBeInTheDocument()
    })

    it('opens the Preferences dialog on the tapped pane', async () => {
      const user = await openSettings()

      await user.click(screen.getByTestId('mobile-settings-pane-appearance'))

      expect(useUIStore.getState().preferencesOpen).toBe(true)
      expect(useUIStore.getState().preferencesPane).toBe('appearance')
    })

    it('leaves out desktop-only panes', async () => {
      await openSettings()
      expect(
        screen.queryByTestId('mobile-settings-pane-keybindings')
      ).toBeNull()
    })

    it('lists Web Access for the reload log and app cache (#72)', async () => {
      await openSettings()
      expect(
        screen.getByTestId('mobile-settings-pane-web-access')
      ).toBeInTheDocument()
    })

    it('marks a pending update on the gear and lists it', async () => {
      useUIStore.setState({ pendingUpdateVersion: '0.2.0' })
      await openSettings()

      expect(screen.getByTestId('settings-update-dot')).toBeInTheDocument()
      expect(screen.getByTestId('mobile-settings-updates')).toHaveTextContent(
        'Update available'
      )
    })

    it('has no Updates section when nothing waits', async () => {
      await openSettings()
      expect(screen.queryByTestId('settings-update-dot')).toBeNull()
      expect(screen.queryByTestId('mobile-settings-updates')).toBeNull()
    })

    it('carries the About links the phone title bar dropped', async () => {
      await openSettings()
      expect(screen.getByText('Version')).toBeInTheDocument()
      expect(screen.getByText('GitHub')).toBeInTheDocument()
      expect(screen.getByText('Website')).toBeInTheDocument()
    })
  })
})
