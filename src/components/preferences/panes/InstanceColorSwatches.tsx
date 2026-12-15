import { Ban } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'

/** Instance colors other clients (Splitkick Go) show for this server (#167);
 *  also the folder colors of the Projects sidebar (#186). */
export const INSTANCE_COLORS = [
  { name: 'Orange (Splitkick)', hex: '#FF5A1F' },
  { name: 'Red', hex: '#EF4444' },
  { name: 'Amber', hex: '#F59E0B' },
  { name: 'Green', hex: '#22C55E' },
  { name: 'Teal', hex: '#14B8A6' },
  { name: 'Blue', hex: '#3B82F6' },
  { name: 'Violet', hex: '#8B5CF6' },
  { name: 'Pink', hex: '#EC4899' },
  { name: 'Slate', hex: '#64748B' },
] as const

/** The color choices as a radio group: None, then `INSTANCE_COLORS`. */
export function InstanceColorSwatches({
  value,
  onSave,
}: {
  value: string | null
  onSave: (color: string | null) => void
}) {
  const selected = value?.toUpperCase() ?? null
  const options = [
    { name: 'None', hex: null },
    ...INSTANCE_COLORS.map(color => ({ name: color.name, hex: color.hex })),
  ]
  return (
    <div
      role="radiogroup"
      aria-label="Color"
      className="flex flex-wrap items-center gap-2"
    >
      {options.map(option => {
        const checked = option.hex === selected
        return (
          <Tooltip key={option.name}>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={option.name}
                onClick={() => {
                  if (!checked) onSave(option.hex)
                }}
                className={`flex h-6 w-6 items-center justify-center rounded-full border transition-shadow ${
                  checked
                    ? 'ring-2 ring-ring ring-offset-2 ring-offset-background'
                    : 'hover:ring-2 hover:ring-muted-foreground/40'
                } ${option.hex ? 'border-transparent' : 'border-border bg-background text-muted-foreground'}`}
                style={option.hex ? { backgroundColor: option.hex } : undefined}
              >
                {!option.hex && <Ban className="h-3.5 w-3.5" />}
              </button>
            </TooltipTrigger>
            <TooltipContent>{option.name}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
