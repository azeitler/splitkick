import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ChatMessage, SentBy } from '@/types/chat'
import { SentByLabel, formatSentBy, hasMultipleSenders } from './SentByLabel'

describe('formatSentBy', () => {
  it('names the user and the device', () => {
    expect(
      formatSentBy({
        login: 'alice@example.com',
        display_name: 'Alice Example',
        device: 'laptop',
      })
    ).toEqual({
      label: 'Alice Example · laptop',
      detail:
        'Sent by Alice Example (alice@example.com) from laptop over Tailscale',
    })
  })

  it('falls back to the login without a display name', () => {
    expect(
      formatSentBy({ login: 'alice@example.com', device: 'laptop' }).label
    ).toBe('alice@example.com · laptop')
  })

  it('names only the device and its tags for a tagged device', () => {
    expect(
      formatSentBy({ device: 'build-box', tags: ['tag:server', 'tag:ci'] })
    ).toEqual({
      label: 'build-box',
      detail:
        'Sent from the tagged device build-box (tag:server, tag:ci) over Tailscale',
    })
  })
})

describe('SentByLabel', () => {
  it('renders the short label', () => {
    render(
      <SentByLabel
        sentBy={{ login: 'alice@example.com', device: 'laptop', tags: [] }}
      />
    )
    expect(screen.getByTestId('sent-by-label').textContent).toBe(
      'alice@example.com · laptop'
    )
  })
})

describe('hasMultipleSenders', () => {
  const alice: SentBy = { login: 'alice@example.com', device: 'laptop' }
  const msg = (
    id: string,
    role: 'user' | 'assistant',
    sentBy?: SentBy
  ): ChatMessage => ({
    id,
    session_id: 's',
    role,
    content: '',
    timestamp: 0,
    tool_calls: [],
    sent_by: sentBy,
  })

  it('is false for prompts from this machine only', () => {
    expect(hasMultipleSenders([msg('1', 'user'), msg('2', 'user')])).toBe(false)
  })

  it('is false for prompts from one remote sender only', () => {
    expect(
      hasMultipleSenders([msg('1', 'user', alice), msg('2', 'user', alice)])
    ).toBe(false)
  })

  it('is true for this machine and a remote sender', () => {
    expect(
      hasMultipleSenders([msg('1', 'user'), msg('2', 'user', alice)])
    ).toBe(true)
  })

  it('is true for one user on two devices', () => {
    expect(
      hasMultipleSenders([
        msg('1', 'user', alice),
        msg('2', 'user', { ...alice, device: 'phone' }),
      ])
    ).toBe(true)
  })

  it('ignores assistant messages', () => {
    expect(
      hasMultipleSenders([msg('1', 'user', alice), msg('2', 'assistant')])
    ).toBe(false)
  })
})
