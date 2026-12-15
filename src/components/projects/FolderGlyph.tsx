import { lazy, Suspense } from 'react'
import { Folder, FolderOpen } from 'lucide-react'
import type { Project } from '@/types/projects'

// Lazy: the glyph module holds every Lucide icon (see ServerTile).
const ServerIconGlyph = lazy(
  () => import('@/components/servers/server-icon-glyph')
)

/**
 * A folder's glyph in the Projects sidebar (#186): its Lucide icon if it has
 * one, else the open or closed folder, in its color if it has one. Unset
 * shows the plain folder, as before.
 */
export function FolderGlyph({
  folder,
  open,
  className,
}: {
  folder: Pick<Project, 'icon' | 'color'>
  open: boolean
  className?: string
}) {
  const fallback = open ? (
    <FolderOpen className={className} />
  ) : (
    <Folder className={className} />
  )
  return (
    <span
      data-testid="folder-glyph"
      aria-hidden="true"
      data-icon={folder.icon ?? undefined}
      data-color={folder.color ?? undefined}
      className="inline-flex shrink-0"
      style={folder.color ? { color: folder.color } : undefined}
    >
      {folder.icon ? (
        <Suspense fallback={fallback}>
          <ServerIconGlyph
            name={folder.icon}
            fallback={fallback}
            className={className}
          />
        </Suspense>
      ) : (
        fallback
      )}
    </span>
  )
}
