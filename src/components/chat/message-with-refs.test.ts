import { describe, expect, it } from 'vitest'
import { buildMessageWithRefs } from './message-with-refs'
import type { QueuedMessage } from '@/types/chat'
import sharedFixture from '../../../jean-core/src/chat/testdata/queued_message_with_refs.json'

function queuedMessage(overrides: Partial<QueuedMessage>): QueuedMessage {
  return {
    id: 'queued-1',
    message: '',
    pendingImages: [],
    pendingFiles: [],
    pendingSkills: [],
    pendingTextFiles: [],
    model: 'sonnet',
    provider: null,
    executionMode: 'build',
    thinkingLevel: 'off',
    queuedAt: 1,
    ...overrides,
  }
}

describe('buildMessageWithRefs', () => {
  it('adds a natural default prompt for image-only messages', () => {
    const message = buildMessageWithRefs(
      queuedMessage({
        pendingImages: [
          {
            id: 'img-1',
            path: '/tmp/screenshot.png',
            filename: 'screenshot.png',
          },
        ],
      })
    )

    expect(message).toBe(
      'Please check this image and tell me what is wrong.\n\n[Image attached: /tmp/screenshot.png - Use the Read tool to view this image]'
    )
  })

  it('keeps user text before image references', () => {
    const message = buildMessageWithRefs(
      queuedMessage({
        message: 'What does this error mean?',
        pendingImages: [
          {
            id: 'img-1',
            path: '/tmp/error.png',
            filename: 'error.png',
          },
        ],
      })
    )

    expect(message).toBe(
      'What does this error mean?\n\n[Image attached: /tmp/error.png - Use the Read tool to view this image]'
    )
  })

  it('keeps existing attachment references before image references', () => {
    const message = buildMessageWithRefs(
      queuedMessage({
        pendingFiles: [
          {
            id: 'file-1',
            relativePath: 'src/App.tsx',
            extension: 'tsx',
            isDirectory: false,
          },
        ],
        pendingImages: [
          {
            id: 'img-1',
            path: '/tmp/screenshot.png',
            filename: 'screenshot.png',
          },
        ],
      })
    )

    expect(message).toBe(
      '[File: src/App.tsx - Use the Read tool to view this file]\n\n[Image attached: /tmp/screenshot.png - Use the Read tool to view this image]'
    )
  })

  it('uses absolute paths for linked-project file references', () => {
    const message = buildMessageWithRefs(
      queuedMessage({
        pendingFiles: [
          {
            id: 'file-1',
            relativePath: 'docs/intro.md',
            sourceRootPath: '/tmp/docs',
            sourceProjectId: 'docs',
            sourceProjectName: 'Docs',
            extension: 'md',
            isDirectory: false,
          },
        ],
      })
    )

    expect(message).toBe(
      '[File: /tmp/docs/docs/intro.md - Use the Read tool to view this file]'
    )
  })
})

describe('buildMessageWithRefs shared fixture', () => {
  // The backend builds the same text from the same queued message
  // (`backend_builds_the_shared_queued_message_text` in commands.rs). The
  // stored sender of a dequeued message is bound to this text.
  it('builds the text the backend expects for a queued message', () => {
    expect(
      buildMessageWithRefs(sharedFixture.queued as unknown as QueuedMessage)
    ).toBe(sharedFixture.expected)
  })
})
