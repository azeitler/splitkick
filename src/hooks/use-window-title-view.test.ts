import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import { useWindowTitleView } from './use-window-title-view'

const query = (data: unknown) => ({ data })

vi.mock('@/services/projects', () => ({
  useProjects: () => query([{ id: 'p1', name: 'jean' }]),
  useWorktree: (id: string | null) =>
    query(
      id
        ? { id, project_id: 'p1', name: 'wt', branch: 'wt', path: '/tmp/wt' }
        : undefined
    ),
}))
vi.mock('@/services/chat', () => ({
  useSessions: () =>
    query({
      active_session_id: 's1',
      sessions: [
        { id: 's1', name: 'First' },
        { id: 's2', name: 'Second' },
      ],
    }),
}))
vi.mock('@/services/graphs', () => ({
  useGraph: (id: string | null) =>
    query(id ? { summary: { title: 'Roadmap' } } : undefined),
}))
vi.mock('@/services/reports', () => ({
  useReport: (id: string | null) => query(id ? { title: 'Weekly' } : undefined),
}))
vi.mock('@/services/schedules', () => ({
  useSchedules: () => query([{ id: 'sc1', name: '', prompt: 'Nightly run' }]),
}))
vi.mock('@/services/automations', () => ({
  useAutomations: () => query([{ id: 'a1', name: 'Triage' }]),
}))
vi.mock('@/lib/instance-info', () => ({
  useServerEntries: () => [{ id: 'srv', name: 'Build server' }],
}))
vi.mock('@/components/layout/vertical-nav/home-nav', () => ({
  useIsHomeNavActive: () => {
    const ui = useUIStore.getState()
    return (
      useProjectsStore.getState().selectedProjectId === null &&
      useChatStore.getState().activeWorktreeId === null &&
      !ui.activeServerId &&
      !ui.activeGraphId
    )
  },
}))

const view = () => renderHook(() => useWindowTitleView()).result.current

describe('useWindowTitleView', () => {
  beforeEach(() => {
    useChatStore.setState({ activeWorktreeId: null, activeSessionIds: {} })
    useProjectsStore.setState({ selectedProjectId: null })
    useUIStore.setState({
      activeGraphId: null,
      archivedViewOpen: false,
      activeScheduleId: null,
      activeServerId: null,
      activeAutomationId: null,
      activeReportId: null,
      homePanelOpen: false,
      leftSidebarVisible: true,
      zenMode: false,
      sidebarTab: 'projects',
    })
  })

  it('home', () => {
    expect(view()).toEqual({ kind: 'home', panel: null })
  })

  it('home with a tab panel names the tab', () => {
    useUIStore.setState({ homePanelOpen: true, sidebarTab: 'servers' })
    expect(view()).toEqual({ kind: 'home', panel: 'Servers' })
  })

  it('home panel hidden with the sidebar or in zen', () => {
    useUIStore.setState({
      homePanelOpen: true,
      sidebarTab: 'servers',
      leftSidebarVisible: false,
    })
    expect(view()).toEqual({ kind: 'home', panel: null })
  })

  it('worktree with its active session', () => {
    useChatStore.setState({
      activeWorktreeId: 'w1',
      activeSessionIds: { w1: 's2' },
    })
    expect(view()).toEqual({
      kind: 'worktree',
      projectName: 'jean',
      worktreeName: 'wt',
      branch: 'wt',
      sessionName: 'Second',
    })
  })

  it('worktree falls back to the saved active session', () => {
    useChatStore.setState({ activeWorktreeId: 'w1' })
    expect(view()).toMatchObject({ sessionName: 'First' })
  })

  it('project canvas', () => {
    useProjectsStore.setState({ selectedProjectId: 'p1' })
    expect(view()).toEqual({ kind: 'project', projectName: 'jean' })
  })

  it.each([
    [{ activeGraphId: 'g1' }, 'Graphs', 'Roadmap'],
    [{ archivedViewOpen: true }, 'Archived', undefined],
    [{ activeScheduleId: 'sc1' }, 'Scheduled', 'Nightly run'],
    [{ activeServerId: 'srv' }, 'Servers', 'Build server'],
    [{ activeAutomationId: 'a1' }, 'Automations', 'Triage'],
    [{ activeReportId: 'r1' }, 'Reports', 'Weekly'],
  ])('page %o', (state, section, name) => {
    useUIStore.setState(state)
    expect(view()).toEqual(
      name === undefined
        ? { kind: 'page', section }
        : { kind: 'page', section, name }
    )
  })
})
