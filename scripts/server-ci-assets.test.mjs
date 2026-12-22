import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(path, 'utf8')

test('server build workflow builds and tests the Linux binaries', () => {
  const workflow = read('.github/workflows/server-build.yml')

  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /needs: metadata/)
  assert.match(workflow, /cd src-server && cargo build --release/)
  assert.match(workflow, /splitkick-server-linux-amd64/)
  assert.match(workflow, /splitkick-server-linux-arm64/)
  assert.match(workflow, /server-latest\.json/)
  // The binary must report the release version it is published under.
  assert.match(workflow, /\[ "\$reported" = "Splitkick \$VERSION" \]/)
  assert.match(workflow, /"serverVersion\\":\\"\$VERSION\\""/)
  assert.doesNotMatch(workflow, /jean-server/)
  assert.equal(existsSync('.github/workflows/server-release.yml'), false)
})

test('the server is added to the app release, in the app version', () => {
  const workflow = read('.github/workflows/server-build.yml')

  // Same version as the app; the tag is the app release's.
  assert.match(workflow, /src-server\/Cargo\.toml/)
  assert.match(workflow, /tauri\.fork\.conf\.json/)
  assert.match(workflow, /"splitkick-v\$VERSION"/)
  assert.doesNotMatch(workflow, /splitkick-server-v/)
  // It only uploads to the release Publish created: never creates a release,
  // never marks one latest, never writes the desktop feeds.
  assert.match(workflow, /gh release upload "\$RELEASE_TAG"/)
  assert.doesNotMatch(workflow, /gh release create/)
  assert.doesNotMatch(workflow, /--latest|--prerelease/)
  assert.doesNotMatch(workflow, /(?<!server-)latest\.json"|appcast\.xml"/)
  assert.doesNotMatch(workflow, /src-server\/CHANGELOG/)
  // No Docker image: agents must run on the host itself.
  assert.doesNotMatch(workflow, /docker|ghcr|packages: write/i)
  assert.match(workflow, /workflow_call:/)
})

test('every app release builds the server after Publish', () => {
  const ci = read('.github/workflows/ci-build.yml')

  assert.match(ci, /uses: \.\/\.github\/workflows\/server-build\.yml/)
  assert.match(ci, /needs: preflight/)
  assert.match(ci, /needs\.preflight\.outputs\.published == 'true'/)
  assert.match(ci, /tag: \$\{\{ needs\.preflight\.outputs\.tag \}\}/)
  assert.equal(existsSync('src-server/CHANGELOG.md'), false)
})

test('native release workflow does not require a previous CI build', () => {
  const workflow = read('.github/workflows/release.yml')

  assert.doesNotMatch(workflow, /workflow_id: 'ci-build\.yml'/)
  assert.match(workflow, /needs: prepare-release/)
})

test('there is no Docker image for the server', () => {
  for (const file of [
    'Dockerfile.server',
    'Dockerfile.server-runtime',
    'scripts/docker-entrypoint.sh',
    '.dockerignore',
  ]) {
    assert.equal(existsSync(file), false, file)
  }
  // The version comes from src-server/Cargo.toml (set by release:cut).
  assert.equal(existsSync('src-server/build.rs'), false)
})

test('splitkick-server depends only on the Tauri-free shared core', () => {
  const cargoToml = read('src-tauri/Cargo.toml')
  const coreCargoToml = read('jean-core/Cargo.toml')
  const serverCargoToml = read('src-server/Cargo.toml')

  assert.doesNotMatch(cargoToml, /splitkick-server/)
  assert.match(cargoToml, /jean-core = \{ path = "\.\.\/jean-core" \}/)
  assert.match(serverCargoToml, /name = "splitkick-server"/)
  assert.match(serverCargoToml, /jean-core = \{ path = "\.\.\/jean-core" \}/)
  assert.doesNotMatch(serverCargoToml, /src-tauri|tauri/i)
  assert.doesNotMatch(coreCargoToml, /tauri|wry|webkit|gtk/i)
})

test('shared dispatcher is owned by jean-core and used by the desktop adapter', () => {
  const commandPattern = /^\s*"([a-zA-Z0-9_:-]+)"\s*=>/gm
  const commands = source =>
    [...source.matchAll(commandPattern)].map(match => match[1]).sort()

  const coreCommands = commands(read('jean-core/src/http_server/dispatch.rs'))
  const desktopAdapter = read('src-tauri/src/lib.rs')
  const frontendTransport = read('src/lib/transport.ts')

  assert.ok(coreCommands.length >= 380)
  assert.match(desktopAdapter, /dispatch_core_command/)
  assert.match(frontendTransport, /dispatch_core_command/)
  assert.equal(existsSync('src-tauri/src/http_server/dispatch.rs'), false)
  assert.equal(existsSync('src-tauri/src/chat'), false)
  assert.equal(existsSync('src-tauri/src/projects'), false)
})
