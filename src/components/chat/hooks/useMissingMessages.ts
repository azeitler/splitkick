import { useEffect, useRef, useState } from 'react'
import { useBackendOffline } from '@/lib/backend-online'
import { useConnection } from '@/lib/connection-state'
import { findFirstMissedMessage } from '@/lib/missed-messages'
import { usesWebSocketBackend } from '@/lib/transport'
import type { ChatMessage, Session } from '@/types/chat'

/**
 * A refresh faster than this shows no sign. It counts from the moment the
 * client lost the host, not from the reconnect: after a long sleep the time
 * is over already and the sign shows at once.
 */
export const MISSING_MESSAGES_GRACE_MS = 1000

const NO_MESSAGES: ChatMessage[] = []

interface NewMessages {
  /** The first message that arrived with the refresh. */
  firstId: string
  /** Message count at the arrival. */
  count: number
  /** The user's last prompt at the arrival; a newer one ends the mark. */
  lastPromptId: string | undefined
}

interface Track {
  sessionId: string | null
  /** Messages when the client lost the host; null while complete. */
  known: ChatMessage[] | null
  /** Messages at the last render while incomplete. */
  before: ChatMessage[]
  arrived: NewMessages | null
}

const lastPromptId = (messages: ChatMessage[]) =>
  messages.filter(m => m.role === 'user').at(-1)?.id

/**
 * Whether the open chat may miss newer messages (#182): the host is not
 * reachable, the cached messages are from before the last reconnect, or the
 * last refresh failed. Never for the local desktop app.
 */
export function useMissingMessages({
  sessionId,
  session,
  error,
}: {
  sessionId: string | null
  session: Session | null | undefined
  error: unknown
}) {
  const offline = useBackendOffline()
  const connection = useConnection()
  const behind =
    connection.count > 1 &&
    (session?.loaded_in_connection ?? 0) < connection.count
  const failed = error != null && usesWebSocketBackend()
  const incomplete = !!session && (offline || behind || failed)

  const openedAtRef = useRef(0)
  useEffect(() => {
    openedAtRef.current = Date.now()
  }, [sessionId])

  const [shownFor, setShownFor] = useState<string | null>(null)
  useEffect(() => {
    if (!incomplete) return
    const since = Math.max(connection.lostAt, openedAtRef.current)
    const timer = setTimeout(
      () => setShownFor(sessionId),
      Math.max(0, since + MISSING_MESSAGES_GRACE_MS - Date.now())
    )
    return () => clearTimeout(timer)
  }, [incomplete, sessionId, connection.lostAt])
  useEffect(() => {
    if (!incomplete) return
    return () => setShownFor(null)
  }, [incomplete, sessionId])

  // Where the new messages start. Adjusted during render, so the mark is in
  // the same paint as the messages.
  const messages = session?.messages ?? NO_MESSAGES
  const [track, setTrack] = useState<Track>({
    sessionId,
    known: null,
    before: NO_MESSAGES,
    arrived: null,
  })
  if (track.sessionId !== sessionId) {
    setTrack({ sessionId, known: null, before: NO_MESSAGES, arrived: null })
  } else if (incomplete && !track.known) {
    setTrack({ sessionId, known: messages, before: messages, arrived: null })
  } else if (incomplete && track.before !== messages) {
    setTrack({ ...track, before: messages })
  } else if (!incomplete && track.known) {
    const first = findFirstMissedMessage(track.known, track.before, messages)
    setTrack({
      sessionId,
      known: null,
      before: NO_MESSAGES,
      arrived: first && {
        firstId: first.id,
        count: messages.length,
        lastPromptId: lastPromptId(messages),
      },
    })
  }

  const arrived =
    track.arrived && track.arrived.lastPromptId === lastPromptId(messages)
      ? track.arrived
      : null

  return {
    offline,
    incomplete,
    /** Show the sign. */
    visible: incomplete && shownFor === sessionId,
    /** First message that arrived with the last refresh, until the user
     *  sends the next prompt. */
    newMessagesFromId: arrived?.firstId ?? null,
    /** Only these messages arrived so far: keep the scroll position. */
    justArrived: arrived?.count === messages.length,
  }
}
