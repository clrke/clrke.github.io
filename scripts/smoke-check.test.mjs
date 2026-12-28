// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import {
  CV_PATH,
  TITLE,
  checkOnce,
  findEntryScript,
  smokeCheck
} from './smoke-check.mjs'

const BASE = 'https://clrke.github.io'
const NEW = '/assets/index-NEWhash1.js'
const OLD = '/assets/index-OLDhash1.js'

// Shaped like Vite's dist/index.html: inline scripts first, bundle last.
const page = (entry, title = TITLE) => `<!doctype html>
<html lang="en">
  <head>
    <script>
      if (location.protocol === 'http:') location.replace('https://x')
    </script>
    <title>${title}</title>
    <script type="application/ld+json">{ "@type": "Person" }</script>
    <script type="module" crossorigin src="${entry}"></script>
  </head>
  <body><div id="root"></div></body>
</html>`

const NOT_FOUND = [404, '<!DOCTYPE html><title>Page not found</title>']

// A fake Pages site: path -> [status, body], or a function returning one
// (or throwing, like fetch does on a network error).
function fakeSite(overrides = {}) {
  const files = {
    '/': [200, page(NEW)],
    [NEW]: [200, 'console.log("app")'],
    [CV_PATH]: [200, '%PDF-1.4\n% a CV'],
    '/robots.txt': [
      200,
      'User-agent: *\nAllow: /\n\nSitemap: https://clrke.github.io/sitemap.xml\n'
    ],
    '/sitemap.xml': [
      200,
      '<urlset><url><loc>https://clrke.github.io/</loc></url>' +
        '<url><loc>https://clrke.github.io/Clarke_Plumo_Resume.pdf</loc></url></urlset>'
    ],
    '/stats.json': [200, '{ "updatedAt": "2026-12-28T08:09:45.990Z" }'],
    ...overrides
  }
  return vi.fn(async (url) => {
    const file = files[new URL(url).pathname] ?? NOT_FOUND
    const [status, body] = typeof file === 'function' ? file() : file
    return new Response(body, { status })
  })
}

const check = (overrides) =>
  checkOnce({
    baseUrl: BASE,
    expected: NEW,
    fetch: fakeSite(overrides),
    token: 't'
  })

// A clock that only moves when the check waits between attempts.
function fakeClock() {
  let t = 1_000_000
  return { now: () => t, wait: async (ms) => void (t += ms) }
}

describe('findEntryScript', () => {
  it('finds the hashed module script in a built index.html', () => {
    expect(findEntryScript(page(NEW))).toBe(NEW)
    expect(
      findEntryScript(
        '<script type="module" crossorigin src="/assets/index-DVEfi3Em.js"></script>'
      )
    ).toBe('/assets/index-DVEfi3Em.js')
  })

  it('returns null when there is no module script', () => {
    expect(
      findEntryScript(
        '<script>var a</script><script type="application/ld+json">{}</script>'
      )
    ).toBeNull()
    expect(findEntryScript('<script src="/old.js"></script>')).toBeNull()
    expect(findEntryScript(undefined)).toBeNull()
  })
})

describe('checkOnce', () => {
  it('passes a healthy site and checks every file', async () => {
    const result = await check()
    expect(result.problems).toEqual([])
    expect(result.state).toBe('pass')
    expect(result.results.map((r) => r.path)).toEqual([
      '/',
      NEW,
      CV_PATH,
      '/robots.txt',
      '/sitemap.xml',
      '/stats.json'
    ])
  })

  it('fails when the CV 404s', async () => {
    const result = await check({ [CV_PATH]: NOT_FOUND })
    expect(result.state).toBe('fail')
    expect(result.problems).toEqual([`${CV_PATH}: HTTP 404`])
  })

  it('fails when the CV is served but is not a PDF', async () => {
    const result = await check({ [CV_PATH]: [200, '<!doctype html>'] })
    expect(result.problems).toEqual([
      `${CV_PATH}: is not a PDF (starts with "<!doc")`
    ])
  })

  it('fails when the JS bundle 404s or is empty', async () => {
    expect((await check({ [NEW]: NOT_FOUND })).problems).toEqual([
      `${NEW}: HTTP 404`
    ])
    expect((await check({ [NEW]: [200, ''] })).problems).toEqual([
      `${NEW}: is empty`
    ])
  })

  it('fails when robots.txt is missing or has no Sitemap line', async () => {
    expect((await check({ '/robots.txt': NOT_FOUND })).problems).toEqual([
      '/robots.txt: HTTP 404'
    ])
    expect(
      (await check({ '/robots.txt': [200, 'User-agent: *\n'] })).problems
    ).toEqual([
      '/robots.txt: has no "Sitemap: https://clrke.github.io/sitemap.xml" line'
    ])
  })

  it('fails when the sitemap is missing or does not list the CV', async () => {
    expect((await check({ '/sitemap.xml': NOT_FOUND })).problems).toEqual([
      '/sitemap.xml: HTTP 404'
    ])
    expect(
      (await check({ '/sitemap.xml': [200, '<urlset></urlset>'] })).problems
    ).toEqual([
      '/sitemap.xml: does not list https://clrke.github.io/Clarke_Plumo_Resume.pdf'
    ])
  })

  it('fails when stats.json is missing or is not JSON', async () => {
    expect((await check({ '/stats.json': NOT_FOUND })).problems).toEqual([
      '/stats.json: HTTP 404'
    ])
    const [problem] = (await check({ '/stats.json': [200, '<html>'] })).problems
    expect(problem).toMatch(/^\/stats\.json: is not valid JSON/)
  })

  it('fails when the page has lost its title', async () => {
    const result = await check({ '/': [200, page(NEW, 'Vite App')] })
    expect(result.problems).toEqual([`/: has no <title>${TITLE}</title>`])
  })

  it('fails when the page itself is down', async () => {
    const result = await check({ '/': [503, 'unavailable'] })
    expect(result.state).toBe('fail')
    expect(result.problems).toEqual(['/: HTTP 503'])
  })

  it('treats a network error as a failed check', async () => {
    const result = await check({
      '/robots.txt': () => {
        throw new TypeError('fetch failed', { cause: new Error('ECONNRESET') })
      }
    })
    expect(result.problems).toEqual([
      '/robots.txt: request failed (ECONNRESET)'
    ])
  })

  it('judges nothing while the live page still loads the old bundle', async () => {
    const fetch = fakeSite({ '/': [200, page(OLD)], [CV_PATH]: NOT_FOUND })
    const result = await checkOnce({
      baseUrl: BASE,
      expected: NEW,
      fetch,
      token: 't'
    })
    expect(result).toMatchObject({ state: 'stale', live: OLD, problems: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('smokeCheck', () => {
  it('waits for the new deploy to go live, then passes', async () => {
    let homeVisits = 0
    const fetch = fakeSite({
      '/': () => [200, page(++homeVisits < 3 ? OLD : NEW)]
    })
    const log = vi.fn()
    const result = await smokeCheck({
      baseUrl: BASE,
      expected: NEW,
      fetch,
      log,
      ...fakeClock()
    })
    expect(result).toMatchObject({ ok: true, attempts: 3, problems: [] })
    const lines = log.mock.calls.map(([line]) => line)
    expect(lines[1]).toBe(
      `attempt 1 (0s): live page loads ${OLD}, not the new build yet`
    )
    expect(lines).toContain('attempt 3 (20s): all checks passed')
  })

  it('busts caches with a fresh query string on every attempt', async () => {
    let homeVisits = 0
    const fetch = fakeSite({
      '/': () => [200, page(++homeVisits < 2 ? OLD : NEW)]
    })
    await smokeCheck({
      baseUrl: BASE,
      expected: NEW,
      fetch,
      log: () => {},
      ...fakeClock()
    })
    const urls = fetch.mock.calls.map(([url]) => new URL(url))
    expect(urls).toHaveLength(7)
    for (const url of urls) expect(url.searchParams.get('smoke')).toBeTruthy()
    const homes = urls.filter((u) => u.pathname === '/').map((u) => u.href)
    expect(new Set(homes).size).toBe(2)
  })

  it('gives up after the timeout when the new deploy never shows', async () => {
    const result = await smokeCheck({
      baseUrl: BASE,
      expected: NEW,
      fetch: fakeSite({ '/': [200, page(OLD)] }),
      log: () => {},
      timeoutMs: 60_000,
      intervalMs: 10_000,
      ...fakeClock()
    })
    expect(result.ok).toBe(false)
    expect(result.attempts).toBe(7)
    expect(result.problems).toEqual([
      `after 60s the live page still loads ${OLD}, not ${NEW}`
    ])
  })

  it('retries a failing check, then reports it at the timeout', async () => {
    const fetch = fakeSite({ [CV_PATH]: NOT_FOUND })
    const result = await smokeCheck({
      baseUrl: BASE,
      expected: NEW,
      fetch,
      log: () => {},
      timeoutMs: 30_000,
      intervalMs: 10_000,
      ...fakeClock()
    })
    expect(result).toMatchObject({
      ok: false,
      attempts: 4,
      problems: [`${CV_PATH}: HTTP 404`]
    })
  })

  it('recovers from a transient error', async () => {
    let cvVisits = 0
    const fetch = fakeSite({
      [CV_PATH]: () =>
        ++cvVisits < 2 ? [502, 'bad gateway'] : [200, '%PDF-1.7']
    })
    const result = await smokeCheck({
      baseUrl: BASE,
      expected: NEW,
      fetch,
      log: () => {},
      ...fakeClock()
    })
    expect(result).toMatchObject({ ok: true, attempts: 2 })
  })
})
