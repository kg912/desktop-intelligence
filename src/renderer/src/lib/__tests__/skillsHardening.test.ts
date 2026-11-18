// @vitest-environment jsdom
// SKILLS spec §10 app-side hardening: the renderer CSP that blocks remote images and inline script stays pinned, and
// ```svg markup is stripped of scripts, handlers, embeds and external references (but still renders).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sanitizeSvg } from '../sanitizeSvg'

describe('renderer CSP (pinned)', () => {
  const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8')
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)![1]
  const dir = (name: string) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(name + ' '))
  it("img-src allows only the app, data: and blob: (no remote images)", () => {
    expect(dir('img-src')).toBe("img-src 'self' data: blob:")
  })
  it('script-src has no unsafe-inline or unsafe-eval (SVG/markdown handlers cannot run)', () => {
    expect(dir('script-src')).toBe("script-src 'self'")
  })
  it('connect-src stays self-only', () => {
    expect(dir('connect-src')).toBe("connect-src 'self'")
  })
})

describe('sanitizeSvg', () => {
  it('keeps drawing markup', () => {
    const svg = '<svg viewBox="0 0 10 10" width="100%"><rect x="1" y="1" width="5" height="5" fill="currentColor"/><use href="#a"/></svg>'
    expect(sanitizeSvg(svg)).toBe('<svg viewBox="0 0 10 10" width="100%"><rect x="1" y="1" width="5" height="5" fill="currentColor"></rect><use href="#a"></use></svg>')
  })
  it('drops scripts, foreignObject, embeds, handlers and external references', () => {
    const out = sanitizeSvg(`<svg onload="alert(1)"><script>fetch('https://x.example')</script>
      <foreignObject><img src="https://x.example/p.png"></foreignObject>
      <image href="https://x.example/?d=secret"/><image xlink:href="data:image/png;base64,AAAA"/>
      <a href="javascript:alert(1)"><text>t</text></a>
      <rect style="fill:url(https://x.example/f)" onclick="x()"/><style>@import url(https://x.example/s.css);</style></svg>`)
    expect(out).not.toMatch(/script|foreignobject|onload|onclick|https:|javascript:|@import/i)
    expect(out).toContain('data:image/png;base64,AAAA')
    expect(out).toContain('<text>t</text>')
  })
  it('no <svg> → empty (nothing is injected)', () => {
    expect(sanitizeSvg('<div onclick="x()">hi</div>')).toBe('')
  })
})
