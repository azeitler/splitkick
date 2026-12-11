import { describe, expect, it } from 'vitest'
import type { Report } from '@/types/reports'
import {
  formatBytes,
  groupReportsByProject,
  reportFileAsArtifact,
  reportFileNames,
  reportFilePath,
} from './report-artifact-adapter'

const file = (name: string, sha256 = name) => ({ name, size: 10, sha256 })

const report: Report = {
  id: 'r1',
  title: 'Site audit',
  kind: 'folder',
  source_sessions: ['s1'],
  tags: [],
  created_at: 1,
  updated_at: 3,
  unread: false,
  dir: '/data/reports/r1',
  versions_dir: '/data/reports/r1/versions',
  versions: [
    { version: 1, files: [file('index.html')], created_at: 1 },
    {
      version: 2,
      files: [file('index.html', 'x'), file('img/a.png')],
      change: 'Added a chart',
      created_at: 2,
    },
  ],
}

describe('report-artifact-adapter (#176)', () => {
  it('builds absolute paths with the path separator of the folder', () => {
    expect(reportFilePath(report, 2, 'img/a.png')).toBe(
      '/data/reports/r1/versions/2/img/a.png'
    )
    expect(
      reportFilePath({ versions_dir: 'C:\\data\\r1\\versions\\' }, 1, 'a/b.md')
    ).toBe('C:\\data\\r1\\versions\\1\\a\\b.md')
  })

  it('lists every file of every version once, sorted', () => {
    expect(reportFileNames(report)).toEqual(['img/a.png', 'index.html'])
  })

  it('shapes one file as an artifact with a version per copy', () => {
    const artifact = reportFileAsArtifact(report, 'index.html')
    expect(artifact.target).toBe('index.html')
    expect(artifact.versions?.map(v => v.snapshot)).toEqual([
      '1/index.html',
      '2/index.html',
    ])
    expect(artifact.versions?.[1]?.change).toBe('Added a chart')
    // A file that only exists in v2 has one version.
    expect(reportFileAsArtifact(report, 'img/a.png').versions).toHaveLength(1)
  })

  it('groups by project and puts reports without one last', () => {
    const names: Record<string, string> = { p1: 'Acme' }
    const groups = groupReportsByProject(
      [
        { id: 'a', project_id: undefined },
        { id: 'b', project_id: 'p1' },
        { id: 'c', project_id: 'gone' },
        { id: 'd', project_id: 'p1' },
      ],
      id => names[id]
    )
    expect(groups.map(g => [g.name, g.reports.map(r => r.id)])).toEqual([
      ['Acme', ['b', 'd']],
      ['No project', ['a', 'c']],
    ])
  })

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})
