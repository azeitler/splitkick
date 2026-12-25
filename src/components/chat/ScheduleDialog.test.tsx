import { describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen } from '@/test/test-utils'
import { ScheduleDialog, presetFromRecurrence } from './ScheduleDialog'

function renderDialog(props: Partial<Parameters<typeof ScheduleDialog>[0]>) {
  const onSubmit = vi.fn().mockResolvedValue(undefined)
  render(
    <ScheduleDialog
      open
      onOpenChange={vi.fn()}
      kind="once"
      initial={{ prompt: 'check the build' }}
      onSubmit={onSubmit}
      {...props}
    />
  )
  return onSubmit
}

describe('ScheduleDialog', () => {
  it('schedules a one-off into this session by default', async () => {
    const onSubmit = renderDialog({})
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'check the build',
        target: 'session',
        recurrence: undefined,
      })
    )
    expect(onSubmit.mock.calls[0]?.[0].fireAtUnix).toBeGreaterThan(
      Date.now() / 1000
    )
  })

  it('repeats daily into a new session by default', async () => {
    const onSubmit = renderDialog({ kind: 'repeat' })
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'new_session',
        fireAtUnix: undefined,
        recurrence: expect.objectContaining({ cron: '0 9 * * *' }),
      })
    )
  })

  // In the session of an agent the schedule is the agent's by default: it
  // then follows the agent into a fresh session after a restart.
  it('offers the agent as the target in an agent session', async () => {
    const onSubmit = renderDialog({ kind: 'repeat', agentName: 'Assistant' })
    const target = screen.getByLabelText('Run in')
    expect(target).toHaveValue('agent')
    expect(
      Array.from(target.querySelectorAll('option')).map(o => o.textContent)
    ).toEqual([
      'Agent Assistant, in its current session',
      'A new session in this worktree each run',
    ])
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'agent' })
    )
  })

  // Plan Q3: nothing is saved in yolo mode before the explicit confirm.
  it('asks before an unattended yolo run', async () => {
    const onSubmit = renderDialog({ yolo: true })
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(
      await screen.findByText('Run unattended in Yolo mode?')
    ).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: 'Schedule in Yolo mode' })
    )
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  // #144: a raw `*/45` is allowed but the dialog says what it really does.
  it('hints at a custom minute step that does not divide the hour', () => {
    renderDialog({
      kind: 'repeat',
      initial: {
        prompt: 'check',
        recurrence: { cron: '*/45 * * * *', tz: 'UTC' },
      },
    })
    expect(
      screen.getByText(/runs at minutes 0, 45 of every hour/)
    ).toBeInTheDocument()
  })

  // #123: a time field read back as "09:54" for an hourly rule.
  it('asks for the minute only when it repeats every hour', async () => {
    const onSubmit = renderDialog({
      kind: 'repeat',
      initial: {
        prompt: 'check',
        recurrence: { cron: '54 * * * *', tz: 'UTC' },
      },
    })
    expect(screen.queryByLabelText('Time')).toBeNull()
    const minute = screen.getByLabelText('Minute')
    expect(minute).toHaveValue(54)
    await userEvent.clear(minute)
    await userEvent.type(minute, '5')
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }))
    expect(onSubmit.mock.calls[0]?.[0].recurrence.cron).toBe('5 * * * *')
  })

  it('reads stored rules back into presets', () => {
    const tz = 'UTC'
    expect(presetFromRecurrence({ cron: '30 8 * * 1-5', tz })).toMatchObject({
      preset: 'weekdays',
      time: '08:30',
    })
    expect(presetFromRecurrence({ cron: '0 9 * * 1', tz })).toMatchObject({
      preset: 'weekly',
      weekday: 1,
    })
    expect(presetFromRecurrence({ cron: '15 * * * *', tz })).toMatchObject({
      preset: 'hourly',
      minute: '15',
    })
    expect(presetFromRecurrence({ cron: '0 9 1 * *', tz }).preset).toBe(
      'custom'
    )
  })
})
