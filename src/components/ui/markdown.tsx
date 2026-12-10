import {
  memo,
  useState,
  useCallback,
  useRef,
  useMemo,
  useContext,
  createContext,
  Children,
  cloneElement,
  createElement,
  isValidElement,
  lazy,
  Suspense,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
  type ReactElement,
} from 'react'
import type { Components, UrlTransform } from 'react-markdown'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import type { PluggableList } from 'unified'
import rehypeRaw from 'rehype-raw'
import remarkGfm from 'remark-gfm'
import remend from 'remend'
import { remarkFixInterruptedLists } from '@/lib/remark-fix-interrupted-lists'
import {
  PATH_CANDIDATE_PROPERTY,
  remarkLocalFileLinks,
} from '@/lib/remark-local-file-links'
import { LocalPathRootContext, resolveLocalPath } from '@/lib/chat-links'
import { MarkdownLink } from '@/components/ui/markdown-link'
import { ImagePreviewDialog } from '@/components/chat/ImageLightbox'
import { escapeMarkdownImageDestinations } from '@/lib/markdown-image-escape'
import { getFilename } from '@/lib/path-utils'
import {
  codeBlockRenderers,
  findCodeBlockRenderer,
  type CodeBlockRenderer,
} from '@/components/ui/code-block-renderers'
import { Copy, Check, Table, ListChecks, ImageOff, Code } from 'lucide-react'
import { toast } from 'sonner'
import { copyToClipboard } from '@/lib/clipboard'
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@/components/ui/tooltip'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import { useChatStore } from '@/store/chat-store'
import { useUIStore } from '@/store/ui-store'
import { convertProjectFileSrc, invoke } from '@/lib/transport'

interface MarkdownProps {
  children: string
  /**
   * Enable streaming mode: auto-closes incomplete markdown and skips the
   * expensive rehype-raw HTML pass (raw HTML shows as literal text until the
   * completed message re-renders without `streaming`).
   */
  streaming?: boolean
  className?: string
  /** Rendering context (tool-call keeps the same ordered-list gutter as chat). */
  variant?: 'chat' | 'tool-call'
  /** Chat message ID — enables per-table checklist persistence when set */
  messageId?: string
  /** Owning session ID — required alongside messageId for checklist persistence */
  sessionId?: string
  /** Smaller mobile heading + spacing for narrow modal contexts */
  compact?: boolean
}

interface MarkdownTableContextValue {
  messageId: string | null
  sessionId: string | null
}

const MarkdownTableContext = createContext<MarkdownTableContextValue>({
  messageId: null,
  sessionId: null,
})

interface ChecklistInjectionContextValue {
  checkedRows: Set<number> | null
  onToggle: (rowIndex: number) => void
}

const ChecklistInjectionContext = createContext<ChecklistInjectionContextValue>(
  {
    checkedRows: null,
    onToggle: () => undefined,
  }
)

function extractText(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText(
      (node as { props: { children?: ReactNode } }).props.children
    )
  }
  return ''
}

// Markdown percent-encodes a backslash before URL checks see it, so a
// drive path can arrive as `C:%5Csite%5Cpage.html`.
const WINDOWS_DRIVE_RE = /^[a-z]:(?:[\\/]|%5c)/i

const codeBlockButtonClass =
  'opacity-50 hover:opacity-100 transition-opacity p-1.5 rounded-md hover:bg-background/80 text-muted-foreground hover:text-foreground cursor-pointer'

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(() => {
    const text = extractText(children)
    copyToClipboard(text)
    toast.success('Copied to clipboard')
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [children])

  return (
    <div className="relative my-5 min-w-0 max-w-full">
      <pre
        className={cn(
          'max-w-full overflow-x-auto rounded-lg bg-muted p-4 pr-10 text-sm'
        )}
      >
        {children}
      </pre>
      <div className="absolute right-2 top-2 flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy code"
              className={codeBlockButtonClass}
            >
              {copied ? (
                <Check className="size-4" />
              ) : (
                <Copy className="size-4" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent>Copy code</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

type RichBlockComponent = ComponentType<{
  code: string
  isComplete: boolean
  /** Buttons for the block's header bar (the preview's source toggle). */
  actions?: ReactNode
}>

/** The Markdown source and streaming flag, so a code block can tell if its fence is closed. */
const MarkdownSourceContext = createContext({ source: '', streaming: false })

function PlainCodeBlock({ code }: { code: string }) {
  return (
    <CodeBlock>
      <code>{code}</code>
    </CodeBlock>
  )
}

// One lazy component per renderer, created once: its chunk loads when a
// matching block first renders. A chunk that fails to load shows the plain
// code block.
const lazyRenderers = new Map<
  CodeBlockRenderer,
  LazyExoticComponent<RichBlockComponent>
>(
  codeBlockRenderers.map(renderer => [
    renderer,
    lazy(() => renderer.load().catch(() => ({ default: PlainCodeBlock }))),
  ])
)

// While streaming, a fenced block is complete once its closing fence arrived.
const CLOSING_FENCE_RE = /\n[ \t>]*(`{3,}|~{3,})[ \t]*$/

/**
 * A `preview` entry (HTML/SVG): the preview shows as soon as the block is
 * complete, in the artifact sandbox (scripts only, opaque origin, no
 * network). "Show source" in its header opens the code below it. While the
 * block still streams, the code shows.
 */
function PreviewCodeBlock({
  Renderer,
  isComplete,
  children,
}: {
  Renderer: LazyExoticComponent<RichBlockComponent>
  isComplete: boolean
  children: ReactNode
}) {
  const [sourceOpen, setSourceOpen] = useState(false)
  if (!isComplete) return <CodeBlock>{children}</CodeBlock>
  const sourceToggle = (
    <button
      type="button"
      onClick={() => setSourceOpen(value => !value)}
      aria-pressed={sourceOpen}
      className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-background/80 hover:text-foreground cursor-pointer"
    >
      <Code className="size-3.5" />
      {sourceOpen ? 'Hide source' : 'Show source'}
    </button>
  )
  return (
    <div className="my-5 min-w-0 max-w-full">
      <Suspense fallback={<CodeBlock>{children}</CodeBlock>}>
        {createElement(Renderer, {
          code: extractText(children).replace(/\n$/, ''),
          isComplete: true,
          actions: sourceToggle,
        })}
      </Suspense>
      {sourceOpen && (
        <div className="-mb-5 -mt-3">
          <CodeBlock>{children}</CodeBlock>
        </div>
      )}
    </div>
  )
}

/**
 * A fenced block. A language with an `auto` entry in the code-block renderer
 * registry renders in place; the normal code block shows while it loads.
 */
function PreBlock({
  children,
  start,
  end,
}: {
  children: ReactNode
  start?: number
  end?: number
}) {
  const { source, streaming } = useContext(MarkdownSourceContext)
  const [code] = Children.toArray(children)
  const language = isValidElement<{ className?: string }>(code)
    ? /language-(\S+)/.exec(code.props.className ?? '')?.[1]
    : undefined
  const renderer = findCodeBlockRenderer(language)
  const Renderer = renderer && lazyRenderers.get(renderer)
  if (!Renderer) return <CodeBlock>{children}</CodeBlock>
  const isComplete =
    !streaming || CLOSING_FENCE_RE.test(source.slice(start, end))
  if (renderer.mode === 'preview') {
    return (
      <PreviewCodeBlock Renderer={Renderer} isComplete={isComplete}>
        {children}
      </PreviewCodeBlock>
    )
  }
  // createElement: the component comes from the module-level map, not from
  // this render.
  return (
    <Suspense fallback={<CodeBlock>{children}</CodeBlock>}>
      {createElement(Renderer, {
        code: extractText(children).replace(/\n$/, ''),
        isComplete,
      })}
    </Suspense>
  )
}

function extractTableData(table: HTMLTableElement): string[][] {
  return Array.from(table.querySelectorAll('tr')).map(row =>
    Array.from(row.querySelectorAll('th, td')).flatMap(cell =>
      (cell as HTMLElement).dataset.checklistCell
        ? []
        : [(cell.textContent ?? '').trim()]
    )
  )
}

function tableToTsv(data: string[][]): string {
  return data.map(row => row.join('\t')).join('\n')
}

function tableToMarkdown(data: string[][]): string {
  if (data.length === 0) return ''
  const [header, ...rows] = data
  if (!header) return ''
  const headerLine = `| ${header.join(' | ')} |`
  const separator = `| ${header.map(() => '---').join(' | ')} |`
  const bodyLines = rows.map(row => `| ${row.join(' | ')} |`)
  return [headerLine, separator, ...bodyLines].join('\n')
}

/**
 * react-markdown's default transform blanks every scheme except http(s),
 * mailto, irc(s) and xmpp. Image sources and link targets also keep file://
 * URLs and Windows drive paths, which MarkdownImage and MarkdownLink resolve
 * themselves; image sources also keep inline data images. Link targets also
 * keep every other scheme except script-capable ones (`javascript:`,
 * `vbscript:`, `data:`): MarkdownLink opens `splitkick://` links and the
 * schemes in `APP_LINK_SCHEMES`, and draws all others as blocked links that
 * say why, not as links that do nothing. All other URL attributes keep the
 * default filtering.
 */
const SCRIPT_SCHEME_RE = /^(?:javascript|vbscript|data):/i

const markdownUrlTransform: UrlTransform = (url, key, node) => {
  const isImageSrc = key === 'src' && node.tagName === 'img'
  const isLinkHref = key === 'href' && node.tagName === 'a'
  if (
    (isImageSrc || isLinkHref) &&
    (/^file:/i.test(url) || WINDOWS_DRIVE_RE.test(url))
  ) {
    return url
  }
  if (isImageSrc && /^data:image\//i.test(url)) return url
  // Browsers drop tabs and newlines inside a scheme (`java\tscript:`).
  const bareUrl = url.trim().replace(/[\t\n\r]/g, '')
  if (isLinkHref && !SCRIPT_SCHEME_RE.test(bareUrl)) return url
  return defaultUrlTransform(url)
}

// Sources the webview can load as-is (no local path resolution).
const DIRECT_IMAGE_SRC_RE = /^(https?:|data:image\/|blob:|asset:|\/api\/)/i

/**
 * Markdown image. Local paths load through the asset protocol (native) or the
 * authenticated file endpoints (web access). A path outside those allowlists
 * falls back to read_file_base64; if that fails too, a placeholder shows the
 * alt text and opens the file viewer.
 */
function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const rootPath = useContext(LocalPathRootContext)
  const localPath =
    src && !DIRECT_IMAGE_SRC_RE.test(src)
      ? resolveLocalPath(src, rootPath)
      : null
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)

  const handleError = useCallback(() => {
    if (!localPath || fallbackSrc) {
      setFailed(true)
      return
    }
    invoke<{ mimeType: string; data: string }>('read_file_base64', {
      path: localPath,
    })
      .then(file => setFallbackSrc(`data:${file.mimeType};base64,${file.data}`))
      .catch(() => setFailed(true))
  }, [localPath, fallbackSrc])

  if (failed || !src) {
    const label = alt || (localPath ? getFilename(localPath) : 'image')
    const className =
      'inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-0.5 text-[0.875em] text-muted-foreground'
    if (!localPath) {
      return (
        <span className={className}>
          <ImageOff className="size-3.5 shrink-0" />
          {label}
        </span>
      )
    }
    return (
      <button
        type="button"
        title={localPath}
        onClick={() => useUIStore.getState().setViewingFilePath(localPath)}
        className={cn(className, 'cursor-pointer hover:text-foreground')}
      >
        <ImageOff className="size-3.5 shrink-0" />
        {label}
      </button>
    )
  }

  const displaySrc =
    fallbackSrc ?? (localPath ? convertProjectFileSrc(localPath) : src)

  // Capped so a tall screenshot does not fill the thread; click for full size.
  return (
    <>
      <button
        type="button"
        title={localPath ?? undefined}
        data-local-path={localPath ?? undefined}
        onClick={() => setPreviewOpen(true)}
        className="block my-4 cursor-zoom-in rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <img
          src={displaySrc}
          alt={alt || ''}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={handleError}
          className="block max-w-full max-h-[min(50vh,640px)] w-auto h-auto object-contain rounded-md"
        />
      </button>
      {previewOpen && (
        <ImagePreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          src={displaySrc}
          alt={alt || ''}
          path={localPath ?? undefined}
        />
      )}
    </>
  )
}

/**
 * Prepend a leading checkbox cell into a row by cloning the tr element and
 * injecting the new cell before the original children. `leading` must be a
 * cell element (th/td) carrying data-checklist-cell so extraction ignores it
 * for markdown / TSV copy.
 */
function cloneRowWithLeadingCell(
  row: ReactNode,
  leading: ReactNode
): ReactNode {
  if (!isValidElement(row)) return row
  const rowEl = row as ReactElement<{ children?: ReactNode }>
  const original = rowEl.props.children
  return cloneElement(rowEl, {}, [leading, original])
}

const CHECKLIST_THEAD_LEADING = (
  <th
    key="__checklist__"
    data-checklist-cell="true"
    className="w-10 px-2"
    aria-hidden
  />
)

function ChecklistAwareThead({ children }: { children?: ReactNode }) {
  const { checkedRows } = useContext(ChecklistInjectionContext)
  if (!checkedRows) {
    return <thead className="bg-muted/50">{children}</thead>
  }
  const augmented = Children.map(children, row =>
    cloneRowWithLeadingCell(row, CHECKLIST_THEAD_LEADING)
  )
  return <thead className="bg-muted/50">{augmented}</thead>
}

function ChecklistAwareTbody({ children }: { children?: ReactNode }) {
  const { checkedRows, onToggle } = useContext(ChecklistInjectionContext)
  if (!checkedRows) {
    return <tbody>{children}</tbody>
  }
  let rowIdx = 0
  const augmented = Children.map(children, row => {
    if (!isValidElement(row)) return row
    const idx = rowIdx++
    const isChecked = checkedRows.has(idx)
    const leading = (
      <td
        key="__checklist__"
        data-checklist-cell="true"
        className="w-10 px-2 align-middle"
      >
        <Checkbox
          checked={isChecked}
          onCheckedChange={() => onToggle(idx)}
          aria-label={`Toggle row ${idx + 1}`}
          className="cursor-pointer"
        />
      </td>
    )
    return cloneRowWithLeadingCell(row, leading)
  })
  return <tbody>{augmented}</tbody>
}

interface TableBlockProps {
  children: ReactNode
  tableOffset: number
}

function TableBlock({ children, tableOffset }: TableBlockProps) {
  const tableRef = useRef<HTMLTableElement>(null)
  const [copiedFormat, setCopiedFormat] = useState<'markdown' | 'tsv' | null>(
    null
  )

  const { messageId, sessionId: ctxSessionId } =
    useContext(MarkdownTableContext)
  const tableKey = messageId ? `${messageId}:${tableOffset}` : null

  const storeSessionId = useChatStore(state => {
    if (state.activeWorktreeId) {
      return state.activeSessionIds[state.activeWorktreeId] ?? null
    }
    return null
  })
  const sessionId = ctxSessionId ?? storeSessionId
  const checkedRows = useChatStore(state =>
    sessionId && tableKey
      ? (state.tableCheckedRows[sessionId]?.[tableKey] ?? null)
      : null
  )
  const checklistEnabled = checkedRows !== null
  const canUseChecklist = Boolean(sessionId && tableKey)

  const handleCopy = useCallback((format: 'markdown' | 'tsv') => {
    if (!tableRef.current) return
    const data = extractTableData(tableRef.current)
    const text =
      format === 'markdown' ? tableToMarkdown(data) : tableToTsv(data)
    copyToClipboard(text)
    toast.success(
      format === 'markdown' ? 'Copied as Markdown' : 'Copied for spreadsheet'
    )
    setCopiedFormat(format)
    setTimeout(() => setCopiedFormat(null), 2000)
  }, [])

  const handleToggleChecklist = useCallback(() => {
    if (!sessionId || !tableKey) return
    const store = useChatStore.getState()
    if (store.tableCheckedRows[sessionId]?.[tableKey]) {
      store.disableTableChecklist(sessionId, tableKey)
    } else {
      store.enableTableChecklist(sessionId, tableKey)
    }
  }, [sessionId, tableKey])

  const handleToggleRow = useCallback(
    (rowIndex: number) => {
      if (!sessionId || !tableKey) return
      useChatStore
        .getState()
        .toggleTableRowChecked(sessionId, tableKey, rowIndex)
    },
    [sessionId, tableKey]
  )

  const checklistCtxValue = useMemo(
    () => ({ checkedRows, onToggle: handleToggleRow }),
    [checkedRows, handleToggleRow]
  )

  const btnClass =
    'opacity-50 hover:opacity-100 transition-opacity p-1.5 rounded-md hover:bg-background/80 text-muted-foreground hover:text-foreground cursor-pointer'
  const activeBtnClass =
    'opacity-100 transition-opacity p-1.5 rounded-md bg-background/80 text-foreground cursor-pointer'

  return (
    <div className="my-5">
      <div className="mb-2 flex justify-end gap-0.5">
        {canUseChecklist && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={handleToggleChecklist}
                className={checklistEnabled ? activeBtnClass : btnClass}
                aria-label={
                  checklistEnabled ? 'Turn off checklist' : 'Toggle checklist'
                }
                aria-pressed={checklistEnabled}
              >
                <ListChecks className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {checklistEnabled ? 'Turn off checklist' : 'Toggle checklist'}
            </TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => handleCopy('markdown')}
              aria-label="Copy as Markdown"
              className={btnClass}
            >
              {copiedFormat === 'markdown' ? (
                <Check className="size-4" />
              ) : (
                <Table className="size-4" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent>Copy as Markdown</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => handleCopy('tsv')}
              aria-label="Copy for spreadsheet"
              className={btnClass}
            >
              {copiedFormat === 'tsv' ? (
                <Check className="size-4" />
              ) : (
                <Copy className="size-4" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent>Copy for spreadsheet</TooltipContent>
        </Tooltip>
      </div>
      <div className="overflow-x-auto">
        <ChecklistInjectionContext.Provider value={checklistCtxValue}>
          <table ref={tableRef} className="min-w-full border-collapse text-sm">
            {children}
          </table>
        </ChecklistInjectionContext.Provider>
      </div>
    </div>
  )
}

const components: Components = {
  // Headers - clear hierarchy with generous spacing
  h1: ({ children }) => (
    <div className="mt-6 mb-4 text-xl sm:text-3xl sm:mt-8 sm:mb-5 font-bold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h2: ({ children }) => (
    <div className="mt-6 mb-3 text-lg sm:text-2xl sm:mt-8 sm:mb-4 font-bold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h3: ({ children }) => (
    <div className="mt-5 mb-2 text-base sm:text-xl sm:mt-7 sm:mb-3 font-semibold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h4: ({ children }) => (
    <div className="mt-4 mb-2 text-sm sm:text-lg sm:mt-6 sm:mb-2.5 font-semibold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h5: ({ children }) => (
    <div className="mt-4 mb-1.5 text-sm sm:text-base sm:mt-5 sm:mb-2 font-medium text-foreground first:mt-0">
      {children}
    </div>
  ),
  h6: ({ children }) => (
    <div className="mt-3 mb-1 text-xs sm:text-sm sm:mt-4 sm:mb-1.5 font-medium text-muted-foreground first:mt-0">
      {children}
    </div>
  ),

  // Emphasis
  strong: ({ children }) => (
    <strong className="font-semibold">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,

  // Code - inline and blocks
  code: ({ children, className }) => {
    // Fenced code blocks have a className like "language-js"
    const isBlock = className?.startsWith('language-')
    if (isBlock) {
      return <code className={className}>{children}</code>
    }
    // Inline code
    return (
      <code className="rounded-md bg-muted px-1.5 py-0.5 text-[0.875em]">
        {children}
      </code>
    )
  },

  // Code blocks
  pre: ({ children, node }) => (
    <PreBlock
      start={node?.position?.start.offset}
      end={node?.position?.end.offset}
    >
      {children}
    </PreBlock>
  ),

  // Images
  // Keyed by src so a changed source starts with a fresh fallback state.
  img: ({ src, alt }) => <MarkdownImage key={src} src={src} alt={alt} />,

  // Links
  a: ({ href, children, node }) => (
    <MarkdownLink
      href={href}
      pathCandidate={node?.properties?.[PATH_CANDIDATE_PROPERTY] != null}
    >
      {children}
    </MarkdownLink>
  ),

  // Lists - generous spacing and indentation
  ul: ({ children, className, ...props }) => (
    <ul
      {...props}
      className={cn('my-4 pl-6 list-disc list-outside space-y-2', className)}
    >
      {children}
    </ul>
  ),
  // pl-8 (not pl-6): double-digit markers ("10.") need extra gutter width when
  // list-outside paints into padding; chat parents use overflow-x-hidden and
  // otherwise clip the tens digit to ".0", ".1" (issue #542). tool-call keeps
  // the same width for consistency.
  ol: ({ children, className, ...props }) => (
    <ol
      {...props}
      className={cn('my-4 pl-8 list-decimal list-outside space-y-2', className)}
    >
      {children}
    </ol>
  ),
  li: ({ children, className, ...props }) => (
    <li {...props} className={cn('leading-relaxed', className)}>
      {children}
    </li>
  ),

  // Blockquotes - more prominent
  blockquote: ({ children }) => (
    <blockquote className="my-5 border-l-2 border-muted-foreground/40 pl-4 py-1 italic">
      {children}
    </blockquote>
  ),

  // Paragraphs - more breathing room. whitespace-pre-wrap keeps single spaces
  // visible if a stream left odd mid-token spacing; ligatures off avoids fonts
  // visually merging fragments (Grok ACP emits many tiny word pieces).
  p: ({ children }) => (
    <p className="my-3 leading-relaxed first:mt-0 last:mb-0 whitespace-pre-wrap [font-variant-ligatures:none]">
      {children}
    </p>
  ),

  // Task list checkboxes (from remark-gfm) → shadcn Checkbox for theme-aware styling
  input: ({ type, checked, ...props }) => {
    if (type === 'checkbox') {
      return (
        <Checkbox
          checked={!!checked}
          tabIndex={-1}
          aria-readonly
          className="mt-0.5 pointer-events-none"
        />
      )
    }
    return <input type={type} checked={checked} {...props} />
  },

  // Tables
  table: ({ children, node }) => {
    const offset = node?.position?.start?.offset ?? 0
    return <TableBlock tableOffset={offset}>{children}</TableBlock>
  },
  thead: ({ children }) => (
    <ChecklistAwareThead>{children}</ChecklistAwareThead>
  ),
  tbody: ({ children }) => (
    <ChecklistAwareTbody>{children}</ChecklistAwareTbody>
  ),
  tr: ({ children }) => <tr className="border-b border-border">{children}</tr>,
  th: ({ children }) => (
    <th className="px-4 py-2.5 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="px-4 py-2.5">{children}</td>,
}

const streamingComponents: Components = {
  ...components,
  // whitespace-pre-wrap keeps mid-stream spaces visible under rapid reparse
  // (Grok emits many tiny word fragments per frame). Ligatures off avoids
  // fonts collapsing adjacent tokens visually while text is still settling.
  p: ({ children }) => (
    <p className="my-0 leading-relaxed first:mt-0 last:mb-0 whitespace-pre-wrap [font-variant-ligatures:none]">
      {children}
    </p>
  ),
}

const toolCallComponents: Components = {
  ...components,
  ol: ({ children, className, ...props }) => (
    <ol
      {...props}
      className={cn('my-4 pl-8 list-decimal list-outside space-y-2', className)}
    >
      {children}
    </ol>
  ),
}

const toolCallStreamingComponents: Components = {
  ...toolCallComponents,
  p: ({ children }) => (
    <p className="my-0 leading-relaxed first:mt-0 last:mb-0 whitespace-pre-wrap [font-variant-ligatures:none]">
      {children}
    </p>
  ),
}

const compactComponents: Components = {
  ...components,
  h1: ({ children }) => (
    <div className="mt-6 mb-4 text-base md:text-3xl md:mt-8 md:mb-5 font-bold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h2: ({ children }) => (
    <div className="mt-6 mb-3 text-sm md:text-2xl md:mt-8 md:mb-4 font-bold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h3: ({ children }) => (
    <div className="mt-5 mb-2 text-sm md:text-xl md:mt-7 md:mb-3 font-semibold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h4: ({ children }) => (
    <div className="mt-4 mb-2 text-xs md:text-lg md:mt-6 md:mb-2.5 font-semibold text-foreground first:mt-0">
      {children}
    </div>
  ),
  h5: ({ children }) => (
    <div className="mt-4 mb-1.5 text-xs md:text-base md:mt-5 md:mb-2 font-medium text-foreground first:mt-0">
      {children}
    </div>
  ),
  h6: ({ children }) => (
    <div className="mt-3 mb-1 text-xs md:text-sm md:mt-4 md:mb-1.5 font-medium text-muted-foreground first:mt-0">
      {children}
    </div>
  ),
}

// Module-level plugin arrays keep references stable across renders.
// remarkFixInterruptedLists runs after GFM so task lists are already parsed,
// then nests orphan sibling ULs under the preceding OL item (issue #200).
// remarkLocalFileLinks runs after GFM so web autolinks are already links.
// `singleTilde: false`: GFM reads `~x~` as strikethrough, which eats the
// tildes out of a real path — iCloud's `com~apple~CloudDocs` rendered as
// `com<del>apple</del>CloudDocs`, so the path was wrong before any link logic
// saw it. Only the `~~x~~` form strikes through now.
const remarkPlugins: PluggableList = [
  [remarkGfm, { singleTilde: false }],
  remarkFixInterruptedLists,
  remarkLocalFileLinks,
]
// rehype-raw re-parses the full accumulated text as HTML on every render —
// the dominant per-frame cost while streaming — so streaming mode skips it
// and only completed (non-streaming) renders apply it.
const rehypePlugins = [rehypeRaw]

/**
 * Memoized markdown renderer to prevent expensive re-parsing
 * ReactMarkdown is expensive, so we avoid re-renders when content hasn't changed
 */
const Markdown = memo(function Markdown({
  children,
  streaming = false,
  className,
  variant = 'chat',
  messageId,
  sessionId,
  compact = false,
}: MarkdownProps) {
  // Apply remend preprocessing for streaming content to auto-close incomplete
  // markdown. remend strips a single trailing space (incomplete-markdown
  // heuristic) — restore it so space-bearing stream tails don't disappear
  // mid-token when the next delta is delayed.
  const content = escapeMarkdownImageDestinations(
    streaming
      ? (() => {
          const hadTrailingSpace =
            children.endsWith(' ') && !children.endsWith('  ')
          const repaired = remend(children)
          return hadTrailingSpace && !repaired.endsWith(' ')
            ? `${repaired} `
            : repaired
        })()
      : children
  )

  const contextValue = useMemo(
    () => ({ messageId: messageId ?? null, sessionId: sessionId ?? null }),
    [messageId, sessionId]
  )

  const sourceValue = useMemo(
    () => ({ source: content, streaming }),
    [content, streaming]
  )

  const componentsToUse = streaming
    ? variant === 'tool-call'
      ? toolCallStreamingComponents
      : streamingComponents
    : compact
      ? compactComponents
      : variant === 'tool-call'
        ? toolCallComponents
        : components

  return (
    <div className={cn('markdown leading-relaxed break-words', className)}>
      <MarkdownTableContext.Provider value={contextValue}>
        <MarkdownSourceContext.Provider value={sourceValue}>
          <ReactMarkdown
            components={componentsToUse}
            remarkPlugins={remarkPlugins}
            rehypePlugins={streaming ? undefined : rehypePlugins}
            urlTransform={markdownUrlTransform}
          >
            {content}
          </ReactMarkdown>
        </MarkdownSourceContext.Provider>
      </MarkdownTableContext.Provider>
    </div>
  )
})

export { Markdown }
