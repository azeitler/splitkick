import { lazy, Suspense, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

const ServerIconGlyph = lazy(() => import('./server-icon-glyph'))

export type ServerStatus = 'ok' | 'error' | 'loading'

const STATUS_LABEL: Record<ServerStatus, string> = {
  ok: 'Reachable',
  error: 'Unreachable',
  loading: 'Checking',
}

/**
 * A server's tile, as in Splitkick Go (iOS): a rounded square in the
 * instance color with its Lucide icon (else the first letter of the name),
 * and the status dot on its corner.
 */
export function ServerTile({
  name,
  color,
  icon,
  glyph,
  status,
  className,
}: {
  name: string
  color?: string | null
  icon?: string | null
  /** Shown when there is no `icon` (e.g. Local's monitor), before the letter. */
  glyph?: ReactNode
  status: ServerStatus
  className?: string
}) {
  const letter = (
    <span className="text-[13px] font-bold leading-none">
      {(name.trim().charAt(0) || 'S').toUpperCase()}
    </span>
  )
  return (
    <span
      className={cn('relative inline-flex size-7 shrink-0', className)}
      data-testid="server-tile"
    >
      <span
        className={cn(
          'flex size-7 items-center justify-center rounded-[7px]',
          color
            ? 'text-white'
            : 'border border-border bg-accent text-foreground'
        )}
        style={color ? { backgroundColor: color } : undefined}
        aria-hidden="true"
      >
        {icon ? (
          <Suspense fallback={letter}>
            <ServerIconGlyph name={icon} fallback={letter} className="size-4" />
          </Suspense>
        ) : (
          (glyph ?? letter)
        )}
      </span>
      <span
        role="img"
        aria-label={STATUS_LABEL[status]}
        data-status={status}
        className={cn(
          'absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-sidebar',
          status === 'ok' && 'bg-green-500',
          status === 'error' && 'bg-destructive',
          status === 'loading' && 'bg-muted-foreground/60'
        )}
      />
    </span>
  )
}
