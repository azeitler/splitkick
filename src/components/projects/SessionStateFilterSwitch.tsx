import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/store/ui-store'
import type { SessionStateFilter } from '@/types/ui-state'
import {
  hiddenSessionsText,
  SESSION_STATE_FILTER_OPTIONS,
} from './session-state-filter'

const setFilter = (filter: SessionStateFilter) =>
  useUIStore.getState().setRecentStateFilter(filter)

/**
 * All · Open · Needs me, each with its count. One stored value drives the
 * sidebar Recent tab and the phone History tab.
 *
 * `sidebar` is a 22 px strip; `phone` has touch-sized segments.
 */
export function SessionStateFilterSwitch({
  value,
  counts,
  size,
}: {
  value: SessionStateFilter
  counts: Record<SessionStateFilter, number>
  size: 'sidebar' | 'phone'
}) {
  const phone = size === 'phone'
  return (
    <ToggleGroup
      type="single"
      value={value}
      // Radix sends '' when the selected segment is pressed again: keep it.
      onValueChange={next => {
        if (next) setFilter(next as SessionStateFilter)
      }}
      aria-label="Filter sessions by state"
      data-testid="session-state-filter"
      className={cn(
        'grid w-auto grid-cols-3 gap-0.5 bg-foreground/5',
        phone ? 'rounded-full p-1' : 'mx-2 mt-1.5 mb-0.5 rounded-md p-0.5'
      )}
    >
      {SESSION_STATE_FILTER_OPTIONS.map(option => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          data-testid={`session-state-filter-${option.value}`}
          className={cn(
            'min-w-0 gap-1 px-1 font-normal text-muted-foreground hover:bg-transparent hover:text-foreground',
            'data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm data-[state=on]:hover:bg-background',
            phone
              ? 'h-9 rounded-full first:rounded-l-full last:rounded-r-full text-sm'
              : 'h-[18px] rounded-[4px] first:rounded-l-[4px] last:rounded-r-[4px] text-[11px]'
          )}
        >
          {option.label}
          <span className="tabular-nums text-muted-foreground/60">
            {counts[option.value]}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/** "12 done sessions hidden · Show": the way back to All. */
export function HiddenSessionsNote({
  filter,
  hidden,
  className,
}: {
  filter: SessionStateFilter
  hidden: number
  className?: string
}) {
  const text = hiddenSessionsText(filter, hidden)
  if (!text) return null
  return (
    <p
      className={cn('text-muted-foreground/60', className)}
      data-testid="session-state-filter-hidden"
    >
      {text} ·{' '}
      <button
        type="button"
        className="cursor-pointer underline decoration-dotted underline-offset-2 hover:text-foreground"
        onClick={() => setFilter('all')}
      >
        Show
      </button>
    </p>
  )
}
