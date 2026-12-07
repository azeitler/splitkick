import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import type * as ChatLinks from '@/lib/chat-links'
import type * as Environment from '@/lib/environment'
import type * as Transport from '@/lib/transport'
import { useChatStore } from '@/store/chat-store'
import {
  getTrimmedSelectionText,
  MessageThreadContextMenu,
  suppressDefaultContextMenu,
} from './message-thread-context-menu'

const mocks = vi.hoisted(() => ({
  // Resolved by default: describe blocks that do not reset it still get a
  // promise, whatever order the tests run in.
  copyToClipboard: vi.fn(async (_text: string) => undefined),
  copyImageToClipboard: vi.fn(async () => undefined),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  openChatLink: vi.fn(),
  isLocalBackend: vi.fn(() => true),
  invoke: vi.fn(),
}))

vi.mock('@/lib/clipboard', () => ({
  copyToClipboard: mocks.copyToClipboard,
  copyImageToClipboard: mocks.copyImageToClipboard,
}))

vi.mock('@/lib/chat-links', async importOriginal => ({
  ...(await importOriginal<typeof ChatLinks>()),
  openChatLink: mocks.openChatLink,
}))

vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<typeof Environment>()),
  isNativeApp: () => true,
  isLocalBackend: () => mocks.isLocalBackend(),
  // The real one reads the module's own isLocalBackend, which the line above
  // cannot reach.
  canOpenNativeApps: () => mocks.isLocalBackend(),
  // A backend exists: `isTauri()` in services/projects, and the transport
  // check of its actions.
  hasBackend: () => true,
  hasBackendTransport: () => true,
}))

vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<typeof Transport>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}))

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
  },
}))

describe('getTrimmedSelectionText', () => {
  it('returns trimmed window selection text', () => {
    const original = window.getSelection
    window.getSelection = () =>
      ({
        toString: () => '  hello world  ',
      }) as Selection

    expect(getTrimmedSelectionText()).toBe('hello world')

    window.getSelection = original
  })

  it('returns empty string when there is no selection', () => {
    const original = window.getSelection
    window.getSelection = () => null

    expect(getTrimmedSelectionText()).toBe('')

    window.getSelection = original
  })
})

describe('suppressDefaultContextMenu', () => {
  it('prevents the default context menu', () => {
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
    })
    const preventDefault = vi.spyOn(event, 'preventDefault')
    suppressDefaultContextMenu(event)
    expect(preventDefault).toHaveBeenCalled()
  })
})

describe('MessageThreadContextMenu', () => {
  beforeEach(() => {
    mocks.copyToClipboard.mockReset()
    mocks.toastSuccess.mockReset()
    mocks.toastError.mockReset()
    mocks.copyToClipboard.mockResolvedValue(undefined)
    mocks.openChatLink.mockReset()
    mocks.isLocalBackend.mockReturnValue(true)
    mocks.invoke.mockReset()
    mocks.invoke.mockResolvedValue(undefined)
    useChatStore.setState({ activeWorktreePath: '/repo/wt' })
  })

  it('opens a web link in the default browser', async () => {
    const user = userEvent.setup()

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <a href="https://example.com/docs">the docs</a>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('the docs'))
    await user.click(
      await screen.findByRole('menuitem', { name: /open in default browser/i })
    )

    expect(mocks.openChatLink).toHaveBeenCalledWith(
      'https://example.com/docs',
      expect.objectContaining({ system: true })
    )
  })

  it('offers a local HTML page with its raw path, not the resolved href', async () => {
    const user = userEvent.setup()

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <a href="out/report.html">report</a>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('report'))
    await user.click(
      await screen.findByRole('menuitem', { name: /open in default browser/i })
    )

    expect(mocks.openChatLink).toHaveBeenCalledWith(
      'out/report.html',
      expect.objectContaining({ system: true })
    )
  })

  it('offers the item for a page on a remote backend, via its preview', async () => {
    mocks.isLocalBackend.mockReturnValue(false)

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <a href="out/report.html">report</a>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('report'))

    expect(
      await screen.findByRole('menuitem', { name: /copy path/i })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('menuitem', { name: /open in default browser/i })
    ).toBeInTheDocument()
  })

  it('hides the item for a link to a file a browser cannot show', async () => {
    render(
      <MessageThreadContextMenu messageText="Full message body">
        <a href="src/main.ts">source</a>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('source'))

    expect(
      await screen.findByRole('menuitem', { name: /copy path/i })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: /open in default browser/i })
    ).toBeNull()
  })

  it('shows Copy message and copies full text when nothing is selected', async () => {
    const user = userEvent.setup()
    const original = window.getSelection
    window.getSelection = () =>
      ({
        toString: () => '',
      }) as Selection

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <div>message body</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('message body'))

    const item = await screen.findByRole('menuitem', { name: /copy message/i })
    await user.click(item)

    await waitFor(() => {
      expect(mocks.copyToClipboard).toHaveBeenCalledWith('Full message body')
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Copied to clipboard')
    })

    window.getSelection = original
  })

  it('hides Fork from here unless a handler is supplied', async () => {
    const original = window.getSelection
    window.getSelection = () => ({ toString: () => '' }) as Selection

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <div>message body</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('message body'))

    await screen.findByRole('menuitem', { name: /copy message/i })
    expect(
      screen.queryByRole('menuitem', { name: /fork from here/i })
    ).toBeNull()

    window.getSelection = original
  })

  it('shows Fork from here and calls the handler', async () => {
    const user = userEvent.setup()
    const onForkFromHere = vi.fn()
    const original = window.getSelection
    window.getSelection = () => ({ toString: () => '' }) as Selection

    render(
      <MessageThreadContextMenu
        messageText="Full message body"
        onForkFromHere={onForkFromHere}
      >
        <div>message body</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('message body'))

    const item = await screen.findByRole('menuitem', {
      name: /fork from here/i,
    })
    await user.click(item)

    await waitFor(() => {
      expect(onForkFromHere).toHaveBeenCalledTimes(1)
    })

    window.getSelection = original
  })

  it('shows Copy for selection and prefers selected text', async () => {
    const user = userEvent.setup()
    const original = window.getSelection
    window.getSelection = () =>
      ({
        toString: () => 'selected bit',
      }) as Selection

    render(
      <MessageThreadContextMenu
        messageText="Full message body"
        copyMessageLabel="Copy response"
      >
        <div>message body</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('message body'))

    expect(
      await screen.findByRole('menuitem', { name: /^copy$/i })
    ).toBeVisible()
    expect(
      screen.getByRole('menuitem', { name: /copy response/i })
    ).toBeVisible()

    await user.click(screen.getByRole('menuitem', { name: /^copy$/i }))

    await waitFor(() => {
      expect(mocks.copyToClipboard).toHaveBeenCalledWith('selected bit')
    })

    window.getSelection = original
  })

  it.each([
    ['the selected text', 'selected bit', 'selected bit'],
    ['the whole message without a selection', '', 'Full message body'],
  ])('adds %s to the follow-ups', async (_label, selected, expected) => {
    const user = userEvent.setup()
    const original = window.getSelection
    window.getSelection = () => ({ toString: () => selected }) as Selection
    const added = vi.fn()
    const listener = (event: Event) =>
      added((event as CustomEvent<{ text: string }>).detail.text)
    window.addEventListener('add-follow-up', listener)

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <div>message body</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('message body'))
    await user.click(
      await screen.findByRole('menuitem', { name: /add to follow-ups/i })
    )

    expect(added).toHaveBeenCalledWith(expected)
    window.removeEventListener('add-follow-up', listener)
    window.getSelection = original
  })

  it('copies the URL when right-clicking an element inside a link', async () => {
    const user = userEvent.setup()
    const original = window.getSelection
    window.getSelection = () =>
      ({
        toString: () => '',
      }) as Selection

    render(
      <MessageThreadContextMenu messageText="Full message body">
        <div>
          <a href="https://example.com/docs">
            <span>documentation</span>
          </a>
        </div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('documentation'))
    await user.click(await screen.findByRole('menuitem', { name: /copy url/i }))

    await waitFor(() => {
      expect(mocks.copyToClipboard).toHaveBeenCalledWith(
        'https://example.com/docs'
      )
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Copied to clipboard')
    })

    window.getSelection = original
  })

  it('uses onCopyMessage when provided', async () => {
    const user = userEvent.setup()
    const onCopyMessage = vi.fn().mockResolvedValue(undefined)
    const original = window.getSelection
    window.getSelection = () =>
      ({
        toString: () => '',
      }) as Selection

    render(
      <MessageThreadContextMenu onCopyMessage={onCopyMessage}>
        <div>user prompt</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('user prompt'))
    await user.click(
      await screen.findByRole('menuitem', { name: /copy message/i })
    )

    expect(onCopyMessage).toHaveBeenCalledTimes(1)
    expect(mocks.copyToClipboard).not.toHaveBeenCalled()

    window.getSelection = original
  })

  it('shows a disabled placeholder when there is nothing to copy', async () => {
    const original = window.getSelection
    window.getSelection = () =>
      ({
        toString: () => '',
      }) as Selection

    render(
      <MessageThreadContextMenu messageText="   ">
        <div>empty-ish</div>
      </MessageThreadContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('empty-ish'))

    const item = await screen.findByRole('menuitem', {
      name: /no text to copy/i,
    })
    expect(item).toHaveAttribute('data-disabled')

    window.getSelection = original
  })
})

describe('MessageThreadContextMenu — Reveal in the file manager', () => {
  const REVEALED = '/repo/wt/docs/notes.md'

  beforeEach(() => {
    mocks.isLocalBackend.mockReturnValue(true)
    mocks.invoke.mockReset()
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path: REVEALED, candidates: [REVEALED], searched: false }
        : undefined
    )
    useChatStore.setState({ activeWorktreePath: '/repo/wt' })
  })

  const openMenuOn = (label: string, href: string) => {
    render(
      <MessageThreadContextMenu messageText="Full message body">
        <a href={href}>{label}</a>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByText(label))
  }

  it('reveals the path the reference resolved to', async () => {
    const user = userEvent.setup()
    openMenuOn('notes', 'docs/notes.md')

    await user.click(
      await screen.findByRole('menuitem', { name: /reveal in/i })
    )

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('reveal_path_in_file_manager', {
        path: REVEALED,
      })
    )
  })

  it('reveals a home-relative reference where the backend expanded it', async () => {
    const expanded = '/Users/me/Downloads/report.png'
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path: expanded, candidates: [expanded], searched: false }
        : undefined
    )
    const user = userEvent.setup()
    openMenuOn('report', '~/Downloads/report.png')

    await user.click(
      await screen.findByRole('menuitem', { name: /reveal in/i })
    )

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('reveal_path_in_file_manager', {
        path: expanded,
      })
    )
  })

  // The backend looked and found nothing, so Reveal could only raise an error
  // toast. The fallback join covers the resolving state, not this verdict.
  it('offers no reveal for a file the backend reports as missing', async () => {
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path: null, candidates: [], searched: true }
        : undefined
    )
    openMenuOn('gone', 'docs/gone.md')

    expect(
      await screen.findByRole('menuitem', { name: /copy path/i })
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        'resolve_file_reference',
        expect.anything()
      )
    )
    expect(screen.queryByRole('menuitem', { name: /reveal in/i })).toBeNull()
  })

  it('copies the resolved path of a local link, and offers no Copy URL', async () => {
    const user = userEvent.setup()
    openMenuOn('notes', 'docs/notes.md')

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        'resolve_file_reference',
        expect.anything()
      )
    )
    expect(screen.queryByRole('menuitem', { name: /copy url/i })).toBeNull()
    await user.click(
      await screen.findByRole('menuitem', { name: /copy path/i })
    )

    await waitFor(() =>
      expect(mocks.copyToClipboard).toHaveBeenCalledWith(REVEALED)
    )
  })

  it('opens a folder link in the file manager instead of revealing it', async () => {
    const folder = '/Users/me/Projects/jean/docs'
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path: folder, candidates: [folder], searched: false, isDir: true }
        : undefined
    )
    const user = userEvent.setup()
    openMenuOn('docs', '~/Projects/jean/docs')

    const open = await screen.findByRole('menuitem', { name: /^open in/i })
    expect(screen.queryByRole('menuitem', { name: /reveal in/i })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /copy path/i })).toBeVisible()
    await user.click(open)

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('open_path_in_default_app', {
        path: folder,
      })
    )
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'reveal_path_in_file_manager',
      expect.anything()
    )
  })

  it('keeps Copy path but disables Open for a folder on another machine', async () => {
    const folder = '/home/me/repo/docs'
    mocks.isLocalBackend.mockReturnValue(false)
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path: folder, candidates: [folder], searched: false, isDir: true }
        : undefined
    )
    openMenuOn('docs', 'docs/')

    const open = await screen.findByRole('menuitem', { name: /^open in/i })
    expect(open).toHaveAttribute('aria-disabled', 'true')
    expect(open).toHaveTextContent('Host only')
    expect(screen.getByRole('menuitem', { name: /copy path/i })).toBeVisible()
  })

  it('offers no reveal for a web link', async () => {
    openMenuOn('the docs', 'https://example.com/docs')

    await screen.findByRole('menuitem', { name: /open in default browser/i })
    expect(screen.queryByRole('menuitem', { name: /reveal in/i })).toBeNull()
  })

  it('disables reveal when the file is on another machine', async () => {
    mocks.isLocalBackend.mockReturnValue(false)
    openMenuOn('notes', 'docs/notes.md')

    await screen.findByRole('menuitem', { name: /copy message/i })
    const reveal = screen.getByRole('menuitem', { name: /reveal in/i })
    expect(reveal).toHaveAttribute('aria-disabled', 'true')
    expect(reveal).toHaveTextContent('Host only')
  })

  it('reveals a chat image by its local path', async () => {
    const user = userEvent.setup()
    render(
      <MessageThreadContextMenu messageText="Full message body">
        <p>
          <button type="button" data-local-path="/tmp/shot.png">
            <img alt="shot" src="/api/files/shot.png" />
          </button>
        </p>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByAltText('shot'))

    await user.click(
      await screen.findByRole('menuitem', { name: /reveal in/i })
    )

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('reveal_path_in_file_manager', {
        path: '/tmp/shot.png',
      })
    )
  })

  it('disables image reveal when the file is on another machine', async () => {
    mocks.isLocalBackend.mockReturnValue(false)
    render(
      <MessageThreadContextMenu messageText="Full message body">
        <p>
          <img alt="shot" data-local-path="/tmp/shot.png" src="/x.png" />
        </p>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByAltText('shot'))

    await screen.findByRole('menuitem', { name: /copy message/i })
    const reveal = screen.getByRole('menuitem', { name: /reveal in/i })
    expect(reveal).toHaveAttribute('aria-disabled', 'true')
    expect(reveal).toHaveTextContent('Host only')
  })

  it('falls back to the plain join while the resolution is in flight', async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === 'resolve_file_reference'
        ? new Promise(() => undefined)
        : Promise.resolve(undefined)
    )
    const user = userEvent.setup()
    openMenuOn('notes', 'docs/notes.md')

    await user.click(
      await screen.findByRole('menuitem', { name: /reveal in/i })
    )

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('reveal_path_in_file_manager', {
        path: '/repo/wt/docs/notes.md',
      })
    )
  })
})

describe('MessageThreadContextMenu — the link at the top', () => {
  beforeEach(() => {
    mocks.isLocalBackend.mockReturnValue(true)
    mocks.invoke.mockReset()
    useChatStore.setState({ activeWorktreePath: '/repo/wt' })
  })

  const header = () => screen.findByTestId('context-menu-link')

  it('shows a web link without its scheme, the full URL on hover', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    render(
      <MessageThreadContextMenu messageText="Body">
        <a href="https://example.com/docs/guide/setup.html">the guide</a>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByText('the guide'))

    const row = await header()
    expect(row).toHaveAttribute(
      'title',
      'https://example.com/docs/guide/setup.html'
    )
    expect(screen.getByTestId('context-menu-link-folder')).toHaveTextContent(
      'example.com/docs/guide/'
    )
    expect(screen.getByTestId('context-menu-link-name')).toHaveTextContent(
      'setup.html'
    )
    // It is a label, not something to click.
    expect(row).not.toHaveAttribute('role', 'menuitem')
    // It comes first.
    const menu = screen.getByRole('menu')
    expect(menu.firstElementChild).toBe(row)
  })

  it('shows a file in the project relative to it, the full path on hover', async () => {
    const path = '/repo/wt/#Outbox/2026-12-07 Acme - Offer/Mail to Acme.md'
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path, candidates: [path], searched: true }
        : undefined
    )
    render(
      <MessageThreadContextMenu messageText="Body">
        <a href="Mail%20to%20Acme.md">Mail to Acme.md</a>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByText('Mail to Acme.md'))

    await waitFor(async () =>
      expect(await header()).toHaveAttribute('title', path)
    )
    expect(screen.getByTestId('context-menu-link-folder')).toHaveTextContent(
      '#Outbox/2026-12-07 Acme - Offer/'
    )
    expect(screen.getByTestId('context-menu-link-name')).toHaveTextContent(
      'Mail to Acme.md'
    )
  })

  it('marks a folder link as a folder', async () => {
    const folder = '/repo/wt/#Outbox'
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'resolve_file_reference'
        ? { path: folder, candidates: [folder], searched: false, isDir: true }
        : undefined
    )
    render(
      <MessageThreadContextMenu messageText="Body">
        <a href="%23Outbox/">#Outbox/</a>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByText('#Outbox/'))

    await waitFor(() =>
      expect(screen.getByTestId('context-menu-link-name')).toHaveTextContent(
        '#Outbox/'
      )
    )
    expect(screen.queryByTestId('context-menu-link-folder')).toBeNull()
  })

  it('shows no link row when the click was not on a link', async () => {
    render(
      <MessageThreadContextMenu messageText="Body">
        <p>plain text</p>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByText('plain text'))

    await screen.findByRole('menu')
    expect(screen.queryByTestId('context-menu-link')).toBeNull()
  })
})

describe('MessageThreadContextMenu — Copy image', () => {
  beforeEach(() => {
    mocks.copyImageToClipboard.mockReset()
    mocks.copyImageToClipboard.mockResolvedValue(undefined)
    mocks.toastSuccess.mockReset()
    mocks.toastError.mockReset()
  })

  const renderImage = (src: string) => {
    render(
      <MessageThreadContextMenu messageText="Full message body">
        <p>
          <button type="button" data-local-path="/tmp/shot.png">
            <img alt="shot" src={src} />
          </button>
        </p>
      </MessageThreadContextMenu>
    )
  }

  it('copies the image the menu was opened on', async () => {
    const user = userEvent.setup()
    renderImage('https://remote.example.com/api/files/shot.png?token=t')
    fireEvent.contextMenu(screen.getByAltText('shot'))

    await user.click(
      await screen.findByRole('menuitem', { name: 'Copy image' })
    )

    expect(mocks.copyImageToClipboard).toHaveBeenCalledWith(
      'https://remote.example.com/api/files/shot.png?token=t'
    )
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Image copied')
    )
  })

  it('toasts an error when the copy fails', async () => {
    mocks.copyImageToClipboard.mockRejectedValue(new Error('Copy failed: x'))
    const user = userEvent.setup()
    renderImage('https://example.com/shot.png')
    fireEvent.contextMenu(screen.getByAltText('shot'))

    await user.click(
      await screen.findByRole('menuitem', { name: 'Copy image' })
    )

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Copy failed: x')
    )
  })

  it('offers no Copy image away from an image', async () => {
    render(
      <MessageThreadContextMenu messageText="Full message body">
        <p>plain text</p>
      </MessageThreadContextMenu>
    )
    fireEvent.contextMenu(screen.getByText('plain text'))

    await screen.findByRole('menuitem', { name: /copy message/i })
    expect(screen.queryByRole('menuitem', { name: 'Copy image' })).toBeNull()
  })
})

describe('MessageThreadContextMenu — Mention in chat', () => {
  beforeEach(() => {
    useChatStore.setState({ pendingImages: {} })
    mocks.toastInfo.mockReset()
  })

  const renderImage = (sessionId?: string) => {
    render(
      <MessageThreadContextMenu
        messageText="Full message body"
        sessionId={sessionId}
      >
        <p>
          <button type="button" data-local-path="/tmp/shot.png">
            <img alt="shot" src="/x.png" />
          </button>
          <span>plain text</span>
        </p>
      </MessageThreadContextMenu>
    )
  }

  it('attaches the image to the session composer', async () => {
    const user = userEvent.setup()
    renderImage('s1')
    fireEvent.contextMenu(screen.getByAltText('shot'))

    await user.click(
      await screen.findByRole('menuitem', { name: 'Mention in chat' })
    )

    expect(useChatStore.getState().pendingImages.s1).toEqual([
      expect.objectContaining({ path: '/tmp/shot.png', filename: 'shot.png' }),
    ])
  })

  it('does not attach the same image twice', async () => {
    const user = userEvent.setup()
    renderImage('s1')
    for (let i = 0; i < 2; i++) {
      fireEvent.contextMenu(screen.getByAltText('shot'))
      await user.click(
        await screen.findByRole('menuitem', { name: 'Mention in chat' })
      )
    }

    expect(useChatStore.getState().pendingImages.s1).toHaveLength(1)
    expect(mocks.toastInfo).toHaveBeenCalledWith('Image is already attached')
  })

  it('offers no Mention in chat without a session or away from an image', async () => {
    renderImage(undefined)
    fireEvent.contextMenu(screen.getByAltText('shot'))
    await screen.findByRole('menuitem', { name: /copy message/i })
    expect(
      screen.queryByRole('menuitem', { name: 'Mention in chat' })
    ).toBeNull()
  })
})
