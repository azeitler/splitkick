import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen } from '@/test/test-utils'
import { useUIStore } from '@/store/ui-store'
import type { Automation } from '@/types/automations'
import { NEW_AUTOMATION_ID } from '@/lib/automations-view'
import { SidebarAutomationsSection } from './SidebarAutomationsSection'

const mocks = vi.hoisted(() => ({ automations: [] as Automation[] }))

vi.mock('@/services/automations', () => ({
  useAutomations: () => ({ data: mocks.automations }),
}))
vi.mock('@/services/chat', () => ({
  useAllSessions: () => ({ data: undefined }),
}))

const nowSec = Math.floor(Date.now() / 1000)

function automation(overrides: Partial<Automation>): Automation {
  return {
    id: 'a-1',
    name: 'Release notes',
    prompt: 'Hi',
    params: [],
    target: { project_id: 'p1', worktree: { kind: 'base' } },
    trigger: { kind: 'manual' },
    enabled: true,
    origin: 'user',
    created_at_unix: nowSec,
    updated_at_unix: nowSec,
    history: [],
    ...overrides,
  }
}

describe('SidebarAutomationsSection', () => {
  beforeEach(() => {
    useUIStore.setState({ activeAutomationId: null })
    mocks.automations = []
  })

  it('offers New automation also when the list is empty', async () => {
    render(<SidebarAutomationsSection />)
    expect(screen.getByTestId('sidebar-automations-empty')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('sidebar-automation-new'))
    expect(useUIStore.getState().activeAutomationId).toBe(NEW_AUTOMATION_ID)
    expect(useUIStore.getState().sidebarTab).toBe('automations')
  })

  it('lists automations with their repeat and last run, and opens one', async () => {
    mocks.automations = [
      automation({
        history: [
          {
            run_id: 'r1',
            started_at_unix: nowSec,
            trigger: 'manual',
            params: {},
            outcome: 'failed',
            error: 'The worktree no longer exists',
          },
        ],
      }),
      automation({
        id: 'a-2',
        name: 'Nightly check',
        params: [],
        trigger: { kind: 'cron', cron: '0 2 * * *', tz: 'UTC' },
        enabled: false,
      }),
    ]
    render(<SidebarAutomationsSection />)
    const first = screen.getByTestId('sidebar-automation-row-a-1')
    expect(first).toHaveTextContent('Only on demand')
    expect(
      first.querySelector('[data-testid="sidebar-automation-last-state"]')
    ).toHaveAttribute('data-state', 'failed')
    expect(screen.getByTestId('sidebar-automation-row-a-2')).toHaveTextContent(
      'Paused'
    )
    await userEvent.click(first)
    expect(useUIStore.getState().activeAutomationId).toBe('a-1')
  })
})
