/**
 * Icon picker for Settings → Web Access "Icon" (#167).
 *
 * Loaded with `React.lazy`: it imports every Lucide icon (`icons`) and, once
 * the popover opens, the Lucide tags (`lucide-static/tags.json`). Neither may
 * end up in the main bundle. `lucide-static` is pinned to the `lucide-react`
 * version, the same one Splitkick Go bundles, so the names match.
 */
import {
  createElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'
import {
  Ban,
  icons,
  Loader2,
  type LucideIcon,
  type LucideProps,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'

const SUGGESTED_INSTANCE_ICONS = [
  'laptop',
  'monitor',
  'server',
  'house',
  'building-2',
  'cloud',
  'terminal',
  'cpu',
  'rocket',
  'briefcase',
  'flask-conical',
  'box',
] as const

type IconTags = Record<string, string[]>

/** `building-2` → `Building2`, the key in `icons`. */
function iconComponent(name: string): LucideIcon | undefined {
  const key = name
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
  return (icons as Record<string, LucideIcon>)[key]
}

/** A Lucide icon by kebab-case name; nothing for an unknown name. */
const LucideByName: React.FC<LucideProps & { name: string }> = ({
  name,
  ...props
}) => {
  const icon = iconComponent(name)
  return icon ? createElement(icon, props) : null
}

let tagsPromise: Promise<IconTags> | null = null
function loadIconTags(): Promise<IconTags> {
  tagsPromise ??= import('lucide-static/tags.json').then(
    module => module.default as IconTags
  )
  return tagsPromise
}

function matches(name: string, tags: string[], query: string): boolean {
  return name.includes(query) || tags.some(tag => tag.includes(query))
}

// Memoized: the grid holds about 1640 of these, and a search keystroke
// must not render every one again.
const IconButton = memo(function IconButton({
  name,
  selected,
  color,
  onSelect,
}: {
  name: string
  selected: boolean
  color: string | null
  onSelect: (name: string) => void
}) {
  if (!iconComponent(name)) return null
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={selected}
      title={name}
      onClick={() => onSelect(name)}
      className={cn(
        'flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
        selected && 'bg-accent ring-2 ring-ring'
      )}
      style={selected && color ? { color } : undefined}
    >
      <LucideByName name={name} className="h-4 w-4" />
    </button>
  )
})

const InstanceIconPicker: React.FC<{
  value: string | null
  color: string | null
  onSave: (icon: string | null) => void
}> = ({ value, color, onSave }) => {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [tags, setTags] = useState<IconTags | null>(null)

  useEffect(() => {
    if (!open || tags) return
    let cancelled = false
    void loadIconTags().then(loaded => {
      if (!cancelled) setTags(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [open, tags])

  const search = query.trim().toLowerCase()
  const allNames = useMemo(() => (tags ? Object.keys(tags) : []), [tags])
  const results = useMemo(
    () =>
      search && tags
        ? allNames.filter(name => matches(name, tags[name] ?? [], search))
        : allNames,
    [allNames, search, tags]
  )

  const select = useCallback(
    (icon: string | null) => {
      if (icon !== value) onSave(icon)
      setOpen(false)
      setQuery('')
    },
    [value, onSave]
  )

  const hasIcon = value != null && iconComponent(value) != null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="w-64 justify-start gap-2"
          aria-label="Icon"
        >
          {hasIcon ? (
            <LucideByName
              name={value}
              className="h-4 w-4"
              style={color ? { color } : undefined}
              data-testid="instance-icon-preview"
            />
          ) : (
            <Ban className="h-4 w-4 text-muted-foreground" />
          )}
          <span className={cn(!hasIcon && 'text-muted-foreground')}>
            {hasIcon ? value : 'None'}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3" align="start">
        <div className="space-y-3">
          <Input
            type="search"
            aria-label="Search icons"
            placeholder="Search icons"
            value={query}
            onChange={event => setQuery(event.target.value)}
            autoFocus
          />
          <Button
            variant={value ? 'ghost' : 'secondary'}
            size="sm"
            className="w-full justify-start gap-2"
            aria-pressed={!value}
            onClick={() => select(null)}
          >
            <Ban className="h-4 w-4" />
            None
          </Button>
          <div className="max-h-72 space-y-3 overflow-y-auto">
            {!search && (
              <IconGroup
                title="Suggested"
                names={SUGGESTED_INSTANCE_ICONS}
                value={value}
                color={color}
                onSelect={select}
              />
            )}
            {!tags ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                Loading icons
              </p>
            ) : results.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No icon matches “{query.trim()}”.
              </p>
            ) : (
              <IconGroup
                title={search ? 'Results' : 'All icons'}
                names={results}
                value={value}
                color={color}
                onSelect={select}
              />
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

const IconGroup: React.FC<{
  title: string
  names: readonly string[]
  value: string | null
  color: string | null
  onSelect: (name: string) => void
}> = ({ title, names, value, color, onSelect }) => (
  <section role="group" aria-label={title} className="space-y-1.5">
    <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
    <div className="grid grid-cols-8 gap-1">
      {names.map(name => (
        <IconButton
          key={name}
          name={name}
          selected={name === value}
          color={color}
          onSelect={onSelect}
        />
      ))}
    </div>
  </section>
)

export default InstanceIconPicker
