import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@/test/test-utils'
import { useProjectsStore } from '@/store/projects-store'
import { SessionGraphPanel, sessionHasGraphPanel } from './SessionGraphPanel'
import { derived, detail, node } from './graph-test-fixtures'

const mocks = vi.hoisted(() => ({
  setServes: vi.fn(),
  changeServes: vi.fn(),
  setPermission: vi.fn(),
  resolvedPermission: undefined as
    | { permission: string; source: string }
    | undefined,
  openGraphView: vi.fn(),
  openLinkToGraph: vi.fn(),
}))

const serving = (sessionId: string, sessionName: string) => ({
  sessionId,
  sessionName,
  projectId: 'p1',
  worktreeId: 'w1',
  worktreeName: 'issue-77',
  status: 'running',
  roleId: null,
})

const graph = detail({
  nodes: [
    node('grp', 'Graph layer'),
    node('pcs', 'Parent/child sessions', {
      state: 'done',
      relations: [{ kind: 'part-of', target: 'grp' }],
    }),
    node('n77', 'Session network view', {
      description: 'Show sessions as a network.',
      relations: [
        { kind: 'part-of', target: 'grp' },
        { kind: 'depends-on', target: 'pcs' },
      ],
      attachments: [{ kind: 'issue', value: 'azeitler/splitkick#77' }],
    }),
    node('gs1', 'Graph support v1', {
      relations: [{ kind: 'part-of', target: 'grp' }],
    }),
  ],
  derived: {
    n77: derived({
      active: true,
      serving: [serving('me', 'Network view'), serving('s2', 'Other one')],
    }),
    grp: derived({ progressDone: 1, progressTotal: 3 }),
  },
  incoming: {
    n77: [
      { kind: 'depends-on', source: 'gs1', external: false },
      { kind: 'part-of', source: 'x', external: false },
    ],
  },
})

vi.mock('@/services/graphs', () => ({
  useGraph: () => ({ data: graph }),
  useGraphs: () => ({ data: [{ id: 'g1', title: 'Splitkick roadmap' }] }),
  useGraphChanges: () => ({ data: [] }),
  useGraphRequests: () => ({ data: [] }),
  useSetSessionServes: () => ({ mutate: mocks.setServes }),
  useChangeSessionServes: () => ({
    mutate: mocks.changeServes,
    isPending: false,
  }),
  useSetSessionGraphPermission: () => ({ mutate: mocks.setPermission }),
  useSessionGraphPermission: () => ({ data: mocks.resolvedPermission }),
}))
vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: { role_profiles: [] } }),
}))
vi.mock('@/lib/graph-view', () => ({ openGraphView: mocks.openGraphView }))
vi.mock('@/lib/navigate-to-session', () => ({ navigateToSession: vi.fn() }))
vi.mock('@/lib/link-to-graph', () => ({
  openLinkToGraph: mocks.openLinkToGraph,
}))

const worker = {
  id: 'me',
  name: 'Network view',
  serves: ['g1#n77'],
  role_id: null,
  graph_permission: 'read',
}

describe('SessionGraphPanel', () => {
  beforeEach(() => {
    mocks.setServes.mockClear()
    mocks.changeServes.mockClear()
    mocks.setPermission.mockClear()
    mocks.resolvedPermission = undefined
    mocks.openGraphView.mockClear()
    mocks.openLinkToGraph.mockClear()
    useProjectsStore.getState().setGraphDetailsShown(false)
    useProjectsStore.getState().setGraphRelationsShown(false)
  })

  it('is only for sessions that serve something or have an agent', () => {
    expect(sessionHasGraphPanel(worker)).toBe(true)
    expect(sessionHasGraphPanel({ ...worker, serves: [], role_id: 'a1' })).toBe(
      true
    )
    expect(sessionHasGraphPanel({ ...worker, serves: [] })).toBe(false)
    expect(sessionHasGraphPanel(null)).toBe(false)
  })

  it('shows only the node card until "Show details"', async () => {
    render(<SessionGraphPanel session={worker} />)
    expect(screen.queryByTestId('session-graph-expert')).toBeNull()
    expect(screen.queryByText('Before and after')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Show details' }))
    expect(screen.getByTestId('session-graph-expert')).toBeInTheDocument()
    expect(screen.getByText('Other sessions on this node')).toBeInTheDocument()
    // Relationships are their own foldout, not part of the details.
    expect(screen.queryByText('Before and after')).toBeNull()
  })

  it('opens the Relationships foldout with before, after and siblings', async () => {
    render(<SessionGraphPanel session={worker} />)
    const toggle = screen.getByTestId('graph-relations-toggle')
    // depends on 1, needed by 1, siblings 2
    expect(toggle).toHaveTextContent('Relationships(4)')
    await userEvent.click(toggle)
    expect(screen.getByText('Before and after')).toBeInTheDocument()
    expect(screen.getByTestId('graph-siblings')).toBeInTheDocument()
    expect(screen.queryByTestId('session-graph-expert')).toBeNull()
  })

  it('has no Relationships foldout for a whole-graph session', () => {
    render(<SessionGraphPanel session={{ ...worker, serves: ['g1'] }} />)
    expect(screen.queryByTestId('graph-relations-toggle')).toBeNull()
  })

  it('shows the node card of a worker and opens it in the graph', async () => {
    render(<SessionGraphPanel session={worker} />)
    const card = screen.getByTestId('session-graph-node-card')
    expect(card).toHaveTextContent('Splitkick roadmap')
    expect(card).toHaveTextContent('Session network view')
    expect(card).toHaveTextContent('Planned')
    expect(within(card).getByTestId('node-active-badge')).toBeInTheDocument()
    expect(within(card).getByTestId('graph-next')).toHaveTextContent(
      'Next: Graph support v1'
    )
    await userEvent.click(screen.getByRole('button', { name: /Open in graph/ }))
    expect(mocks.openGraphView).toHaveBeenCalledWith('g1', 'n77')
  })

  it('changes the link through the Link to Graph dialog', async () => {
    render(<SessionGraphPanel session={worker} />)
    await userEvent.click(screen.getByRole('button', { name: 'Change link…' }))
    expect(mocks.openLinkToGraph).toHaveBeenCalledWith(worker)
  })

  it('offers Link to Graph… when the session is not linked', async () => {
    const agentOnly = { ...worker, serves: [], role_id: 'a1' }
    render(<SessionGraphPanel session={agentOnly} />)
    expect(
      screen.getByText('This session is not linked to a graph.')
    ).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: 'Link to Graph…' })
    )
    expect(mocks.openLinkToGraph).toHaveBeenCalledWith(agentOnly)
  })

  it('shows progress, requests and changes for a whole-graph session', () => {
    render(<SessionGraphPanel session={{ ...worker, serves: ['g1'] }} />)
    const card = screen.getByTestId('session-graph-manager-card')
    expect(card).toHaveTextContent('1/4 done')
    expect(screen.queryByTestId('panel-requests')).toBeNull()
  })

  describe('expert layer and relationships', () => {
    beforeEach(() => {
      useProjectsStore.getState().setGraphDetailsShown(true)
      useProjectsStore.getState().setGraphRelationsShown(true)
    })

    it('lists before/after and the siblings with this session marked', () => {
      render(<SessionGraphPanel session={worker} />)
      expect(screen.getByText('depends on')).toBeInTheDocument()
      expect(screen.getByText('needed by')).toBeInTheDocument()
      const siblings = screen.getByTestId('graph-siblings')
      const rows = within(siblings).getAllByRole('listitem')
      expect(rows.map(r => r.textContent)).toEqual([
        'Parent/child sessions',
        'Session network viewthis session',
        'Graph support v1',
      ])
    })

    it('lists other sessions on the node, not itself', () => {
      render(<SessionGraphPanel session={worker} />)
      expect(screen.getByText('Other one')).toBeInTheDocument()
      expect(screen.queryByText('Network view')).toBeNull()
    })

    it('removes a link in the Serves section without replacing the list', async () => {
      render(<SessionGraphPanel session={worker} />)
      await userEvent.click(
        screen.getByRole('button', {
          name: 'Stop serving Splitkick roadmap › Session network view',
        })
      )
      expect(mocks.changeServes).toHaveBeenCalledWith(
        { sessionId: 'me', remove: ['g1#n77'] },
        expect.anything()
      )
    })

    it('changes the permission', async () => {
      render(<SessionGraphPanel session={worker} />)
      await userEvent.selectOptions(
        screen.getByLabelText('Graph permission'),
        'write'
      )
      expect(mocks.setPermission).toHaveBeenCalledWith({
        sessionId: 'me',
        permission: 'write',
      })
    })

    it('shows the default write for a session without a level (#178)', () => {
      mocks.resolvedPermission = { permission: 'write', source: 'default' }
      render(
        <SessionGraphPanel session={{ ...worker, graph_permission: null }} />
      )
      expect(screen.getByLabelText('Graph permission')).toHaveValue('write')
      expect(screen.getByText('(default)')).toBeInTheDocument()
    })

    it('shows a read-only level inherited from the starting session', () => {
      mocks.resolvedPermission = { permission: 'read', source: 'inherited' }
      render(
        <SessionGraphPanel session={{ ...worker, graph_permission: null }} />
      )
      expect(screen.getByLabelText('Graph permission')).toHaveValue('read')
      expect(
        screen.getByText('(read-only, from the session that started it)')
      ).toBeInTheDocument()
    })
  })
})
