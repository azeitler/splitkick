import { describe, expect, it } from 'vitest'
import type { SessionStatus } from '@/components/chat/session-card-utils'
import { isSessionStateFilter } from '@/types/ui-state'
import {
  emptyFilterText,
  filterByState,
  hiddenSessionsText,
  matchesSessionStateFilter,
} from './session-state-filter'

const ALL_STATUSES: SessionStatus[] = [
  'idle',
  'planning',
  'vibing',
  'yoloing',
  'reviewing',
  'waiting',
  'plan_approval',
  'input_required',
  'review',
  'paused',
  'permission',
  'command_approval',
  'mcp_input',
  'tool_approval',
  'scheduled',
  'completed',
  'cancelled',
  'crashed',
]

const NEEDS_ME: SessionStatus[] = [
  'waiting',
  'plan_approval',
  'input_required',
  'permission',
  'command_approval',
  'mcp_input',
  'tool_approval',
  'review',
  'crashed',
]

describe('matchesSessionStateFilter', () => {
  it('All keeps every status', () => {
    for (const status of ALL_STATUSES) {
      expect(matchesSessionStateFilter(status, 'all')).toBe(true)
    }
  })

  it('Open hides only completed and cancelled', () => {
    for (const status of ALL_STATUSES) {
      expect(matchesSessionStateFilter(status, 'open')).toBe(
        status !== 'completed' && status !== 'cancelled'
      )
    }
  })

  it('Needs me keeps the waiting states, review and crashed', () => {
    for (const status of ALL_STATUSES) {
      expect(matchesSessionStateFilter(status, 'needs_me')).toBe(
        NEEDS_ME.includes(status)
      )
    }
  })
})

describe('filterByState', () => {
  const items: { id: string; status: SessionStatus }[] = [
    { id: 'a', status: 'vibing' },
    { id: 'b', status: 'completed' },
    { id: 'c', status: 'review' },
    { id: 'd', status: 'cancelled' },
    { id: 'e', status: 'plan_approval' },
    { id: 'f', status: 'idle' },
  ]

  it('keeps the input order and counts every segment over the whole input', () => {
    const { visible, counts } = filterByState(items, i => i.status, 'open')
    expect(visible.map(i => i.id)).toEqual(['a', 'c', 'e', 'f'])
    expect(counts).toEqual({ all: 6, open: 4, needs_me: 2 })
  })

  it('returns only the sessions that need the user', () => {
    const { visible } = filterByState(items, i => i.status, 'needs_me')
    expect(visible.map(i => i.id)).toEqual(['c', 'e'])
  })

  it('returns everything for All', () => {
    const { visible } = filterByState(items, i => i.status, 'all')
    expect(visible).toHaveLength(6)
  })
})

describe('texts', () => {
  it('names the hidden sessions per filter', () => {
    expect(hiddenSessionsText('open', 12)).toBe('12 done sessions hidden')
    expect(hiddenSessionsText('open', 1)).toBe('1 done session hidden')
    expect(hiddenSessionsText('needs_me', 3)).toBe('3 other sessions hidden')
  })

  it('has no line when nothing is hidden or the filter is All', () => {
    expect(hiddenSessionsText('open', 0)).toBeNull()
    expect(hiddenSessionsText('all', 5)).toBeNull()
  })

  it('says why a filtered list is empty', () => {
    expect(emptyFilterText('open')).toBe('No open sessions')
    expect(emptyFilterText('needs_me')).toBe('Nothing needs you')
  })
})

describe('isSessionStateFilter', () => {
  it('accepts the three filters and nothing else', () => {
    expect(isSessionStateFilter('all')).toBe(true)
    expect(isSessionStateFilter('open')).toBe(true)
    expect(isSessionStateFilter('needs_me')).toBe(true)
    expect(isSessionStateFilter('done')).toBe(false)
    expect(isSessionStateFilter(null)).toBe(false)
  })
})
