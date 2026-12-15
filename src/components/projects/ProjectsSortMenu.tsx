import { createElement } from 'react'
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowDownZA,
  ArrowUpDown,
  ArrowUpNarrowWide,
  type LucideIcon,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/store/ui-store'
import type { SortDirection } from '@/types/projects'
import type { ProjectsSort } from '@/types/ui-state'
import { defaultProjectsSortDirection } from './project-tree-sort'

const MODES: { mode: ProjectsSort; label: string }[] = [
  { mode: 'manual', label: 'Manual' },
  { mode: 'name', label: 'Name' },
  { mode: 'last_activity', label: 'Last activity' },
]

/** Direction wording per mode. "Ascending" says nothing about which end is new. */
const DIRECTION_LABELS: Record<
  Exclude<ProjectsSort, 'manual'>,
  Record<SortDirection, string>
> = {
  name: { asc: 'A → Z', desc: 'Z → A' },
  last_activity: { desc: 'Newest first', asc: 'Oldest first' },
}

function sortIcon(mode: ProjectsSort, direction: SortDirection): LucideIcon {
  if (mode === 'name') return direction === 'asc' ? ArrowDownAZ : ArrowDownZA
  if (mode === 'last_activity') {
    return direction === 'asc' ? ArrowUpNarrowWide : ArrowDownWideNarrow
  }
  return ArrowUpDown
}

/** What the trigger's tooltip and accessible name say about the active order. */
export function describeProjectsSort(
  mode: ProjectsSort,
  direction: SortDirection
): string {
  if (mode === 'manual') return 'Sort projects'
  const label = MODES.find(item => item.mode === mode)?.label ?? mode
  return `Sort projects: ${label}, ${DIRECTION_LABELS[mode][direction]}`
}

/**
 * The sort control of the Projects panel (#186), in its toolbar. Manual is
 * the drag order. Picking the active mode again flips its direction; the
 * direction is also offered on its own below the modes.
 */
export function ProjectsSortMenu({ className }: { className?: string }) {
  const mode = useUIStore(state => state.projectsSort)
  const direction = useUIStore(state => state.projectsSortDirection)
  const isActive = mode !== 'manual'
  const description = describeProjectsSort(mode, direction)

  const setSort = (next: ProjectsSort, nextDirection: SortDirection) =>
    useUIStore.getState().setProjectsSort(next, nextDirection)

  const handleModeSelect = (next: ProjectsSort) => {
    if (next === mode && next !== 'manual') {
      setSort(next, direction === 'asc' ? 'desc' : 'asc')
    } else {
      setSort(next, defaultProjectsSortDirection(next))
    }
  }

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={description}
              data-testid="projects-sort-trigger"
              className={cn(
                className,
                // A sort other than manual must never be invisible.
                isActive && 'text-foreground'
              )}
            >
              {createElement(sortIcon(mode, direction), {
                className: 'size-3.5',
              })}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{description}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Sort projects
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={mode}>
          {MODES.map(item => (
            <DropdownMenuRadioItem
              key={item.mode}
              value={item.mode}
              onSelect={() => handleModeSelect(item.mode)}
            >
              {item.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {isActive && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup value={direction}>
              {(defaultProjectsSortDirection(mode) === 'desc'
                ? (['desc', 'asc'] as const)
                : (['asc', 'desc'] as const)
              ).map(value => (
                <DropdownMenuRadioItem
                  key={value}
                  value={value}
                  onSelect={() => setSort(mode, value)}
                >
                  {DIRECTION_LABELS[mode][value]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
