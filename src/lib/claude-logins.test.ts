import { describe, expect, it } from 'vitest'
import {
  claudeLoginEndLabel,
  claudeLoginPillLabel,
  claudeLoginReminderText,
} from './claude-logins'
import type { ClaudeLogin } from '@/types/claude-cli'

const NOW = Date.UTC(2026, 10, 1)
const inDays = (days: number) => NOW / 1000 + days * 86_400

const login = (patch: Partial<ClaudeLogin>): ClaudeLogin => ({
  accountId: 'root',
  label: 'Account A',
  active: true,
  email: null,
  endsAt: inDays(12),
  endsBy: inDays(15),
  stage: null,
  due: null,
  checkedAt: NOW / 1000,
  ...patch,
})

describe('claudeLoginPillLabel', () => {
  it('is short: days left and the day without the year', () => {
    expect(claudeLoginPillLabel(login({}), NOW)).toMatch(
      /^Login · 12 days · \D*13\D*$/
    )
    expect(claudeLoginPillLabel(login({ endsAt: inDays(0.5) }), NOW)).toMatch(
      /^Login · < 1 day · /
    )
    expect(
      claudeLoginPillLabel(login({ endsAt: null, stage: 'oneDay' }), NOW)
    ).toMatch(/^Login · by \D*16\D*$/)
    expect(claudeLoginPillLabel(login({ stage: 'expired' }), NOW)).toBe(
      'Login expired'
    )
    expect(claudeLoginPillLabel(undefined, NOW)).toBeNull()
  })
})

describe('claudeLoginEndLabel', () => {
  it('counts to the earlier date and names it', () => {
    expect(claudeLoginEndLabel(login({}), NOW)).toMatch(
      /^Ends in 12 days \(.*13.*2026.*\)$/
    )
    expect(claudeLoginEndLabel(login({ endsAt: inDays(1.5) }), NOW)).toMatch(
      /^Ends in 1 day \(/
    )
    expect(claudeLoginEndLabel(login({ endsAt: inDays(0.5) }), NOW)).toMatch(
      /^Ends in less than a day \(/
    )
  })

  it('names the later date once the earlier one is past', () => {
    const text = claudeLoginEndLabel(
      login({ endsAt: null, stage: 'oneDay' }),
      NOW
    )
    expect(text).toMatch(/^Ends any day now \(by .*16.*2026.*\)$/)
  })

  it('shows Expired, and nothing when the end is not known', () => {
    expect(claudeLoginEndLabel(login({ stage: 'expired' }), NOW)).toBe(
      'Expired'
    )
    expect(
      claudeLoginEndLabel(login({ endsAt: null, endsBy: null }), NOW)
    ).toBeNull()
    expect(claudeLoginEndLabel(undefined, NOW)).toBeNull()
  })
})

describe('claudeLoginReminderText', () => {
  it('names the account, the time left and the server', () => {
    const due = login({ endsAt: inDays(4.2), due: 'fiveDays' })
    expect(claudeLoginReminderText(due, null, NOW)).toEqual({
      title: 'Claude login ends in 4 days',
      description:
        'Account A: log in again before it ends. Using Claude does not extend it.',
    })
    const text = claudeLoginReminderText(
      login({ due: 'expired' }),
      'Server 1',
      NOW
    )
    expect(text.title).toBe('Claude login expired')
    expect(text.description).toContain('Account A on Server 1')
  })
})
