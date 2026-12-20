/**
 * Read the message queues again after the backend was out of reach (#193).
 *
 * The backend tells every client about a queue change with `queue:updated`.
 * The server does not replay that event after a reconnect, so a client whose
 * socket was down (a phone with its screen locked) keeps a queued message
 * that the backend drain has already sent. When the backend is back, each
 * session with a local queue reads its queue from the backend.
 */
import { invoke } from '@/lib/transport'
import { useChatStore } from '@/store/chat-store'
import type { QueuedMessage, Session } from '@/types/chat'

export type FetchQueue = (
  sessionId: string,
  worktreeId: string,
  worktreePath: string
) => Promise<QueuedMessage[]>

const fetchQueueFromBackend: FetchQueue = async (
  sessionId,
  worktreeId,
  worktreePath
) => {
  const session = await invoke<Session>('get_session', {
    sessionId,
    worktreeId,
    worktreePath,
    limit: 1,
  })
  return session.queued_messages ?? []
}

export async function resyncMessageQueues(
  fetchQueue: FetchQueue = fetchQueueFromBackend
): Promise<void> {
  const { messageQueues, sessionWorktreeMap, worktreePaths } =
    useChatStore.getState()
  await Promise.all(
    Object.entries(messageQueues).map(async ([sessionId, before]) => {
      const worktreeId = sessionWorktreeMap[sessionId]
      const worktreePath = worktreeId ? worktreePaths[worktreeId] : undefined
      if (!worktreeId || !worktreePath) return
      let queue: QueuedMessage[]
      try {
        queue = await fetchQueue(sessionId, worktreeId, worktreePath)
      } catch (err) {
        // Offline again, or the session is gone: the next reconnect tries again.
        console.warn('[QueueResync] could not read the queue', err)
        return
      }
      useChatStore.setState(state => {
        // A queue:updated event or a local change during the read is newer.
        if (state.messageQueues[sessionId] !== before) return state
        if (JSON.stringify(before) === JSON.stringify(queue)) return state
        return {
          messageQueues: { ...state.messageQueues, [sessionId]: queue },
        }
      })
    })
  )
}
