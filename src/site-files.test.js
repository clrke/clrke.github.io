// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)))

const indexHtml = read('index.html').toString()

describe('published site files', () => {
  it('ships the resume PDF in public/', () => {
    expect(
      read('public/Clarke_Plumo_Resume.pdf').subarray(0, 5).toString()
    ).toBe('%PDF-')
  })

  it('has robots.txt pointing at the sitemap', () => {
    expect(read('public/robots.txt').toString()).toContain(
      'Sitemap: https://clrke.github.io/sitemap.xml'
    )
  })

  it('lists the home page and the resume in the sitemap', () => {
    const sitemap = read('public/sitemap.xml').toString()
    expect(sitemap).toContain('<loc>https://clrke.github.io/</loc>')
    expect(sitemap).toContain(
      '<loc>https://clrke.github.io/Clarke_Plumo_Resume.pdf</loc>'
    )
  })

  it('puts the role in the page and preview titles', () => {
    // Prettier may wrap a tag over several lines, so match on whitespace.
    const meta = (attr, key) =>
      indexHtml.match(
        new RegExp(`<meta\\s+${attr}="${key}"\\s+content="([^"]*)"`)
      )?.[1]
    const role = 'Clarke Plumo - Senior Full-stack Engineer'
    expect(indexHtml).toContain(`<title>${role}</title>`)
    expect(meta('property', 'og:title')).toBe(role)
    expect(meta('name', 'twitter:title')).toBe(role)
  })

  it('has valid Person JSON-LD with the profile links', () => {
    const match = indexHtml.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
    )
    expect(match).not.toBeNull()
    const person = JSON.parse(match[1])
    expect(person['@type']).toBe('Person')
    expect(person.jobTitle).toBe('Senior Full-stack Engineer')
    expect(person.sameAs).toEqual([
      'https://github.com/clrke',
      'https://www.linkedin.com/in/clrke/',
      'https://x.com/clrkegpt'
    ])
    expect(JSON.stringify(person)).not.toMatch(/@gmail\.com|mailto:/)
  })
})

describe('HTTPS redirect in index.html', () => {
  const script = indexHtml.match(
    /<script>\s*(\/\/ GitHub Pages won't enforce HTTPS[\s\S]*?)<\/script>/
  )?.[1]

  const visit = (href) => {
    const url = new URL(href)
    const location = {
      href,
      protocol: url.protocol,
      hostname: url.hostname,
      replace: vi.fn()
    }
    new Function('location', script)(location)
    return location.replace
  }

  it('exists', () => {
    expect(script).toBeTruthy()
  })

  it('sends plain-HTTP visits to HTTPS, keeping the path and hash', () => {
    expect(visit('http://clrke.github.io/#projects')).toHaveBeenCalledWith(
      'https://clrke.github.io/#projects'
    )
  })

  it('leaves HTTPS and local development alone', () => {
    expect(visit('https://clrke.github.io/')).not.toHaveBeenCalled()
    expect(visit('http://localhost:5173/')).not.toHaveBeenCalled()
  })
})
