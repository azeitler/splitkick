import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@/test/test-utils'
import type { Report, ReportKind } from '@/types/reports'
import { ReportContent } from './ReportContent'

const mocks = vi.hoisted(() => ({ openArtifact: vi.fn() }))

vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<object>()),
  convertFileSrc: (path: string) => `asset://localhost${path}`,
}))
vi.mock('@/components/artifacts/open-artifact', () => ({
  openArtifact: mocks.openArtifact,
}))

function show(kind: ReportKind, ...names: string[]) {
  const version = {
    version: 1,
    files: names.map(name => ({ name, size: 4, sha256: name })),
    created_at: 1,
  }
  const report = {
    id: 'r1',
    title: 'Sample',
    kind,
    versions: [version],
    versions_dir: '/data/reports/r1/versions',
  } as unknown as Report
  return render(<ReportContent report={report} version={version} />)
}

describe('ReportContent: PDF and video', () => {
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:sample')
  const revokeObjectURL = vi.fn()
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(4),
    })
    vi.stubGlobal('fetch', fetchMock)
    URL.createObjectURL = createObjectURL as typeof URL.createObjectURL
    URL.revokeObjectURL = revokeObjectURL
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows a PDF from a blob URL with a fixed type and frees it', async () => {
    const { unmount } = show('pdf', 'a.pdf')
    const frame = await screen.findByTestId('report-content-pdf')
    expect(frame).toHaveAttribute('src', 'blob:sample')
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'asset://localhost/data/reports/r1/versions/1/a.pdf'
    )
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe('application/pdf')
    unmount()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:sample')
  })

  it('plays a video, and offers to open a format it cannot play', async () => {
    show('video', 'a.webm')
    const video = await screen.findByTestId('report-content-video')
    expect(video).toHaveAttribute('src', 'blob:sample')
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe('video/webm')
    fireEvent.error(video)
    fireEvent.click(screen.getByRole('button', { name: 'Open video' }))
    expect(mocks.openArtifact).toHaveBeenCalled()
  })

  it('says when the file cannot be read', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 })
    show('pdf', 'a.pdf')
    expect(await screen.findByTestId('report-content-error')).toHaveTextContent(
      'HTTP 404'
    )
  })

  it('opens a PDF of a folder report outside the file viewer', () => {
    show('folder', 'docs/a.pdf')
    fireEvent.click(screen.getByText('docs/a.pdf'))
    expect(mocks.openArtifact).toHaveBeenCalledWith(
      { target: '/data/reports/r1/versions/1/docs/a.pdf', title: 'docs/a.pdf' },
      null,
      { system: true }
    )
  })
})
