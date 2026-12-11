import { useQuery } from '@tanstack/react-query'
import { invoke } from '@/lib/transport'
import { hasBackend } from '@/lib/environment'
import type { Report } from '@/types/reports'

/** Every report query sits under `['reports']`, so the backend's `reports`
 *  cache invalidation refreshes the list and every detail. */
export const reportsQueryKeys = {
  all: ['reports'] as const,
  list: () => [...reportsQueryKeys.all, 'list'] as const,
  detail: (reportId: string) =>
    [...reportsQueryKeys.all, 'detail', reportId] as const,
}

/** All reports, last changed first. */
export function useReports(enabled = true) {
  return useQuery({
    queryKey: reportsQueryKeys.list(),
    queryFn: () => invoke<Report[]>('list_reports'),
    enabled: enabled && hasBackend(),
  })
}

/** One report with its source sessions (alive or deleted). */
export function useReport(reportId: string | null) {
  return useQuery({
    queryKey: reportsQueryKeys.detail(reportId ?? ''),
    queryFn: () => invoke<Report>('get_report', { reportId }),
    enabled: !!reportId && hasBackend(),
  })
}

export function markReportRead(reportId: string): Promise<Report> {
  return invoke<Report>('mark_report_read', { reportId })
}

export function updateReportMeta(args: {
  reportId: string
  title?: string
  note?: string
  tags?: string[]
}): Promise<Report> {
  return invoke<Report>('update_report_meta', { ...args })
}

export function deleteReport(reportId: string): Promise<void> {
  return invoke<null>('delete_report', { reportId }).then(() => undefined)
}

/** Copy one version to `destination` (a file, or a folder for folder reports). */
export async function exportReportVersion(
  reportId: string,
  version: number,
  destination: string
): Promise<void> {
  await invoke<null>('export_report_version', {
    reportId,
    version,
    destination,
  })
}

/** "Promote to report": the artifact's newest version becomes version 1. */
export function promoteArtifactToReport(
  sessionId: string,
  artifactId: string
): Promise<Report> {
  return invoke<Report>('promote_artifact_to_report', {
    sessionId,
    artifactId,
  })
}
