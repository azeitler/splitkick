import { openBackendLoginModal } from '@/lib/cli-auth'
import { claudeLoginEndLabel, claudeLoginPillLabel } from '@/lib/claude-logins'
import { cn } from '@/lib/utils'
import type { ClaudeLogin } from '@/types/claude-cli'

/**
 * When a Claude login ends (#192), for the usage view: green while the end is
 * far away, amber near it, red when expired. Nothing when it is not known.
 */
export function ClaudeLoginEndLine({
  login,
}: {
  login: ClaudeLogin | undefined
}) {
  const label = claudeLoginPillLabel(login)
  if (!login || !label) return null
  const expired = login.stage === 'expired'

  return (
    <div
      data-testid={`claude-usage-login-${login.accountId}`}
      data-stage={login.stage ?? 'normal'}
      className="flex min-w-0 items-center gap-2"
    >
      <span
        title={claudeLoginEndLabel(login) ?? undefined}
        className={cn(
          'inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4',
          expired
            ? 'border-destructive/30 bg-destructive/10 text-destructive'
            : login.stage
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
              : 'border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400'
        )}
      >
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            expired
              ? 'bg-destructive'
              : login.stage
                ? 'bg-amber-500'
                : 'bg-green-500'
          )}
        />
        <span className="truncate">{label}</span>
      </span>
      {login.stage && (
        <button
          type="button"
          className="shrink-0 text-[11px] text-foreground underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"
          onClick={() => void openBackendLoginModal('claude', login.accountId)}
        >
          {expired ? 'Log in' : 'Re-login'}
        </button>
      )}
    </div>
  )
}
