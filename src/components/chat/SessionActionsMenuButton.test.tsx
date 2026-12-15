import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@/test/test-utils'
import type { Session } from '@/types/chat'
import {
  SessionActionsMenuButton,
  TOUCH_SESSION_MENU_CLASS,
} from './SessionActionsMenuButton'
import type { SessionCardData } from './session-card-utils'

const forkInPlace = vi.fn()
const forkToWorktree = vi.fn()

vi.mock('./hooks/useSessionFork', () => ({
  useSessionFork: () => ({ forkInPlace, forkToWorktree }),
}))

const session = {
  id: 'session-a',
  name: 'Investigation',
  order: 0,
  created_at: 1,
  updated_at: 1,
  messages: [],
} as Session

const card = {
  session,
  status: 'idle',
  automaticStatus: 'idle',
  statusOverride: null,
  label: null,
} as SessionCardData

function renderButton() {
  render(
    <SessionActionsMenuButton
      card={card}
      worktreeId="worktree-1"
      onRename={vi.fn()}
      onManageLabels={vi.fn()}
      onArchive={vi.fn()}
      onDelete={vi.fn()}
    />
  )
  return screen.getByRole('button', { name: 'Session actions' })
}

describe('SessionActionsMenuButton', () => {
  beforeEach(() => {
    forkInPlace.mockReset()
    forkToWorktree.mockReset()
  })

  it('is a 44 px touch target', () => {
    expect(renderButton()).toHaveClass('size-11')
  })

  it('opens the session context menu on a tap', async () => {
    const user = userEvent.setup()
    await user.click(renderButton())

    const menu = await screen.findByRole('menu')
    for (const cls of TOUCH_SESSION_MENU_CLASS.split(' ')) {
      expect(menu).toHaveClass(cls)
    }
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeVisible()
    expect(
      screen.getByRole('menuitem', { name: 'Archive Session' })
    ).toBeVisible()
  })

  it('forks the session from the menu', async () => {
    const user = userEvent.setup()
    await user.click(renderButton())

    // Open the submenu by keyboard; a pointer move closes it again in jsdom.
    const fork = await screen.findByRole('menuitem', { name: /^fork$/i })
    fork.focus()
    fireEvent.keyDown(fork, { key: 'ArrowRight' })
    await user.click(
      await screen.findByRole('menuitem', { name: 'Same Worktree' })
    )

    expect(forkInPlace).toHaveBeenCalledWith({
      worktreeId: 'worktree-1',
      sessionId: 'session-a',
    })
  })
})
