import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen, within } from '@/test/test-utils'
import { useUIStore } from '@/store/ui-store'
import type { Report } from '@/types/reports'
import { SidebarReportsSection } from './SidebarReportsSection'

const mocks = vi.hoisted(() => ({
  reports: [] as Partial<Report>[],
  openReportView: vi.fn(),
}))

vi.mock('@/services/reports', () => ({
  useReports: () => ({ data: mocks.reports }),
}))
vi.mock('@/services/projects', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({ data: [{ id: 'p1', name: 'Acme' }] }),
}))
vi.mock('@/lib/reports-view', () => ({
  openReportView: mocks.openReportView,
}))

const base = {
  kind: 'markdown' as const,
  tags: [],
  source_sessions: [],
  created_at: Date.now(),
  updated_at: Date.now(),
  versions: [{ version: 3, files: [], created_at: Date.now() }],
}

describe('SidebarReportsSection (#176)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useUIStore.setState({ activeReportId: null })
  })

  it('shows an empty state', () => {
    mocks.reports = []
    render(<SidebarReportsSection />)
    expect(screen.getByTestId('sidebar-reports-empty')).toBeInTheDocument()
  })

  it('groups by project, marks unread ones and opens a report', async () => {
    mocks.reports = [
      { ...base, id: 'r1', title: 'Audit', project_id: 'p1', unread: true },
      { ...base, id: 'r2', title: 'Loose', unread: false },
    ]
    render(<SidebarReportsSection />)
    const acme = screen.getByTestId('sidebar-reports-group-p1')
    expect(acme).toHaveTextContent('Acme')
    const row = within(acme).getByTestId('sidebar-report-row-r1')
    expect(row).toHaveTextContent('v3')
    expect(within(row).getByTestId('sidebar-report-unread')).toBeVisible()
    const none = screen.getByTestId('sidebar-reports-group-none')
    expect(none).toHaveTextContent('No project')
    expect(
      within(none).queryByTestId('sidebar-report-unread')
    ).not.toBeInTheDocument()
    await userEvent.click(row)
    expect(mocks.openReportView).toHaveBeenCalledWith('r1')
  })
})
