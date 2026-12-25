import { useCallback, useState } from 'react'
import {
  DEFAULT_VISIBLE_PROMPTS,
  REVEAL_PROMPT_BATCH,
} from '../compact-history-window'
import {
  getSessionScrollState,
  updateSessionScrollState,
} from '../session-scroll-state'

/**
 * How many recent prompts the compact view renders for a session, and the
 * action that reveals another batch.
 *
 * The count lives in the session's scroll snapshot: the session modal mounts
 * a new ChatWindow per session, so component state alone is lost when the
 * user leaves the session. The find bar's matches and the saved scroll
 * position need the same prompts on return (#200).
 */
export function useVisiblePromptCount(sessionId: string | null | undefined) {
  const [revealed, setRevealed] = useState<{
    sessionId: string
    count: number
  } | null>(null)

  const saved = sessionId
    ? getSessionScrollState(sessionId)?.visiblePromptCount
    : undefined
  const count =
    revealed && revealed.sessionId === sessionId
      ? revealed.count
      : (saved ?? DEFAULT_VISIBLE_PROMPTS)

  const revealOlder = useCallback(() => {
    if (!sessionId) return
    const next = count + REVEAL_PROMPT_BATCH
    updateSessionScrollState(sessionId, { visiblePromptCount: next })
    setRevealed({ sessionId, count: next })
  }, [sessionId, count])

  return { visiblePromptCount: count, revealOlderPrompts: revealOlder }
}
