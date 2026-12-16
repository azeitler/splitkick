import { createElement, type PropsWithChildren } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTerminalStore } from '@/store/terminal-store'
import { useUIStore } from '@/store/ui-store'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import type { UIState } from '@/types/ui-state'

let nativeApp = false

vi.mock('@/lib/environment', () => ({
  isNativeApp: () => nativeApp,
  isLocalBackend: () => nativeApp,
  hasBackend: () => true,
}))

const {
  mockInvoke,
  mockSaveUIState,
  mockUseUIState,
  mockUseSaveUIState,
  mockUseProjects,
} = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockSaveUIState: vi.fn(),
  mockUseUIState: vi.fn(),
  mockUseSaveUIState: vi.fn(),
  mockUseProjects: vi.fn(),
}))

vi.mock('@/lib/transport', () => ({
  invoke: mockInvoke,
}))

vi.mock('@/services/ui-state', () => ({
  useUIState: mockUseUIState,
  useSaveUIState: mockUseSaveUIState,
  uiStateQueryKeys: { all: ['ui-state'], state: () => ['ui-state'] },
}))

vi.mock('@/services/projects', () => ({
  useProjects: mockUseProjects,
}))

const { mockDisposeTerminal } = vi.hoisted(() => ({
  mockDisposeTerminal: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/terminal-instances', () => ({
  disposeTerminal: mockDisposeTerminal,
  disposePanelWorktreeTerminals: vi.fn(),
}))

import { useUIStatePersistence } from './useUIStatePersistence'

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren) {
    return createElement(QueryClientProvider, { client: queryClient }, children)
  }
}

function buildUiState(overrides: Partial<UIState> = {}): UIState {
  return {
    version: 1,
    ...overrides,
  } as UIState
}

describe('useUIStatePersistence — terminal restore on web refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    nativeApp = false
    // Defaults: no live PTYs, empty persisted state.
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_active_terminals') return []
      if (command === 'load_ui_state') return buildUiState()
      return undefined
    })
    mockUseUIState.mockReturnValue({
      data: buildUiState(),
      isSuccess: true,
    })
    mockUseProjects.mockReturnValue({ data: [], isSuccess: true })
    mockUseSaveUIState.mockReturnValue({ mutate: mockSaveUIState })

    // Start from clean stores: a test that expands a row must not leave it
    // expanded for the next test (a toggle would then collapse it).
    useTerminalStore.setState(useTerminalStore.getInitialState(), true)
    useUIStore.setState(useUIStore.getInitialState(), true)
    useProjectsStore.setState(useProjectsStore.getInitialState(), true)
    useChatStore.setState(useChatStore.getInitialState(), true)
    useTerminalStore.setState({
      terminals: {},
      activeTerminalIds: {},
      runningTerminals: new Set(),
      failedTerminals: new Set(),
      terminalVisible: false,
      terminalPanelOpen: {},
      modalTerminalOpen: {},
    })
    useUIStore.setState({
      uiStateInitialized: false,
      zenMode: false,
      sessionTerminalIds: {},
      sessionPrimarySurface: {},
    })
    useProjectsStore.setState({
      expandedWorktreeIds: new Set<string>(),
      projectCanvasSettings: {},
    })
    useChatStore.setState({
      activeWorktreeId: null,
      activeWorktreePath: null,
      activeSessionIds: {},
      sessionWorktreeMap: {},
      inputDrafts: {},
      errors: {},
      pendingImages: {},
      pendingTextFiles: {},
      dismissedSetupScripts: {},
    })
  })

  it('restores the error of a failed send', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        session_errors: { 'session-1': 'Claude CLI failed: boom' },
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useChatStore.getState().errors).toEqual({
        'session-1': 'Claude CLI failed: boom',
      })
    })
  })

  it('saves session errors and drops dismissed ones', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useChatStore.getState().setError('session-1', 'Claude CLI failed: boom')
    useChatStore.getState().setError('session-2', null)

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          session_errors: { 'session-1': 'Claude CLI failed: boom' },
        })
      )
    })
  })

  it('restores unsent input drafts for every session', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        input_drafts: {
          'session-1': 'first unsent message',
          'session-2': 'second unsent message',
        },
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useChatStore.getState().inputDrafts).toEqual({
        'session-1': 'first unsent message',
        'session-2': 'second unsent message',
      })
    })
  })

  it('restores expanded worktrees after a restart', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ expanded_worktree_ids: ['wt-1', 'wt-2'] }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect([...useProjectsStore.getState().expandedWorktreeIds]).toEqual([
        'wt-1',
        'wt-2',
      ])
    })
  })

  it('persists expanded worktrees when a worktree is expanded', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore.getState().toggleWorktreeExpanded('wt-1')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ expanded_worktree_ids: ['wt-1'] })
      )
    })
  })

  it('persists the expanded pinned rows, keyed by project', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore.getState().togglePinnedExpanded('project-1')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({
          expanded_pinned_project_ids: ['project-1'],
        })
      )
    })
  })

  it('restores and persists the grouping and sort of the Reports tab', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ reports_group: 'folder', reports_sort: 'name' }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    expect(useUIStore.getState().reportsGroup).toBe('folder')
    expect(useUIStore.getState().reportsSort).toBe('name')

    useUIStore.getState().setReportsGroup('none')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ reports_group: 'none', reports_sort: 'name' })
      )
    })
  })

  it('restores and persists the Projects sidebar sort (#186)', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ projects_sort: 'last_activity' }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    // No stored direction: the sort's natural one, newest first.
    expect(useUIStore.getState().projectsSort).toBe('last_activity')
    expect(useUIStore.getState().projectsSortDirection).toBe('desc')

    useUIStore.getState().setProjectsSort('name', 'desc')
    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({
          projects_sort: 'name',
          projects_sort_direction: 'desc',
        })
      )
    })

    // Manual, the default, writes no sort.
    useUIStore.getState().setProjectsSort('manual', 'asc')
    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenLastCalledWith(
        expect.objectContaining({
          projects_sort: null,
          projects_sort_direction: null,
        })
      )
    })
  })

  it('restores and persists the Recent state filter', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ recent_state_filter: 'needs_me' }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    expect(useUIStore.getState().recentStateFilter).toBe('needs_me')

    useUIStore.getState().setRecentStateFilter('all')
    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ recent_state_filter: 'all' })
      )
    })

    // Open, the default, writes no key.
    useUIStore.getState().setRecentStateFilter('open')
    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenLastCalledWith(
        expect.objectContaining({ recent_state_filter: null })
      )
    })
  })

  it('ignores an unknown stored Recent state filter', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        recent_state_filter: 'bogus' as unknown as 'all',
      }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    expect(useUIStore.getState().recentStateFilter).toBe('open')
  })

  it('restores the expanded pinned rows after a reload', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ expanded_pinned_project_ids: ['project-1'] }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(
        useProjectsStore.getState().expandedPinnedProjectIds.has('project-1')
      ).toBe(true)
    })
  })

  it('persists the collapsed nodes of the agent tree', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore.getState().toggleAgentNodeCollapsed('agent-1:session-1')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({
          collapsed_agent_node_keys: ['agent-1:session-1'],
        })
      )
    })
  })

  it('persists the agents the user opened', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore.getState().toggleAgentExpanded('agent-1')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ expanded_agent_ids: ['agent-1'] })
      )
    })
  })

  it('restores the agent tree after a reload', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        expanded_agent_ids: ['agent-2'],
        collapsed_agent_node_keys: ['agent-1:session-1'],
        expanded_agent_previous_ids: ['agent-1'],
      }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      const state = useProjectsStore.getState()
      expect(state.expandedAgentIds.has('agent-2')).toBe(true)
      expect(state.collapsedAgentNodeKeys.has('agent-1:session-1')).toBe(true)
      expect(state.expandedAgentPreviousIds.has('agent-1')).toBe(true)
    })
  })

  it('loads a 1.6.x state file with every agent closed', async () => {
    // 1.6.x saved the collapsed agents; every other agent was open. Agent
    // rows now start closed, so the old set opens nothing.
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        collapsed_agent_ids: ['agent-2'],
      } as Partial<UIState>),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    expect(useProjectsStore.getState().expandedAgentIds.size).toBe(0)
    expect(useProjectsStore.getState().collapsedAgentNodeKeys.size).toBe(0)
  })

  it('restores zen mode after a reload', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ zen_mode: true }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })

    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().zenMode).toBe(true)
    })
  })

  it('restores dismissed setup scripts after a reload', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({ dismissed_setup_scripts: ['worktree-1'] }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })

    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useChatStore.getState().dismissedSetupScripts).toEqual({
        'worktree-1': true,
      })
    })
  })

  it('restores unsent image and pasted-text attachments', async () => {
    mockInvoke.mockImplementation(async (command: string, args?: unknown) => {
      if (command === 'get_active_terminals') return []
      if (command === 'load_ui_state') return buildUiState()
      if (command === 'read_pasted_text') {
        const path = (args as { path?: string })?.path
        if (path === '/tmp/pasted-texts/paste-1.txt') {
          return { content: 'hydrated paste body', size: 19 }
        }
        throw new Error(`unexpected path: ${path}`)
      }
      return undefined
    })
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        pending_images: {
          'session-1': [
            {
              id: 'img-1',
              path: '/tmp/pasted-images/image-1.png',
              filename: 'image-1.png',
            },
          ],
        },
        pending_text_files: {
          'session-1': [
            {
              id: 'txt-1',
              path: '/tmp/pasted-texts/paste-1.txt',
              filename: 'paste-1.txt',
              size: 12,
            },
          ],
        },
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useChatStore.getState().pendingImages).toEqual({
        'session-1': [
          {
            id: 'img-1',
            path: '/tmp/pasted-images/image-1.png',
            filename: 'image-1.png',
          },
        ],
      })
    })

    await waitFor(() => {
      expect(useChatStore.getState().pendingTextFiles).toEqual({
        'session-1': [
          {
            id: 'txt-1',
            path: '/tmp/pasted-texts/paste-1.txt',
            filename: 'paste-1.txt',
            size: 19,
            content: 'hydrated paste body',
          },
        ],
      })
    })
  })

  it('debounces persistence when a session input draft changes', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useChatStore.getState().setInputDraft('session-1', 'unsent message')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledTimes(1)
    })
    expect(mockSaveUIState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        input_drafts: { 'session-1': 'unsent message' },
      })
    )
  })

  // UI state is one blob per backend, shared by the desktop host and a phone
  // on web access. The host's open file panel opened the phone's file drawer
  // on every load, and the phone's drawer state closed the host's panel.
  describe('file browser on a phone', () => {
    const desktopWidth = window.innerWidth
    const setWidth = (width: number) =>
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: width,
      })
    afterEach(() => setWidth(desktopWidth))

    it('does not open the phone drawer from the host panel state', async () => {
      setWidth(390)
      useUIStore.setState({ fileBrowserVisible: false })
      mockUseUIState.mockReturnValue({
        data: buildUiState({ file_browser_visible: true }),
        isSuccess: true,
      })
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })

      renderHook(() => useUIStatePersistence(), {
        wrapper: createWrapper(queryClient),
      })

      await waitFor(() => {
        expect(useUIStore.getState().uiStateInitialized).toBe(true)
      })
      expect(useUIStore.getState().fileBrowserVisible).toBe(false)
    })

    it('keeps the host panel state when the phone saves', async () => {
      setWidth(390)
      useUIStore.setState({ fileBrowserVisible: false })
      mockUseUIState.mockReturnValue({
        data: buildUiState({ file_browser_visible: true }),
        isSuccess: true,
      })
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      renderHook(() => useUIStatePersistence(), {
        wrapper: createWrapper(queryClient),
      })
      await waitFor(() => {
        expect(useUIStore.getState().uiStateInitialized).toBe(true)
      })

      useUIStore.getState().setFileBrowserVisible(true)
      useUIStore.getState().setFileBrowserVisible(false)
      useProjectsStore.getState().setProjectRailHidden(true)

      await waitFor(() => {
        expect(mockSaveUIState).toHaveBeenCalledWith(
          expect.objectContaining({ project_rail_hidden: true })
        )
      })
      for (const [saved] of mockSaveUIState.mock.calls) {
        expect(saved.file_browser_visible).toBe(true)
      }
    })

    it('still restores the panel on a desktop', async () => {
      useUIStore.setState({ fileBrowserVisible: false })
      mockUseUIState.mockReturnValue({
        data: buildUiState({ file_browser_visible: true }),
        isSuccess: true,
      })
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      renderHook(() => useUIStatePersistence(), {
        wrapper: createWrapper(queryClient),
      })

      await waitFor(() => {
        expect(useUIStore.getState().fileBrowserVisible).toBe(true)
      })
    })
  })

  it('debounces persistence when zen mode changes', async () => {
    // The native app saves its own view; Web Access keeps the host's (#72).
    nativeApp = true
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useUIStore.getState().setZenMode(true)

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ zen_mode: true })
      )
    })
  })

  it('debounces persistence when pending images or text files change', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useChatStore.getState().addPendingImage('session-1', {
      id: 'img-1',
      path: '/tmp/pasted-images/image-1.png',
      filename: 'image-1.png',
    })
    useChatStore.getState().addPendingTextFile('session-1', {
      id: 'txt-1',
      path: '/tmp/pasted-texts/paste-1.txt',
      filename: 'paste-1.txt',
      size: 12,
      content: 'pasted body',
    })
    // Loading placeholders must not be persisted.
    useChatStore.getState().addPendingImage('session-1', {
      id: 'img-loading',
      path: '',
      filename: 'Processing...',
      loading: true,
    })

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalled()
      const lastCall = mockSaveUIState.mock.calls.at(-1)?.[0]
      expect(lastCall).toEqual(
        expect.objectContaining({
          pending_images: {
            'session-1': [
              {
                id: 'img-1',
                path: '/tmp/pasted-images/image-1.png',
                filename: 'image-1.png',
              },
            ],
          },
          pending_text_files: {
            'session-1': [
              {
                id: 'txt-1',
                path: '/tmp/pasted-texts/paste-1.txt',
                filename: 'paste-1.txt',
                size: 12,
              },
            ],
          },
        })
      )
    })
  })

  it('clears stale terminal store + disposes xterm instances when backend reports zero live PTYs', async () => {
    // Frontend had a phantom terminal from before restore completed.
    useTerminalStore.setState({
      terminals: {
        'worktree-1': [
          {
            id: 'phantom-1',
            worktreeId: 'worktree-1',
            command: null,
            commandArgs: null,
            label: 'Shell',
            kind: 'panel',
          },
        ],
      },
      activeTerminalIds: { 'worktree-1': 'phantom-1' },
      runningTerminals: new Set(['phantom-1']),
      terminalPanelOpen: { 'worktree-1': true },
      terminalVisible: true,
    })
    // Persisted state has 2 terminals whose PTYs are gone on the backend.
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        terminal_instances: {
          'worktree-1': [
            {
              id: 'persisted-1',
              command: null,
              command_args: null,
              label: 'Shell',
              kind: 'panel',
              session_id: null,
            },
            {
              id: 'persisted-2',
              command: 'pnpm dev',
              command_args: null,
              label: 'pnpm dev',
              kind: 'panel',
            },
          ],
        },
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useTerminalStore.getState().terminals).toEqual({})
      expect(useTerminalStore.getState().activeTerminalIds).toEqual({})
      expect(useTerminalStore.getState().terminalPanelOpen).toEqual({})
      expect(useTerminalStore.getState().terminalVisible).toBe(false)
      expect(useTerminalStore.getState().runningTerminals.size).toBe(0)
    })

    // Wait for the dynamic import + dispose to flush.
    await waitFor(() => {
      expect(mockDisposeTerminal).toHaveBeenCalledWith('phantom-1')
    })
  })

  it('clears persisted session-terminal mappings when their PTYs are dead', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        session_terminal_ids: { 'session-1': 'dead-term-1' },
        session_primary_surface: { 'session-1': 'terminal' },
      }),
      isSuccess: true,
    })
    // Pre-populate ui-store as if a previous session restored these mappings.
    useUIStore.setState({
      uiStateInitialized: false,
      sessionTerminalIds: { 'session-1': 'dead-term-1' },
      sessionPrimarySurface: { 'session-1': 'terminal' },
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      const uiState = useUIStore.getState()
      expect(uiState.sessionTerminalIds['session-1']).toBeUndefined()
      expect(uiState.sessionPrimarySurface['session-1']).toBeUndefined()
    })
  })

  it('restores only persisted terminals whose IDs are still live on the backend', async () => {
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_active_terminals') return ['live-1']
      if (command === 'load_ui_state') return buildUiState()
      return undefined
    })
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        terminal_instances: {
          'worktree-1': [
            {
              id: 'live-1',
              command: 'pnpm dev',
              command_args: null,
              label: 'pnpm dev',
              kind: 'panel',
            },
            {
              id: 'dead-1',
              command: null,
              command_args: null,
              label: 'Shell',
              kind: 'panel',
            },
          ],
        },
        terminal_active_ids: { 'worktree-1': 'live-1' },
        terminal_panel_open: { 'worktree-1': true },
        terminal_visible: true,
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      const restored = useTerminalStore.getState().terminals['worktree-1']
      expect(restored?.map(t => t.id)).toEqual(['live-1'])
    })

    expect(useTerminalStore.getState().activeTerminalIds['worktree-1']).toBe(
      'live-1'
    )
    expect(useTerminalStore.getState().terminalPanelOpen['worktree-1']).toBe(
      true
    )
    expect(useTerminalStore.getState().terminalVisible).toBe(true)
    expect(useTerminalStore.getState().runningTerminals.has('live-1')).toBe(
      true
    )
  })

  it('does not restore terminals at all in native mode (terminal_runtime is web-only)', async () => {
    nativeApp = true
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        terminal_instances: {
          'worktree-1': [
            {
              id: 'should-be-ignored',
              command: null,
              command_args: null,
              label: 'Shell',
              kind: 'panel',
            },
          ],
        },
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    expect(useTerminalStore.getState().terminals).toEqual({})
    expect(mockInvoke).not.toHaveBeenCalledWith('get_active_terminals')
  })

  it('regression: failed active-terminal query hydrates fallback terminals before uiStateInitialized flips', async () => {
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_active_terminals') {
        throw new Error('transient websocket failure')
      }
      if (command === 'load_ui_state') return buildUiState()
      return undefined
    })
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        terminal_instances: {
          'worktree-1': [
            {
              id: 'fallback-panel',
              command: null,
              command_args: null,
              label: 'Shell',
              kind: 'panel',
              session_id: null,
            },
            {
              id: 'fallback-session',
              command: 'codex',
              command_args: ['resume', 'abc123'],
              label: 'Codex',
              kind: 'session',
              session_id: 'session-1',
            },
          ],
        },
        terminal_active_ids: { 'worktree-1': 'fallback-panel' },
        terminal_panel_open: { 'worktree-1': true },
        terminal_visible: true,
        session_terminal_ids: { 'session-1': 'fallback-session' },
        session_primary_surface: { 'session-1': 'terminal' },
      }),
      isSuccess: true,
    })

    const order: string[] = []
    const unsubTerm = useTerminalStore.subscribe(state => {
      if (state.terminals['worktree-1']?.length === 2) {
        order.push('fallback_terminals_restored')
      }
    })
    const unsubUI = useUIStore.subscribe(state => {
      if (state.uiStateInitialized) {
        order.push('uiStateInitialized_true')
      }
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    unsubTerm()
    unsubUI()

    const terminalState = useTerminalStore.getState()
    expect(terminalState.terminals['worktree-1']?.map(t => t.id)).toEqual([
      'fallback-panel',
      'fallback-session',
    ])
    expect(terminalState.activeTerminalIds['worktree-1']).toBe('fallback-panel')
    expect(terminalState.runningTerminals.has('fallback-panel')).toBe(true)
    expect(terminalState.runningTerminals.has('fallback-session')).toBe(true)
    expect(
      terminalState.terminals['worktree-1']?.[0]?.sessionId
    ).toBeUndefined()
    expect(terminalState.terminals['worktree-1']?.[1]?.sessionId).toBe(
      'session-1'
    )
    expect(terminalState.terminalPanelOpen['worktree-1']).toBe(true)
    expect(terminalState.terminalVisible).toBe(true)
    expect(useUIStore.getState().sessionTerminalIds['session-1']).toBe(
      'fallback-session'
    )
    expect(useUIStore.getState().sessionPrimarySurface['session-1']).toBe(
      'terminal'
    )

    const restoreIdx = order.indexOf('fallback_terminals_restored')
    const flagIdx = order.indexOf('uiStateInitialized_true')
    expect(restoreIdx).toBeGreaterThanOrEqual(0)
    expect(flagIdx).toBeGreaterThanOrEqual(0)
    expect(restoreIdx).toBeLessThan(flagIdx)
  })

  // REGRESSION GUARD for the race in TerminalView's auto-create effect.
  //
  // TerminalView's effect only fires once `useUIStore.uiStateInitialized`
  // flips to `true`. For that to be safe, the terminal store MUST be
  // populated (or cleared) BEFORE that flip — otherwise TerminalView sees an
  // empty store at flip time and spawns a phantom shell. The implementation
  // guarantees this by awaiting `restoreTerminalRuntimeState()` inside
  // `finally()` and only scheduling `setIsInitialized` via `queueMicrotask`
  // after that resolve. This test pins the ordering.
  it('regression: terminal store is populated BEFORE uiStateInitialized flips', async () => {
    mockInvoke.mockImplementation(async (command: string) => {
      if (command === 'get_active_terminals') return ['live-1']
      if (command === 'load_ui_state') return buildUiState()
      return undefined
    })
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        terminal_instances: {
          'worktree-1': [
            {
              id: 'live-1',
              command: null,
              command_args: null,
              label: 'Shell',
              kind: 'panel',
            },
          ],
        },
      }),
      isSuccess: true,
    })

    const order: string[] = []
    const unsubTerm = useTerminalStore.subscribe(state => {
      if (state.terminals['worktree-1']?.length) {
        order.push('terminals_populated')
      }
    })
    const unsubUI = useUIStore.subscribe(state => {
      if (state.uiStateInitialized) {
        order.push('uiStateInitialized_true')
      }
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    unsubTerm()
    unsubUI()

    // The terminal restore must happen BEFORE the flag flips. Without this
    // ordering, TerminalView's effect sees an empty store at flip time and
    // races to spawn a phantom shell.
    const termIdx = order.indexOf('terminals_populated')
    const flagIdx = order.indexOf('uiStateInitialized_true')
    expect(termIdx).toBeGreaterThanOrEqual(0)
    expect(flagIdx).toBeGreaterThanOrEqual(0)
    expect(termIdx).toBeLessThan(flagIdx)
  })

  // Same ordering invariant, dead-PTY path: the terminal store must be
  // cleared (and phantom xterm instances disposed) BEFORE the flag flips,
  // otherwise TerminalView would see the stale entries as "restored" and try
  // to attach to dead PTYs.
  it('regression: dead-PTY branch clears terminal store BEFORE uiStateInitialized flips', async () => {
    useTerminalStore.setState({
      terminals: {
        'worktree-1': [
          {
            id: 'stale-1',
            worktreeId: 'worktree-1',
            command: null,
            commandArgs: null,
            label: 'Shell',
            kind: 'panel',
          },
        ],
      },
    })
    // Need persistedTerminalState so `restoreTerminalRuntimeState` reaches
    // the dead-PTY branch (the function early-returns if persisted is empty).
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        terminal_instances: {
          'worktree-1': [
            {
              id: 'stale-1',
              command: null,
              command_args: null,
              label: 'Shell',
              kind: 'panel',
            },
          ],
        },
      }),
      isSuccess: true,
    })

    const order: string[] = []
    const unsubTerm = useTerminalStore.subscribe(state => {
      if (
        state.terminals['worktree-1'] === undefined ||
        state.terminals['worktree-1'].length === 0
      ) {
        order.push('terminals_cleared')
      }
    })
    const unsubUI = useUIStore.subscribe(state => {
      if (state.uiStateInitialized) {
        order.push('uiStateInitialized_true')
      }
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    unsubTerm()
    unsubUI()

    expect(useTerminalStore.getState().terminals).toEqual({})
    const clearIdx = order.indexOf('terminals_cleared')
    const flagIdx = order.indexOf('uiStateInitialized_true')
    expect(clearIdx).toBeGreaterThanOrEqual(0)
    expect(flagIdx).toBeGreaterThanOrEqual(0)
    expect(clearIdx).toBeLessThan(flagIdx)
  })

  // PHASE 1 (always restore) of the split refactor. The user-intent
  // flags (terminal_panel_open, modal_terminal_open, terminal_visible,
  // terminal_height) must persist across refresh even when no
  // terminal_instances were persisted. This is what makes the panel
  // re-open after refresh when the user had it open with zero surviving
  // PTYs.
  it('regression: terminal_panel_open + terminal_visible restore even when no terminal_instances are persisted', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        // Note: no terminal_instances, no session_terminal_ids.
        terminal_panel_open: { 'worktree-1': true },
        modal_terminal_open: { 'worktree-1': true },
        terminal_visible: true,
        terminal_height: 42,
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    // UI flags must have been restored.
    expect(useTerminalStore.getState().terminalPanelOpen['worktree-1']).toBe(
      true
    )
    expect(useTerminalStore.getState().modalTerminalOpen['worktree-1']).toBe(
      true
    )
    expect(useTerminalStore.getState().terminalVisible).toBe(true)
    expect(useTerminalStore.getState().terminalHeight).toBe(42)
  })

  it('restores sessions pinned to a project after a restart', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        project_canvas_settings: {
          'project-1': {
            worktree_sort_mode: 'created',
            pinned_sessions: [
              { session_id: 'session-a', worktree_id: 'worktree-1' },
            ],
          },
        },
      }),
      isSuccess: true,
    })

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(
        useProjectsStore.getState().projectCanvasSettings['project-1']
          ?.pinnedSessions
      ).toEqual([{ sessionId: 'session-a', worktreeId: 'worktree-1' }])
    })
  })

  it('persists starred sessions with snake_case keys, in star order', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    const store = useProjectsStore.getState()
    store.starSession({
      projectId: 'project-2',
      worktreeId: 'worktree-9',
      sessionId: 'session-b',
    })
    store.toggleStarredSectionCollapsed()

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({
          starred_sessions: [
            {
              project_id: 'project-2',
              worktree_id: 'worktree-9',
              session_id: 'session-b',
            },
          ],
          starred_sessions_collapsed: true,
        })
      )
    })
  })

  it('restores starred sessions and the section state after a reload', async () => {
    useProjectsStore.setState({
      starredSessions: [],
      starredSectionCollapsed: false,
    })
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        starred_sessions: [
          {
            project_id: 'project-1',
            worktree_id: 'worktree-1',
            session_id: 'session-a',
          },
        ],
        starred_sessions_collapsed: true,
      }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      const state = useProjectsStore.getState()
      expect(state.starredSessions).toEqual([
        {
          projectId: 'project-1',
          worktreeId: 'worktree-1',
          sessionId: 'session-a',
        },
      ])
      expect(state.starredSectionCollapsed).toBe(true)
    })
  })

  it('persists and restores the project overview rail', async () => {
    useProjectsStore.setState({ projectRailHidden: false })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore.getState().toggleProjectRailHidden()

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ project_rail_hidden: true })
      )
    })

    // And the saved value comes back on the next load.
    useProjectsStore.setState({ projectRailHidden: false })
    mockUseUIState.mockReturnValue({
      data: buildUiState({ project_rail_hidden: true }),
      isSuccess: true,
    })
    useUIStore.setState({ uiStateInitialized: false })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      ),
    })

    await waitFor(() => {
      expect(useProjectsStore.getState().projectRailHidden).toBe(true)
    })
  })

  it('persists and restores the phone layout tab', async () => {
    // The native app saves its own view; Web Access keeps the host's (#72).
    nativeApp = true
    useUIStore.setState({ mobileActiveTab: 'home' })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      ),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useUIStore.getState().setMobileActiveTab('history')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ mobile_active_tab: 'history' })
      )
    })

    // And the saved tab comes back on the next load.
    useUIStore.setState({ mobileActiveTab: 'home' })
    mockUseUIState.mockReturnValue({
      data: buildUiState({ mobile_active_tab: 'starred' }),
      isSuccess: true,
    })
    useUIStore.setState({ uiStateInitialized: false })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      ),
    })

    await waitFor(() => {
      expect(useUIStore.getState().mobileActiveTab).toBe('starred')
    })
  })

  it('persists and restores the left context panel tab (#98)', async () => {
    const wrapper = () =>
      createWrapper(
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      )
    useUIStore.setState({ contextPanelTab: 'files' })
    renderHook(() => useUIStatePersistence(), { wrapper: wrapper() })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useUIStore.getState().setContextPanelTab('graph')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ context_panel_tab: 'graph' })
      )
    })

    // The saved tab comes back on the next load; an unknown one is ignored.
    for (const [saved, expected] of [
      ['network', 'network'],
      ['timeline', 'files'],
    ] as const) {
      useUIStore.setState({ contextPanelTab: 'files' })
      mockUseUIState.mockReturnValue({
        data: buildUiState({
          context_panel_tab: saved as 'network',
        }),
        isSuccess: true,
      })
      useUIStore.setState({ uiStateInitialized: false })
      renderHook(() => useUIStatePersistence(), { wrapper: wrapper() })

      await waitFor(() => {
        expect(useUIStore.getState().uiStateInitialized).toBe(true)
      })
      expect(useUIStore.getState().contextPanelTab).toBe(expected)
    }
  })

  it('ignores a persisted tab it does not know', async () => {
    // A hand-edited file, or one written by a build with a different set of
    // tabs, must not leave the shell rendering no tab at all.
    useUIStore.setState({ mobileActiveTab: 'home' })
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        mobile_active_tab: 'inbox' as unknown as 'home',
      }),
      isSuccess: true,
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      ),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    expect(useUIStore.getState().mobileActiveTab).toBe('home')
  })

  it('persists the per-project session sort with snake_case keys', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore
      .getState()
      .setProjectSessionSort('project-1', 'title', 'desc')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({
          project_canvas_settings: expect.objectContaining({
            'project-1': expect.objectContaining({
              session_sort_mode: 'title',
              session_sort_direction: 'desc',
            }),
          }),
        })
      )
    })
  })

  it('restores the per-project session sort after a reload', async () => {
    mockUseUIState.mockReturnValue({
      data: buildUiState({
        project_canvas_settings: {
          'project-1': {
            session_sort_mode: 'last_activity',
            session_sort_direction: 'asc',
          },
        },
      }),
      isSuccess: true,
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      const settings =
        useProjectsStore.getState().projectCanvasSettings['project-1']
      expect(settings?.sessionSortMode).toBe('last_activity')
      expect(settings?.sessionSortDirection).toBe('asc')
    })
  })

  it('persists pinned sessions with snake_case keys', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(queryClient),
    })

    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })

    useProjectsStore
      .getState()
      .pinSessionToProject('project-1', 'session-a', 'worktree-1')

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({
          project_canvas_settings: expect.objectContaining({
            'project-1': expect.objectContaining({
              pinned_sessions: [
                { session_id: 'session-a', worktree_id: 'worktree-1' },
              ],
            }),
          }),
        })
      )
    })
  })
})

describe('useUIStatePersistence — per-device view in Web Access (#72)', () => {
  const hostView = {
    active_project_id: 'desktop-project',
    active_worktree_id: 'desktop-worktree',
    active_worktree_path: '/repo/desktop-worktree',
    mobile_active_tab: 'home' as const,
    zen_mode: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    nativeApp = false
    mockInvoke.mockResolvedValue([])
    mockUseUIState.mockReturnValue({
      data: buildUiState(hostView),
      isSuccess: true,
    })
    mockUseProjects.mockReturnValue({
      data: [
        { id: 'desktop-project', name: 'Desktop', is_folder: false },
        { id: 'phone-project', name: 'Phone', is_folder: false },
      ],
      isSuccess: true,
    })
    mockUseSaveUIState.mockReturnValue({ mutate: mockSaveUIState })
    useUIStore.setState({
      uiStateInitialized: false,
      zenMode: false,
      mobileActiveTab: 'home',
    })
    useProjectsStore.setState({ selectedProjectId: null })
    useChatStore.setState({ activeWorktreeId: null, activeWorktreePath: null })
    vi.mocked(localStorage.getItem).mockImplementation(key =>
      key === 'jean:web-device-view:local'
        ? JSON.stringify({
            projectId: 'phone-project',
            activeWorktreeId: null,
            activeWorktreePath: null,
            modalWorktreeId: null,
            modalWorktreePath: null,
            activeSessionId: null,
            mobileTab: 'history',
            zenMode: false,
            savedAt: Date.now(),
          })
        : null
    )
  })

  afterEach(() => {
    vi.mocked(localStorage.getItem).mockImplementation(() => null)
  })

  const render = () =>
    renderHook(() => useUIStatePersistence(), {
      wrapper: createWrapper(
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      ),
    })

  it("opens this browser's view, not the host's", async () => {
    render()
    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    expect(useProjectsStore.getState().selectedProjectId).toBe('phone-project')
    expect(useChatStore.getState().activeWorktreeId).toBeNull()
    expect(useUIStore.getState().mobileActiveTab).toBe('history')
    expect(useUIStore.getState().zenMode).toBe(false)
  })

  it("writes the host's view back when it saves", async () => {
    render()
    await waitFor(() => {
      expect(useUIStore.getState().uiStateInitialized).toBe(true)
    })
    useUIStore.getState().setMobileActiveTab('starred')
    useProjectsStore.getState().setProjectRailHidden(true)

    await waitFor(() => {
      expect(mockSaveUIState).toHaveBeenCalledWith(
        expect.objectContaining({ project_rail_hidden: true })
      )
    })
    expect(mockSaveUIState).toHaveBeenLastCalledWith(
      expect.objectContaining(hostView)
    )
  })
})
