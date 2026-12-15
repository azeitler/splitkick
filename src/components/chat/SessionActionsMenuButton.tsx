import type { ComponentProps, MouseEvent } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { SessionContextMenuItems } from './SessionContextMenuItems'

/** Rows a finger can hit (44 px), submenus included: they render inside. */
export const TOUCH_SESSION_MENU_CLASS = 'w-64 [&_[role^=menuitem]]:min-h-11'

type SessionActionsMenuButtonProps = Omit<
  ComponentProps<typeof SessionContextMenuItems>,
  'contentClassName'
>

/**
 * "…" button that opens the session context menu, for a phone, which has no
 * right-click. A tap sends the trigger a `contextmenu` event below the button,
 * so the menu is the desktop one, with the same actions.
 */
export function SessionActionsMenuButton(props: SessionActionsMenuButtonProps) {
  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.dispatchEvent(
      new window.MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.right,
        clientY: rect.bottom,
      })
    )
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 text-muted-foreground"
          aria-label="Session actions"
          data-testid="session-actions-menu-button"
          onClick={openMenu}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </ContextMenuTrigger>
      <SessionContextMenuItems
        {...props}
        contentClassName={TOUCH_SESSION_MENU_CLASS}
      />
    </ContextMenu>
  )
}
