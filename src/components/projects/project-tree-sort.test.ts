import { describe, expect, it } from 'vitest'
import type { Project } from '@/types/projects'
import type { AllSessionsEntry } from '@/types/chat'
import { getSortedSiblings } from './project-tree-drop'
import {
  defaultProjectsSortDirection,
  projectActivityById,
  sortTreeSiblings,
} from './project-tree-sort'

const item = (over: Partial<Project> & { id: string }): Project => ({
  name: over.id,
  path: '',
  default_branch: 'main',
  added_at: 0,
  order: 0,
  ...over,
})

// Manual order: Zeta folder, Alpha folder; then beta, Acme 10, Acme 2.
const projects: Project[] = [
  item({ id: 'f-zeta', name: 'Zeta', is_folder: true, order: 0, added_at: 5 }),
  item({
    id: 'f-alpha',
    name: 'Alpha',
    is_folder: true,
    order: 1,
    added_at: 1,
  }),
  item({ id: 'p-beta', name: 'beta', order: 2, added_at: 10 }),
  item({ id: 'p-acme10', name: 'Acme 10', order: 3, added_at: 20 }),
  item({ id: 'p-acme2', name: 'Acme 2', order: 4, added_at: 30 }),
  item({ id: 'p-in-alpha', name: 'Inner', parent_id: 'f-alpha', added_at: 2 }),
]

const ids = (list: Project[]) => list.map(p => p.id)
const root = getSortedSiblings(projects, undefined)

describe('sortTreeSiblings', () => {
  it('keeps the manual order', () => {
    expect(ids(sortTreeSiblings(root, projects, 'manual', 'asc', {}))).toEqual(
      ids(root)
    )
  })

  it('sorts by name, folders first, numbers in natural order', () => {
    expect(ids(sortTreeSiblings(root, projects, 'name', 'asc', {}))).toEqual([
      'f-alpha',
      'f-zeta',
      'p-acme2',
      'p-acme10',
      'p-beta',
    ])
    expect(ids(sortTreeSiblings(root, projects, 'name', 'desc', {}))).toEqual([
      'f-zeta',
      'f-alpha',
      'p-beta',
      'p-acme10',
      'p-acme2',
    ])
  })

  it('sorts by last activity; a folder takes its newest child', () => {
    const activity = { 'p-beta': 100, 'p-in-alpha': 200 }
    expect(
      ids(sortTreeSiblings(root, projects, 'last_activity', 'desc', activity))
    ).toEqual(['f-alpha', 'f-zeta', 'p-beta', 'p-acme2', 'p-acme10'])
    expect(
      ids(sortTreeSiblings(root, projects, 'last_activity', 'asc', activity))
    ).toEqual(['f-zeta', 'f-alpha', 'p-acme10', 'p-acme2', 'p-beta'])
  })
})

describe('projectActivityById', () => {
  it('takes the newest unarchived session per project', () => {
    const entries = [
      {
        project_id: 'p1',
        sessions: [
          { id: 'a', created_at: 1, updated_at: 5 },
          { id: 'b', created_at: 1, updated_at: 9, last_message_at: 7 },
          { id: 'c', created_at: 1, updated_at: 50, archived_at: 60 },
        ],
      },
    ] as unknown as AllSessionsEntry[]
    expect(projectActivityById(entries)).toEqual({ p1: 7 })
  })
})

it('defaultProjectsSortDirection: newest first, A → Z', () => {
  expect(defaultProjectsSortDirection('last_activity')).toBe('desc')
  expect(defaultProjectsSortDirection('name')).toBe('asc')
  expect(defaultProjectsSortDirection('manual')).toBe('asc')
})
