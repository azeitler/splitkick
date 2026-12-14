import type { ComponentProps } from 'react'

/** One line of state above the composer (offline, missing messages). */
export function ComposerNotice(props: ComponentProps<'div'>) {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-foreground"
      {...props}
    />
  )
}
