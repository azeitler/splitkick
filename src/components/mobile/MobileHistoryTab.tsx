import { memo, useMemo, useState } from 'react'
import { History, Loader2 } from 'lucide-react'
import { useAllSessions } from '@/services/chat'
import { useCanvasStoreState } from '@/components/chat/hooks/useCanvasStoreState'
import { computeSessionCardData } from '@/components/chat/session-card-utils'
import {
  emptyFilterText,
  filterByState,
} from '@/components/projects/session-state-filter'
import {
  HiddenSessionsNote,
  SessionStateFilterSwitch,
} from '@/components/projects/SessionStateFilterSwitch'
import { useUIStore } from '@/store/ui-store'
import { Input } from '@/components/ui/input'
import {
  HOME_FILTER_MIN_ITEMS,
  matchesSessionQuery,
  resolveSessionLabel,
} from '@/components/home/home-utils'
import { recentlyOpenedSessions } from './mobile-nav-utils'
import {
  MobileEmptyState,
  MobileSessionList,
  MobileTabPage,
} from './MobileTabPage'

/**
 * The History tab: the sessions you opened, newest activity first. The state
 * switch is the sidebar Recent tab's, with the same stored value.
 */
export const MobileHistoryTab = memo(function MobileHistoryTab() {
  const { data, isLoading } = useAllSessions()
  const storeState = useCanvasStoreState()
  const [query, setQuery] = useState('')
  const filter = useUIStore(state => state.recentStateFilter)

  const rows = useMemo(
    () => recentlyOpenedSessions(data?.entries ?? []),
    [data?.entries]
  )

  const { visible: stateRows, counts } = useMemo(
    () =>
      filterByState(
        rows,
        row => computeSessionCardData(row.session, storeState).status,
        filter
      ),
    [rows, storeState, filter]
  )

  const visible = useMemo(
    () =>
      stateRows.filter(row =>
        matchesSessionQuery(
          row,
          query,
          resolveSessionLabel(row.session, storeState.sessionLabels)
        )
      ),
    [stateRows, query, storeState.sessionLabels]
  )

  // The field stays while it holds a query, so a filter can always be cleared.
  const showFilter = rows.length >= HOME_FILTER_MIN_ITEMS || query !== ''

  return (
    <MobileTabPage title="History" testId="mobile-tab-history">
      {isLoading && rows.length === 0 ? (
        <p className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          Loading history
        </p>
      ) : rows.length === 0 ? (
        <MobileEmptyState icon={History} title="No history yet">
          Sessions you open appear here, newest activity first.
        </MobileEmptyState>
      ) : (
        <>
          <SessionStateFilterSwitch
            value={filter}
            counts={counts}
            size="phone"
          />
          {showFilter && (
            <Input
              type="search"
              placeholder="Filter history..."
              value={query}
              onChange={event => setQuery(event.target.value)}
              className="h-11"
              aria-label="Filter history"
            />
          )}
          {visible.length > 0 ? (
            <MobileSessionList
              rows={visible}
              storeState={storeState}
              testId="mobile-history-sessions"
            />
          ) : query.trim() ? (
            <p className="px-1 text-sm text-muted-foreground">
              No sessions match &ldquo;{query.trim()}&rdquo;
            </p>
          ) : (
            <p className="px-1 text-sm text-muted-foreground">
              {emptyFilterText(filter)}
            </p>
          )}
          <HiddenSessionsNote
            filter={filter}
            hidden={counts.all - counts[filter]}
            className="px-1 text-sm"
          />
        </>
      )}
    </MobileTabPage>
  )
})
