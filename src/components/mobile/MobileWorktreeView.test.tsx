import { useMemo } from 'react'
import { act, render, screen, within } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  groupCardsByStatus,
  flattenGroups,
  type SessionCardData,
  type SessionStatus,
} from '@/components/chat/session-card-utils'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import type { Session } from '@/types/chat'
import type { Worktree } from '@/types/projects'
import {
  MobileNewSessionBar,
  MobileWorktreeView,
  WORKTREE_FILTER_THRESHOLD,
  pickMobileWorktreeId,
  useMobileActiveWorktree,
  type MobileWorktreeSection,
} from './MobileWorktreeView'

const NOW = Math.floor(Date.now() / 1000)

function worktree(id: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    id,
    name: id,
    branch: `feat/${id}`,
    path: `/Users/me/acme/${id}`,
    project_id: 'p1',
    session_type: 'worktree',
    ...extra,
  } as Worktree
}

function card(
  id: string,
  status: SessionStatus,
  extra: Partial<Session> = {}
): SessionCardData {
  return {
    session: {
      id,
      name: `Session ${id}`,
      order: 0,
      created_at: NOW - 3600,
      updated_at: NOW - 3600,
      messages: [],
      ...extra,
    } as Session,
    status,
    automaticStatus: status,
    statusOverride: null,
    label: null,
  } as SessionCardData
}

/** The section the canvas builds: grouped once with the desktop function. */
function section(wt: Worktree, cards: SessionCardData[] = []) {
  const groups = groupCardsByStatus(cards)
  return { worktree: wt, cards: flattenGroups(groups), groups }
}

const base = worktree('main', { session_type: 'base', branch: 'main' })
const checkout = worktree('checkout-redesign', { branch: 'feat/checkout' })
const docs = worktree('docs-update', { branch: 'docs/api' })

/** The canvas wiring: the hook picks, the view shows. */
function Harness({ sections }: { sections: MobileWorktreeSection[] }) {
  const stable = useMemo(() => sections, [sections])
  const { active, ready, select } = useMobileActiveWorktree('p1', stable)
  if (!active) return null
  return (
    <>
      <MobileWorktreeView
        projectId="p1"
        sections={ready}
        active={active}
        onSelect={select}
        canCreateWorktree
        onOpenSession={vi.fn()}
      />
      <MobileNewSessionBar worktree={active.worktree} />
    </>
  )
}

function header() {
  return screen.getByTestId('mobile-worktree-header')
}

beforeEach(() => {
  useChatStore.setState({ lastOpenedPerProject: {}, activeSessionIds: {} })
  useProjectsStore.setState({
    selectedWorktreeId: null,
    selectedProjectId: 'p1',
  })
  useUIStore.setState({
    newWorktreeModalOpen: false,
    newSessionModeTarget: null,
  })
})

describe('pickMobileWorktreeId', () => {
  const sections = [
    section(base),
    section(checkout, [card('a', 'idle', { last_message_at: NOW - 60 })]),
    section(docs, [card('b', 'idle', { last_message_at: NOW - 600 })]),
  ]

  it('takes the worktree of the last opened session', () => {
    expect(pickMobileWorktreeId(sections, 'docs-update')).toBe('docs-update')
  })

  it('else the worktree with the newest session activity', () => {
    expect(pickMobileWorktreeId(sections, null)).toBe('checkout-redesign')
    // A last opened worktree that is gone does not count.
    expect(pickMobileWorktreeId(sections, 'archived')).toBe('checkout-redesign')
  })

  it('else the base worktree, for a project never used', () => {
    expect(pickMobileWorktreeId([section(checkout), section(base)], null)).toBe(
      'main'
    )
  })
})

describe('MobileWorktreeView', () => {
  it('shows a header for the active worktree and its sessions at once', () => {
    render(
      <Harness
        sections={[
          section(base),
          section(checkout, [card('a', 'waiting'), card('b', 'completed')]),
        ]}
      />
    )

    expect(header()).toHaveAttribute('data-worktree-id', 'checkout-redesign')
    expect(header()).toHaveTextContent('checkout-redesign')
    expect(header()).toHaveTextContent('feat/checkout · 2 sessions')
    expect(screen.getByText('Session a')).toBeInTheDocument()
    expect(screen.getByText('Session b')).toBeInTheDocument()
  })

  it('groups the sessions in the desktop order, with counts', () => {
    render(
      <Harness
        sections={[
          section(checkout, [
            card('idle', 'idle'),
            card('done', 'completed'),
            card('wait', 'waiting'),
            card('run', 'vibing'),
          ]),
        ]}
      />
    )

    const groups = screen
      .getAllByRole('region')
      .map(region => region.getAttribute('aria-label'))
    expect(groups).toEqual(['Waiting', 'In Progress', 'Completed', 'Idle'])
    expect(
      within(screen.getByTestId('mobile-session-group-waiting')).getByRole(
        'heading'
      )
    ).toHaveTextContent('Waiting1')
    expect(screen.queryByTestId('mobile-session-group-review')).toBeNull()
  })

  it('keeps scheduled runs in a collapsed group', async () => {
    const user = userEvent.setup()
    render(
      <Harness
        sections={[
          section(checkout, [
            card('regular', 'idle'),
            card('run', 'completed', {
              schedule_id: 'sch-1',
              schedule_name: 'Nightly',
            }),
          ]),
        ]}
      />
    )

    expect(screen.queryByTestId('mobile-session-group-completed')).toBeNull()
    expect(screen.queryByText('Session run')).toBeNull()
    await user.click(
      screen.getByTestId('scheduled-runs-toggle-checkout-redesign')
    )
    expect(screen.getByText('Session run')).toBeInTheDocument()
  })

  it('rows are one line with a short time ago and an unread dot', () => {
    render(
      <Harness
        sections={[
          section(checkout, [
            card('a', 'review', {
              last_message_at: NOW - 4 * 60,
              last_run_status: 'completed',
            }),
          ]),
        ]}
      />
    )

    const row = screen.getByRole('button', { name: /Session a/ })
    expect(row).toHaveTextContent('4m')
    expect(row).not.toHaveTextContent('ago')
    expect(within(row).getByTestId('session-row-unread')).toBeInTheDocument()
  })

  it('shows "No sessions" for an empty worktree, with the button', () => {
    render(<Harness sections={[section(base)]} />)

    expect(screen.getByTestId('mobile-worktree-no-sessions')).toHaveTextContent(
      'No sessions'
    )
    expect(screen.getByTestId('mobile-new-session')).toBeInTheDocument()
  })

  describe('the switcher', () => {
    const sections = [
      section(base, [card('m', 'idle')]),
      section(checkout, [card('a', 'idle', { last_message_at: NOW - 60 })]),
      section(docs),
    ]

    it('lists every worktree in canvas order with a check on the active one', async () => {
      const user = userEvent.setup()
      render(<Harness sections={sections} />)
      await user.click(header())

      const options = screen.getAllByRole('option')
      expect(options.map(o => o.getAttribute('data-testid'))).toEqual([
        'mobile-worktree-option-main',
        'mobile-worktree-option-checkout-redesign',
        'mobile-worktree-option-docs-update',
      ])
      expect(options[1]).toHaveAttribute('aria-selected', 'true')
      expect(options[0]).toHaveAttribute('aria-selected', 'false')
      expect(options[0]).toHaveTextContent('main · base')
      // Few worktrees: no filter field.
      expect(screen.queryByLabelText('Filter worktrees')).toBeNull()
    })

    it('switches the worktree like the desktop selection and persists it', async () => {
      const user = userEvent.setup()
      render(<Harness sections={sections} />)
      await user.click(header())
      await user.click(screen.getByTestId('mobile-worktree-option-main'))

      expect(header()).toHaveAttribute('data-worktree-id', 'main')
      expect(screen.getByText('Session m')).toBeInTheDocument()
      expect(useProjectsStore.getState().selectedWorktreeId).toBe('main')
      expect(useChatStore.getState().lastOpenedPerProject.p1).toEqual({
        worktreeId: 'main',
        sessionId: 'm',
      })
      expect(screen.queryByRole('listbox')).toBeNull()
    })

    it('switches to a worktree without sessions', async () => {
      const user = userEvent.setup()
      render(<Harness sections={sections} />)
      await user.click(header())
      await user.click(screen.getByTestId('mobile-worktree-option-docs-update'))

      expect(header()).toHaveAttribute('data-worktree-id', 'docs-update')
      expect(useProjectsStore.getState().selectedWorktreeId).toBe('docs-update')

      // A session opened elsewhere in the project wins over that pick.
      act(() =>
        useChatStore.getState().setLastOpenedForProject('p1', 'main', 'm')
      )
      expect(header()).toHaveAttribute('data-worktree-id', 'main')
    })

    it('opens the existing new-worktree dialog', async () => {
      const user = userEvent.setup()
      render(<Harness sections={sections} />)
      await user.click(header())
      await user.click(screen.getByTestId('mobile-worktree-new'))

      expect(useUIStore.getState().newWorktreeModalOpen).toBe(true)
      expect(useProjectsStore.getState().selectedProjectId).toBe('p1')
    })

    it('filters when there are more than a handful of worktrees', async () => {
      const user = userEvent.setup()
      const many = Array.from(
        { length: WORKTREE_FILTER_THRESHOLD + 1 },
        (_, i) => section(worktree(`wt-${i}`))
      )
      many.push(section(worktree('payments', { branch: 'fix/stripe' })))
      render(<Harness sections={many} />)
      await user.click(header())

      await user.type(screen.getByLabelText('Filter worktrees'), 'stripe')
      expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
        expect.stringContaining('payments'),
      ])
    })
  })

  it('the sticky button starts a session in the active worktree', async () => {
    const user = userEvent.setup()
    render(<Harness sections={[section(base), section(checkout)]} />)
    await user.click(screen.getByTestId('mobile-new-session'))

    expect(useUIStore.getState().newSessionModeTarget).toEqual({
      worktreeId: 'main',
      worktreePath: '/Users/me/acme/main',
      origin: 'canvas',
      intent: 'picker',
    })
  })
})
