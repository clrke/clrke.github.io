#!/usr/bin/env node
/**
 * Smoke check of the live site, run by the deploy workflow once
 * deploy-pages has finished. It fails when the page, its JS bundle, the CV,
 * robots.txt, the sitemap or stats.json is missing or broken.
 *
 * Pages takes a while to publish a deploy and its CDN caches files, so the
 * check retries for up to 5 minutes and only judges the site once the live
 * index.html loads the same hashed entry script as this run's build. Every
 * request carries a unique query string. The Pages CDN ignores query
 * strings today, so the entry script match is what tells the new deploy
 * from the old one.
 *
 *   node scripts/smoke-check.mjs --entry-of dist/index.html
 *     Print the entry script that a built index.html loads.
 *   node scripts/smoke-check.mjs [--expect <path>] [--url <site>] [--timeout <s>]
 *     Check the site. --expect defaults to the entry script in
 *     dist/index.html, --url to https://clrke.github.io, --timeout to 300.
 */
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const SITE_URL = 'https://clrke.github.io'
export const TITLE = 'Clarke Plumo - Senior Full-stack Engineer'
export const CV_PATH = '/Clarke_Plumo_Resume.pdf'
const SITEMAP_LINE = `Sitemap: ${SITE_URL}/sitemap.xml`
const CV_LOC = `<loc>${SITE_URL}${CV_PATH}</loc>`
const REQUEST_TIMEOUT_MS = 15_000

// The first <script type="module" src="..."> in a page: Vite's hashed bundle.
export function findEntryScript(html) {
  for (const [tag] of String(html ?? '').matchAll(/<script\b[^>]*>/gi)) {
    if (!/\btype=["']?module\b/i.test(tag)) continue
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]
    if (src) return src
  }
  return null
}

const text = (body) => body.toString('utf8')

// The files checked once the live page loads the expected entry script.
// `verify` only sees HTTP 200 bodies (Buffers) and returns a problem, or
// null when the file is fine.
export function fileChecks(entry) {
  return [
    { path: entry, verify: (body) => (body.length > 0 ? null : 'is empty') },
    {
      path: CV_PATH,
      verify: (body) => {
        const start = body.subarray(0, 5).toString('latin1')
        return start === '%PDF-'
          ? null
          : `is not a PDF (starts with ${JSON.stringify(start)})`
      }
    },
    {
      path: '/robots.txt',
      verify: (body) =>
        text(body).includes(SITEMAP_LINE)
          ? null
          : `has no "${SITEMAP_LINE}" line`
    },
    {
      path: '/sitemap.xml',
      verify: (body) =>
        text(body).includes(CV_LOC)
          ? null
          : `does not list ${SITE_URL}${CV_PATH}`
    },
    {
      path: '/stats.json',
      verify: (body) => {
        try {
          JSON.parse(text(body))
          return null
        } catch (e) {
          return `is not valid JSON (${e.message})`
        }
      }
    }
  ]
}

function bust(baseUrl, path, token) {
  const url = new URL(path, baseUrl)
  url.searchParams.set('smoke', token)
  return url.href
}

async function get(fetchFn, url) {
  try {
    const res = await fetchFn(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) }
  } catch (e) {
    const reason = e.cause?.message ?? e.message
    return { status: 0, body: Buffer.alloc(0), error: reason }
  }
}

function judge(path, res, verify) {
  let problem = null
  if (res.error) problem = `request failed (${res.error})`
  else if (res.status !== 200) problem = `HTTP ${res.status}`
  else problem = verify(res.body)
  return {
    path,
    status: res.status,
    bytes: res.body.length,
    problem: problem && `${path}: ${problem}`
  }
}

// One pass over the site. 'stale' means the live page still loads another
// entry script, so the new deploy isn't visible yet and nothing is judged.
export async function checkOnce({ baseUrl, expected, fetch: fetchFn, token }) {
  const home = await get(fetchFn, bust(baseUrl, '/', token))
  const html = home.status === 200 ? text(home.body) : ''
  const live = findEntryScript(html)
  if (home.status === 200 && live !== expected) {
    return { state: 'stale', live, results: [], problems: [] }
  }

  const results = [
    judge('/', home, () =>
      html.includes(`<title>${TITLE}</title>`)
        ? null
        : `has no <title>${TITLE}</title>`
    )
  ]
  if (home.status === 200) {
    const files = await Promise.all(
      fileChecks(expected).map(async ({ path, verify }) =>
        judge(path, await get(fetchFn, bust(baseUrl, path, token)), verify)
      )
    )
    results.push(...files)
  }
  const problems = results.map((r) => r.problem).filter(Boolean)
  return { state: problems.length ? 'fail' : 'pass', live, results, problems }
}

function table(results) {
  const width = Math.max(...results.map((r) => r.path.length))
  return results.map(
    (r) =>
      `  ${r.problem ? 'FAIL' : 'ok  '} ${String(r.status).padStart(3)} ` +
      `${r.path.padEnd(width)} ${r.bytes} bytes`
  )
}

// Retries checkOnce until the site passes or `timeoutMs` runs out.
export async function smokeCheck({
  baseUrl = SITE_URL,
  expected,
  fetch: fetchFn = globalThis.fetch,
  timeoutMs = 300_000,
  intervalMs = 10_000,
  now = Date.now,
  wait = sleep,
  log = console.log
}) {
  const start = now()
  log(
    `Smoke check of ${baseUrl}, waiting for a page that loads ${expected}` +
      ` (up to ${Math.round(timeoutMs / 1000)}s)`
  )
  for (let attempt = 1; ; attempt++) {
    const token = `${start.toString(36)}-${attempt}`
    const result = await checkOnce({ baseUrl, expected, fetch: fetchFn, token })
    const elapsed = Math.round((now() - start) / 1000)
    const done =
      result.state === 'pass' || now() - start + intervalMs > timeoutMs

    if (result.state === 'stale') {
      log(
        `attempt ${attempt} (${elapsed}s): live page loads ` +
          `${result.live ?? 'no entry script'}, not the new build yet`
      )
    } else if (result.state === 'pass') {
      log(`attempt ${attempt} (${elapsed}s): all checks passed`)
    } else {
      log(`attempt ${attempt} (${elapsed}s): ${result.problems.join('; ')}`)
    }
    if (!done) {
      await wait(intervalMs)
      continue
    }

    if (result.results.length) table(result.results).forEach((l) => log(l))
    const problems =
      result.state === 'stale'
        ? [
            `after ${elapsed}s the live page still loads ` +
              `${result.live ?? 'no entry script'}, not ${expected}`
          ]
        : result.problems
    return {
      ...result,
      ok: result.state === 'pass',
      attempts: attempt,
      problems
    }
  }
}

function report(message) {
  // GitHub Actions turns this into an error annotation on the run.
  if (process.env.GITHUB_ACTIONS)
    console.log(`::error title=Smoke check::${message}`)
  else console.error(`error: ${message}`)
}

async function main() {
  const { values } = parseArgs({
    options: {
      'entry-of': { type: 'string' },
      expect: { type: 'string' },
      url: { type: 'string', default: SITE_URL },
      timeout: { type: 'string', default: '300' }
    }
  })

  if (values['entry-of'] !== undefined) {
    const entry = findEntryScript(readFileSync(values['entry-of'], 'utf8'))
    if (!entry) throw new Error(`no module script in ${values['entry-of']}`)
    console.log(entry)
    return
  }

  const expected =
    values.expect ?? findEntryScript(readFileSync('dist/index.html', 'utf8'))
  if (!expected) throw new Error('no entry script to wait for (see --expect)')
  const timeoutMs = Number(values.timeout) * 1000
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error(`bad --timeout: ${values.timeout}`)
  }

  const result = await smokeCheck({ baseUrl: values.url, expected, timeoutMs })
  if (!result.ok) {
    result.problems.forEach(report)
    process.exitCode = 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    report(e.message)
    process.exitCode = 1
  })
}
