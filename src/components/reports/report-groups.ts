import { groupProjectsByFolder } from '@/components/home/project-groups'
import type { Project } from '@/types/projects'
import type { Report } from '@/types/reports'
import type { ReportsGroup, ReportsSort } from '@/types/ui-state'

export interface ReportGroup<T> {
  key: string
  /** The header; null for the one group of the flat list */
  name: string | null
  reports: T[]
}

type GroupableReport = Pick<Report, 'project_id' | 'title' | 'updated_at'>

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/**
 * The rows of the Reports tab. `sort` orders the reports and the groups: by
 * name, or by the last update (a group counts as new as its newest report).
 *
 * A report without a project, or whose project is gone, has no group of its
 * own. It lands in "No project" or "No folder", which always comes last.
 * "No folder" also holds the reports of projects outside every folder.
 */
export function groupReports<T extends GroupableReport>(
  reports: T[],
  projects: Project[],
  group: ReportsGroup,
  sort: ReportsSort
): ReportGroup<T>[] {
  const sorted = [...reports].sort((a, b) =>
    sort === 'name'
      ? byName(a.title, b.title) || b.updated_at - a.updated_at
      : b.updated_at - a.updated_at
  )
  if (group === 'none') return [{ key: 'all', name: null, reports: sorted }]

  // Project id → the group its reports belong to.
  const targets = new Map<string, { key: string; name: string }>()
  if (group === 'project') {
    for (const p of projects) targets.set(p.id, { key: p.id, name: p.name })
  } else {
    for (const { folder, path, projects: members } of groupProjectsByFolder(
      projects
    )) {
      if (!folder) continue
      const target = { key: folder.id, name: path.join(' / ') }
      for (const p of members) targets.set(p.id, target)
    }
  }

  const groups = new Map<string, ReportGroup<T> & { name: string }>()
  const rest: T[] = []
  for (const report of sorted) {
    const target = report.project_id
      ? targets.get(report.project_id)
      : undefined
    if (!target) {
      rest.push(report)
      continue
    }
    const entry = groups.get(target.key) ?? { ...target, reports: [] }
    entry.reports.push(report)
    groups.set(target.key, entry)
  }

  // Filled in report order, so the groups are already newest first.
  const named = [...groups.values()]
  if (sort === 'name') named.sort((a, b) => byName(a.name, b.name))
  if (rest.length === 0) return named
  const restName = group === 'project' ? 'No project' : 'No folder'
  return [...named, { key: 'none', name: restName, reports: rest }]
}
