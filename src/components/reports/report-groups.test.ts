import { describe, expect, it } from 'vitest'
import type { Project } from '@/types/projects'
import type { ReportsGroup, ReportsSort } from '@/types/ui-state'
import { groupReports } from './report-groups'

const item = (id: string, name: string, extra: Partial<Project> = {}) =>
  ({ id, name, path: '', order: 0, ...extra }) as Project

const projects = [
  item('f1', 'Clients', { is_folder: true }),
  item('f2', 'Archive', { is_folder: true, parent_id: 'f1' }),
  item('web', 'Web', { parent_id: 'f1' }),
  item('app', 'App', { parent_id: 'f1' }),
  item('old', 'Old', { parent_id: 'f2' }),
  item('solo', 'Solo'),
]
const report = (title: string, updated_at: number, project_id?: string) => ({
  title,
  updated_at,
  project_id,
})
const reports = [
  report('audit 10', 1, 'web'),
  report('Audit 2', 5, 'app'),
  report('Budget', 3, 'web'),
  report('Legacy', 9, 'old'),
  report('Notes', 7, 'solo'),
  report('Loose', 8),
  report('Gone', 2, 'deleted'),
]
const view = (group: ReportsGroup, sort: ReportsSort) =>
  groupReports(reports, projects, group, sort).map(g => [
    g.name,
    g.reports.map(r => r.title),
  ])

describe('groupReports (#176)', () => {
  it('lists flat without a header', () => {
    expect(view('none', 'updated')).toEqual([
      [
        null,
        ['Legacy', 'Loose', 'Notes', 'Audit 2', 'Budget', 'Gone', 'audit 10'],
      ],
    ])
    expect(view('none', 'name')).toEqual([
      [
        null,
        ['Audit 2', 'audit 10', 'Budget', 'Gone', 'Legacy', 'Loose', 'Notes'],
      ],
    ])
  })

  it('groups by project; the sort orders the groups too', () => {
    expect(view('project', 'updated')).toEqual([
      ['Old', ['Legacy']],
      ['Solo', ['Notes']],
      ['App', ['Audit 2']],
      ['Web', ['Budget', 'audit 10']],
      ['No project', ['Loose', 'Gone']],
    ])
    expect(view('project', 'name').map(([name]) => name)).toEqual([
      'App',
      'Old',
      'Solo',
      'Web',
      'No project',
    ])
  })

  it('groups by folder, with the path of a nested folder', () => {
    expect(view('folder', 'updated')).toEqual([
      ['Clients / Archive', ['Legacy']],
      ['Clients', ['Audit 2', 'Budget', 'audit 10']],
      ['No folder', ['Loose', 'Notes', 'Gone']],
    ])
    expect(view('folder', 'name')).toEqual([
      ['Clients', ['Audit 2', 'audit 10', 'Budget']],
      ['Clients / Archive', ['Legacy']],
      ['No folder', ['Gone', 'Loose', 'Notes']],
    ])
  })
})
