/**
 * A Lucide icon by kebab-case name, for the server tile. Loaded with
 * `React.lazy` from `ServerTile`: `icons` holds every Lucide icon and must
 * not end up in the main bundle.
 */
import { createElement } from 'react'
import { icons, type LucideIcon, type LucideProps } from 'lucide-react'

/** `building-2` → `Building2`, the key in `icons`. */
export function lucideIconByName(name: string): LucideIcon | undefined {
  const key = name
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
  return (icons as Record<string, LucideIcon>)[key]
}

export default function ServerIconGlyph({
  name,
  fallback,
  ...props
}: LucideProps & { name: string; fallback: React.ReactNode }) {
  const icon = lucideIconByName(name)
  return icon ? createElement(icon, props) : fallback
}
