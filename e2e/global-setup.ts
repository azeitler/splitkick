import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { chromium, type FullConfig } from '@playwright/test'

const SRC = resolve(import.meta.dirname, '../src')
const DYNAMIC_IMPORT = /import\(\s*'((?:@\/|\.{1,2}\/)[^']+)'\s*\)/g
const EXTENSIONS = ['.tsx', '.ts', '/index.tsx', '/index.ts']

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : []
  })
}

/**
 * The URLs (`/src/...`) of every module the app loads with `import()`: the
 * lazy chunks (sidebar, project canvas, chat window, dialogs).
 */
function lazyModuleUrls(): string[] {
  const urls = new Set<string>()
  for (const file of sourceFiles(SRC)) {
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(
      DYNAMIC_IMPORT
    )) {
      const base = specifier.startsWith('@/')
        ? join(SRC, specifier.slice(2))
        : resolve(dirname(file), specifier)
      const path = EXTENSIONS.map(ext => base + ext).find(p => existsSync(p))
      if (path) urls.add(`/src/${relative(SRC, path)}`)
    }
  }
  return [...urls]
}

/**
 * Warm the Vite dev server before the workers start (issue #148).
 *
 * On a cold server the first page load transforms hundreds of modules and
 * pre-bundles the dependencies. With several workers loading at once on a
 * busy machine, pages stayed on the loading spinner past the test timeout.
 * One load here, until the network is idle, does that work once.
 *
 * The lazy chunks are not part of that load: Vite transforms them on the
 * first `import()`. Under load that first test waited past its timeout on a
 * Suspense fallback ("Loading session", no project in the sidebar). So
 * import each one here as well (#191).
 */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL
  if (!baseURL) return
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(baseURL, { waitUntil: 'networkidle', timeout: 180_000 })
    const failed = await page.evaluate(async urls => {
      const results = await Promise.allSettled(urls.map(url => import(url)))
      return urls.filter((_, i) => results[i]?.status === 'rejected')
    }, lazyModuleUrls())
    if (failed.length > 0) {
      console.warn(`e2e warm-up: could not import ${failed.join(', ')}`)
    }
  } finally {
    await browser.close()
  }
}
