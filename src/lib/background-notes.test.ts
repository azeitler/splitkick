import { describe, expect, it } from 'vitest'
import {
  closedRunsDetail,
  closedRunsTitle,
  resumedTitle,
  sinceText,
  type ClosedRun,
} from './background-notes'

const run = (title: string) => ({
  title,
  projectId: 'p',
  worktreeId: 'w',
  sessionId: title,
})

describe('resumedTitle', () => {
  it('says nothing when the app was not in the background', () => {
    expect(resumedTitle({ since: null, runs: [] })).toBeNull()
  })

  it('says nothing when no scheduled run ended', () => {
    expect(resumedTitle({ since: 100, runs: [] })).toBeNull()
  })

  it('counts the runs that ended', () => {
    expect(resumedTitle({ since: 100, runs: [run('a')] })).toBe(
      'Resumed from background: 1 scheduled run finished while the window was closed'
    )
    expect(resumedTitle({ since: 100, runs: [run('a'), run('b')] })).toBe(
      'Resumed from background: 2 scheduled runs finished while the window was closed'
    )
  })
})

describe('sinceText', () => {
  it('uses time ago with the full time after it', () => {
    const now = 1_000_000 * 1000
    expect(sinceText(1_000_000 - 2 * 3600, now)).toMatch(
      /^In the background since 2h ago \(.+\)$/
    )
  })
})

describe('closed runs note', () => {
  const closed = (finished: boolean): ClosedRun => ({
    sessionId: 's',
    sessionName: 'Session',
    worktreeId: 'w',
    finished,
  })

  it('says nothing when no run continued', () => {
    expect(closedRunsTitle([])).toBeNull()
  })

  it('counts the runs and splits finished from running', () => {
    const runs = [closed(true), closed(false), closed(true)]
    expect(closedRunsTitle(runs)).toMatch(
      /^3 runs continued while .+ was closed$/
    )
    expect(closedRunsDetail(runs)).toBe('2 finished, 1 still running')
    expect(closedRunsTitle([closed(false)])).toMatch(/^1 run continued/)
  })
})
