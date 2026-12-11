import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'

/** `activeAutomationId` of the "New automation" form. Never an automation
 *  id: those are UUIDs. */
export const NEW_AUTOMATION_ID = 'new-automation'

/**
 * Show one automation (#175) in the main area: its settings, Run now and
 * its runs. Opened from the sidebar's Automations tab. Like a schedule, it
 * needs no project and no worktree selected; selecting anything afterwards
 * closes it again (see `MainWindowContent`).
 */
export function openAutomationView(automationId: string): void {
  useProjectsStore.getState().selectProject(null)
  useChatStore.getState().clearActiveWorktree()
  const ui = useUIStore.getState()
  ui.setActiveGraphId(null)
  ui.setArchivedViewOpen(false)
  ui.setActiveScheduleId(null)
  ui.setActiveReportId(null)
  ui.setActiveServerId(null)
  ui.setSidebarTab('automations')
  ui.setActiveAutomationId(automationId)
}

/** Open the "New automation" form. Nothing is saved until the user saves. */
export function openNewAutomation(): void {
  openAutomationView(NEW_AUTOMATION_ID)
}
