import { useCallback, useMemo } from 'react'
import { FileChartColumn } from 'lucide-react'
import { useIsMobile } from '@/hooks/use-mobile'
import { useNow } from '@/hooks/useNow'
import { formatMessageTimestamp, formatRelativeTime } from '@/lib/relative-time'
import { openReportView } from '@/lib/reports-view'
import { cn } from '@/lib/utils'
import { useProjects } from '@/services/projects'
import { useReports } from '@/services/reports'
import { useUIStore } from '@/store/ui-store'
import type { Report } from '@/types/reports'
import { SidebarTabEmpty } from '@/components/projects/SidebarTabEmpty'
import {
  SIDEBAR_PROJECT_ROW_PADDING,
  SIDEBAR_ROW_SELECTED,
  SIDEBAR_ROW_SHAPE,
} from '@/components/projects/sidebar-row-styles'
import { groupReportsByProject } from './report-artifact-adapter'
import { REPORT_KIND_ICON } from './report-kind-icon'

/**
 * The sidebar's Reports tab (#176): every report, grouped by project
 * (last changed first), with a dot on unread ones. A click opens the report
 * in the main area.
 */
export function SidebarReportsSection() {
  const activeReportId = useUIStore(state => state.activeReportId)
  const isMobile = useIsMobile()
  const now = useNow()
  const { data: reports = [] } = useReports()
  const { data: projects } = useProjects()

  const groups = useMemo(() => {
    const names = new Map((projects ?? []).map(p => [p.id, p.name]))
    return groupReportsByProject(reports, id => names.get(id))
  }, [reports, projects])

  const handleOpen = useCallback(
    (reportId: string) => {
      openReportView(reportId)
      if (isMobile) useUIStore.getState().setLeftSidebarVisible(false)
    },
    [isMobile]
  )

  if (reports.length === 0) {
    return (
      <SidebarTabEmpty
        icon={<FileChartColumn />}
        title="No reports yet"
        hint="Ask an agent to save a result as a report, or promote a session artifact."
        testId="sidebar-reports-empty"
      />
    )
  }

  return (
    <div className="py-1" data-testid="sidebar-reports-section">
      {groups.map(group => (
        <div key={group.key} data-testid={`sidebar-reports-group-${group.key}`}>
          <div className="truncate px-4 pb-0.5 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
            {group.name}
          </div>
          {group.reports.map(report => (
            <SidebarReportRow
              key={report.id}
              report={report}
              now={now}
              selected={report.id === activeReportId}
              onOpen={handleOpen}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function SidebarReportRow({
  report,
  now,
  selected,
  onOpen,
}: {
  report: Report
  now: number
  selected: boolean
  onOpen: (reportId: string) => void
}) {
  const Icon = REPORT_KIND_ICON[report.kind]
  const latest = report.versions.at(-1)?.version ?? 1
  return (
    <button
      type="button"
      onClick={() => onOpen(report.id)}
      aria-current={selected ? 'page' : undefined}
      data-testid={`sidebar-report-row-${report.id}`}
      title={`Updated ${formatMessageTimestamp(report.updated_at)}`}
      className={cn(
        'group relative flex cursor-pointer items-start gap-1.5 py-1.5 text-left transition-colors duration-150',
        SIDEBAR_ROW_SHAPE,
        SIDEBAR_PROJECT_ROW_PADDING,
        selected
          ? SIDEBAR_ROW_SELECTED
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
      )}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate text-sm',
            report.unread ? 'font-medium text-foreground' : 'text-foreground/90'
          )}
        >
          {report.title}
        </span>
        <span className="truncate text-[11px] text-muted-foreground">
          v{latest} · {formatRelativeTime(report.updated_at, now)}
        </span>
      </span>
      {report.unread && (
        <span
          className="mr-1 mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
          aria-label="Unread"
          data-testid="sidebar-report-unread"
        />
      )}
    </button>
  )
}
