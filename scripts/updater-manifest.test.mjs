import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import test from 'node:test'

import { manifestFor, signedVersion } from './updater-manifest.mjs'

/** A `.sig` file as `tauri build` writes it: base64 of the minisign text. */
function sig(trusted) {
  const text = [
    'untrusted comment: signature from tauri secret key',
    'RUQAAAAA',
    `trusted comment: ${trusted}`,
    'BBBBBBBB',
  ].join('\n')
  return Buffer.from(text).toString('base64')
}

const MAC_SIG = sig('timestamp:1\tfile:Splitkick.app.tar.gz\tversion:1.5.0')
const WIN_SIG = sig(
  'timestamp:1\tfile:Splitkick_1.5.0_x64-setup.exe\tversion:1.5.0'
)

const RELEASE = {
  version: '1.5.0',
  tag: 'splitkick-v1.5.0',
  repository: 'azeitler/splitkick',
  pubDate: '2026-11-05T10:00:00.000Z',
}

function folderWith(files) {
  const folder = mkdtempSync(join(tmpdir(), 'updater-manifest-'))
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(folder, name), content)
  }
  return folder
}

test('lists macOS and Windows with their signatures and tag URLs', t => {
  const folder = folderWith({
    'Splitkick-aarch64.app.tar.gz': 'mac',
    'Splitkick-aarch64.app.tar.gz.sig': MAC_SIG,
    'Splitkick-x64-setup.exe': 'win',
    'Splitkick-x64-setup.exe.sig': WIN_SIG,
  })
  t.after(() => rmSync(folder, { recursive: true }))

  assert.deepEqual(manifestFor({ folder, ...RELEASE }), {
    version: '1.5.0',
    notes: 'Splitkick 1.5.0',
    pub_date: '2026-11-05T10:00:00.000Z',
    platforms: {
      'darwin-aarch64': {
        signature: MAC_SIG,
        url: 'https://github.com/azeitler/splitkick/releases/download/splitkick-v1.5.0/Splitkick-aarch64.app.tar.gz',
      },
      'windows-x86_64': {
        signature: WIN_SIG,
        url: 'https://github.com/azeitler/splitkick/releases/download/splitkick-v1.5.0/Splitkick-x64-setup.exe',
      },
    },
  })
})

test('leaves out a platform whose package has no signature', t => {
  const folder = folderWith({
    'Splitkick-aarch64.app.tar.gz': 'mac',
    'Splitkick-aarch64.app.tar.gz.sig': MAC_SIG,
    'Splitkick-x64-setup.exe': 'win',
  })
  t.after(() => rmSync(folder, { recursive: true }))

  const manifest = manifestFor({ folder, ...RELEASE })
  assert.deepEqual(Object.keys(manifest.platforms), ['darwin-aarch64'])
})

test('writes no feed when no package is signed', t => {
  const folder = folderWith({ 'Splitkick-aarch64.dmg': 'dmg' })
  t.after(() => rmSync(folder, { recursive: true }))

  assert.equal(manifestFor({ folder, ...RELEASE }), null)
})

test('reads the version from the trusted comment of a real signature', () => {
  // Made with `tauri signer sign --app-version 1.7.6` and a throwaway key.
  const real =
    'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRTTcvVDgrdDFFeG5qRFBLWFg0ZjVBRUZubldXbklvOE5yRy9KeFFTdFJza0Mwb05OczV3YVZjbmhFUDJ6YzF0VVRuekhyY3RtTXRlVG96NDJRRVZSV2xwS2NYVzl1NUFRPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NTQxOTQwCWZpbGU6cC5iaW4JdmVyc2lvbjoxLjcuNgpJcCtwT2UzN3JPcnlwUElka1RkSU55YmRadG8yK0QrSFArMXFxcXVrQUtRK0VndG81K1BlOXZoY2luVzJvY0dmVEVDZWFSWDA1dndYZzVndGNtYXpDUT09Cg=='
  assert.equal(signedVersion(real), '1.7.6')
  assert.equal(signedVersion(sig('timestamp:1\tfile:a.zip')), null)
})

// The app refuses a package whose signature names another version (#181), so
// the release must stop before it publishes such a feed.
test('fails when a signature has no version', t => {
  const folder = folderWith({
    'Splitkick-aarch64.app.tar.gz': 'mac',
    'Splitkick-aarch64.app.tar.gz.sig': sig(
      'timestamp:1\tfile:Splitkick.app.tar.gz'
    ),
  })
  t.after(() => rmSync(folder, { recursive: true }))

  assert.throws(
    () => manifestFor({ folder, ...RELEASE }),
    /Splitkick-aarch64\.app\.tar\.gz\.sig is signed for version \(none\), not 1\.5\.0/
  )
})

test('fails when a signature names another version', t => {
  const folder = folderWith({
    'Splitkick-aarch64.app.tar.gz': 'mac',
    'Splitkick-aarch64.app.tar.gz.sig': MAC_SIG,
    'Splitkick-x64-setup.exe': 'win',
    'Splitkick-x64-setup.exe.sig': sig(
      'timestamp:1\tfile:x.exe\tversion:1.4.9'
    ),
  })
  t.after(() => rmSync(folder, { recursive: true }))

  assert.throws(
    () => manifestFor({ folder, ...RELEASE }),
    /Splitkick-x64-setup\.exe\.sig is signed for version 1\.4\.9, not 1\.5\.0/
  )
})
