import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { confirmDialog, render, screen, waitFor } from '@/test/test-utils'
import { useUIStore } from '@/store/ui-store'
import type { Report } from '@/types/reports'
import { ReportDetailView } from './ReportDetailView'

const mocks = vi.hoisted(() => ({
  report: undefined as Report | undefined,
  local: { value: true },
  markReportRead: vi.fn().mockResolvedValue({}),
  deleteReport: vi.fn().mockResolvedValue(undefined),
  navigateToSession: vi.fn(),
  invoke: vi.fn(),
}))

vi.mock('@/services/reports', () => ({
  reportsQueryKeys: { all: ['reports'] },
  useReport: () => ({ data: mocks.report, isLoading: false, isError: false }),
  markReportRead: mocks.markReportRead,
  deleteReport: mocks.deleteReport,
  exportReportVersion: vi.fn(),
}))
vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<object>()),
  isLocalBackend: () => mocks.local.value,
}))
vi.mock('@/lib/navigate-to-session', () => ({
  navigateToSession: mocks.navigateToSession,
}))
vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<object>()),
  invoke: mocks.invoke,
}))
vi.mock('@/components/artifacts/ArtifactDiffModal', () => ({
  ArtifactDiffModal: (props: {
    artifact: { target: string; versions?: unknown[] }
    snapshotDir: string
  }) => (
    <div data-testid="diff-modal">
      {props.artifact.target} {props.artifact.versions?.length}{' '}
      {props.snapshotDir}
    </div>
  ),
}))

function makeReport(overrides: Partial<Report> = {}): Report {
  return {
    id: 'r1',
    title: 'Weekly audit',
    kind: 'markdown',
    project_id: 'p1',
    source_sessions: ['s1', 's2'],
    tags: ['weekly'],
    note: 'What changed this week',
    created_at: Date.now() - 86_400_000,
    updated_at: Date.now() - 60_000,
    unread: false,
    dir: '/data/reports/r1',
    versions_dir: '/data/reports/r1/versions',
    versions: [
      {
        version: 1,
        files: [{ name: 'report.md', size: 4, sha256: 'a' }],
        change: 'First draft',
        session_id: 's1',
        created_at: Date.now() - 86_400_000,
      },
      {
        version: 2,
        files: [{ name: 'report.md', size: 8, sha256: 'b' }],
        change: 'Added numbers',
        session_id: 's2',
        created_at: Date.now() - 60_000,
      },
    ],
    sources: [
      {
        session_id: 's1',
        name: 'Audit run',
        worktree_id: 'w1',
        project_id: 'p1',
        alive: true,
      },
      {
        session_id: 's2',
        name: null,
        worktree_id: null,
        project_id: null,
        alive: false,
      },
    ],
    ...overrides,
  }
}

describe('ReportDetailView (#176)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.local.value = true
    mocks.report = makeReport()
    mocks.invoke.mockImplementation(
      async (cmd: string, args: { path: string }) =>
        cmd === 'read_file_content' ? `# ${args.path}` : null
    )
    useUIStore.setState({ activeReportId: 'r1' })
  })

  it('shows the newest version and its content', async () => {
    render(<ReportDetailView reportId="r1" />)
    expect(screen.getByRole('heading', { name: 'Weekly audit' })).toBeVisible()
    expect(screen.getByTestId('report-content')).toHaveAttribute(
      'data-version',
      '2'
    )
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('read_file_content', {
        path: '/data/reports/r1/versions/2/report.md',
      })
    )
  })

  it('switches to an older version', async () => {
    render(<ReportDetailView reportId="r1" />)
    // The list is in a popover: not on the page until asked for.
    expect(screen.queryByTestId('report-versions')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('report-versions-trigger'))
    await userEvent.click(screen.getByTestId('report-version-1'))
    await waitFor(() =>
      expect(screen.queryByTestId('report-versions')).not.toBeInTheDocument()
    )
    expect(screen.getByTestId('report-content')).toHaveAttribute(
      'data-version',
      '1'
    )
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('read_file_content', {
        path: '/data/reports/r1/versions/1/report.md',
      })
    )
  })

  it('compares versions through the artifact diff', async () => {
    render(<ReportDetailView reportId="r1" />)
    await userEvent.click(screen.getByTestId('report-compare'))
    expect(screen.getByTestId('diff-modal')).toHaveTextContent(
      'report.md 2 /data/reports/r1/versions'
    )
  })

  it('opens a live source session and marks a deleted one', async () => {
    render(<ReportDetailView reportId="r1" />)
    await userEvent.click(screen.getByTestId('report-source-open'))
    expect(mocks.navigateToSession).toHaveBeenCalledWith({
      projectId: 'p1',
      worktreeId: 'w1',
      sessionId: 's1',
    })
    expect(screen.getByTestId('report-source-deleted')).toHaveTextContent(
      'deleted session'
    )
  })

  it('marks an unread report read when it opens', async () => {
    mocks.report = makeReport({ unread: true })
    render(<ReportDetailView reportId="r1" />)
    await waitFor(() => expect(mocks.markReportRead).toHaveBeenCalledWith('r1'))
  })

  it('hides Reveal and Export away from the local backend', () => {
    mocks.local.value = false
    render(<ReportDetailView reportId="r1" />)
    expect(screen.queryByTestId('report-reveal')).not.toBeInTheDocument()
    expect(screen.queryByTestId('report-export')).not.toBeInTheDocument()
    mocks.local.value = true
  })

  it('has no Compare and no version popover for a single version', () => {
    mocks.report = makeReport({ versions: makeReport().versions.slice(0, 1) })
    render(<ReportDetailView reportId="r1" />)
    expect(screen.queryByTestId('report-compare')).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('report-versions-trigger')
    ).not.toBeInTheDocument()
  })

  it('deletes after a confirm and closes the view', async () => {
    render(<ReportDetailView reportId="r1" />)
    await userEvent.click(screen.getByTestId('report-delete'))
    await confirmDialog()
    await waitFor(() => expect(mocks.deleteReport).toHaveBeenCalledWith('r1'))
    expect(useUIStore.getState().activeReportId).toBeNull()
  })

  it('says when the report is gone', () => {
    mocks.report = undefined
    render(<ReportDetailView reportId="r1" />)
    expect(screen.getByTestId('report-detail-missing')).toHaveTextContent(
      'This report no longer exists.'
    )
  })
})
