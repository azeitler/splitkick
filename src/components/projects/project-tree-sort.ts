import { useCallback, useMemo } from 'react'
import { useAllSessions } from '@/services/chat'
import { useUIStore } from '@/store/ui-store'
import { getSessionActivityTimestamp } from './worktree-sort-utils'
import { isFolder, type Project, type SortDirection } from '@/types/projects'
import type { AllSessionsEntry } from '@/types/chat'
import type { ProjectsSort } from '@/types/ui-state'

/** A sort's natural direction: newest first, A → Z. */
export function defaultProjectsSortDirection(
  sort: ProjectsSort
): SortDirection {
  return sort === 'last_activity' ? 'desc' : 'asc'
}

/** The latest session activity per project (unix seconds); archived
 *  sessions do not count. */
export function projectActivityById(
  entries: readonly AllSessionsEntry[]
): Record<string, number> {
  const latest: Record<string, number> = {}
  for (const entry of entries) {
    for (const session of entry.sessions) {
      if (session.archived_at) continue
      const at = getSessionActivityTimestamp(session)
      if (at > (latest[entry.project_id] ?? 0)) latest[entry.project_id] = at
    }
  }
  return latest
}

/** A project's last activity, else when it was added. A folder's is the
 *  latest of everything inside it, else when it was created. */
function lastActivity(
  item: Project,
  projects: readonly Project[],
  activity: Record<string, number>
): number {
  if (!isFolder(item)) return activity[item.id] ?? item.added_at
  return projects
    .filter(p => p.parent_id === item.id)
    .reduce(
      (latest, child) =>
        Math.max(latest, lastActivity(child, projects, activity)),
      item.added_at
    )
}

const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})

/**
 * Siblings of one tree level in the chosen sort (#186). `siblings` comes in
 * the manual order (folders first, then by `order`). Folders stay above the
 * projects at every level, as in the manual order; each group is sorted on
 * its own, and ties keep the manual order.
 */
export function sortTreeSiblings(
  siblings: readonly Project[],
  projects: readonly Project[],
  sort: ProjectsSort,
  direction: SortDirection,
  activity: Record<string, number>
): Project[] {
  if (sort === 'manual') return [...siblings]
  const sign = direction === 'asc' ? 1 : -1
  const key = new Map(
    siblings.map(item => [
      item.id,
      sort === 'last_activity' ? lastActivity(item, projects, activity) : 0,
    ])
  )
  const compare = (a: Project, b: Project) =>
    sort === 'name'
      ? sign * byName.compare(a.name, b.name)
      : sign * ((key.get(a.id) ?? 0) - (key.get(b.id) ?? 0))
  return [
    ...siblings.filter(isFolder).sort(compare),
    ...siblings.filter(p => !isFolder(p)).sort(compare),
  ]
}

/**
 * The Projects sort as a function of one level's siblings (in manual order),
 * for the sidebar tree and the phone's project list. Last activity reads the
 * all-sessions cache the Recent tab and Home share; it is only fetched for
 * that sort.
 */
export function useProjectsSiblingOrder(
  projects: readonly Project[]
): (siblings: readonly Project[]) => Project[] {
  const sort = useUIStore(state => state.projectsSort)
  const direction = useUIStore(state => state.projectsSortDirection)
  const { data: allSessions } = useAllSessions(sort === 'last_activity')
  const activity = useMemo(
    () =>
      sort === 'last_activity'
        ? projectActivityById(allSessions?.entries ?? [])
        : {},
    [allSessions?.entries, sort]
  )
  return useCallback(
    siblings => sortTreeSiblings(siblings, projects, sort, direction, activity),
    [activity, direction, projects, sort]
  )
}
