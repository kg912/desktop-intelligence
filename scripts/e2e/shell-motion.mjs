#!/usr/bin/env node
/**
 * shell-motion.mjs — specs/agent-shell-v3.md Y21 (real half), Y19 (header height) and the section 7 motion and pane
 * budgets, measured in the app's own Electron (its Chromium and the app's CSS) over CDP. The page is the shell gallery
 * (src/renderer/shellGallery.html: the real ShellBlock, ShellPane and search block with fixed data), served by
 * `vite --config vite.preview.config.ts`. Zero dependencies (Node's fetch and WebSocket).
 *
 *   node scripts/e2e/shell-motion.mjs            → prints JSON with every measurement and pass/fail; exit 1 on a fail
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const URL = 'http://localhost:5174/shellGallery.html'
const PORT = 9333
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, ms = 60_000) {
  const end = Date.now() + ms
  for (;;) { try { const v = await fn(); if (v) return v } catch { /* not yet */ } if (Date.now() > end) throw new Error('timed out'); await sleep(250) }
}

async function connect(ws) {
  const s = new WebSocket(ws)
  await new Promise((res, rej) => { s.onopen = res; s.onerror = rej })
  let id = 0; const pending = new Map()
  s.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result) } }
  const send = (method, params = {}) => new Promise((res, rej) => { pending.set(++id, { res, rej }); s.send(JSON.stringify({ id, method, params })) })
  return { send, close: () => s.close() }
}
async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}

// In-page: sample something every animation frame from a click until it settles.
const HELPERS = `
  const frames = (until) => new Promise((res) => { const out = []; const t0 = performance.now();
    const step = (t) => { out.push(t - t0); if (t - t0 < until) requestAnimationFrame(step); else res(out) }; requestAnimationFrame(step) })
  const sample = async (read, ms = 600) => { const t0 = performance.now(); const out = [];
    await new Promise((res) => { const step = () => { const t = performance.now() - t0; out.push([t, read()]); if (t < ms) requestAnimationFrame(step); else res() }; requestAnimationFrame(step) }); return out }
  /** Time from the first sample to the last change (the animation's length as painted). */
  const settle = (s, eq = (a, b) => a === b) => { const last = s[s.length - 1][1]; let i = s.length - 1; while (i > 0 && eq(s[i - 1][1], last)) i--; return s[i][0] - s[0][0] }
  const block = (n) => document.querySelectorAll('[data-testid="shell-block"]')[n]
  const body = (n) => block(n)?.querySelector('.shell-accordion')
`

async function main() {
  const vite = spawn('npx', ['vite', '--config', 'vite.preview.config.ts'], { cwd: ROOT, stdio: 'ignore', detached: true })
  const dir = mkdtempSync(join(tmpdir(), 'di-shell-motion-'))
  writeFileSync(join(dir, 'main.js'), `const { app, BrowserWindow } = require('electron')
app.commandLine.appendSwitch('remote-debugging-port', '${PORT}')
app.whenReady().then(() => { const w = new BrowserWindow({ width: 1200, height: 900, show: true, backgroundColor: '#0f0f0f' }); w.loadURL('${URL}') })`)
  writeFileSync(join(dir, 'package.json'), '{"name":"di-shell-motion","main":"main.js"}')
  let electron
  const results = {}
  try {
    await waitFor(async () => (await fetch(URL)).ok)
    electron = spawn(join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [dir, `--user-data-dir=${join(dir, 'profile')}`], { stdio: 'ignore', detached: true })
    const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && t.url.startsWith(URL)))
    const cdp = await connect(target.webSocketDebuggerUrl)
    await waitFor(async () => evaluate(cdp, `return document.querySelectorAll('[data-testid="shell-block"]').length >= 6`))
    await sleep(500)

    // Y19: the shell header is as tall as the search block's header (within 1 px).
    results.headerHeight = await evaluate(cdp, `
      const s = [...document.querySelectorAll('[data-testid="search-sample"] button')][0].getBoundingClientRect().height
      const h = document.querySelector('[data-testid="shell-header"]').getBoundingClientRect().height
      return { search: s, shell: h, diff: Math.abs(s - h) }`)

    // Y21: expand and collapse animate height (strictly between 0 and final 100 ms after the click) over ~280 ms.
    results.expand = await evaluate(cdp, `${HELPERS}
      const hdr = block(1).querySelector('[data-testid="shell-header"]')
      hdr.click()
      const s = await sample(() => body(1)?.getBoundingClientRect().height ?? 0, 700)
      const final = s[s.length - 1][1]
      const at100 = s.find(([t]) => t >= 100)[1]
      return { final, at100, between: at100 > 0 && at100 < final, durationMs: Math.round(settle(s, (a, b) => Math.abs(a - b) < 0.5)) }`)
    results.collapse = await evaluate(cdp, `${HELPERS}
      const start = body(1).getBoundingClientRect().height
      block(1).querySelector('[data-testid="shell-header"]').click()
      const s = await sample(() => body(1)?.getBoundingClientRect().height ?? 0, 700)
      const at100 = s.find(([t]) => t >= 100)[1]
      // Settled when the body is gone or at 0 height.
      const end = s.findIndex(([, h]) => h < 0.5)
      return { start, at100, between: at100 > 0 && at100 < start, durationMs: Math.round(s[end][0] - s[0][0]) }`)

    // Pane: first frames translated and partly transparent; in ~180 ms, out ~140 ms; first paint with 30,000 characters.
    results.pane = await evaluate(cdp, `${HELPERS}
      const big = [...document.querySelectorAll('[data-testid="shell-block"]')].find((b) => b.textContent.includes('Read the build log'))
      big.querySelector('[data-testid="shell-header"]').click()
      await frames(400)
      const t0 = performance.now()
      big.querySelector('[data-testid="shell-open-pane"]').click()
      const read = () => { const p = document.querySelector('[data-testid="shell-pane"]'); if (!p) return null; const cs = getComputedStyle(p); return { o: Number(cs.opacity), tr: cs.transform } }
      const s = await sample(read, 500)
      const firstPaint = s.find(([, v]) => v)[0] + (s[0][0] - 0)
      const first = s.find(([, v]) => v)[1]
      const inMs = settle(s, (a, b) => JSON.stringify(a) === JSON.stringify(b))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      const t1 = performance.now()
      const out = await sample(() => !!document.querySelector('[data-testid="shell-pane"]'), 500)
      const goneAt = out.find(([, v]) => !v)
      return { firstFrame: first, firstTranslatedAndFaded: first.o < 1 && first.tr !== 'none', inMs: Math.round(inMs), firstPaintMs: Math.round(firstPaint), outMs: goneAt ? Math.round(goneAt[0]) : null, openedAfterMs: Math.round(performance.now() - t0) }`)

    // Reduced motion: the height is final in the first frame.
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    results.reduced = await evaluate(cdp, `${HELPERS}
      block(2).querySelector('[data-testid="shell-header"]').click()
      const s = await sample(() => body(2)?.getBoundingClientRect().height ?? 0, 400)
      const final = s[s.length - 1][1]
      const firstNonZero = s.find(([, h]) => h > 0)
      return { final, first: firstNonZero?.[1], firstFrameIsFinal: !!firstNonZero && Math.abs(firstNonZero[1] - final) < 0.5 && firstNonZero === s.find(([, h]) => h > 0) && s.indexOf(firstNonZero) <= 1 }`)
    cdp.close()

    const tol = 40
    results.verdict = {
      headerHeightWithin1px: results.headerHeight.diff <= 1,
      expandBetweenAt100: results.expand.between, expand280: Math.abs(results.expand.durationMs - 280) <= tol,
      collapseBetweenAt100: results.collapse.between, collapse280: Math.abs(results.collapse.durationMs - 280) <= tol + 20,
      paneFirstFrameMoving: results.pane.firstTranslatedAndFaded, paneIn180: Math.abs(results.pane.inMs - 180) <= tol,
      paneOut140: results.pane.outMs !== null && Math.abs(results.pane.outMs - 140) <= tol, paneFirstPaint100: results.pane.firstPaintMs <= 100,
      reducedMotionFinalFirstFrame: results.reduced.firstFrameIsFinal,
    }
  } finally {
    try { process.kill(-electron?.pid, 'SIGTERM') } catch { /* gone */ }
    try { process.kill(-vite.pid, 'SIGTERM') } catch { /* gone */ }
    rmSync(dir, { recursive: true, force: true })
  }
  console.log(JSON.stringify(results, null, 2))
  process.exit(Object.values(results.verdict).every(Boolean) ? 0 : 1)
}

main().catch((e) => { console.error(e); process.exit(1) })
