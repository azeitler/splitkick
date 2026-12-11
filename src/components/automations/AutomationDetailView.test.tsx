import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { confirmDialog, render, screen, waitFor } from '@/test/test-utils'
import { useUIStore } from '@/store/ui-store'
import type { AllSessionsResponse, Session } from '@/types/chat'
import type { Automation, AutomationRun } from '@/types/automations'
import { AutomationDetailView } from './AutomationDetailView'
import { automationRunState } from './AutomationRuns'
import { NEW_AUTOMATION_ID } from '@/lib/automations-view'

const mocks = vi.hoisted(() => ({
  automations: [] as Automation[],
  sessions: undefined as AllSessionsResponse | undefined,
  runAutomation: vi.fn().mockResolvedValue({
    run_id: 'r-new',
    session_id: 's-new',
    worktree_id: 'w1',
    project_id: 'p1',
  }),
  createAutomation: vi.fn(),
  updateAutomation: vi.fn().mockResolvedValue({}),
  deleteAutomation: vi.fn().mockResolvedValue(true),
  setAutomationEnabled: vi.fn().mockResolvedValue({}),
  navigateToSession: vi.fn(),
}))

vi.mock('@/services/automations', () => ({
  automationsQueryKeys: { all: ['automations'] },
  useAutomations: () => ({ data: mocks.automations, isLoading: false }),
  runAutomation: mocks.runAutomation,
  createAutomation: mocks.createAutomation,
  updateAutomation: mocks.updateAutomation,
  deleteAutomation: mocks.deleteAutomation,
  setAutomationEnabled: mocks.setAutomationEnabled,
}))
vi.mock('@/services/chat', () => ({
  useAllSessions: () => ({ data: mocks.sessions }),
}))
vi.mock('@/services/projects', () => ({
  useProjects: () => ({ data: [{ id: 'p1', name: 'Acme' }] }),
  useWorktrees: () => ({
    data: [
      { id: 'w1', name: 'main', session_type: 'base', project_id: 'p1' },
      { id: 'w2', name: 'feature-x', session_type: 'worktree' },
    ],
  }),
}))
vi.mock('@/lib/navigate-to-session', () => ({
  navigateToSession: mocks.navigateToSession,
}))

const nowSec = Math.floor(Date.now() / 1000)

function automation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'a-1',
    name: 'Release notes',
    prompt: 'Write notes since {{since}}',
    params: [{ name: 'since', label: 'Since tag' }],
    target: { project_id: 'p1', worktree: { kind: 'base' } },
    trigger: { kind: 'manual' },
    enabled: true,
    origin: 'user',
    created_at_unix: nowSec - 86_400,
    updated_at_unix: nowSec - 86_400,
    history: [],
    ...overrides,
  }
}

function show(automationId = 'a-1') {
  return render(<AutomationDetailView automationId={automationId} />)
}

describe('AutomationDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useUIStore.setState({ activeAutomationId: 'a-1' })
    mocks.automations = [automation()]
    mocks.sessions = {
      entries: [
        {
          project_id: 'p1',
          project_name: 'Acme',
          worktree_id: 'w1',
          worktree_name: 'main',
          worktree_path: '/tmp/w1',
          sessions: [
            { id: 's-done', name: 'Release notes: v1.2' },
          ] as AllSessionsResponse['entries'][number]['sessions'],
        },
      ],
    }
  })

  it('shows the prompt, the target and the runs, which open their session', async () => {
    mocks.automations = [
      automation({
        history: [
          {
            run_id: 'r1',
            started_at_unix: nowSec - 600,
            trigger: 'manual',
            params: { since: 'v1.2' },
            outcome: 'queued',
            session_id: 's-done',
            end: 'completed',
          },
        ],
      }),
    ]
    show()
    expect(screen.getByTestId('automation-detail-prompt')).toHaveTextContent(
      'Write notes since {{since}}'
    )
    expect(screen.getByText(/Acme › Base checkout/)).toBeInTheDocument()
    expect(screen.getByText('since: v1.2')).toBeInTheDocument()
    await userEvent.click(screen.getByText('Release notes: v1.2'))
    expect(mocks.navigateToSession).toHaveBeenCalledWith({
      projectId: 'p1',
      worktreeId: 'w1',
      sessionId: 's-done',
    })
  })

  it('asks for the params, then starts the run with them', async () => {
    show()
    await userEvent.click(screen.getByTestId('automation-run-now'))
    const start = screen.getByTestId('run-automation-start')
    expect(start).toBeDisabled()
    await userEvent.type(screen.getByTestId('run-param-since'), 'v2.0')
    await userEvent.click(start)
    await waitFor(() =>
      expect(mocks.runAutomation).toHaveBeenCalledWith('a-1', { since: 'v2.0' })
    )
  })

  it('starts at once when there is nothing to ask', async () => {
    mocks.automations = [
      automation({
        prompt: 'Check the build',
        params: [],
      }),
    ]
    show()
    await userEvent.click(screen.getByTestId('automation-run-now'))
    await waitFor(() =>
      expect(mocks.runAutomation).toHaveBeenCalledWith('a-1', {})
    )
    expect(screen.queryByTestId('run-automation-dialog')).toBeNull()
  })

  it('offers Pause only for a repeating automation', () => {
    show()
    expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull()
    mocks.automations = [
      automation({
        params: [{ name: 'since', label: '', default: 'last tag' }],
        trigger: { kind: 'cron', cron: '0 9 * * 1', tz: 'Europe/Berlin' },
        next_fire_unix: nowSec + 3600,
      }),
    ]
    show()
    expect(screen.getByRole('button', { name: /Pause/ })).toBeInTheDocument()
  })

  it('deletes after the confirm and closes the view', async () => {
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await confirmDialog()
    await waitFor(() =>
      expect(mocks.deleteAutomation).toHaveBeenCalledWith('a-1')
    )
    expect(useUIStore.getState().activeAutomationId).toBeNull()
  })

  it('creates a new automation from the form and opens it', async () => {
    mocks.createAutomation.mockResolvedValue(automation({ id: 'a-new' }))
    show(NEW_AUTOMATION_ID)
    await userEvent.type(screen.getByLabelText('Name'), 'Triage')
    await userEvent.click(screen.getByLabelText('Prompt'))
    await userEvent.paste('Triage issue {{issue}}')
    await userEvent.click(
      screen.getByRole('button', { name: /Add \{\{issue\}\}/ })
    )
    await userEvent.click(screen.getByTestId('automation-save'))
    await waitFor(() => expect(mocks.createAutomation).toHaveBeenCalled())
    const input = mocks.createAutomation.mock.calls[0]?.[0]
    expect(input).toMatchObject({
      name: 'Triage',
      prompt: 'Triage issue {{issue}}',
      params: [{ name: 'issue', label: '' }],
      target: { project_id: 'p1', worktree: { kind: 'base' } },
      trigger: { kind: 'manual' },
      template: { executionMode: 'plan' },
    })
    expect(useUIStore.getState().activeAutomationId).toBe('a-new')
  })

  it('shows the backend error under the form', async () => {
    mocks.createAutomation.mockRejectedValue(
      'An automation named "Triage" exists already'
    )
    show(NEW_AUTOMATION_ID)
    await userEvent.type(screen.getByLabelText('Name'), 'Triage')
    await userEvent.type(screen.getByLabelText('Prompt'), 'Hi')
    await userEvent.click(screen.getByTestId('automation-save'))
    expect(
      await screen.findByTestId('automation-editor-error')
    ).toHaveTextContent('exists already')
  })

  it('asks before saving a Yolo automation', async () => {
    mocks.createAutomation.mockResolvedValue(automation({ id: 'a-yolo' }))
    show(NEW_AUTOMATION_ID)
    await userEvent.type(screen.getByLabelText('Name'), 'Fixer')
    await userEvent.type(screen.getByLabelText('Prompt'), 'Fix lint')
    await userEvent.selectOptions(screen.getByLabelText('Mode'), 'yolo')
    await userEvent.click(screen.getByTestId('automation-save'))
    expect(mocks.createAutomation).not.toHaveBeenCalled()
    await confirmDialog()
    await waitFor(() => expect(mocks.createAutomation).toHaveBeenCalled())
  })
})

describe('automationRunState', () => {
  const run = (overrides: Partial<AutomationRun>): AutomationRun => ({
    run_id: 'r1',
    started_at_unix: nowSec,
    trigger: 'manual',
    params: {},
    outcome: 'queued',
    session_id: 's1',
    ...overrides,
  })
  const session = (overrides: Partial<Session>) =>
    ({ id: 's1', name: 'S', ...overrides }) as Session

  it('reads the recorded end first, then the session', () => {
    expect(automationRunState(run({ outcome: 'failed' }), undefined)).toBe(
      'failed'
    )
    expect(automationRunState(run({ end: 'cancelled' }), undefined)).toBe(
      'cancelled'
    )
    expect(automationRunState(run({}), undefined)).toBe('queued')
    expect(
      automationRunState(
        run({}),
        session({
          queued_messages: [
            { id: 'q', automationRunId: 'r1' },
          ] as Session['queued_messages'],
        })
      )
    ).toBe('queued')
    expect(
      automationRunState(run({}), session({ last_run_status: 'running' }))
    ).toBe('running')
    expect(automationRunState(run({ end: 'waiting' }), session({}))).toBe(
      'completed'
    )
  })
})
