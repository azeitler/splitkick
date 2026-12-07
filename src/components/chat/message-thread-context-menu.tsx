import { useCallback, useContext, useState, type ReactElement } from 'react'
import {
  Copy,
  ExternalLink,
  File,
  Folder,
  FolderOpen,
  GitFork,
  Globe,
  ImageIcon,
  ImagePlus,
  ListTodo,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { copyToClipboard } from '@/lib/clipboard'
import {
  canOpenInEmbeddedBrowser,
  classifyChatLink,
  LocalPathRootContext,
  openChatLink,
  openPathInSystem,
  resolveLocalPath,
  toLocalReferencePath,
} from '@/lib/chat-links'
import { canOpenNativeApps } from '@/lib/environment'
import { useFileReference } from '@/lib/file-reference'
import { getFileManagerName } from '@/lib/platform'
import { getFilename, splitFileRefSuffix } from '@/lib/path-utils'
import { generateId } from '@/lib/uuid'
import {
  describeLocalPath,
  describeWebLink,
  type LinkDisplay,
} from '@/lib/link-display'
import { useChatStore } from '@/store/chat-store'
import { useRevealPathInFileManager } from '@/services/projects'
import { copyImage } from './ImageLightbox'
import { HostOnlyHint } from '@/components/ui/host-only-hint'

/** Read the current window selection as trimmed plain text. */
export function getTrimmedSelectionText(): string {
  if (typeof window === 'undefined') return ''
  return window.getSelection()?.toString().trim() ?? ''
}

/**
 * Suppress the browser/OS default context menu on empty chat-thread chrome
 * (padding, gaps between messages) while leaving message-level custom menus
 * free to handle their own right-clicks.
 */
export function suppressDefaultContextMenu(
  event: React.MouseEvent | MouseEvent
): void {
  event.preventDefault()
}

/** Window event that adds `detail.text` to the active session's follow-up list. */
export const ADD_FOLLOW_UP_EVENT = 'add-follow-up'

interface MessageThreadContextMenuProps {
  children: ReactElement
  /**
   * Full message/response text for the "Copy message" / "Copy response" action.
   * Ignored when `onCopyMessage` is provided.
   */
  messageText?: string
  /** Label for the full-message copy action. */
  copyMessageLabel?: string
  /**
   * Custom full-message copy handler (e.g. rich user-prompt clipboard with
   * attachment metadata). Falls back to copying `messageText`.
   */
  onCopyMessage?: () => void | Promise<void>
  /**
   * Fork the session, keeping history up to this message. Omit to hide the item —
   * streaming messages have a run in flight and cannot be forked.
   */
  onForkFromHere?: () => void
  /**
   * Session whose composer "Mention in chat" attaches a right-clicked image to.
   * Omit to hide the item.
   */
  sessionId?: string
}

/**
 * Attach a chat image to the session's composer, like a pasted image. Skips a
 * path that is already attached.
 */
export function mentionImageInChat(sessionId: string, path: string): void {
  const { pendingImages, addPendingImage } = useChatStore.getState()
  if ((pendingImages[sessionId] ?? []).some(img => img.path === path)) {
    toast.info('Image is already attached')
    return
  }
  addPendingImage(sessionId, {
    id: generateId(),
    path,
    filename: getFilename(path),
  })
}

/**
 * Custom right-click menu for session-thread messages.
 * Replaces the unusable browser default (Back / Refresh / Save as / Print)
 * with copy-focused actions.
 */
export function MessageThreadContextMenu({
  children,
  messageText = '',
  copyMessageLabel = 'Copy message',
  onCopyMessage,
  onForkFromHere,
  sessionId,
}: MessageThreadContextMenuProps) {
  const [selection, setSelection] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [linkHref, setLinkHref] = useState('')
  const [imagePath, setImagePath] = useState('')
  const [imageSrc, setImageSrc] = useState('')
  const rootPath = useContext(LocalPathRootContext)

  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    const target = event.target
    const link = target instanceof Element ? target.closest('a[href]') : null
    const anchor = link instanceof HTMLAnchorElement ? link : null
    setLinkUrl(anchor ? anchor.href : '')
    // The raw attribute, not the resolved href: a relative path in a response
    // resolves against the worktree, not against the app's own origin.
    setLinkHref(anchor?.getAttribute('href') ?? '')
    // Chat images (markdown embeds, attachment thumbnails) carry their local
    // path. They only render after loading, so the file exists.
    const image =
      target instanceof Element ? target.closest('[data-local-path]') : null
    setImagePath(image?.getAttribute('data-local-path') ?? '')
    // The loaded URL, so Copy image also works for web images and remote files.
    const img =
      target instanceof Element
        ? (target.closest('img') ?? image?.querySelector('img'))
        : null
    setImageSrc(img?.currentSrc || img?.src || '')
  }, [])

  const handleOpenChange = useCallback((open: boolean) => {
    // Capture selection when the menu opens — opening the menu can clear
    // the live Selection before the user picks an item.
    if (open) {
      setSelection(getTrimmedSelectionText())
    }
  }, [])

  const handleCopySelection = useCallback(() => {
    if (!selection) return
    void copyToClipboard(selection)
      .then(() => toast.success('Copied to clipboard'))
      .catch(() => toast.error('Failed to copy'))
  }, [selection])

  const handleCopyUrl = useCallback(() => {
    if (!linkUrl) return
    void copyToClipboard(linkUrl)
      .then(() => toast.success('Copied to clipboard'))
      .catch(() => toast.error('Failed to copy'))
  }, [linkUrl])

  const handleOpenInDefaultBrowser = useCallback(() => {
    openChatLink(linkHref, { system: true, rootPath })
  }, [linkHref, rootPath])

  const handleCopyMessage = useCallback(() => {
    if (onCopyMessage) {
      void Promise.resolve(onCopyMessage()).catch(() => {
        toast.error('Failed to copy')
      })
      return
    }
    const text = messageText.trim()
    if (!text) return
    void copyToClipboard(text)
      .then(() => toast.success('Copied to clipboard'))
      .catch(() => toast.error('Failed to copy'))
  }, [messageText, onCopyMessage])

  // A web link, or a local HTML page this machine can reach. Any other local
  // file would open in an editor, not a browser, so the item stays hidden.
  const linkKind = classifyChatLink(linkHref)
  const canOpenInDefaultBrowser =
    linkKind === 'web' ||
    (linkKind === 'page' && canOpenInEmbeddedBrowser(linkKind))

  const isLocalFileLink = linkKind === 'page' || linkKind === 'file'
  // Resolved, not joined: the reference may name a file outside the worktree,
  // or start with `~`. Falls back to the plain join while that is in flight.
  const reference = useFileReference(linkHref, { enabled: isLocalFileLink })
  // The fallback join covers the resolving state, not a verdict: on `missing`
  // the backend has looked and found nothing, so offering Reveal would only
  // produce an error toast.
  const revealTarget =
    imagePath ||
    (isLocalFileLink && reference.status !== 'missing'
      ? (reference.path ??
        resolveLocalPath(splitFileRefSuffix(linkHref)[0], rootPath))
      : null)
  const canReveal = canOpenNativeApps()
  const revealPath = useRevealPathInFileManager()
  // A folder opens in the file manager; a file is revealed in its parent.
  const linkIsFolder = isLocalFileLink && reference.isDir
  // The path a local link names: resolved when the backend found it, else
  // what the answer wrote.
  const linkPath = isLocalFileLink
    ? (reference.path ??
      toLocalReferencePath(splitFileRefSuffix(linkHref)[0]) ??
      linkHref)
    : ''
  const handleCopyPath = useCallback(() => {
    if (!linkPath) return
    void copyToClipboard(linkPath)
      .then(() => toast.success('Copied to clipboard'))
      .catch(() => toast.error('Failed to copy'))
  }, [linkPath])
  // The link at the top of the menu, so the user sees what the items act on.
  const linkDisplay: LinkDisplay | null = isLocalFileLink
    ? linkPath
      ? describeLocalPath(linkPath, {
          root: reference.root ?? rootPath,
          isDir: linkIsFolder,
        })
      : null
    : linkKind === 'web' && linkUrl
      ? describeWebLink(linkUrl)
      : null
  const LinkIcon = linkKind === 'web' ? Globe : linkIsFolder ? Folder : File
  const canCopyMessage = Boolean(onCopyMessage || messageText.trim())
  const canCopySelection = selection.length > 0
  // The selected text, else the whole message. ChatWindow owns the list and
  // listens for the event (#46).
  const followUpText = selection || messageText.trim()
  const handleAddFollowUp = useCallback(() => {
    if (!followUpText) return
    window.dispatchEvent(
      new CustomEvent(ADD_FOLLOW_UP_EVENT, { detail: { text: followUpText } })
    )
  }, [followUpText])

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild onContextMenu={handleContextMenu}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        {linkDisplay && (
          <>
            {/* Not an item: it takes no focus and no click. The folder part
                is cut first, so the file name stays readable; the full link
                shows on hover. */}
            <div
              data-testid="context-menu-link"
              title={linkDisplay.full}
              className="flex max-w-80 min-w-0 items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground"
            >
              <LinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
              {linkDisplay.folder && (
                <span
                  data-testid="context-menu-link-folder"
                  className="min-w-0 truncate"
                >
                  {linkDisplay.folder}
                </span>
              )}
              <span
                data-testid="context-menu-link-name"
                className="max-w-[70%] shrink-0 truncate font-medium text-foreground"
              >
                {linkDisplay.name}
              </span>
            </div>
            <ContextMenuSeparator />
          </>
        )}
        {canOpenInDefaultBrowser && (
          <ContextMenuItem onSelect={handleOpenInDefaultBrowser}>
            <ExternalLink className="h-4 w-4" />
            Open in Default Browser
          </ContextMenuItem>
        )}
        {revealTarget && (
          <ContextMenuItem
            disabled={!canReveal}
            onSelect={() =>
              linkIsFolder && !imagePath
                ? openPathInSystem(revealTarget)
                : revealPath.mutate(revealTarget)
            }
          >
            <FolderOpen className="h-4 w-4" />
            {linkIsFolder && !imagePath ? 'Open' : 'Reveal'} in{' '}
            {getFileManagerName()}
            {!canReveal && <HostOnlyHint />}
          </ContextMenuItem>
        )}
        {linkPath && (
          <ContextMenuItem onSelect={handleCopyPath}>
            <Copy className="h-4 w-4" />
            Copy path
          </ContextMenuItem>
        )}
        {imagePath && sessionId && (
          <ContextMenuItem
            onSelect={() => mentionImageInChat(sessionId, imagePath)}
          >
            <ImagePlus className="h-4 w-4" />
            Mention in chat
          </ContextMenuItem>
        )}
        {imageSrc && (
          <ContextMenuItem onSelect={() => copyImage(imageSrc)}>
            <ImageIcon className="h-4 w-4" />
            Copy image
          </ContextMenuItem>
        )}
        {linkUrl && !isLocalFileLink && (
          <ContextMenuItem onSelect={handleCopyUrl}>
            <Copy className="h-4 w-4" />
            Copy URL
          </ContextMenuItem>
        )}
        {canCopySelection && (
          <ContextMenuItem onSelect={handleCopySelection}>
            <Copy className="h-4 w-4" />
            Copy
          </ContextMenuItem>
        )}
        {canCopyMessage && (
          <ContextMenuItem onSelect={handleCopyMessage}>
            <Copy className="h-4 w-4" />
            {copyMessageLabel}
          </ContextMenuItem>
        )}
        {followUpText && (
          <ContextMenuItem onSelect={handleAddFollowUp}>
            <ListTodo className="h-4 w-4" />
            Add to follow-ups
          </ContextMenuItem>
        )}
        {!canCopySelection && !canCopyMessage && !onForkFromHere && (
          <ContextMenuItem disabled>No text to copy</ContextMenuItem>
        )}
        {onForkFromHere && (
          <>
            {(canCopySelection || canCopyMessage) && <ContextMenuSeparator />}
            <ContextMenuItem onSelect={onForkFromHere}>
              <GitFork className="h-4 w-4" />
              Fork from here
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
