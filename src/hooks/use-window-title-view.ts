import { TAB_META } from '@/components/layout/vertical-nav/tab-meta'
import { useIsHomeNavActive } from '@/components/layout/vertical-nav/home-nav'
import { useServerEntries } from '@/lib/instance-info'
import type { WindowView } from '@/lib/window-title'
import { useAutomations } from '@/services/automations'
import { useSessions } from '@/services/chat'
import { useGraph } from '@/services/graphs'
import { useProjects, useWorktree } from '@/services/projects'
import { useReport } from '@/services/reports'
import { useSchedules } from '@/services/schedules'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'

/**
 * What the main area shows, for the window title. Mirrors the order in which
 * `MainWindowContent` picks its view; `formatWindowTitle` turns it into text.
 *
 * Names come from the queries the open view already holds, and a list is only
 * read while its page is open.
 */
export function useWindowTitleView(): WindowView {
  const activeWorktreeId = useChatStore(state => state.activeWorktreeId)
  const activeSessionId = useChatStore(state =>
    state.activeWorktreeId
      ? state.activeSessionIds[state.activeWorktreeId]
      : undefined
  )
  const selectedProjectId = useProjectsStore(state => state.selectedProjectId)
  const graphId = useUIStore(state => state.activeGraphId)
  const archivedOpen = useUIStore(state => state.archivedViewOpen)
  const scheduleId = useUIStore(state => state.activeScheduleId)
  const serverId = useUIStore(state => state.activeServerId)
  const automationId = useUIStore(state => state.activeAutomationId)
  const reportId = useUIStore(state => state.activeReportId)
  const homePanelTab = useUIStore(state =>
    state.homePanelOpen && state.leftSidebarVisible && !state.zenMode
      ? state.sidebarTab
      : null
  )
  const homeView = useIsHomeNavActive()

  const { data: projects } = useProjects()
  const { data: worktree } = useWorktree(activeWorktreeId)
  const { data: sessions } = useSessions(
    activeWorktreeId,
    worktree?.path ?? null
  )
  const { data: graph } = useGraph(graphId)
  const { data: schedules } = useSchedules(!!scheduleId)
  const servers = useServerEntries()
  const { data: automations } = useAutomations(!!automationId)
  const { data: report } = useReport(reportId)

  if (activeWorktreeId) {
    const sessionId =
      activeSessionId ?? sessions?.active_session_id ?? sessions?.sessions[0]?.id
    return {
      kind: 'worktree',
      projectName: projects?.find(p => p.id === worktree?.project_id)?.name,
      worktreeName: worktree?.name,
      branch: worktree?.branch,
      sessionName: sessions?.sessions.find(s => s.id === sessionId)?.name,
    }
  }
  if (selectedProjectId) {
    return {
      kind: 'project',
      projectName: projects?.find(p => p.id === selectedProjectId)?.name,
    }
  }
  if (graphId) {
    return {
      kind: 'page',
      section: TAB_META.graphs.label,
      name: graph?.summary.title,
    }
  }
  if (archivedOpen) return { kind: 'page', section: TAB_META.archived.label }
  if (scheduleId) {
    const schedule = schedules?.find(s => s.id === scheduleId)
    return {
      kind: 'page',
      section: TAB_META.scheduled.label,
      // As `scheduleTitle`; that module is lazy-loaded with its view.
      name: schedule ? schedule.name || schedule.prompt : null,
    }
  }
  if (serverId) {
    return {
      kind: 'page',
      section: TAB_META.servers.label,
      name: servers.find(s => s.id === serverId)?.name,
    }
  }
  if (automationId) {
    return {
      kind: 'page',
      section: TAB_META.automations.label,
      name: automations?.find(a => a.id === automationId)?.name,
    }
  }
  if (reportId) {
    return { kind: 'page', section: TAB_META.reports.label, name: report?.title }
  }
  return {
    kind: 'home',
    panel: homeView && homePanelTab ? TAB_META[homePanelTab].label : null,
  }
}
