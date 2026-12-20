import type * as PreferencesService from '@/services/preferences'
import type * as ClaudeCliService from '@/services/claude-cli'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { ClaudeAccountsSection } from './ClaudeAccountsSection'
import { useUIStore } from '@/store/ui-store'

const mocks = vi.hoisted(() => ({
  usePreferences: vi.fn(),
  mutate: vi.fn(),
  useClaudeAccountAuth: vi.fn(),
  useClaudeLogins: vi.fn(),
  refreshClaudeLogins: vi.fn(),
}))

vi.mock('@/services/preferences', async importOriginal => ({
  ...(await importOriginal<typeof PreferencesService>()),
  usePreferences: () => mocks.usePreferences(),
  usePatchPreferences: () => ({ mutate: mocks.mutate }),
}))

vi.mock('@/services/claude-cli', async importOriginal => ({
  ...(await importOriginal<typeof ClaudeCliService>()),
  useClaudeCliStatus: () => ({
    data: {
      installed: true,
      path: '/bin/claude',
      supports_auth_command: true,
    },
  }),
  useClaudeAccountAuth: (id: string) => mocks.useClaudeAccountAuth(id),
  useClaudeLogins: () => mocks.useClaudeLogins(),
  refreshClaudeLogins: mocks.refreshClaudeLogins,
}))

const work = { id: 'acc-work', label: 'Work', config_dir: '/u/.claude-work' }

describe('ClaudeAccountsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.usePreferences.mockReturnValue({
      data: {
        claude_root_label: 'Personal',
        claude_accounts: [work],
        claude_active_account: null,
      },
    })
    mocks.useClaudeLogins.mockReturnValue({ data: undefined })
    mocks.useClaudeAccountAuth.mockImplementation((id: string) => ({
      isLoading: false,
      data: { authenticated: id === 'root', error: null },
    }))
  })

  it('shows the root install with its label and every account with its status', () => {
    render(<ClaudeAccountsSection />)

    const root = screen.getByTestId('claude-account-root')
    expect(root).toHaveTextContent('~/.claude (root install)')
    expect(root).toHaveTextContent('Logged in')
    expect(root).toHaveTextContent('Active')
    expect(screen.getByDisplayValue('Personal')).toBeInTheDocument()

    const account = screen.getByTestId('claude-account-acc-work')
    expect(account).toHaveTextContent('/u/.claude-work')
    expect(account).toHaveTextContent('Not logged in')
    expect(account).toHaveTextContent('Make active')
    expect(
      screen.getByText(/MCP servers, plugins, skills and settings are separate/)
    ).toBeInTheDocument()
  })

  it('explains how to set up another account', () => {
    render(<ClaudeAccountsSection />)

    const steps = screen.getByTestId('claude-accounts-setup')
    expect(steps.querySelectorAll('li')).toHaveLength(5)
    expect(steps).toHaveTextContent('click Add account')
    expect(steps).toHaveTextContent('Click Login on the new row')
    expect(steps).toHaveTextContent('Click Make active')
    expect(steps).toHaveTextContent('A new folder starts empty')
  })

  it('labels the root install', async () => {
    const user = userEvent.setup()
    render(<ClaudeAccountsSection />)

    const input = screen.getByDisplayValue('Personal')
    await user.clear(input)
    await user.type(input, 'Home{Enter}')

    expect(mocks.mutate).toHaveBeenCalledWith(
      { claude_root_label: 'Home' },
      expect.anything()
    )
  })

  it('adds an account with a label and folder', async () => {
    const user = userEvent.setup()
    render(<ClaudeAccountsSection />)

    await user.type(screen.getByLabelText('New account label'), 'Client')
    await user.type(
      screen.getByLabelText('New account folder'),
      '~/.claude-client'
    )
    await user.click(screen.getByRole('button', { name: 'Add account' }))

    const patch = mocks.mutate.mock.calls[0]?.[0]
    expect(patch.claude_accounts).toHaveLength(2)
    expect(patch.claude_accounts[1]).toMatchObject({
      label: 'Client',
      config_dir: '~/.claude-client',
    })
    expect(patch.claude_accounts[1].id).toMatch(/^acc-/)
  })

  it('makes an account active and removes one', async () => {
    const user = userEvent.setup()
    render(<ClaudeAccountsSection />)

    await user.click(screen.getByRole('button', { name: 'Make active' }))
    expect(mocks.mutate).toHaveBeenLastCalledWith(
      { claude_active_account: 'acc-work' },
      expect.anything()
    )

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(mocks.mutate).toHaveBeenLastCalledWith(
      { claude_accounts: [] },
      expect.anything()
    )
  })

  it('logs an account in with its config folder', async () => {
    const user = userEvent.setup()
    const openCliLoginModal = vi.fn()
    useUIStore.setState({ openCliLoginModal })
    render(<ClaudeAccountsSection />)

    const account = screen.getByTestId('claude-account-acc-work')
    await user.click(account.querySelector('button') as HTMLButtonElement)

    expect(openCliLoginModal).toHaveBeenCalledWith('claude', 'env', [
      'CLAUDE_CONFIG_DIR=/u/.claude-work',
      '/bin/claude',
      'auth',
      'login',
    ])
  })

  describe('end of the login', () => {
    const now = Math.floor(Date.now() / 1000)
    const login = (patch: object) => ({
      accountId: 'root',
      label: 'Personal',
      active: true,
      email: 'me@example.com',
      endsAt: now + 12 * 86_400 + 60,
      endsBy: now + 15 * 86_400,
      stage: null,
      due: null,
      checkedAt: now,
      ...patch,
    })
    const row = () => screen.getByTestId('claude-account-root')

    it('shows the time left with the date', () => {
      mocks.useClaudeLogins.mockReturnValue({ data: [login({})] })
      render(<ClaudeAccountsSection />)
      expect(row()).toHaveTextContent(/Ends in 12 days \(.+\)/)
      expect(mocks.refreshClaudeLogins).not.toHaveBeenCalled()
    })

    it('marks a login that ends soon', () => {
      mocks.useClaudeLogins.mockReturnValue({
        data: [login({ endsAt: null, stage: 'oneDay' })],
      })
      render(<ClaudeAccountsSection />)
      expect(screen.getByText(/^Ends any day now \(by /)).toHaveClass(
        'text-amber-600'
      )
    })

    it('shows Expired instead of the login status, with Login', () => {
      mocks.useClaudeLogins.mockReturnValue({
        data: [login({ stage: 'expired' })],
      })
      render(<ClaudeAccountsSection />)
      expect(row()).toHaveTextContent('Expired')
      expect(row()).not.toHaveTextContent(/logged in/i)
      expect(
        within(row()).getByRole('button', { name: 'Login' })
      ).toBeInTheDocument()
    })

    it('shows nothing when the CLI does not tell', () => {
      mocks.useClaudeLogins.mockReturnValue({
        data: [login({ endsAt: null, endsBy: null })],
      })
      render(<ClaudeAccountsSection />)
      expect(row()).toHaveTextContent('Logged in')
      expect(row()).not.toHaveTextContent(/Ends|Expired/)
    })

    it('fills in the address, and asks the CLI again when the dates are old', async () => {
      const openCliLoginModal = vi.fn()
      useUIStore.setState({ openCliLoginModal })
      mocks.useClaudeLogins.mockReturnValue({
        data: [login({ checkedAt: now - 3600 })],
      })
      render(<ClaudeAccountsSection />)
      expect(mocks.refreshClaudeLogins).toHaveBeenCalledTimes(1)
      await userEvent.click(
        within(row()).getByRole('button', { name: 'Relogin' })
      )
      expect(openCliLoginModal).toHaveBeenCalledWith('claude', '/bin/claude', [
        'auth',
        'login',
        '--email',
        'me@example.com',
      ])
    })
  })
})
