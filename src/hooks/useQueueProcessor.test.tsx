import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '@/store/chat-store'
import { useQueueProcessor } from './useQueueProcessor'
import { isDuplicateSendError, persistDequeue } from '@/services/chat'
import type { QueuedMessage } from '@/types/chat'

const env = vi.hoisted(() => ({
  isNativeApp: true,
  hasBackend: true,
  wsConnected: true,
}))

const sendMessageMutate = vi.hoisted(() => vi.fn())

vi.mock('@/lib/environment', () => ({
  isNativeApp: () => env.isNativeApp,
  isLocalBackend: () => env.isNativeApp,
  hasBackend: () => env.hasBackend,
}))

vi.mock('@/lib/transport', () => ({
  useWsConnectionStatus: () => env.wsConnected,
}))

vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: {} }),
}))

vi.mock('@/services/chat', () => ({
  useSendMessage: () => ({ mutate: sendMessageMutate }),
  persistDequeue: vi.fn(async () => null),
  persistRequeueFront: vi.fn(async () => []),
  isDuplicateSendError: vi.fn(() => false),
}))

vi.mock('@/services/projects', () => ({
  isTauri: () => env.hasBackend,
}))

const queuedMessage: QueuedMessage = {
  id: 'queue-1',
  message: 'queued prompt',
  pendingImages: [],
  pendingFiles: [],
  pendingSkills: [],
  pendingTextFiles: [],
  model: 'claude-sonnet-4-5',
  provider: null,
  executionMode: 'plan' as const,
  thinkingLevel: 'off',
  queuedAt: Date.now(),
}

describe('useQueueProcessor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    env.isNativeApp = true
    env.hasBackend = true
    env.wsConnected = true
    useChatStore.setState({
      runRecoveryDone: true,
      messageQueues: {},
      sendingSessionIds: {},
      waitingForInputSessionIds: {},
      sessionWorktreeMap: {},
      worktreePaths: {},
    })
  })

  it('does not dequeue queued messages in web access so the backend drain remains owner', async () => {
    env.isNativeApp = false
    useChatStore.setState({
      messageQueues: { 'session-1': [queuedMessage] },
      sessionWorktreeMap: { 'session-1': 'worktree-1' },
      worktreePaths: { 'worktree-1': '/tmp/worktree' },
    })

    renderHook(() => useQueueProcessor())

    await new Promise(resolve => setTimeout(resolve, 20))

    expect(persistDequeue).not.toHaveBeenCalled()
    expect(sendMessageMutate).not.toHaveBeenCalled()
  })

  it('dequeues queued messages in the native app', async () => {
    vi.mocked(persistDequeue).mockResolvedValueOnce(queuedMessage)
    useChatStore.setState({
      messageQueues: { 'session-1': [queuedMessage] },
      sessionWorktreeMap: { 'session-1': 'worktree-1' },
      worktreePaths: { 'worktree-1': '/tmp/worktree' },
    })

    renderHook(() => useQueueProcessor())

    await waitFor(() => {
      expect(persistDequeue).toHaveBeenCalledWith(
        'worktree-1',
        '/tmp/worktree',
        'session-1'
      )
    })
  })

  // Issue #197: after a restart nothing is marked as sending until the runs
  // that are still alive are found.
  it('waits for the recovery of running sessions after a start', async () => {
    useChatStore.setState({
      runRecoveryDone: false,
      messageQueues: { busy: [queuedMessage], idle: [queuedMessage] },
      sessionWorktreeMap: { busy: 'worktree-1', idle: 'worktree-1' },
      worktreePaths: { 'worktree-1': '/tmp/worktree' },
    })

    renderHook(() => useQueueProcessor())
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(persistDequeue).not.toHaveBeenCalled()

    act(() => {
      useChatStore.getState().addSendingSession('busy')
      useChatStore.getState().setRunRecoveryDone()
    })

    await waitFor(() => expect(persistDequeue).toHaveBeenCalledTimes(1))
    expect(persistDequeue).toHaveBeenCalledWith(
      'worktree-1',
      '/tmp/worktree',
      'idle'
    )
  })

  // Issue #111: the backend returns null when it holds the queue (a question
  // is pending, or the turn is not finalized yet). The queued messages are
  // still there and must stay visible — the backend's queue:updated event
  // carries the authoritative queue.
  it('keeps the local queue when the backend holds it', async () => {
    vi.mocked(persistDequeue).mockResolvedValueOnce(null)
    useChatStore.setState({
      messageQueues: { 'session-1': [queuedMessage] },
      sessionWorktreeMap: { 'session-1': 'worktree-1' },
      worktreePaths: { 'worktree-1': '/tmp/worktree' },
    })

    renderHook(() => useQueueProcessor())

    await waitFor(() => expect(persistDequeue).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sendMessageMutate).not.toHaveBeenCalled()
    expect(useChatStore.getState().messageQueues['session-1']).toEqual([
      queuedMessage,
    ])
  })

  it('waits before retrying a message that lost the send race', async () => {
    vi.mocked(persistDequeue).mockResolvedValue(queuedMessage)
    vi.mocked(isDuplicateSendError).mockReturnValue(true)
    sendMessageMutate.mockImplementation((_vars, opts) => {
      useChatStore.getState().removeSendingSession('session-1')
      opts.onError(new Error('Session already has an active request'))
      opts.onSettled()
    })
    useChatStore.setState({
      messageQueues: { 'session-1': [queuedMessage] },
      sessionWorktreeMap: { 'session-1': 'worktree-1' },
      worktreePaths: { 'worktree-1': '/tmp/worktree' },
    })

    renderHook(() => useQueueProcessor())

    await waitFor(() => expect(sendMessageMutate).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(sendMessageMutate).toHaveBeenCalledTimes(1)

    await waitFor(() => expect(sendMessageMutate).toHaveBeenCalledTimes(2), {
      timeout: 2000,
    })
  })
})
