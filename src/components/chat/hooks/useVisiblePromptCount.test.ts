import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_VISIBLE_PROMPTS,
  REVEAL_PROMPT_BATCH,
} from '../compact-history-window'
import {
  __resetSessionScrollStateForTests,
  saveSessionScrollState,
} from '../session-scroll-state'
import { useVisiblePromptCount } from './useVisiblePromptCount'

const EXPANDED = DEFAULT_VISIBLE_PROMPTS + REVEAL_PROMPT_BATCH

describe('useVisiblePromptCount', () => {
  afterEach(() => {
    __resetSessionScrollStateForTests()
  })

  it('keeps the revealed prompts when the chat unmounts and mounts again (#200)', () => {
    const first = renderHook(() => useVisiblePromptCount('a'))
    expect(first.result.current.visiblePromptCount).toBe(
      DEFAULT_VISIBLE_PROMPTS
    )
    act(() => first.result.current.revealOlderPrompts())
    expect(first.result.current.visiblePromptCount).toBe(EXPANDED)

    // What useScrollManagement writes when the user leaves the session.
    saveSessionScrollState('a', {
      scrollTop: 120,
      isFollowingTail: false,
      visibleCount: 40,
    })
    first.unmount()

    const other = renderHook(() => useVisiblePromptCount('b'))
    expect(other.result.current.visiblePromptCount).toBe(
      DEFAULT_VISIBLE_PROMPTS
    )
    other.unmount()

    const second = renderHook(() => useVisiblePromptCount('a'))
    expect(second.result.current.visiblePromptCount).toBe(EXPANDED)
  })

  it('keeps one count per session when the session changes in place', () => {
    const { result, rerender } = renderHook(
      ({ id }) => useVisiblePromptCount(id),
      { initialProps: { id: 'a' } }
    )
    act(() => result.current.revealOlderPrompts())
    rerender({ id: 'b' })
    expect(result.current.visiblePromptCount).toBe(DEFAULT_VISIBLE_PROMPTS)
    act(() => result.current.revealOlderPrompts())
    rerender({ id: 'a' })
    expect(result.current.visiblePromptCount).toBe(EXPANDED)
  })
})
