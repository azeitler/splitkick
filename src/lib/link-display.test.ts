import { describe, expect, it } from 'vitest'
import { describeLocalPath, describeWebLink } from './link-display'

describe('describeWebLink', () => {
  it('drops the scheme and keeps the last part readable', () => {
    expect(
      describeWebLink('https://example.com/docs/guide/a.html?x=1')
    ).toEqual({
      full: 'https://example.com/docs/guide/a.html?x=1',
      folder: 'example.com/docs/guide/',
      name: 'a.html?x=1',
    })
  })

  it('shows a bare host as the name', () => {
    expect(describeWebLink('https://www.example.com/')).toEqual({
      full: 'https://www.example.com/',
      folder: '',
      name: 'example.com',
    })
  })

  it('keeps a trailing folder slash on the name', () => {
    expect(
      describeWebLink('http://localhost:5174/app/settings/')
    ).toMatchObject({
      folder: 'localhost:5174/app/',
      name: 'settings/',
    })
  })
})

describe('describeLocalPath', () => {
  const root = '/Users/me/notes'

  it('reads a path inside the project relative to it', () => {
    expect(
      describeLocalPath(
        '/Users/me/notes/#Outbox/2026-12-07 Acme - Offer/Mail to Acme.md',
        { root }
      )
    ).toEqual({
      full: '/Users/me/notes/#Outbox/2026-12-07 Acme - Offer/Mail to Acme.md',
      folder: '#Outbox/2026-12-07 Acme - Offer/',
      name: 'Mail to Acme.md',
    })
  })

  it('marks a folder with a trailing slash', () => {
    expect(
      describeLocalPath('/Users/me/notes/#Outbox', { root, isDir: true })
    ).toEqual({
      full: '/Users/me/notes/#Outbox',
      folder: '',
      name: '#Outbox/',
    })
  })

  it('shortens the home folder outside the project', () => {
    expect(
      describeLocalPath('/Users/me/Downloads/report.pdf', {
        root,
        home: '/Users/me',
      })
    ).toEqual({
      full: '/Users/me/Downloads/report.pdf',
      folder: '~/Downloads/',
      name: 'report.pdf',
    })
  })

  it('keeps any other absolute path whole', () => {
    expect(
      describeLocalPath('/tmp/out/chart.svg', { root, home: '/Users/me' })
    ).toEqual({
      full: '/tmp/out/chart.svg',
      folder: '/tmp/out/',
      name: 'chart.svg',
    })
  })

  it('does not treat a sibling with the same prefix as inside the project', () => {
    expect(
      describeLocalPath('/Users/me/notes-old/a.md', { root })
    ).toMatchObject({
      folder: '/Users/me/notes-old/',
      name: 'a.md',
    })
  })

  it('shows a relative path as written', () => {
    expect(
      describeLocalPath('Attachments/Appendix 1 - Signed form.pdf')
    ).toEqual({
      full: 'Attachments/Appendix 1 - Signed form.pdf',
      folder: 'Attachments/',
      name: 'Appendix 1 - Signed form.pdf',
    })
  })
})
