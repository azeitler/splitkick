import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AllSessionsEntry, Session } from '@/types/chat'
import type { Project } from '@/types/projects'
import { useUIStore } from '@/store/ui-store'

const mocks = vi.hoisted(() => ({ navigateToProject: vi.fn() }))

vi.mock('@/lib/navigate-to-session', () => ({
  navigateToProject: mocks.navigateToProject,
}))

import {
  groupProjectsByFolder,
  hasQueuedSessionOpen,
  openProjectFromTab,
  historySessions,
  recentlyOpenedSessions,
} from './mobile-nav-utils'

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    name: id,
    order: 0,
    created_at: 1,
    updated_at: 1,
    messages: [],
    ...extra,
  } as unknown as Session
}

function entry(sessions: Session[], worktree = 'main'): AllSessionsEntry {
  return {
    project_id: 'p1',
    project_name: 'jean',
    worktree_id: `wt-${worktree}`,
    worktree_name: worktree,
    worktree_path: `/tmp/${worktree}`,
    sessions,
  }
}

function project(id: string, extra: Partial<Project> = {}): Project {
  return { id, name: id, ...extra } as unknown as Project
}

describe('historySessions', () => {
  it('lists new sessions that were never opened, by activity', () => {
    // A session made on another device or by an agent belongs in History.
    const rows = historySessions([
      entry([
        session('opened', { last_message_at: 5, last_opened_at: 5 }),
        session('new', { last_message_at: 9 }),
        session('gone', { last_message_at: 10, archived_at: 10 }),
      ]),
    ])

    expect(rows.map(row => row.session.id)).toEqual(['new', 'opened'])
  })
})

describe('recentlyOpenedSessions', () => {
  it('orders by activity, not by when a session was opened', () => {
    // `visited` was opened last, but `busy` has the newest activity. Viewing a
    // session must not move it to the top.
    const rows = recentlyOpenedSessions([
      entry([
        session('visited', { last_message_at: 10, last_opened_at: 500 }),
        session('busy', { last_message_at: 9_000, last_opened_at: 100 }),
      ]),
    ])

    expect(rows.map(row => row.session.id)).toEqual(['busy', 'visited'])
  })

  it('leaves out sessions that were never opened', () => {
    // An agent can create a session over MCP that the user never looked at.
    const rows = recentlyOpenedSessions([
      entry([session('opened', { last_opened_at: 5 }), session('never')]),
    ])

    expect(rows.map(row => row.session.id)).toEqual(['opened'])
  })

  it('leaves out archived sessions', () => {
    const rows = recentlyOpenedSessions([
      entry([
        session('live', { last_opened_at: 5 }),
        session('gone', { last_opened_at: 9, archived_at: 10 }),
      ]),
    ])

    expect(rows.map(row => row.session.id)).toEqual(['live'])
  })

  it('shows the activity time, the time the list is ordered by', () => {
    const [row] = recentlyOpenedSessions([
      entry([session('s', { last_message_at: 1_200, last_opened_at: 1_700 })]),
    ])

    expect(row?.activityAt).toBe(1_200)
  })
})

describe('groupProjectsByFolder', () => {
  it('lists folders first, then root projects, as the sidebar does', () => {
    const groups = groupProjectsByFolder([
      project('acme', { parent_id: 'work' }),
      project('jean'),
      project('work', { is_folder: true }),
    ])

    expect(groups).toEqual([
      {
        id: 'work',
        title: 'work',
        folder: project('work', { is_folder: true }),
        projects: [project('acme', { parent_id: 'work' })],
      },
      { id: 'root', title: null, folder: null, projects: [project('jean')] },
    ])
  })

  it('orders each level with the Projects sort when given (#186)', () => {
    const entries = [
      project('tools', { is_folder: true, order: 0 }),
      project('clients', { is_folder: true, order: 1 }),
      project('b-site', { parent_id: 'clients', order: 0 }),
      project('a-site', { parent_id: 'clients', order: 1 }),
      project('cli', { parent_id: 'tools' }),
    ]
    const byName = (list: readonly Project[]) =>
      [...list].sort((a, b) => a.name.localeCompare(b.name))
    const groups = groupProjectsByFolder(entries, byName)

    expect(groups.map(group => group.title)).toEqual(['clients', 'tools'])
    expect(groups[0]?.projects.map(p => p.id)).toEqual(['a-site', 'b-site'])
  })

  it('orders folders and projects by their order, not list position', () => {
    const groups = groupProjectsByFolder([
      project('b-site', { parent_id: 'clients', order: 1 }),
      project('notes', { order: 2 }),
      project('a-site', { parent_id: 'clients', order: 0 }),
      project('clients', { is_folder: true, order: 1 }),
      project('cli', { parent_id: 'tools', order: 0 }),
      project('tools', { is_folder: true, order: 0 }),
      project('blog', { order: 1 }),
    ])

    expect(groups.map(group => group.title)).toEqual(['tools', 'clients', null])
    expect(groups[1]?.projects.map(p => p.id)).toEqual(['a-site', 'b-site'])
    expect(groups[2]?.projects.map(p => p.id)).toEqual(['blog', 'notes'])
  })

  it('names a nested folder by its full path', () => {
    const groups = groupProjectsByFolder([
      project('clients', { is_folder: true }),
      project('acme', { is_folder: true, parent_id: 'clients' }),
      project('site', { parent_id: 'acme' }),
    ])

    expect(groups.map(group => group.title)).toEqual(['clients / acme'])
  })

  it('drops folders without projects', () => {
    const groups = groupProjectsByFolder([
      project('empty', { is_folder: true }),
      project('jean'),
    ])

    expect(groups.map(group => group.id)).toEqual(['root'])
  })

  it('survives a folder cycle in hand-edited data', () => {
    const groups = groupProjectsByFolder([
      project('a', { is_folder: true, parent_id: 'b' }),
      project('b', { is_folder: true, parent_id: 'a' }),
      project('p', { parent_id: 'a' }),
    ])

    expect(groups).toHaveLength(1)
    expect(groups[0]?.projects.map(p => p.id)).toEqual(['p'])
  })
})

describe('the entry of the project layer', () => {
  beforeEach(() => {
    useUIStore.setState({
      autoOpenSessionWorktreeIds: new Set(),
      pendingAutoOpenSessionIds: {},
      pendingProjectHomeId: null,
    })
    mocks.navigateToProject.mockClear()
  })

  it('reads a queued session open as a push', () => {
    expect(hasQueuedSessionOpen()).toBe(false)
    useUIStore.getState().markWorktreeForAutoOpenSession('wt-1', 's-1')
    expect(hasQueuedSessionOpen()).toBe(true)
  })

  it('opens a project on its own home page, not its last session', () => {
    openProjectFromTab('p1')

    expect(mocks.navigateToProject).toHaveBeenCalledWith('p1')
    expect(useUIStore.getState().pendingProjectHomeId).toBe('p1')
    // A project open queues no session, so the layer rises as a modal.
    expect(hasQueuedSessionOpen()).toBe(false)
  })
})
