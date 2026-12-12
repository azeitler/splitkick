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
    useUIStore.setState({
      activeReportId: null,
      reportsGroup: 'project',
      reportsSort: 'updated',
    })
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

  it('switches to a flat list by name from the menu', async () => {
    mocks.reports = [
      { ...base, id: 'r1', title: 'Zebra', project_id: 'p1' },
      { ...base, id: 'r2', title: 'Alpha', updated_at: 1 },
    ]
    render(<SidebarReportsSection />)
    const menu = screen.getByTestId('sidebar-reports-view')
    expect(menu).toHaveTextContent('By project · Last updated')
    await userEvent.click(menu)
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'None' }))
    // The menu stays open for the second pick.
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Name' }))

    expect(menu).toHaveTextContent('All reports · Name')
    expect(screen.queryByText('No project')).not.toBeInTheDocument()
    const rows = screen.getAllByTestId(/^sidebar-report-row-/)
    expect(rows[0]).toHaveTextContent('Alpha')
    // Without a project header, the row names its project.
    expect(rows[1]).toHaveTextContent(/Zebra.*Acme/)
  })
})
