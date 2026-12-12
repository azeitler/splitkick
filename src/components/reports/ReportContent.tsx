import { useEffect, useState } from 'react'
import { ExternalLink, FileText, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/ui/markdown'
import { SandboxedHtmlFrame } from '@/components/artifact-preview/ArtifactPreview'
import { openArtifact } from '@/components/artifacts/open-artifact'
import { useIsMobile } from '@/hooks/use-mobile'
import { convertFileSrc, invoke } from '@/lib/transport'
import { useUIStore } from '@/store/ui-store'
import type { Report, ReportVersion } from '@/types/reports'
import { formatBytes, reportFilePath } from './report-artifact-adapter'

interface FileBase64Content {
  data: string
  mimeType: string
}

type Loaded =
  | { state: 'loading' }
  | { state: 'text'; text: string }
  | { state: 'image'; src: string }
  | { state: 'error'; message: string }

/** Read a file of the report as text or as an image data URL. */
function useFileContent(path: string | null, mode: 'text' | 'image'): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  useEffect(() => {
    if (!path) return
    let cancelled = false
    setLoaded({ state: 'loading' })
    const read =
      mode === 'image'
        ? invoke<FileBase64Content>('read_file_base64', { path }).then(
            file =>
              ({
                state: 'image',
                src: `data:${file.mimeType};base64,${file.data}`,
              }) as const
          )
        : invoke<string>('read_file_content', { path }).then(
            text => ({ state: 'text', text }) as const
          )
    read
      .then(result => !cancelled && setLoaded(result))
      .catch(
        error =>
          !cancelled && setLoaded({ state: 'error', message: String(error) })
      )
    return () => {
      cancelled = true
    }
  }, [path, mode])
  return loaded
}

function Status({ loaded }: { loaded: Loaded | LoadedBlob }) {
  if (loaded.state === 'loading') {
    return (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Loading
      </div>
    )
  }
  if (loaded.state === 'error') {
    return (
      <p
        className="p-4 text-sm text-destructive"
        data-testid="report-content-error"
      >
        Could not read this version: {loaded.message}
      </p>
    )
  }
  return null
}

/** Open one file in the app's file viewer (Markdown, HTML preview, images). */
function openInViewer(path: string, label: string) {
  useUIStore.getState().setViewingFilePath(path, label)
}

/**
 * The content of one report version. Markdown renders, HTML runs in the
 * sandboxed frame (#76), images show, a PDF shows in a frame (a button on a
 * phone), a video plays, a folder lists its files, a link opens.
 */
export function ReportContent({
  report,
  version,
}: {
  report: Report
  version: ReportVersion
}) {
  const file = version.files[0]
  const path = file ? reportFilePath(report, version.version, file.name) : null
  const label = file ? `v${version.version} · ${file.name}` : ''

  switch (report.kind) {
    case 'markdown':
      return <MarkdownContent path={path} />
    case 'html':
      return <HtmlContent path={path} title={report.title} />
    case 'image':
      return <ImageContent path={path} title={report.title} />
    case 'pdf':
      return path ? <PdfContent path={path} title={report.title} /> : null
    case 'video':
      return path ? <VideoContent path={path} title={report.title} /> : null
    case 'url':
      return (
        <div
          className="flex flex-col gap-2 p-4"
          data-testid="report-content-url"
        >
          <a
            href={version.url}
            onClick={event => {
              event.preventDefault()
              if (version.url) {
                openArtifact({ target: version.url, title: report.title }, null)
              }
            }}
            className="break-all text-sm text-primary underline-offset-2 hover:underline"
          >
            {version.url}
          </a>
        </div>
      )
    case 'folder':
      return (
        <ul className="flex flex-col py-1" data-testid="report-content-folder">
          {version.files.map(f => {
            const filePath = reportFilePath(report, version.version, f.name)
            return (
              <li key={f.name}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent/50"
                  onClick={() => {
                    // The file viewer has no PDF and no video.
                    if (blobMime(f.name)) {
                      openArtifact({ target: filePath, title: f.name }, null, {
                        system: true,
                      })
                    } else {
                      openInViewer(filePath, `v${version.version} · ${f.name}`)
                    }
                  }}
                >
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatBytes(f.size)}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )
  }
  // Unknown kinds from a newer version: offer the file viewer.
  return path ? (
    <Button
      variant="outline"
      size="sm"
      onClick={() => openInViewer(path, label)}
    >
      Open
    </Button>
  ) : null
}

function MarkdownContent({ path }: { path: string | null }) {
  const loaded = useFileContent(path, 'text')
  if (loaded.state !== 'text') return <Status loaded={loaded} />
  return (
    <div className="p-4" data-testid="report-content-markdown">
      <Markdown>{loaded.text}</Markdown>
    </div>
  )
}

function HtmlContent({ path, title }: { path: string | null; title: string }) {
  const loaded = useFileContent(path, 'text')
  if (loaded.state !== 'text') return <Status loaded={loaded} />
  return (
    <SandboxedHtmlFrame
      html={loaded.text}
      title={title}
      className="h-[70vh] w-full border-0 bg-white"
    />
  )
}

function ImageContent({ path, title }: { path: string | null; title: string }) {
  const loaded = useFileContent(path, 'image')
  if (loaded.state !== 'image') return <Status loaded={loaded} />
  return (
    <div className="flex justify-center p-4">
      <img
        src={loaded.src}
        alt={title}
        className="max-h-[70vh] max-w-full object-contain"
        data-testid="report-content-image"
      />
    </div>
  )
}

/** MIME type of a file the app shows through a blob URL, or null. */
function blobMime(name: string): string | null {
  switch (name.slice(name.lastIndexOf('.') + 1).toLowerCase()) {
    case 'pdf':
      return 'application/pdf'
    case 'mp4':
    case 'm4v':
      return 'video/mp4'
    case 'mov':
      return 'video/quicktime'
    case 'webm':
      return 'video/webm'
    default:
      return null
  }
}

type LoadedBlob =
  | { state: 'loading' }
  | { state: 'ready'; url: string }
  | { state: 'error'; message: string }

/**
 * A file of the report as a `blob:` URL, for PDF and video. The app's CSP
 * allows `blob:` in frames and media, not `asset:`: Markdown renders raw
 * HTML, so an allowed `asset:` frame could load any file of the app data.
 * Only the app's own code can make a blob URL. The type is set here, so the
 * blob never runs as HTML.
 */
function useFileBlobUrl(path: string, mime: string): LoadedBlob {
  const [loaded, setLoaded] = useState<LoadedBlob>({ state: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    let url: string | null = null
    setLoaded({ state: 'loading' })
    fetch(convertFileSrc(path), { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const bytes = await response.arrayBuffer()
        if (controller.signal.aborted) return
        url = URL.createObjectURL(new Blob([bytes], { type: mime }))
        setLoaded({ state: 'ready', url })
      })
      .catch(error => {
        if (controller.signal.aborted) return
        setLoaded({ state: 'error', message: String(error) })
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, mime])
  return loaded
}

function OpenOutsideButton({
  path,
  title,
  label,
}: {
  path: string
  title: string
  label: string
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        openArtifact({ target: path, title }, null, { system: true })
      }
    >
      <ExternalLink className="size-3.5" aria-hidden="true" />
      {label}
    </Button>
  )
}

function PdfContent({ path, title }: { path: string; title: string }) {
  // Phone browsers show only the first page of a PDF in a frame.
  const isMobile = useIsMobile()
  return isMobile ? (
    <div className="p-4">
      <OpenOutsideButton path={path} title={title} label="Open PDF" />
    </div>
  ) : (
    <PdfFrame path={path} title={title} />
  )
}

function PdfFrame({ path, title }: { path: string; title: string }) {
  const loaded = useFileBlobUrl(path, 'application/pdf')
  if (loaded.state !== 'ready') return <Status loaded={loaded} />
  return (
    <iframe
      src={loaded.url}
      title={title}
      className="block h-[75vh] w-full border-0"
      data-testid="report-content-pdf"
    />
  )
}

function VideoContent({ path, title }: { path: string; title: string }) {
  const loaded = useFileBlobUrl(path, blobMime(path) ?? 'video/mp4')
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (loaded.state !== 'ready') return <Status loaded={loaded} />
  if (failedUrl === loaded.url) {
    return (
      <div className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
        This video format cannot play here.
        <OpenOutsideButton path={path} title={title} label="Open video" />
      </div>
    )
  }
  return (
    <video
      src={loaded.url}
      title={title}
      controls
      playsInline
      onError={() => setFailedUrl(loaded.url)}
      className="block max-h-[75vh] w-full bg-black"
      data-testid="report-content-video"
    />
  )
}
