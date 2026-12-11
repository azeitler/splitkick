import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'

/**
 * Show one report (#176) in the main area: its viewer and versions. Opened
 * from the sidebar's Reports tab and the command palette. Like a schedule,
 * it needs no project and no worktree selected; selecting anything
 * afterwards closes it again (see `MainWindowContent`).
 */
export function openReportView(reportId: string): void {
  useProjectsStore.getState().selectProject(null)
  useChatStore.getState().clearActiveWorktree()
  const ui = useUIStore.getState()
  ui.setActiveGraphId(null)
  ui.setArchivedViewOpen(false)
  ui.setActiveScheduleId(null)
  ui.setActiveServerId(null)
  ui.setActiveAutomationId(null)
  ui.setSidebarTab('reports')
  ui.setActiveReportId(reportId)
}
