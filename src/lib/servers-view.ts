import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import type { ConnectionLinkPrefill } from '@/lib/remote-connections'

/**
 * Show one server connection in the main area: what it runs on and which
 * services and accounts it uses. Opened from the sidebar's Servers tab and
 * from the Connections menu item. Like a schedule, it needs no project and
 * no worktree selected; selecting anything afterwards closes it again (see
 * `MainWindowContent`).
 */
export function openServerView(serverId: string): void {
  useProjectsStore.getState().selectProject(null)
  useChatStore.getState().clearActiveWorktree()
  const ui = useUIStore.getState()
  ui.setActiveGraphId(null)
  ui.setArchivedViewOpen(false)
  ui.setActiveScheduleId(null)
  ui.setActiveReportId(null)
  ui.setActiveAutomationId(null)
  ui.setSidebarTab('servers')
  ui.setActiveServerId(serverId)
}

/** Open the "Add server" form in the connections dialog (mounted once in
 * `MainWindow`), filled from a `splitkick://connect` link when `prefill` is
 * given. The main area stays as it is. Nothing is saved until the user saves. */
export function openAddServer(prefill?: ConnectionLinkPrefill): void {
  window.dispatchEvent(
    new CustomEvent('open-remote-connections', {
      detail: prefill ? { prefill } : { add: true },
    })
  )
}
