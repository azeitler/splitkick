import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { URL } from 'node:url'
import { checkAppcast, publicKeyOf } from './sparkle-appcast.mjs'

const url = 'https://example.com/Splitkick-1.2.3-aarch64.dmg'
const archive = Buffer.from('a disk image')

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return { publicKey: raw.toString('base64'), privateKey }
}

function feed(privateKey, { version = '1.2.3', signedArchive = archive } = {}) {
  const signature = data => sign(null, data, privateKey).toString('base64')
  const body = Buffer.from(
    `<rss><item><sparkle:version>${version}</sparkle:version>` +
      `<enclosure url="${url}" length="${signedArchive.length}" type="application/octet-stream" ` +
      `sparkle:edSignature="${signature(signedArchive)}"></enclosure></item></rss>`
  )
  const footer = `<!-- sparkle-signatures:\nedSignature: ${signature(body)}\nlength: ${body.length}\n-->\n`
  return Buffer.concat([body, Buffer.from(footer)])
}

test('accepts a feed and an archive signed with the key of the app', () => {
  const { publicKey, privateKey } = keyPair()
  checkAppcast({
    appcast: feed(privateKey),
    archive,
    publicKey,
    version: '1.2.3',
    url,
  })
})

test('refuses what an installed app would refuse', () => {
  const { publicKey, privateKey } = keyPair()
  const good = { archive, publicKey, version: '1.2.3', url }
  const refuses = (change, message) =>
    assert.throws(
      () => checkAppcast({ appcast: feed(privateKey), ...good, ...change }),
      message
    )
  refuses({ appcast: feed(keyPair().privateKey) }, /feed is not signed with/)
  refuses({ appcast: Buffer.from('<rss></rss>') }, /not signed/)
  const changed = feed(privateKey)
  changed[5] ^= 1
  refuses({ appcast: changed }, /feed is not signed with/)
  refuses({ appcast: feed(privateKey, { version: '1.2.2' }) }, /offers 1\.2\.2/)
  refuses({ url: 'https://example.com/other.dmg' }, /points to/)
  refuses({ archive: Buffer.from('a disk imagE') }, /archive is not signed/)
  refuses({ archive: Buffer.from('longer than it') }, /length/)
})

test('reads the public key that ships in the app', () => {
  const plist = readFileSync(
    new URL('../src-tauri/sparkle/Info.plist', import.meta.url),
    'utf8'
  )
  assert.equal(Buffer.from(publicKeyOf(plist), 'base64').length, 32)
})
