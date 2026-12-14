import { useIsHomeActive } from '@/components/home/useIsHomeActive'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'

/** Whether the Home view shows: Home, and none of the pages over it (Archived,
 *  graph, schedule, server, automation, report; see `MainWindowContent`). The vertical navigation marks its Home item with it. */
export function useIsHomeNavActive(): boolean {
  const archivedOpen = useUIStore(state => state.archivedViewOpen)
  const graphOpen = useUIStore(state => state.activeGraphId !== null)
  const scheduleOpen = useUIStore(state => state.activeScheduleId !== null)
  const serverOpen = useUIStore(state => state.activeServerId !== null)
  const automationOpen = useUIStore(state => state.activeAutomationId !== null)
  const reportOpen = useUIStore(state => state.activeReportId !== null)
  return (
    useIsHomeActive() &&
    !archivedOpen &&
    !graphOpen &&
    !scheduleOpen &&
    !serverOpen &&
    !automationOpen &&
    !reportOpen
  )
}

/**
 * Open Home: clear the project and worktree, close the pages that share
 * that state. Home is the state where no project and no worktree is
 * selected, so this keeps the view in step with the existing
 * `active_project_id` persistence, without a second source of truth.
 */
export function openHome(): void {
  useProjectsStore.getState().selectProject(null)
  useChatStore.getState().clearActiveWorktree()
  useUIStore.getState().setArchivedViewOpen(false)
  useUIStore.getState().setActiveScheduleId(null)
  useUIStore.getState().setActiveServerId(null)
  useUIStore.getState().setActiveAutomationId(null)
  useUIStore.getState().setActiveReportId(null)
  useUIStore.getState().setActiveGraphId(null)
}
