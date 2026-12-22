#!/usr/bin/env node
/**
 * Writes `appcast.xml`, the signed feed that Sparkle reads in the macOS app,
 * for one DMG. Then it checks the result with the public key of the app: a
 * wrong key fails here instead of in every installed app.
 *
 * Usage: node scripts/sparkle-appcast.mjs <dmg> <output appcast.xml>
 *   VERSION, TAG, REPOSITORY  name the release the DMG is an asset of
 *   SPLITKICK_SPARKLE_PRIVATE_KEY  the EdDSA key; it goes to generate_appcast
 *     on standard input, never into an argument
 *   DOWNLOAD_PREFIX, SPARKLE_PLIST  only for tests with a local feed
 *
 * Needs the tools from `scripts/sparkle-framework.sh`.
 */

import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createPublicKey, verify } from 'node:crypto'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(import.meta.url), '../..')

/** SUPublicEDKey of an Info.plist. */
export function publicKeyOf(plist) {
  const key = /<key>SUPublicEDKey<\/key>\s*<string>([^<]+)<\/string>/.exec(
    plist
  )?.[1]
  if (!key) throw new Error('The Info.plist has no SUPublicEDKey')
  return key.trim()
}

function signedBy(publicKey, data, signature) {
  // DER prefix of an Ed25519 public key (RFC 8410), then the 32 raw bytes.
  const der = Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    Buffer.from(publicKey, 'base64'),
  ])
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  return verify(null, data, key, Buffer.from(signature, 'base64'))
}

/** Throws when an installed app would refuse this feed or its archive. */
export function checkAppcast({ appcast, archive, publicKey, version, url }) {
  const footer =
    /<!-- sparkle-signatures:\nedSignature: (\S+)\nlength: (\d+)\n-->\s*$/.exec(
      appcast.toString('utf8')
    )
  if (!footer) throw new Error('The feed is not signed')
  const [, feedSignature, length] = footer
  if (!signedBy(publicKey, appcast.subarray(0, Number(length)), feedSignature))
    throw new Error('The feed is not signed with the key of the app')

  const xml = appcast.toString('utf8')
  const versions = [...xml.matchAll(/<sparkle:version>([^<]+)</g)].map(
    m => m[1]
  )
  if (versions.length !== 1 || versions[0] !== version)
    throw new Error(`The feed offers ${versions.join(', ')}, not ${version}`)
  const enclosure = /<enclosure ([^>]+)>/.exec(xml)?.[1] ?? ''
  const attribute = name =>
    new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(enclosure)?.[1]
  if (attribute('url') !== url)
    throw new Error(`The feed points to ${attribute('url')}, not ${url}`)
  if (Number(attribute('length')) !== archive.length)
    throw new Error('The feed has a wrong archive length')
  if (!signedBy(publicKey, archive, attribute('sparkle:edSignature') ?? ''))
    throw new Error('The archive is not signed with the key of the app')
}

function main() {
  const [dmg, output] = process.argv.slice(2)
  const { VERSION, TAG, REPOSITORY } = process.env
  const key = process.env.SPLITKICK_SPARKLE_PRIVATE_KEY?.trim()
  const prefix =
    process.env.DOWNLOAD_PREFIX ??
    (TAG && REPOSITORY
      ? `https://github.com/${REPOSITORY}/releases/download/${TAG}/`
      : null)
  if (!dmg || !output || !VERSION || !prefix || !key) {
    console.error(
      'usage: VERSION=… TAG=… REPOSITORY=owner/repo SPLITKICK_SPARKLE_PRIVATE_KEY=… node scripts/sparkle-appcast.mjs <dmg> <appcast.xml>'
    )
    process.exit(2)
  }
  const plist =
    process.env.SPARKLE_PLIST ?? join(root, 'src-tauri/sparkle/Info.plist')
  const folder = mkdtempSync(join(tmpdir(), 'splitkick-appcast-'))
  // The tools must not inherit the key in their environment.
  const env = { ...process.env }
  delete env.SPLITKICK_SPARKLE_PRIVATE_KEY
  try {
    const name = basename(dmg)
    copyFileSync(dmg, join(folder, name))
    const notes = execFileSync(
      process.execPath,
      [join(root, 'scripts/changelog-notes.mjs'), VERSION],
      { cwd: root, env, encoding: 'utf8' }
    ).trim()
    writeFileSync(
      join(folder, name.replace(/\.[^.]+$/, '.md')),
      `${notes || `Splitkick ${VERSION}`}\n`
    )
    const feed = join(folder, 'appcast.xml')
    execFileSync(
      join(root, 'src-tauri/sparkle/bin/generate_appcast'),
      [
        '--ed-key-file',
        '-',
        '--download-url-prefix',
        prefix,
        '--embed-release-notes',
        '--link',
        'https://splitkick.app',
        '--maximum-deltas',
        '0',
        '-o',
        feed,
        folder,
      ],
      { env, input: `${key}\n`, stdio: ['pipe', 'inherit', 'inherit'] }
    )
    checkAppcast({
      appcast: readFileSync(feed),
      archive: readFileSync(dmg),
      publicKey: publicKeyOf(readFileSync(plist, 'utf8')),
      version: VERSION,
      url: `${prefix}${encodeURIComponent(name)}`,
    })
    copyFileSync(feed, output)
    console.log(`${output}: ${VERSION}, signatures checked`)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
