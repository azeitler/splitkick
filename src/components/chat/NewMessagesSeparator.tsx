import { Separator } from '@/components/ui/separator'

/** Before the first message that came with a refresh after a drop (#182). */
export function NewMessagesSeparator() {
  return (
    <div
      role="separator"
      aria-label="New messages"
      data-testid="new-messages-separator"
      className="relative mb-3 flex items-center justify-center py-1"
    >
      <Separator className="absolute inset-x-0 top-1/2 bg-primary/40" />
      <span className="relative bg-background px-3 text-[11px] font-medium tracking-wide text-primary">
        New messages
      </span>
    </div>
  )
}
