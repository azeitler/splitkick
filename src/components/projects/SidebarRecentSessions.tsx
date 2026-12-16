import { useCallback, useMemo } from 'react'
import { useCanvasStoreState } from '@/components/chat/hooks/useCanvasStoreState'
import { computeSessionCardData } from '@/components/chat/session-card-utils'
import {
  SessionShortcutRows,
  type SessionShortcut,
} from '@/components/chat/SessionShortcutRows'
import {
  flattenAllSessions,
  groupSessionsByDay,
} from '@/components/home/home-utils'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-mobile'
import { navigateToSession } from '@/lib/navigate-to-session'
import { useAllSessions } from '@/services/chat'
import { usePreferences } from '@/services/preferences'
import { useUIStore } from '@/store/ui-store'
import { useSidebarActiveSessionId } from './useSidebarActiveSessionId'
import { emptyFilterText, filterByState } from './session-state-filter'
import {
  HiddenSessionsNote,
  SessionStateFilterSwitch,
} from './SessionStateFilterSwitch'

/**
 * The list is a jump list, not an archive; older sessions live in the tree.
 * Default for `sidebar_recent_limit` (Settings → General → Worktrees).
 */
export const SIDEBAR_RECENT_LIMIT = 30

/**
 * The sidebar's Recent tab: the latest sessions of every project, newest
 * first, under Today / Yesterday / Earlier headings. A switch on top filters
 * by state (All · Open · Needs me); the limit applies after the filter, so the
 * list stays full.
 *
 * Rows resolve against the all-sessions cache the Home view, the Starred
 * section and the command palette already share, so the tab adds no backend
 * query. Each row names its project and workspace on a second line, because
 * the list spans every project.
 */
export function SidebarRecentSessions() {
  const isMobile = useIsMobile()
  const { data, isLoading, isError, refetch } = useAllSessions()
  const storeState = useCanvasStoreState()
  const { data: preferences } = usePreferences()
  const limit = preferences?.sidebar_recent_limit ?? SIDEBAR_RECENT_LIMIT
  // The open session: the active one of the selected workspace, as in the tree.
  const activeSessionId = useSidebarActiveSessionId()

  const filter = useUIStore(state => state.recentStateFilter)

  const { groups, counts } = useMemo(() => {
    // Filter by the status the row shows (manual override included).
    const { visible, counts } = filterByState(
      flattenAllSessions(data?.entries ?? []),
      row => computeSessionCardData(row.session, storeState).status,
      filter
    )
    const groups = groupSessionsByDay(visible.slice(0, limit)).map(group => ({
      label: group.label,
      shortcuts: group.rows.map(
        (row): SessionShortcut => ({
          sessionId: row.session.id,
          projectId: row.projectId,
          worktreeId: row.worktreeId,
          worktreePath: row.worktreePath,
          session: row.session,
          card: computeSessionCardData(row.session, storeState),
          context: `${row.projectName} / ${row.worktreeName}`,
          activityAt: row.activityAt,
        })
      ),
    }))
    return { groups, counts }
  }, [data?.entries, limit, storeState, filter])

  const handleOpen = useCallback(
    (shortcut: SessionShortcut) => {
      // The hidden Projects tree follows, so the session is already in view
      // when the user switches tabs (#60).
      navigateToSession({
        projectId: shortcut.projectId,
        worktreeId: shortcut.worktreeId,
        sessionId: shortcut.sessionId,
      })
      if (isMobile) {
        useUIStore.getState().setLeftSidebarVisible(false)
      }
    },
    [isMobile]
  )

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-4">
        <span className="text-sm text-muted-foreground">Loading...</span>
      </div>
    )
  }

  // A failed load is not an empty list: say so and offer a retry.
  if (isError && !data) {
    return (
      <div className="flex items-center justify-center gap-2 px-2 py-4">
        <span className="truncate text-sm text-muted-foreground/50">
          Could not load sessions
        </span>
        <Button variant="ghost" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  if (counts.all === 0) {
    return (
      <div className="flex items-center justify-center px-2 py-4">
        <span className="truncate text-sm text-muted-foreground/50">
          No sessions yet
        </span>
      </div>
    )
  }

  return (
    <div>
      <SessionStateFilterSwitch value={filter} counts={counts} size="sidebar" />
      {groups.length === 0 ? (
        <div className="flex items-center justify-center px-2 py-4">
          <span className="truncate text-sm text-muted-foreground/50">
            {emptyFilterText(filter)}
          </span>
        </div>
      ) : (
        <div data-testid="sidebar-recent-sessions">
          {groups.map(group => (
            <section key={group.label} aria-label={group.label}>
              <h3 className="px-3 pb-0.5 pt-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/60">
                {group.label}
              </h3>
              <SessionShortcutRows
                shortcuts={group.shortcuts}
                variant="sidebar"
                layout="stacked"
                sidebarRowClassName="py-1.5 pl-2 pr-1"
                sidebarNested={false}
                activeSessionId={activeSessionId}
                onOpen={handleOpen}
              />
            </section>
          ))}
        </div>
      )}
      <HiddenSessionsNote
        filter={filter}
        hidden={counts.all - counts[filter]}
        className="truncate px-3 pt-2 pb-3 text-[11px]"
      />
    </div>
  )
}
