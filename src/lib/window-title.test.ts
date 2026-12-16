import { describe, expect, it } from 'vitest'
import { formatWindowTitle, type WindowView } from './window-title'

const worktree: WindowView = {
  kind: 'worktree',
  projectName: 'jean',
  worktreeName: 'my-feature',
  branch: 'my-feature',
}

const title = (
  view: WindowView,
  extra: {
    isMobile?: boolean
    remoteName?: string | null
    markMain?: boolean
  } = {}
) =>
  formatWindowTitle({
    productName: 'Splitkick',
    view,
    isMobile: false,
    ...extra,
  })

describe('formatWindowTitle', () => {
  describe('views', () => {
    it('worktree: project and worktree', () => {
      expect(title(worktree)).toBe('jean › my-feature')
    })

    it('worktree: appends the branch when it differs', () => {
      expect(title({ ...worktree, branch: 'feat/login' })).toBe(
        'jean › my-feature (feat/login)'
      )
    })

    it('worktree: ends with the session name', () => {
      expect(title({ ...worktree, sessionName: 'Fix login' })).toBe(
        'jean › my-feature › Fix login'
      )
    })

    it('worktree: shows the project while the worktree loads', () => {
      expect(title({ kind: 'worktree', projectName: 'jean' })).toBe('jean')
      expect(title({ kind: 'worktree' })).toBe('Splitkick')
    })

    it('project canvas: the project name', () => {
      expect(title({ kind: 'project', projectName: 'jean' })).toBe('jean')
    })

    it('page: product name, section and the open item', () => {
      expect(
        title({ kind: 'page', section: 'Servers', name: 'Build server' })
      ).toBe('Splitkick › Servers › Build server')
      expect(title({ kind: 'page', section: 'Archived' })).toBe(
        'Splitkick › Archived'
      )
    })

    it.each(['Graphs', 'Reports', 'Scheduled', 'Automations'])(
      'page %s: names the section until the item loads',
      section => {
        expect(title({ kind: 'page', section, name: null })).toBe(
          `Splitkick › ${section}`
        )
      }
    )

    it('home: Home, or the tab whose panel shows', () => {
      expect(title({ kind: 'home' })).toBe('Splitkick › Home')
      expect(title({ kind: 'home', panel: 'Servers' })).toBe(
        'Splitkick › Servers'
      )
    })
  })

  describe('main window marker', () => {
    it('marks the main window while other windows are open', () => {
      expect(title(worktree, { markMain: true })).toBe(
        'Local › jean › my-feature'
      )
      expect(title({ kind: 'home', panel: 'Servers' }, { markMain: true })).toBe(
        'Local › Servers'
      )
    })

    it('has no marker with one window', () => {
      expect(title(worktree, { markMain: false })).toBe('jean › my-feature')
    })
  })

  describe('remote prefix', () => {
    it('puts the remote name in front of the view', () => {
      expect(title(worktree, { remoteName: 'Build server' })).toBe(
        'Build server › jean › my-feature'
      )
      expect(
        title({ kind: 'page', section: 'Reports', name: 'Weekly' }, {
          remoteName: 'Build server',
        })
      ).toBe('Build server › Reports › Weekly')
    })

    it('wins over the main marker', () => {
      expect(
        title(worktree, { remoteName: 'Build server', markMain: true })
      ).toBe('Build server › jean › my-feature')
    })
  })

  describe('mobile', () => {
    it('shows only the project name', () => {
      expect(title(worktree, { isMobile: true })).toBe('jean')
    })

    it('shows the product name outside a worktree', () => {
      expect(title({ kind: 'home' }, { isMobile: true })).toBe('Splitkick')
      expect(
        title({ kind: 'project', projectName: 'jean' }, { isMobile: true })
      ).toBe('Splitkick')
      expect(
        title({ kind: 'page', section: 'Servers' }, { isMobile: true })
      ).toBe('Splitkick')
    })

    it('keeps the remote prefix', () => {
      expect(
        title(worktree, { isMobile: true, remoteName: 'Build server' })
      ).toBe('Build server › jean')
      expect(
        title({ kind: 'home' }, { isMobile: true, remoteName: 'Build server' })
      ).toBe('Build server')
    })
  })
})
