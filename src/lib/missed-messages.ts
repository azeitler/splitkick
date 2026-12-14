import type { ChatMessage, Session } from '@/types/chat'

const sameMessage = (a: ChatMessage, b: ChatMessage) =>
  a.id === b.id || (a.role === b.role && a.content === b.content)

/**
 * The first message this client missed, or null when there is none or it is
 * not certain.
 *
 * @param known the messages when the client lost the host
 * @param before the messages just before the refresh: `known` plus what the
 *   user sent meanwhile
 * @param fresh the messages after the refresh
 */
export function findFirstMissedMessage(
  known: ChatMessage[],
  before: ChatMessage[],
  fresh: ChatMessage[]
): ChatMessage | null {
  const last = known.at(-1)
  if (!last) return null
  let index = fresh.findIndex(m => m.id === last.id)
  // A message this client built itself gets another id on the host.
  if (index < 0) index = fresh.map(m => sameMessage(m, last)).lastIndexOf(true)
  const first = index < 0 ? undefined : fresh[index + 1]
  if (!first) return null
  const own = before[known.length]
  return own && sameMessage(own, first) ? null : first
}

/**
 * The host has a run that the cached chat does not show. Certain only when
 * the cached chat ends with an answer: after a prompt, the newer run can be
 * the run of that prompt.
 */
export function hostHasNewerRun(
  cached: Session,
  hostRunStartedAt: number | undefined
): boolean {
  return (
    cached.messages.at(-1)?.role === 'assistant' &&
    cached.last_run_started_at !== undefined &&
    hostRunStartedAt !== undefined &&
    hostRunStartedAt > cached.last_run_started_at
  )
}
