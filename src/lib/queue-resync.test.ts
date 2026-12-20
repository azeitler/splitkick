import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueuedMessage } from '@/types/chat'

vi.mock('@/lib/transport', () => ({ invoke: vi.fn() }))

import { resyncMessageQueues, type FetchQueue } from './queue-resync'
import { useChatStore } from '@/store/chat-store'

function queued(message: string): QueuedMessage {
  return {
    id: `q-${message}`,
    message,
    pendingImages: [],
    pendingFiles: [],
    pendingSkills: [],
    pendingTextFiles: [],
    model: 'sonnet',
    provider: null,
    executionMode: 'plan',
    thinkingLevel: 'off',
    queuedAt: 1,
  } as QueuedMessage
}

const ran = queued('Ran while offline')
const waiting = queued('Still waiting')

describe('resyncMessageQueues (#193)', () => {
  beforeEach(() => {
    useChatStore.setState({
      messageQueues: { s1: [ran, waiting], s2: [] },
      sessionWorktreeMap: { s1: 'w1', s2: 'w1' },
      worktreePaths: { w1: '/tmp/w1' },
    })
  })

  it('drops a queued message that the backend sent while offline', async () => {
    const fetchQueue: FetchQueue = async sessionId =>
      sessionId === 's1' ? [waiting] : []

    await resyncMessageQueues(fetchQueue)

    expect(useChatStore.getState().messageQueues.s1).toEqual([waiting])
  })

  it('adds a message that another client queued while offline', async () => {
    const fetchQueue: FetchQueue = async sessionId =>
      sessionId === 's2' ? [waiting] : [ran, waiting]

    await resyncMessageQueues(fetchQueue)

    expect(useChatStore.getState().messageQueues.s2).toEqual([waiting])
  })

  it('keeps a newer change made during the read', async () => {
    const fetchQueue: FetchQueue = async () => {
      // A queue:updated event arrives while the read runs.
      useChatStore.setState(state => ({
        messageQueues: { ...state.messageQueues, s1: [] },
      }))
      return [ran, waiting]
    }

    await resyncMessageQueues(fetchQueue)

    expect(useChatStore.getState().messageQueues.s1).toEqual([])
  })

  it('keeps the local queue when the read fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fetchQueue: FetchQueue = async () => {
      throw new Error('WebSocket disconnected')
    }

    await resyncMessageQueues(fetchQueue)

    expect(useChatStore.getState().messageQueues.s1).toEqual([ran, waiting])
  })

  it('does not replace an unchanged queue', async () => {
    const before = useChatStore.getState().messageQueues
    const fetchQueue: FetchQueue = async sessionId =>
      sessionId === 's1' ? [ran, waiting] : []

    await resyncMessageQueues(fetchQueue)

    expect(useChatStore.getState().messageQueues).toBe(before)
  })
})
