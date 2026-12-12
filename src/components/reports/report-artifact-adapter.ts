import type { Artifact } from '@/types/chat'
import type { Report, ReportVersion } from '@/types/reports'

/** Absolute path of one file of one version. */
export function reportFilePath(
  report: Pick<Report, 'versions_dir'>,
  version: number,
  fileName: string
): string {
  const dir = report.versions_dir.replace(/[\\/]+$/, '')
  const separator = dir.includes('\\') ? '\\' : '/'
  return [dir, String(version), ...fileName.split('/')].join(separator)
}

/** Every file name that appears in any version, sorted. */
export function reportFileNames(report: Pick<Report, 'versions'>): string[] {
  const names = new Set<string>()
  for (const version of report.versions) {
    for (const file of version.files) names.add(file.name)
  }
  return [...names].sort()
}

/**
 * One file of a report, shaped as a session artifact, so the artifact viewer
 * and `ArtifactDiffModal` work unchanged. Each version that holds the file
 * becomes an artifact version whose copy is `<n>/<file>` below the report's
 * `versions_dir` (pass that as the modal's `snapshotDir`).
 */
export function reportFileAsArtifact(
  report: Report,
  fileName: string
): Artifact {
  const versions = report.versions.flatMap(version => {
    const file = version.files.find(f => f.name === fileName)
    if (!file) return []
    return [
      {
        version: version.version,
        title: report.title,
        change: version.change,
        snapshot: `${version.version}/${fileName}`,
        size: file.size,
        sha256: file.sha256,
        created_at: version.created_at,
      },
    ]
  })
  return {
    id: `${report.id}:${fileName}`,
    title: report.title,
    target: fileName,
    note: report.note,
    created_at: report.created_at,
    versions,
  }
}

/** The version shown when none is picked: the newest. */
export function latestVersion(
  report: Pick<Report, 'versions'>
): ReportVersion | undefined {
  return report.versions.at(-1)
}

/** Total size of a version's files. */
export function versionSize(version: ReportVersion): number {
  return version.files.reduce((sum, file) => sum + file.size, 0)
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
