import type { ComponentProps } from 'react'

/**
 * One line of state above the composer (offline, missing messages). Neutral
 * on purpose: it is a normal state, not an error or a warning.
 */
export function ComposerNotice(props: ComponentProps<'div'>) {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground"
      {...props}
    />
  )
}
