import { ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useUIStore } from '@/store/ui-store'
import type { ReportsGroup, ReportsSort } from '@/types/ui-state'

const GROUPS: { value: ReportsGroup; label: string; summary: string }[] = [
  { value: 'none', label: 'None', summary: 'All reports' },
  { value: 'folder', label: 'Folder', summary: 'By folder' },
  { value: 'project', label: 'Project', summary: 'By project' },
]

const SORTS: { value: ReportsSort; label: string }[] = [
  { value: 'updated', label: 'Last updated' },
  { value: 'name', label: 'Name' },
]

/** A pick leaves the menu open, so grouping and sort take one visit. */
const keepOpen = (pick: () => void) => (event: Event) => {
  event.preventDefault()
  pick()
}

/** The grouping and sort of the Reports tab. Stays at the top on scroll. */
export function ReportsViewMenu() {
  const group = useUIStore(state => state.reportsGroup)
  const sort = useUIStore(state => state.reportsSort)
  const { setReportsGroup, setReportsSort } = useUIStore.getState()
  const summary = `${GROUPS.find(g => g.value === group)?.summary} · ${SORTS.find(s => s.value === sort)?.label}`

  return (
    <div className="sticky top-0 z-[4] flex h-8 items-center bg-sidebar px-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Group and sort reports: ${summary}`}
            data-testid="sidebar-reports-view"
            className="flex h-6 min-w-0 items-center gap-1 rounded px-2 text-xs text-muted-foreground hover:bg-accent-foreground/10 hover:text-foreground"
          >
            <span className="truncate">{summary}</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            Group by
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup value={group}>
            {GROUPS.map(({ value, label }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                onSelect={keepOpen(() => setReportsGroup(value))}
              >
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            Sort by
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sort}>
            {SORTS.map(({ value, label }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                onSelect={keepOpen(() => setReportsSort(value))}
              >
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
