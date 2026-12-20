import { Button } from '@/components/ui/button'
import { openBackendLoginModal } from '@/lib/cli-auth'
import { claudeLoginEndLabel } from '@/lib/claude-logins'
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
  const label = claudeLoginEndLabel(login)
  if (!login || !label) return null
  const expired = login.stage === 'expired'

  return (
    <div
      data-testid={`claude-usage-login-${login.accountId}`}
      data-stage={login.stage ?? 'normal'}
      className={cn(
        'flex min-h-6 items-center gap-1.5 text-[11px] text-muted-foreground',
        login.stage && 'text-amber-600 dark:text-amber-400',
        expired && 'text-destructive dark:text-destructive'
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
      <span className="min-w-0 flex-1 truncate" title={`Login: ${label}`}>
        Login {label.charAt(0).toLowerCase() + label.slice(1)}
      </span>
      {login.stage && (
        <Button
          size="sm"
          variant="outline"
          className="h-6 shrink-0 px-2 text-xs font-normal text-foreground"
          onClick={() => void openBackendLoginModal('claude', login.accountId)}
        >
          {expired ? 'Log in' : 'Re-login'}
        </Button>
      )}
    </div>
  )
}
