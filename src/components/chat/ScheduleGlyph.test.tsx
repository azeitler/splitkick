import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { Session } from '@/types/chat'
import { formatMessageTimestamp } from '@/lib/relative-time'
import { ScheduleGlyph } from './ScheduleGlyph'
import {
  computeSessionCardData,
  type ChatStoreState,
} from './session-card-utils'

const now = new Date(2026, 0, 5, 12, 0).getTime()
const fireAt = now / 1000 + 2 * 3600

const storeState = (sending = false): ChatStoreState =>
  ({
    sendingSessionIds: sending ? { s1: true } : {},
    executingModes: sending ? { s1: 'build' } : {},
    executionModes: {},
    activeToolCalls: {},
    streamingContents: {},
    streamingContentBlocks: {},
    streamingThinkingContent: {},
    answeredQuestions: {},
    waitingForInputSessionIds: {},
    reviewingSessions: {},
    pendingPermissionDenials: {},
    pendingCodexPermissionRequests: {},
    pendingOpencodePermissionRequests: {},
    pendingCodexCommandApprovalRequests: {},
    pendingCodexUserInputRequests: {},
    pendingCodexMcpElicitationRequests: {},
    pendingCodexDynamicToolCallRequests: {},
    sessionDigests: {},
    sessionLabels: {},
    sessionStatusOverrides: {},
  }) as unknown as ChatStoreState

const scheduled = {
  scheduled_wakeup: {
    fire_at_unix: fireAt,
    scheduled_at_unix: now / 1000,
    delay_seconds: 7200,
    prompt: 'Run the checks',
    reason: '',
    tool_call_id: '',
  },
} satisfies Partial<Session>

const waitingForPlan = {
  waiting_for_input: true,
  waiting_for_input_type: 'plan',
} satisfies Partial<Session>

function renderGlyph(session: Partial<Session>, sending = false) {
  const card = computeSessionCardData(
    {
      id: 's1',
      name: 'Nightly report',
      order: 0,
      created_at: 1,
      updated_at: 1,
      messages: [],
      last_run_status: 'completed',
      ...session,
    },
    storeState(sending)
  )
  render(<ScheduleGlyph card={card} />)
  return card.status
}

describe('ScheduleGlyph', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
  })
  afterEach(() => vi.useRealTimers())

  it('marks a scheduled session that waits for a plan approval', () => {
    expect(renderGlyph({ ...scheduled, ...waitingForPlan })).toBe(
      'plan_approval'
    )
    expect(screen.getByTestId('schedule-glyph')).toHaveAccessibleName(
      `Scheduled · next in 2h (${formatMessageTimestamp(fireAt, now)})`
    )
  })

  it('marks a scheduled session while it runs', () => {
    expect(renderGlyph(scheduled, true)).toBe('vibing')
    expect(screen.getByTestId('schedule-glyph')).toBeInTheDocument()
  })

  it('marks a scheduled session that is in review', () => {
    expect(renderGlyph({ ...scheduled, is_reviewing: true })).toBe('review')
    expect(screen.getByTestId('schedule-glyph')).toBeInTheDocument()
  })

  it('adds nothing when the status already says Scheduled', () => {
    expect(renderGlyph(scheduled)).toBe('scheduled')
    expect(screen.queryByTestId('schedule-glyph')).toBeNull()
  })

  // The backend leaves `scheduled_wakeup` out when every schedule is paused
  // (`next_wakeup_for_session`), so this is also the paused case.
  it('shows no mark without an active schedule', () => {
    expect(renderGlyph(waitingForPlan)).toBe('plan_approval')
    expect(screen.queryByTestId('schedule-glyph')).toBeNull()
  })

  it('keeps the time in the tooltip current', () => {
    renderGlyph({ ...scheduled, ...waitingForPlan })
    act(() => vi.advanceTimersByTime(90 * 60_000))
    expect(screen.getByTestId('schedule-glyph')).toHaveAccessibleName(
      /next in 30m/
    )
  })
})
