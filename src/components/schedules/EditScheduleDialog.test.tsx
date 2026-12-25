import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { fireEvent, render, screen } from '@/test/test-utils'
import type { Schedule } from '@/types/chat'
import type * as Environment from '@/lib/environment'
import { defaultPreferences } from '@/types/preferences'
import { EditScheduleDialog } from './EditScheduleDialog'

const invoke = vi.fn()

vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<object>()),
  invoke: (...args: unknown[]) => invoke(...args),
}))
vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<typeof Environment>()),
  hasBackend: () => true,
}))
vi.mock('@/hooks/useInstalledBackends', () => ({
  useInstalledBackends: () => ({
    installedBackends: ['claude', 'codex'],
    isLoading: false,
  }),
}))
// The composer's picker has its own tests; here one click picks a model.
vi.mock('@/components/chat/toolbar/DesktopBackendModelPicker', () => ({
  DesktopBackendModelPicker: (props: {
    selectedBackend: string
    selectedModel: string
    onBackendModelChange: (backend: string, model: string) => void
  }) => (
    <button
      type="button"
      onClick={() => props.onBackendModelChange('codex', 'gpt-5.5')}
    >
      {props.selectedBackend}/{props.selectedModel}
    </button>
  ),
}))

const server = (name: string, backend = 'claude') => ({
  name,
  config: { command: name },
  scope: 'user',
  disabled: false,
  backend,
})

const schedule: Schedule = {
  id: 'nightly',
  origin: 'user',
  session_id: 's1',
  worktree_id: 'w1',
  prompt: 'check the build',
  reason: '',
  target: 'session',
  fire_at_unix: Math.floor(Date.now() / 1000) + 7200,
  created_at_unix: 0,
  template: {
    backend: 'claude',
    model: 'claude-opus-4-8[1m]',
    executionMode: 'plan',
    enabledMcpServers: ['tracker', 'old-server'],
  },
}

function show(overrides: Partial<Schedule> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined)
  render(
    <EditScheduleDialog
      schedule={{ ...schedule, ...overrides }}
      onOpenChange={vi.fn()}
      onSave={onSave}
    />
  )
  return onSave
}

const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }))

async function pickMode(name: RegExp) {
  await userEvent.click(screen.getByRole('button', { name: /plan/i }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name }))
}

describe('EditScheduleDialog', () => {
  beforeEach(() => {
    invoke.mockReset()
    invoke.mockImplementation((command: string, args?: { backend?: string }) =>
      Promise.resolve(
        {
          load_preferences: defaultPreferences,
          list_projects: [],
          list_all_sessions: {
            entries: [
              {
                project_id: 'p1',
                project_name: 'Acme',
                worktree_id: 'w1',
                worktree_name: 'main',
                worktree_path: '/tmp/w1',
                sessions: [
                  {
                    id: 's1',
                    name: 'Release check',
                    backend: 'codex',
                    selected_model: 'gpt-5.4',
                    selected_execution_mode: 'build',
                  },
                ],
              },
            ],
          },
          get_mcp_servers:
            args?.backend === 'claude'
              ? [server('tracker'), server('docs')]
              : [server('codex-tools', 'codex')],
        }[command] ?? null
      )
    )
  })

  it('saves no settings when only the prompt changes', async () => {
    const onSave = show()
    fireEvent.change(screen.getByLabelText('Prompt'), {
      target: { value: 'new prompt' },
    })
    await save()
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: 'nightly',
        prompt: 'new prompt',
        settings: undefined,
      })
    )
  })

  it('names a stored MCP server that is gone, and changes the servers', async () => {
    const onSave = show()
    expect(await screen.findByText(/Not found: old-server/)).toBeInTheDocument()
    const menu = screen.getByRole('button', { name: 'MCP servers' })
    expect(menu).toHaveTextContent('tracker, old-server')

    await userEvent.click(menu)
    await userEvent.click(
      await screen.findByRole('menuitemcheckbox', { name: /old-server/ })
    )
    await userEvent.click(
      screen.getByRole('menuitemcheckbox', { name: /docs/ })
    )
    await userEvent.keyboard('{Escape}')
    await save()
    expect(onSave.mock.calls[0]?.[0].settings).toEqual({
      backend: 'claude',
      enabledMcpServers: ['tracker', 'docs'],
    })
  })

  it('asks before a change to Yolo, not for a schedule that already has it', async () => {
    const onSave = show()
    await pickMode(/yolo/i)
    await save()
    expect(onSave).not.toHaveBeenCalled()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save in Yolo mode' })
    )
    expect(onSave.mock.calls[0]?.[0].settings).toEqual({
      executionMode: 'yolo',
    })
  })

  it('keeps a confirmed Yolo schedule without asking again', async () => {
    const onSave = show({
      template: { ...schedule.template, executionMode: 'yolo' },
    })
    await save()
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('a new backend takes its own servers', async () => {
    const onSave = show()
    await screen.findByText(/Not found: old-server/)
    await userEvent.click(
      screen.getByRole('button', { name: 'claude/claude-opus-4-8[1m]' })
    )
    await save()
    expect(onSave.mock.calls[0]?.[0].settings).toMatchObject({
      backend: 'codex',
      model: 'gpt-5.5',
      provider: null,
      executionMode: 'plan',
      enabledMcpServers: null,
    })
  })

  it('shows the settings of the session when the schedule stores none', async () => {
    const onSave = show({ template: undefined })
    expect(
      await screen.findByRole('button', { name: 'codex/gpt-5.4' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /build/i })).toBeInTheDocument()
    await save()
    expect(onSave.mock.calls[0]?.[0].settings).toBeUndefined()
  })
})
