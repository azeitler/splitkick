import { lazy, Suspense } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InstanceColorSwatches } from '@/components/preferences/panes/InstanceColorSwatches'
import { useSetFolderStyle } from '@/services/projects'
import type { Project } from '@/types/projects'
import { FolderGlyph } from './FolderGlyph'

// Lazy: the picker imports every Lucide icon and the Lucide tags.
const InstanceIconPicker = lazy(
  () => import('@/components/preferences/panes/InstanceIconPicker')
)

/**
 * Icon and color of a sidebar folder (#186), with the server's color
 * choices and icon picker. Each change saves at once.
 */
export function FolderStyleDialog({
  folder,
  open,
  onOpenChange,
}: {
  folder: Project
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const setStyle = useSetFolderStyle()
  const icon = folder.icon ?? null
  const color = folder.color ?? null

  const save = (next: { icon?: string | null; color?: string | null }) =>
    setStyle.mutate({
      folderId: folder.id,
      icon: next.icon !== undefined ? next.icon : icon,
      color: next.color !== undefined ? next.color : color,
    })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="folder-style-dialog"
        // The dialog's events bubble through the portal to the folder row.
        onClick={e => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderGlyph folder={folder} open={false} className="size-5" />
            <span className="truncate">{folder.name}</span>
          </DialogTitle>
          <DialogDescription>
            Icon and color of this folder in the Projects sidebar.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-medium">Color</p>
            <InstanceColorSwatches
              value={color}
              onSave={next => save({ color: next })}
            />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">Icon</p>
            <Suspense
              fallback={
                <div className="h-9 w-64 rounded-md border border-input" />
              }
            >
              <InstanceIconPicker
                value={icon}
                color={color}
                onSave={next => save({ icon: next })}
              />
            </Suspense>
            <p className="text-xs text-muted-foreground">
              None shows the folder icon.
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
