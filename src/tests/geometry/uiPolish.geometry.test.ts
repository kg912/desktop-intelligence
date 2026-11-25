// Real-layout geometry checks for UI_POLISH_AND_SKILLS_FIXES_SPEC §3, §5, §6, §7, §8 (§9: jsdom cannot measure layout).
// The repo has no Playwright, so the real components are mounted on a dev-only page (src/renderer/geometry.html, served
// by vite.preview.config.ts) and measured in Electron's Chromium by scripts/geometry-runner.cjs.
//
//   npm run test:geometry
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'child_process'
import { resolve } from 'path'
import { createRequire } from 'module'
import { createServer, type ViteDevServer } from 'vite'

const ROOT = resolve(__dirname, '../../..')
const electron = createRequire(import.meta.url)('electron') as unknown as string
let server: ViteDevServer
let url = ''

/** Runs window.__geometry calls in one Electron process and returns their results in order. */
function measure(calls: Array<{ fn: string; args: unknown[] }>): Promise<any[]> {
  return new Promise((ok, fail) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const p = spawn(electron, [resolve(ROOT, 'scripts/geometry-runner.cjs'), url, JSON.stringify(calls)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    const timer = setTimeout(() => { p.kill('SIGKILL'); fail(new Error(`geometry runner timed out\n${err}`)) }, 170_000)
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('exit', (code) => {
      clearTimeout(timer)
      const line = out.split('\n').find((l) => l.startsWith('GEOMETRY_RESULT '))
      if (code !== 0 || !line) return fail(new Error(`geometry runner exited ${code}\n${err}`))
      ok(JSON.parse(line.slice('GEOMETRY_RESULT '.length)))
    })
  })
}

beforeAll(async () => {
  server = await createServer({ configFile: resolve(ROOT, 'vite.preview.config.ts'), server: { port: 0, strictPort: false }, logLevel: 'error' })
  await server.listen()
  url = `${server.resolvedUrls!.local[0]}geometry.html`
}, 60_000)
afterAll(async () => { await server?.close() })

describe('B1 input bar helper row (§6)', () => {
  it('300 → 960 px, every search state, Bypass on and off, Thinking and Fast: no control passes the row edge', async () => {
    const [sweep] = await measure([{ fn: 'inputBarSweep', args: [] }])
    expect(sweep.length).toBe(4 * 2 * 2 * 67)
    const bad = sweep.filter((s: { over: number }) => s.over > 0.5).map((s: any) => `${s.search} bypass=${s.bypass} thinking=${s.thinking} @${s.width}px: +${s.over.toFixed(1)}px`)
    expect(bad).toEqual([])
  }, 180_000)
})

describe('B2 MTPLX offline panel (§7)', () => {
  it('"Use this" and "Save and retry" stay on one line at 300 and 480 px; the address truncates with its full text in title', async () => {
    const r = await measure([{ fn: 'mtplx', args: [300] }, { fn: 'mtplx', args: [480] }])
    for (const x of r) {
      expect([x.useThis, x.saveRetry]).toEqual([1, 1])
      expect(x.overflow).toBeLessThanOrEqual(0)
      expect(x.addressTitle).toBe('127.0.0.1:8000 · mtplx-qwen38-27b-optimized-quality')
    }
  }, 180_000)
})

describe('B3 run totals in the 248 px column (§8)', () => {
  it('the provider chip is one line, the strip does not overflow, tokens read 9.4M', async () => {
    const [r] = await measure([{ fn: 'runTotals', args: [] }])
    expect(r.label).toBe('Exa · balanced')
    expect(r.chipLines).toBe(1)
    expect(r.chipInside).toBe(true)
    expect(r.stripOverflow).toBeLessThanOrEqual(0)
    expect(r.secondLineLines).toBe(1)
    expect(r.tokens).toContain('9.4M tok')
  }, 180_000)
})

describe('A3 layer cards and A5 risk rows at Security tab widths (§3, §5)', () => {
  it('544 → 984 px Skills browser, clean / flagged with unreadable / rules only: no badge crosses a tile, no labels overlap', async () => {
    const widths = Array.from({ length: 45 }, (_, i) => 544 + i * 10)
    const states = ['clean', 'flagged', 'rulesOnly']
    const calls = widths.flatMap((w) => states.map((s) => ({ fn: 'security', args: [w, s] })))
    const r = await measure(calls)
    const bad = r.flatMap((x: { problems: string[] }, i: number) => x.problems.map((p) => `${calls[i].args.join(' ')}: ${p}`))
    expect(bad).toEqual([])
    // Three-column cards share one grid: equal widths.
    for (const x of r as Array<{ cardWidths: number[] }>) expect(new Set(x.cardWidths).size).toBe(1)
  }, 180_000)

  it('SKILL_SCREENER_ACCURACY_SPEC B: "Why this rating" collapsed on render; opened, every lead is one line and nothing leaves the tab', async () => {
    const calls = Array.from({ length: 45 }, (_, i) => ({ fn: 'security', args: [544 + i * 10, 'flagged', true] }))
    const r = await measure(calls)
    expect(r.flatMap((x: { problems: string[] }, i: number) => x.problems.map((p) => `${calls[i].args[0]}: ${p}`))).toEqual([])
  }, 180_000)
})
