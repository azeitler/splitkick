import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronLeft,
  Download,
  FileChartColumn,
  FolderSearch,
  GitCompare,
  Loader2,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/ui/confirm-dialog'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  ToolbarContent,
  useHasWindowToolbar,
} from '@/components/toolbar/toolbar-slots'
import { ToolbarPaletteSearch } from '@/components/toolbar/ToolbarSearchField'
import { ArtifactDiffModal } from '@/components/artifacts/ArtifactDiffModal'
import { useIsMobile } from '@/hooks/use-mobile'
import { useNow } from '@/hooks/useNow'
import { isLocalBackend } from '@/lib/environment'
import { navigateToSession } from '@/lib/navigate-to-session'
import { formatMessageTimestamp, formatRelativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/utils'
import { useRevealPathInFileManager } from '@/services/projects'
import {
  deleteReport,
  exportReportVersion,
  markReportRead,
  reportsQueryKeys,
  useReport,
} from '@/services/reports'
import { useUIStore } from '@/store/ui-store'
import type { Report, ReportSource, ReportVersion } from '@/types/reports'
import { ReportContent } from './ReportContent'
import {
  formatBytes,
  reportFileAsArtifact,
  reportFileNames,
  reportFilePath,
  versionSize,
} from './report-artifact-adapter'
import { REPORT_KIND_ICON, REPORT_KIND_LABEL } from './report-kind-icon'

/** A name for the exported file or folder: the title, safe for a file name. */
function exportName(report: Report, version: ReportVersion): string {
  const base = report.title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'report'
  const file = version.files[0]?.name
  if (report.kind !== 'folder' && file) {
    const ext = file.includes('.') ? file.slice(file.lastIndexOf('.')) : ''
    return `${base} v${version.version}${ext}`
  }
  return `${base} v${version.version}`
}

/**
 * One report in the main area (#176), opened from the sidebar's Reports tab:
 * the content of the picked version, the version popover, Compare, the
 * sessions that wrote it, and Reveal, Export and Delete. Opening it marks the
 * report read.
 */
export function ReportDetailView({ reportId }: { reportId: string }) {
  const hasToolbar = useHasWindowToolbar()
  const isMobile = useIsMobile()
  const now = useNow()
  const queryClient = useQueryClient()
  const { data: report, isLoading, isError } = useReport(reportId)
  const [picked, setPicked] = useState<number | null>(null)
  const [compareFile, setCompareFile] = useState<string | null>(null)
  const reveal = useRevealPathInFileManager()
  const local = isLocalBackend()

  const version = useMemo(() => {
    if (!report) return undefined
    return (
      report.versions.find(v => v.version === picked) ?? report.versions.at(-1)
    )
  }, [report, picked])

  // Opening the report reads it.
  const unread = report?.unread ?? false
  useEffect(() => {
    if (!unread) return
    markReportRead(reportId)
      .then(() =>
        queryClient.invalidateQueries({ queryKey: reportsQueryKeys.all })
      )
      .catch(() => undefined)
  }, [unread, reportId, queryClient])

  const fileNames = useMemo(
    () => (report ? reportFileNames(report) : []),
    [report]
  )
  const canCompare =
    !!report && report.kind !== 'url' && report.versions.length > 1

  const handleExport = useCallback(async () => {
    if (!report || !version) return
    const { save } = await import('@tauri-apps/plugin-dialog')
    const destination = await save({
      title: 'Export report',
      defaultPath: exportName(report, version),
    })
    if (!destination) return
    try {
      await exportReportVersion(report.id, version.version, destination)
      toast.success(`Exported v${version.version} of ${report.title}`)
    } catch (error) {
      toast.error(`Export failed: ${error}`)
    }
  }, [report, version])

  const handleDelete = useCallback(async () => {
    if (!report) return
    const confirmed = await confirmAction({
      title: `Delete "${report.title}"?`,
      description: `All ${report.versions.length} versions and their files are deleted. This cannot be undone.`,
      confirmLabel: 'Delete report',
      destructive: true,
    })
    if (!confirmed) return
    try {
      await deleteReport(report.id)
      useUIStore.getState().setActiveReportId(null)
      await queryClient.invalidateQueries({ queryKey: reportsQueryKeys.all })
    } catch (error) {
      toast.error(`Could not delete the report: ${error}`)
    }
  }, [report, queryClient])

  const toolbar = hasToolbar ? (
    <ToolbarContent
      title="Reports"
      subtitle={report?.title}
      search={<ToolbarPaletteSearch />}
    />
  ) : null
  const back = isMobile ? (
    <div className="flex shrink-0 px-3 pt-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => useUIStore.getState().setActiveReportId(null)}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Back
      </Button>
    </div>
  ) : null

  if (!report || !version) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        data-testid="report-detail"
      >
        {toolbar}
        {back}
        <FileChartColumn className="size-8" aria-hidden="true" />
        <p data-testid="report-detail-missing">
          {isLoading && !isError ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              Loading report
            </span>
          ) : (
            'This report no longer exists.'
          )}
        </p>
      </div>
    )
  }

  const Icon = REPORT_KIND_ICON[report.kind]
  const singleFile = report.kind !== 'folder' ? fileNames[0] : null

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="report-detail"
    >
      {toolbar}
      {back}
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 sm:p-6">
        <section className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <h1 className="min-w-0 truncate text-lg font-semibold">
                {report.title}
              </h1>
              <Badge variant="muted">{REPORT_KIND_LABEL[report.kind]}</Badge>
              {report.tags.map(tag => (
                <Badge key={tag} variant="outline">
                  {tag}
                </Badge>
              ))}
            </div>
            {report.note && (
              <p className="text-sm text-muted-foreground">{report.note}</p>
            )}
            <p className="text-xs text-muted-foreground">
              {report.versions.length} version
              {report.versions.length === 1 ? '' : 's'} · updated{' '}
              {formatRelativeTime(report.updated_at, now)} (
              {formatMessageTimestamp(report.updated_at, now)})
              <SourceLinks sources={report.sources ?? []} />
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {canCompare && (
              <Button
                variant="outline"
                size="sm"
                data-testid="report-compare"
                onClick={() =>
                  setCompareFile(
                    singleFile ?? version.files[0]?.name ?? fileNames[0] ?? null
                  )
                }
              >
                <GitCompare className="size-3.5" aria-hidden="true" />
                Compare
              </Button>
            )}
            {local && (
              <Button
                variant="outline"
                size="sm"
                data-testid="report-reveal"
                onClick={() =>
                  reveal.mutate(
                    version.files[0]
                      ? reportFilePath(
                          report,
                          version.version,
                          version.files[0].name
                        )
                      : report.dir
                  )
                }
              >
                <FolderSearch className="size-3.5" aria-hidden="true" />
                Reveal
              </Button>
            )}
            {local && report.kind !== 'url' && (
              <Button
                variant="outline"
                size="sm"
                data-testid="report-export"
                onClick={handleExport}
              >
                <Download className="size-3.5" aria-hidden="true" />
                Export
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              aria-label="Delete report"
              data-testid="report-delete"
              onClick={handleDelete}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </section>

        <section
          className="min-w-0 overflow-hidden rounded-lg border"
          data-testid="report-content"
          data-version={version.version}
        >
          <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
            {report.versions.length > 1 ? (
              <VersionPicker
                report={report}
                current={version.version}
                now={now}
                onPick={setPicked}
              />
            ) : (
              <span className="font-medium text-foreground">
                v{version.version}
              </span>
            )}
            {version.change && (
              <span className="min-w-0 truncate">{version.change}</span>
            )}
          </div>
          <ReportContent report={report} version={version} />
        </section>
      </div>

      {compareFile && (
        <CompareModal
          report={report}
          fileNames={fileNames}
          fileName={compareFile}
          onFile={setCompareFile}
          onClose={() => setCompareFile(null)}
        />
      )}
    </div>
  )
}

/** The shown version as a button; its popover lists every version. */
function VersionPicker({
  report,
  current,
  now,
  onPick,
}: {
  report: Report
  current: number
  now: number
  onPick: (version: number) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-6 shrink-0 gap-1 px-2 text-xs"
          aria-label={`Version ${current} of ${report.versions.length}, show all versions`}
          data-testid="report-versions-trigger"
        >
          v{current}
          <ChevronDown className="size-3" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex max-h-80 w-72 flex-col gap-0.5 overflow-y-auto p-1"
        data-testid="report-versions"
      >
        {[...report.versions].reverse().map(v => (
          <button
            key={v.version}
            type="button"
            onClick={() => {
              onPick(v.version)
              setOpen(false)
            }}
            aria-current={v.version === current ? 'true' : undefined}
            data-testid={`report-version-${v.version}`}
            title={formatMessageTimestamp(v.created_at)}
            className={cn(
              'flex shrink-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
              v.version === current
                ? 'bg-foreground/10 text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
            )}
          >
            <span className="flex items-center gap-1.5">
              <span className="font-medium">v{v.version}</span>
              <span className="text-xs">
                {formatRelativeTime(v.created_at, now)}
              </span>
              {report.kind !== 'url' && (
                <span className="ml-auto text-xs">
                  {formatBytes(versionSize(v))}
                </span>
              )}
            </span>
            {v.change && (
              <span className="line-clamp-2 text-xs">{v.change}</span>
            )}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

/** "· from Audit run, deleted session", at the end of the info line. */
function SourceLinks({ sources }: { sources: ReportSource[] }) {
  if (sources.length === 0) return null
  return (
    <span data-testid="report-sources">
      {' · from '}
      {sources.map((source, index) => (
        <Fragment key={source.session_id}>
          {index > 0 && ', '}
          {source.alive && source.project_id && source.worktree_id ? (
            <button
              type="button"
              className="text-primary underline-offset-2 hover:underline"
              data-testid="report-source-open"
              onClick={() =>
                navigateToSession({
                  projectId: source.project_id as string,
                  worktreeId: source.worktree_id as string,
                  sessionId: source.session_id,
                })
              }
            >
              {source.name ?? 'Session'}
            </button>
          ) : (
            <span data-testid="report-source-deleted">deleted session</span>
          )}
        </Fragment>
      ))}
    </span>
  )
}

/** Compare versions of one file; a folder report picks the file first. */
function CompareModal({
  report,
  fileNames,
  fileName,
  onFile,
  onClose,
}: {
  report: Report
  fileNames: string[]
  fileName: string
  onFile: (name: string) => void
  onClose: () => void
}) {
  const artifact = useMemo(
    () => reportFileAsArtifact(report, fileName),
    [report, fileName]
  )
  return (
    <>
      {report.kind === 'folder' && fileNames.length > 1 && (
        <div className="fixed left-1/2 top-3 z-[60] -translate-x-1/2 rounded-md border bg-background p-1 shadow">
          <select
            aria-label="File to compare"
            value={fileName}
            onChange={event => onFile(event.target.value)}
            className="bg-transparent text-sm"
            data-testid="report-compare-file"
          >
            {fileNames.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      <ArtifactDiffModal
        key={fileName}
        artifact={artifact}
        snapshotDir={report.versions_dir}
        onClose={onClose}
      />
    </>
  )
}
