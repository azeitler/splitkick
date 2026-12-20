/**
 * Texts for the end of a Claude login (#192). `endsAt` is the earlier of the
 * two dates the Claude CLI names: the login can end from then on. See
 * docs/developer/claude-accounts.md.
 */
import type { ClaudeLogin } from '@/types/claude-cli'

const DAY_MS = 24 * 60 * 60 * 1000

function formatDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    // The CLI names UTC days.
    timeZone: 'UTC',
  })
}

/** "in 12 days", "in less than a day" or "any day now". */
function timeToEnd(login: ClaudeLogin, now: number): string {
  const left = login.endsAt ? login.endsAt * 1000 - now : 0
  if (left <= 0) return 'any day now'
  const days = Math.floor(left / DAY_MS)
  if (days === 0) return 'in less than a day'
  return `in ${days} day${days === 1 ? '' : 's'}`
}

/** Text of the account row. Null when the end is not known. */
export function claudeLoginEndLabel(
  login: ClaudeLogin | undefined,
  now = Date.now()
): string | null {
  if (!login?.endsBy) return null
  if (login.stage === 'expired') return 'Expired'
  const date = login.endsAt
    ? formatDate(login.endsAt)
    : `by ${formatDate(login.endsBy)}`
  return `Ends ${timeToEnd(login, now)} (${date})`
}

/**
 * Short text of the pill in the usage view: "Login · 4 days · Dec 24" or
 * "Login expired". Null when the end is not known.
 */
export function claudeLoginPillLabel(
  login: ClaudeLogin | undefined,
  now = Date.now()
): string | null {
  if (!login?.endsBy) return null
  if (login.stage === 'expired') return 'Login expired'
  const day = (seconds: number) =>
    new Date(seconds * 1000).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })
  if (!login.endsAt) return `Login · by ${day(login.endsBy)}`
  const left = timeToEnd(login, now)
    .replace(/^in /, '')
    .replace('less than a day', '< 1 day')
  return `Login · ${left} · ${day(login.endsAt)}`
}

/** Title and text of the reminder. `host` names a remote server. */
export function claudeLoginReminderText(
  login: ClaudeLogin,
  host: string | null,
  now = Date.now()
): { title: string; description: string } {
  const account = host ? `${login.label} on ${host}` : login.label
  if (login.due === 'expired') {
    return {
      title: 'Claude login expired',
      description: `${account}: Claude runs fail until you log in again.`,
    }
  }
  return {
    title: `Claude login ends ${timeToEnd(login, now)}`,
    description: `${account}: log in again before it ends. Using Claude does not extend it.`,
  }
}
