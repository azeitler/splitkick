import { beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@/lib/transport', () => ({
  invoke: (command: string, args: unknown) => invoke(command, args),
}))

const { resolveTarget } = await import('./useDebugSessionListener')

const base = { id: 'base-1', project_id: 'p1', path: '/repo' }
const worktree = { id: 'w1', project_id: 'p1', path: '/repo-w1' }

describe('resolveTarget', () => {
  beforeEach(() => invoke.mockReset())

  it('debugs in the failed worktree while it exists', async () => {
    invoke.mockResolvedValueOnce(worktree)
    const request = {
      kind: 'setup-script' as const,
      worktreeId: 'w1',
      projectId: 'p1',
      output: 'boom',
    }
    const target = await resolveTarget(request)
    expect(target?.worktree).toBe(worktree)
    expect(target?.request).toBe(request)
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('falls back to the base session when the worktree is gone', async () => {
    invoke
      .mockRejectedValueOnce('Worktree not found: w1')
      .mockResolvedValueOnce(base)
    const target = await resolveTarget({
      kind: 'setup-script',
      worktreeId: 'w1',
      projectId: 'p1',
      output: 'boom',
    })
    expect(invoke).toHaveBeenLastCalledWith('create_base_session', {
      projectId: 'p1',
    })
    expect(target?.worktree).toBe(base)
    expect(target?.request.worktreeId).toBeUndefined()
    expect(target?.request.output).toBe('boom')
    expect(target?.request.note).toContain('deleted')
  })

  it('keeps other errors, and a missing worktree without a project', async () => {
    invoke.mockRejectedValueOnce('Permission denied')
    await expect(
      resolveTarget({
        kind: 'setup-script',
        worktreeId: 'w1',
        projectId: 'p1',
        output: '',
      })
    ).rejects.toBe('Permission denied')

    invoke.mockRejectedValueOnce('Worktree not found: w1')
    await expect(
      resolveTarget({ kind: 'setup-script', worktreeId: 'w1', output: '' })
    ).rejects.toBe('Worktree not found: w1')
  })
})
