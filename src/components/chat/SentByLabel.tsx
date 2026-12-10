import type { ChatMessage, SentBy } from '@/types/chat'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'

/**
 * True when the user messages came from more than one source. A source is a
 * Tailscale user on a device, or "this machine" for a message without
 * `sent_by`. With one source the label says nothing, so lists hide it.
 */
export function hasMultipleSenders(messages: ChatMessage[]): boolean {
  let first: string | undefined
  for (const message of messages) {
    if (message.role !== 'user') continue
    const sentBy = message.sent_by
    const key = sentBy ? `${sentBy.login ?? ''}\n${sentBy.device}` : ''
    if (first === undefined) first = key
    else if (key !== first) return true
  }
  return false
}

/** Short label and full detail for the sender of a remote prompt. */
export function formatSentBy(sentBy: SentBy): {
  label: string
  detail: string
} {
  const tags = sentBy.tags ?? []
  const user = sentBy.display_name || sentBy.login
  if (!user) {
    const tagText = tags.length > 0 ? ` (${tags.join(', ')})` : ''
    return {
      label: sentBy.device,
      detail: `Sent from the tagged device ${sentBy.device}${tagText} over Tailscale`,
    }
  }
  const login =
    sentBy.login && sentBy.login !== user ? ` (${sentBy.login})` : ''
  return {
    label: `${user} · ${sentBy.device}`,
    detail: `Sent by ${user}${login} from ${sentBy.device} over Tailscale`,
  }
}

/** "Sent by" segment in the meta line of a user message from a remote client. */
export function SentByLabel({ sentBy }: { sentBy: SentBy }) {
  const { label, detail } = formatSentBy(sentBy)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="max-w-48 truncate" data-testid="sent-by-label">
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  )
}
