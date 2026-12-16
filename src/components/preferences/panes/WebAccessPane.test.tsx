import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelDialog,
  confirmDialog,
  render,
  screen,
  waitFor,
  within,
} from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import QRCode from 'qrcode'
import { connectionLink } from '@/lib/remote-connections'
import { toast } from 'sonner'
import {
  WebAccessPane,
  onePasswordItemUrls,
  onePasswordSaveMessage,
  type TailscaleInfo,
} from './WebAccessPane'
import { defaultPreferences } from '@/types/preferences'

const invokeMock = vi.fn()

vi.mock('@/lib/transport', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

const localBackend = vi.hoisted(() => ({ value: false }))
vi.mock('@/lib/environment', () => ({
  isNativeApp: () => false,
  hasBackend: () => true,
  hasBackendTransport: () => true,
  isLocalBackend: () => localBackend.value,
}))

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => mobile.value }))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 'toast') },
}))
vi.mock('qrcode', async importOriginal => {
  const actual = await importOriginal<{ default: typeof QRCode }>()
  return {
    default: { ...actual.default, toString: vi.fn(actual.default.toString) },
  }
})
vi.mock('@/lib/clipboard', () => ({ copyToClipboard: vi.fn() }))
vi.mock('@/lib/platform', () => ({
  isMacOS: false,
  isWindows: false,
  isLinux: true,
  isClientMacOS: () => false,
  getServerPlatform: vi.fn(() => 'linux'),
  isServerWindows: vi.fn(() => false),
  openExternal: vi.fn(),
}))

describe('WebAccessPane in browser/headless mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    invokeMock.mockImplementation((command: string) => {
      if (command === 'load_preferences')
        return Promise.resolve(defaultPreferences)
      if (command === 'get_http_server_status') {
        return Promise.resolve({
          running: true,
          port: 3456,
          url: 'http://0.0.0.0:3456',
          token: 'secret-token',
          bind_host: '0.0.0.0',
          localhost_only: false,
        })
      }
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      return Promise.resolve(null)
    })
  })

  it('shows web access controls in browser mode so headless users can configure it', async () => {
    render(<WebAccessPane />)

    await waitFor(() => {
      expect(screen.getByText('Enable HTTP server')).toBeInTheDocument()
    })
    expect(
      screen.queryByText(/only available in the desktop app/i)
    ).not.toBeInTheDocument()
    expect(screen.getByDisplayValue('secret-token')).toBeInTheDocument()
  })

  it('shows only this device on a phone, not the server switches (#72)', () => {
    mobile.value = true
    render(<WebAccessPane />)
    expect(screen.getByText('This device')).toBeInTheDocument()
    expect(screen.getByText('Reset app cache')).toBeInTheDocument()
    expect(screen.queryByText('Enable HTTP server')).not.toBeInTheDocument()
    mobile.value = false
  })

  it('opens a QR code of the connection link from the button (#150)', async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === 'load_preferences')
        return Promise.resolve(defaultPreferences)
      if (command === 'get_http_server_status') {
        return Promise.resolve({
          running: true,
          port: 3456,
          url: 'http://studio.example.ts.net:3456',
          token: 'secret-token',
          bind_host: '100.64.0.1',
          localhost_only: false,
        })
      }
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      return Promise.resolve(null)
    })
    render(<WebAccessPane />)

    const button = await screen.findByRole('button', {
      name: 'Show connection QR code',
    })
    expect(screen.queryByTestId('connection-qr-code')).not.toBeInTheDocument()

    await userEvent.click(button)

    expect(await screen.findByTestId('connection-qr-code')).toBeInTheDocument()
    expect(vi.mocked(QRCode.toString)).toHaveBeenCalledWith(
      connectionLink('http://studio.example.ts.net:3456', 'secret-token'),
      expect.objectContaining({ type: 'svg' })
    )
    expect(
      screen.getByText(/Anyone who scans this code can use this/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/iOS blocks plain HTTP to host names/)
    ).toBeInTheDocument()
  })
})

describe('WebAccessPane Tailscale block (#151)', () => {
  const baseInfo = {
    installed: true,
    running: true,
    state: 'Running' as string | null,
    error: null as string | null,
    warning: null as string | null,
    tailnetName: 'tail1234.ts.net',
    magicDnsEnabled: true,
    dnsName: 'box.tail1234.ts.net',
    ips: ['100.64.0.1'],
    serves: [] as unknown[],
    port: 3456,
  }

  function mockTailscale(info: unknown) {
    invokeMock.mockImplementation((command: string) => {
      if (command === 'load_preferences')
        return Promise.resolve(defaultPreferences)
      if (command === 'get_http_server_status') {
        return Promise.resolve({
          running: true,
          port: 3456,
          url: 'http://127.0.0.1:3456',
          token: 'secret-token',
          bind_host: '127.0.0.1',
          localhost_only: true,
        })
      }
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      if (command === 'get_tailscale_info') return Promise.resolve(info)
      return Promise.resolve(null)
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mobile.value = false
  })

  it('hides the block when Tailscale is not installed', async () => {
    mockTailscale({ ...baseInfo, installed: false, running: false })
    render(<WebAccessPane />)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('get_tailscale_info')
    )
    expect(screen.queryByText('Tailscale')).not.toBeInTheDocument()
  })

  it('says when Tailscale is installed but not connected', async () => {
    mockTailscale({ ...baseInfo, running: false, state: null, dnsName: null })
    render(<WebAccessPane />)
    expect(
      await screen.findByText('Tailscale is installed but not connected.')
    ).toBeInTheDocument()
  })

  it.each([
    ['Stopped', 'Tailscale is stopped. Connect it in the Tailscale app.'],
    ['NeedsLogin', 'Tailscale needs login. Log in with the Tailscale app.'],
    [
      'NeedsMachineAuth',
      'Tailscale waits until a tailnet admin approves this machine.',
    ],
    ['Starting', 'Tailscale is starting.'],
    ['NoState', 'Tailscale is installed but not connected (state NoState).'],
  ])('names the backend state %s', async (state, message) => {
    mockTailscale({ ...baseInfo, running: false, state, dnsName: null })
    render(<WebAccessPane />)
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByText(/The app log has/)).not.toBeInTheDocument()
  })

  it('shows a CLI failure as an error, not as "not connected"', async () => {
    mockTailscale({
      ...baseInfo,
      running: false,
      state: null,
      error: 'timed out after 10 s',
      dnsName: null,
    })
    render(<WebAccessPane />)
    expect(
      await screen.findByText(
        'Could not read Tailscale status: timed out after 10 s'
      )
    ).toBeInTheDocument()
    expect(screen.getByText(/The app log has the details/)).toBeInTheDocument()
    expect(
      screen.queryByText(/installed but not connected/)
    ).not.toBeInTheDocument()
  })

  it('shows the MagicDNS name and a serve hint when not served', async () => {
    mockTailscale(baseInfo)
    render(<WebAccessPane />)
    expect(
      await screen.findByDisplayValue('box.tail1234.ts.net')
    ).toBeInTheDocument()
    expect(screen.getByText('Tailnet tail1234.ts.net')).toBeInTheDocument()
    expect(screen.getByText('tailscale serve --bg 3456')).toBeInTheDocument()
    expect(screen.getByLabelText('Copy serve command')).toBeInTheDocument()
    expect(
      screen.queryByDisplayValue('https://box.tail1234.ts.net')
    ).not.toBeInTheDocument()
  })

  it('notes when MagicDNS is off', async () => {
    mockTailscale({ ...baseInfo, magicDnsEnabled: false })
    render(<WebAccessPane />)
    expect(
      await screen.findByText(/MagicDNS is off in this tailnet/)
    ).toHaveTextContent('100.64.0.1')
  })

  it('lists the served https URL and the serve status', async () => {
    mockTailscale({
      ...baseInfo,
      serves: [
        {
          url: 'https://box.tail1234.ts.net',
          proxyTarget: 'http://localhost:3456',
          servesSplitkick: true,
          funnel: false,
        },
      ],
    })
    render(<WebAccessPane />)
    expect(
      await screen.findByDisplayValue('https://box.tail1234.ts.net')
    ).toBeInTheDocument()
    expect(screen.getByText(/Served via tailscale serve/)).toBeInTheDocument()
    expect(screen.queryByText(/tailscale serve --bg/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Public on the internet/)).not.toBeInTheDocument()
    // Labelled, with a hint, and listed after the other access URLs.
    expect(
      screen.getByText(
        'HTTPS through tailscale serve, for devices in your tailnet'
      )
    ).toBeInTheDocument()
    const urls = screen
      .getAllByRole('textbox')
      .map(input => (input as HTMLInputElement).value)
      .filter(value => /^https?:\/\//.test(value))
    expect(urls.at(-1)).toBe('https://box.tail1234.ts.net')
    expect(urls.length).toBeGreaterThan(1)
  })

  it('ignores a serve entry for another port', async () => {
    mockTailscale({
      ...baseInfo,
      serves: [
        {
          url: 'https://box.tail1234.ts.net:8443',
          proxyTarget: 'http://127.0.0.1:5173',
          servesSplitkick: false,
          funnel: true,
        },
      ],
    })
    render(<WebAccessPane />)
    expect(
      await screen.findByText('tailscale serve --bg 3456')
    ).toBeInTheDocument()
    expect(
      screen.queryByDisplayValue('https://box.tail1234.ts.net:8443')
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/Public on the internet/)).not.toBeInTheDocument()
  })

  it('warns when Funnel makes the server public', async () => {
    mockTailscale({
      ...baseInfo,
      serves: [
        {
          url: 'https://box.tail1234.ts.net',
          proxyTarget: 'http://localhost:3456',
          servesSplitkick: true,
          funnel: true,
        },
      ],
    })
    render(<WebAccessPane />)
    expect(
      await screen.findByText(/Public on the internet/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'HTTPS through Tailscale Funnel, open to the whole internet'
      )
    ).toBeInTheDocument()
  })
})

describe('WebAccessPane Instance Name and 1Password', () => {
  const status = {
    running: true,
    port: 3456,
    url: 'http://192.168.1.20:3456',
    token: 'secret-token',
    bind_host: '192.168.1.20',
    localhost_only: false,
  }

  function mockBackend(options: {
    name?: string | null
    opInstalled?: boolean
    status?: Partial<typeof status>
    tailscale?: TailscaleInfo
  }) {
    invokeMock.mockImplementation((command: string) => {
      if (command === 'load_preferences')
        return Promise.resolve({
          ...defaultPreferences,
          session_backup_device_name: options.name ?? null,
        })
      if (command === 'get_http_server_status')
        return Promise.resolve({ ...status, ...options.status })
      if (command === 'get_tailscale_info')
        return Promise.resolve(options.tailscale ?? null)
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      if (command === 'get_default_device_name')
        return Promise.resolve('Computer Name')
      if (command === 'get_onepassword_status')
        return Promise.resolve({ installed: options.opInstalled ?? false })
      if (command === 'save_web_access_to_onepassword')
        return Promise.resolve({
          title: 'Splitkick – Mac 1',
          updated: true,
          account: 'account-b.1password.com',
          vault: 'Vault B',
          otherMatches: 1,
        })
      return Promise.resolve(null)
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mobile.value = false
    localBackend.value = false
  })

  it('shows the computer name as placeholder when no name is set', async () => {
    mockBackend({})
    render(<WebAccessPane />)
    const input = await screen.findByRole('textbox', { name: 'Instance Name' })
    await waitFor(() =>
      expect(input).toHaveAttribute('placeholder', 'Computer Name')
    )
    expect(input).toHaveValue('')
  })

  it('puts the Instance Name into the connection link', async () => {
    mockBackend({ name: 'Mac 1' })
    render(<WebAccessPane />)
    const input = await screen.findByRole('textbox', { name: 'Instance Name' })
    await waitFor(() => expect(input).toHaveValue('Mac 1'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Show connection QR code' })
    )
    await waitFor(() =>
      expect(vi.mocked(QRCode.toString)).toHaveBeenCalledWith(
        connectionLink('http://192.168.1.20:3456', 'secret-token', 'Mac 1'),
        expect.objectContaining({ type: 'svg' })
      )
    )
  })

  it('saves color and group and puts them into the link and QR code (#167)', async () => {
    let prefs = { ...defaultPreferences, session_backup_device_name: 'Mac 1' }
    invokeMock.mockImplementation((command: string, args?: unknown) => {
      if (command === 'load_preferences') return Promise.resolve(prefs)
      if (command === 'patch_preferences') {
        prefs = { ...prefs, ...(args as { patch: object }).patch }
        return Promise.resolve(null)
      }
      if (command === 'get_http_server_status') return Promise.resolve(status)
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      if (command === 'get_default_device_name')
        return Promise.resolve('Computer Name')
      return Promise.resolve(null)
    })
    render(<WebAccessPane />)

    const colors = await screen.findByRole('radiogroup', { name: 'Color' })
    expect(within(colors).getAllByRole('radio')).toHaveLength(10)
    expect(within(colors).getByRole('radio', { name: 'None' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await userEvent.click(within(colors).getByRole('radio', { name: 'Blue' }))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('patch_preferences', {
        patch: { web_access_instance_color: '#3B82F6' },
      })
    )
    await waitFor(() =>
      expect(
        within(colors).getByRole('radio', { name: 'Blue' })
      ).toHaveAttribute('aria-checked', 'true')
    )

    const group = screen.getByRole('textbox', { name: 'Group' })
    expect(group).toHaveAttribute(
      'placeholder',
      'for example Home, Office, Servers'
    )
    expect(group).toHaveAttribute('maxLength', '40')
    await userEvent.type(group, '  Home Office {Enter}')
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('patch_preferences', {
        patch: { web_access_instance_group: 'Home Office' },
      })
    )
    await waitFor(() => expect(group).toHaveValue('Home Office'))

    const expected = connectionLink(
      'http://192.168.1.20:3456',
      'secret-token',
      'Mac 1',
      { color: '#3B82F6', group: 'Home Office' }
    )
    expect(expected).toContain('&color=3B82F6&group=Home%20Office')
    await userEvent.click(
      screen.getByRole('button', { name: 'Show connection QR code' })
    )
    await waitFor(() =>
      expect(vi.mocked(QRCode.toString)).toHaveBeenCalledWith(
        expected,
        expect.objectContaining({ type: 'svg' })
      )
    )

    await userEvent.keyboard('{Escape}')
    await userEvent.click(
      await within(colors).findByRole('radio', { name: 'None' })
    )
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('patch_preferences', {
        patch: { web_access_instance_color: null },
      })
    )
  })

  function mockIconBackend(initial: Partial<typeof defaultPreferences>) {
    let prefs = {
      ...defaultPreferences,
      session_backup_device_name: 'Mac 1',
      ...initial,
    }
    invokeMock.mockImplementation((command: string, args?: unknown) => {
      if (command === 'load_preferences') return Promise.resolve(prefs)
      if (command === 'patch_preferences') {
        prefs = { ...prefs, ...(args as { patch: object }).patch }
        return Promise.resolve(null)
      }
      if (command === 'get_http_server_status') return Promise.resolve(status)
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      if (command === 'get_default_device_name')
        return Promise.resolve('Computer Name')
      return Promise.resolve(null)
    })
  }

  it('picks an icon by tag, previews it in the color and links it (#167)', async () => {
    mockIconBackend({ web_access_instance_color: '#22C55E' })
    render(<WebAccessPane />)

    const trigger = await screen.findByRole('button', { name: 'Icon' })
    expect(trigger).toHaveTextContent('None')
    await userEvent.click(trigger)

    const suggested = await screen.findByRole('group', { name: 'Suggested' })
    expect(
      within(suggested)
        .getAllByRole('button')
        .map(button => button.getAttribute('aria-label'))
    ).toEqual([
      'laptop',
      'monitor',
      'server',
      'house',
      'building-2',
      'cloud',
      'terminal',
      'cpu',
      'rocket',
      'briefcase',
      'flask-conical',
      'box',
    ])
    const all = await screen.findByRole('group', { name: 'All icons' })
    expect(within(all).getAllByRole('button').length).toBeGreaterThan(1000)

    // "residence" is a Lucide tag of `house`, not part of its name.
    await userEvent.click(
      screen.getByRole('searchbox', { name: 'Search icons' })
    )
    await userEvent.paste('residence')
    const results = await screen.findByRole('group', { name: 'Results' })
    await userEvent.click(
      within(results).getByRole('button', { name: 'house' })
    )
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('patch_preferences', {
        patch: { web_access_instance_icon: 'house' },
      })
    )
    await waitFor(() => expect(trigger).toHaveTextContent('house'))
    expect(screen.getByTestId('instance-icon-preview')).toHaveStyle({
      color: '#22C55E',
    })

    await userEvent.click(
      screen.getByRole('button', { name: 'Show connection QR code' })
    )
    await waitFor(() =>
      expect(vi.mocked(QRCode.toString)).toHaveBeenCalledWith(
        connectionLink('http://192.168.1.20:3456', 'secret-token', 'Mac 1', {
          color: '#22C55E',
          icon: 'house',
        }),
        expect.objectContaining({ type: 'svg' })
      )
    )
  })

  it('clears the icon with None', async () => {
    mockIconBackend({ web_access_instance_icon: 'server' })
    render(<WebAccessPane />)
    const trigger = await screen.findByRole('button', { name: 'Icon' })
    await waitFor(() => expect(trigger).toHaveTextContent('server'))
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole('button', { name: 'None' }))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('patch_preferences', {
        patch: { web_access_instance_icon: null },
      })
    )
    await waitFor(() => expect(trigger).toHaveTextContent('None'))
  })

  it('saves URLs to 1Password from the local desktop app, without the token', async () => {
    localBackend.value = true
    mockBackend({ name: 'Mac 1', opInstalled: true })
    render(<WebAccessPane />)
    await userEvent.click(
      await screen.findByRole('button', { name: /Add to 1Password/ })
    )
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_web_access_to_onepassword',
        { urls: [{ label: 'Web Access', href: 'http://192.168.1.20:3456' }] }
      )
    )
    const call = invokeMock.mock.calls.find(
      ([command]) => command === 'save_web_access_to_onepassword'
    )
    expect(JSON.stringify(call)).not.toContain('secret-token')
    // The toast names the account and vault it wrote to (#190).
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Updated “Splitkick – Mac 1” in 1Password',
        {
          id: 'toast',
          description:
            'In account-b.1password.com › Vault B. 1 other item for this server was left as it is.',
        }
      )
    )
  })

  /** The text and controls next to the Add to 1Password button. */
  async function onePasswordField(tailscale: TailscaleInfo) {
    localBackend.value = true
    mockBackend({
      opInstalled: true,
      status: { bind_host: '0.0.0.0' },
      tailscale,
    })
    render(<WebAccessPane />)
    const button = await screen.findByRole('button', {
      name: /Add to 1Password/,
    })
    return within(button.parentElement as HTMLElement)
  }

  it('names the serve URL as main address when tailscale serve is on', async () => {
    const field = await onePasswordField(
      tailnet({
        serves: [
          {
            url: 'https://box.tail1234.ts.net',
            proxyTarget: 'http://127.0.0.1:3456',
            servesSplitkick: true,
            funnel: false,
          },
        ],
      })
    )
    expect(
      await field.findByText('https://box.tail1234.ts.net')
    ).toBeInTheDocument()
    expect(field.queryByText(/tailscale serve is off/)).not.toBeInTheDocument()
  })

  it('says tailscale serve is off, with the command to copy', async () => {
    const field = await onePasswordField(tailnet())
    expect(
      await field.findByText('http://box.tail1234.ts.net:3456')
    ).toBeInTheDocument()
    expect(field.getByText(/tailscale serve is off/)).toBeInTheDocument()
    expect(field.getByText('tailscale serve --bg 3456')).toBeInTheDocument()
    expect(
      field.getByRole('button', { name: 'Copy serve command' })
    ).toBeInTheDocument()
  })

  it('says why no Tailscale address is used when Tailscale is down', async () => {
    const field = await onePasswordField(
      tailnet({ running: false, state: 'Stopped' })
    )
    expect(
      await field.findByText('http://192.168.1.20:3456')
    ).toBeInTheDocument()
    expect(
      field.getByText('Tailscale is stopped. Connect it in the Tailscale app.')
    ).toBeInTheDocument()
    expect(field.queryByText(/tailscale serve/)).not.toBeInTheDocument()
  })

  it('says when Tailscale is not installed', async () => {
    const field = await onePasswordField(
      tailnet({ installed: false, running: false })
    )
    expect(
      await field.findByText('Tailscale is not installed.')
    ).toBeInTheDocument()
    expect(field.getByText('http://192.168.1.20:3456')).toBeInTheDocument()
  })

  it('says where a save went and what it left alone (#190)', () => {
    expect(
      onePasswordSaveMessage({
        title: 'Splitkick – Mac 1',
        updated: false,
        account: 'account-a.1password.com',
        vault: 'Vault A',
        otherMatches: 0,
      })
    ).toEqual({
      title: 'Added “Splitkick – Mac 1” to 1Password',
      description: 'In account-a.1password.com › Vault A.',
    })
    expect(
      onePasswordSaveMessage({
        title: 't',
        updated: true,
        account: null,
        vault: 'Vault B',
        otherMatches: 2,
      }).description
    ).toBe('In Vault B. 2 other items for this server were left as they are.')
    expect(
      onePasswordSaveMessage({ title: 't', updated: true }).description
    ).toBeUndefined()
  })

  it('hides the 1Password button when op is not installed', async () => {
    localBackend.value = true
    mockBackend({ opInstalled: false })
    render(<WebAccessPane />)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('get_onepassword_status')
    )
    expect(
      screen.queryByRole('button', { name: /Add to 1Password/ })
    ).not.toBeInTheDocument()
  })

  it('never offers 1Password in Web Access or for a remote connection', async () => {
    mockBackend({ opInstalled: true })
    render(<WebAccessPane />)
    await screen.findByText('Enable HTTP server')
    expect(invokeMock).not.toHaveBeenCalledWith('get_onepassword_status')
    expect(
      screen.queryByRole('button', { name: /Add to 1Password/ })
    ).not.toBeInTheDocument()
  })

  const tailnet = (patch: Partial<TailscaleInfo> = {}): TailscaleInfo => ({
    installed: true,
    running: true,
    state: 'Running',
    error: null,
    warning: null,
    tailnetName: 'tail1234.ts.net',
    magicDnsEnabled: true,
    dnsName: 'box.tail1234.ts.net',
    ips: ['100.64.0.1', 'fd7a:115c:a1e0::1'],
    serves: [],
    port: 3456,
    ...patch,
  })
  const lan = 'http://192.168.1.20:3456'

  it('puts the tailscale serve URL first, then MagicDNS, Tailscale IP and the bound URL', () => {
    expect(
      onePasswordItemUrls({
        boundUrl: lan,
        bindHost: '0.0.0.0',
        port: 3456,
        tailscaleServeUrl: 'https://box.tail1234.ts.net',
        tailscale: tailnet(),
      })
    ).toEqual([
      { label: 'Tailscale', href: 'https://box.tail1234.ts.net' },
      { label: 'Tailscale MagicDNS', href: 'http://box.tail1234.ts.net:3456' },
      { label: 'Tailscale IP', href: 'http://100.64.0.1:3456' },
      { label: 'Web Access', href: lan },
    ])
  })

  it('puts the MagicDNS name before the IP without tailscale serve', () => {
    expect(
      onePasswordItemUrls({
        boundUrl: lan,
        bindHost: '0.0.0.0',
        port: 3456,
        tailscaleServeUrl: null,
        tailscale: tailnet(),
      }).map(url => url.href)
    ).toEqual([
      'http://box.tail1234.ts.net:3456',
      'http://100.64.0.1:3456',
      lan,
    ])
  })

  it('uses the Tailscale IP when MagicDNS is off, without a duplicate', () => {
    expect(
      onePasswordItemUrls({
        boundUrl: 'http://100.64.0.1:3456',
        bindHost: '100.64.0.1',
        port: 3456,
        tailscaleServeUrl: null,
        tailscale: tailnet({ magicDnsEnabled: false }),
      })
    ).toEqual([{ label: 'Tailscale IP', href: 'http://100.64.0.1:3456' }])
  })

  it('uses the bound Tailscale IPv6 address in brackets', () => {
    expect(
      onePasswordItemUrls({
        boundUrl: null,
        bindHost: 'fd7a:115c:a1e0::1',
        port: 3456,
        tailscaleServeUrl: null,
        tailscale: tailnet({ magicDnsEnabled: false }),
      }).map(url => url.href)
    ).toEqual(['http://[fd7a:115c:a1e0::1]:3456'])
  })

  it('adds no tailnet address when peers cannot reach the bound address', () => {
    const base = {
      boundUrl: lan,
      port: 3456,
      tailscaleServeUrl: null,
    }
    for (const urls of [
      onePasswordItemUrls({
        ...base,
        bindHost: '192.168.1.20',
        tailscale: tailnet(),
      }),
      onePasswordItemUrls({
        ...base,
        bindHost: '0.0.0.0',
        tailscale: tailnet({ running: false }),
      }),
      onePasswordItemUrls({
        ...base,
        bindHost: '0.0.0.0',
        tailscale: undefined,
      }),
    ]) {
      expect(urls).toEqual([{ label: 'Web Access', href: lan }])
    }
    expect(
      onePasswordItemUrls({
        boundUrl: null,
        bindHost: '127.0.0.1',
        port: 3456,
        tailscaleServeUrl: null,
        tailscale: tailnet(),
      })
    ).toEqual([])
  })
})

describe('WebAccessPane regenerate token confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mobile.value = false
    localBackend.value = false
    invokeMock.mockImplementation((command: string) => {
      if (command === 'load_preferences')
        return Promise.resolve(defaultPreferences)
      if (command === 'get_http_server_status') {
        return Promise.resolve({
          running: true,
          port: 3456,
          url: 'http://0.0.0.0:3456',
          token: 'secret-token',
          bind_host: '0.0.0.0',
          localhost_only: false,
        })
      }
      if (command === 'list_http_bind_host_options') return Promise.resolve([])
      if (command === 'regenerate_http_token')
        return Promise.resolve('new-token')
      return Promise.resolve(null)
    })
  })

  async function clickRegenerate() {
    render(<WebAccessPane />)
    await screen.findByDisplayValue('secret-token')
    const icon = document.querySelector('svg.lucide-refresh-cw')
    const button = icon?.closest('button')
    expect(button).toBeTruthy()
    await userEvent.click(button as HTMLButtonElement)
    expect(
      await screen.findByText('Regenerate the Web Access token?')
    ).toBeInTheDocument()
  }

  it('does not regenerate the token when the dialog is cancelled', async () => {
    await clickRegenerate()
    await cancelDialog()
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    )
    expect(invokeMock).not.toHaveBeenCalledWith('regenerate_http_token')
  })

  it('regenerates the token after confirming', async () => {
    await clickRegenerate()
    await confirmDialog()
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('regenerate_http_token')
    )
  })
})
