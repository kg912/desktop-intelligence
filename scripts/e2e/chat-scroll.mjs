#!/usr/bin/env node
/**
 * chat-scroll.mjs — specs/chat-renderer-rebuild.md section 6, Phase 0: the chat list's scroll, frame and layout checks,
 * measured in the app's own Electron (its Chromium and the app's CSS) over CDP. The page is the chat gallery
 * (src/renderer/chatGallery.html: the real ChatArea fed by src/renderer/src/gallery/chatFixtures.ts), served by
 * `vite --config vite.preview.config.ts`. Zero dependencies (Node's fetch and WebSocket). Style of shell-motion.mjs.
 *
 *   node scripts/e2e/chat-scroll.mjs                    → JSON with every measurement and pass/fail; exit 1 on a fail
 *   node scripts/e2e/chat-scroll.mjs --parity           → also compare the layout fingerprint with the baseline (1 px;
 *                                                         anchors the reader can see: a collapsed body's clipped content
 *                                                         is not one)
 *   node scripts/e2e/chat-scroll.mjs --write-baseline   → write chat-scroll.baseline.json (results and fingerprint)
 *   node scripts/e2e/chat-scroll.mjs --parity --dump f  → also write every result, fingerprint included, to f
 *
 * Checks: 1 sweep (static after a warm-up pass; while streaming from a cold open, and warm, reported): no frame where the content moved by other than the scroll delta;
 * 2 frames over 50 ms during the sweep; 3 expand a shell group, a child, a single block: p95 ≤ 20 ms, none > 34 ms;
 * 4 remount: heights and thinking labels identical after scrolling away and back; 5 mounted rows under the bound in
 * src/renderer/src/lib/estimateRowSize.ts; 6 --parity: positions and sizes at 860 px equal the baseline within 1 px.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const BASELINE = join(HERE, 'chat-scroll.baseline.json')
const BASE_URL = 'http://localhost:5174/chatGallery.html'
const PORT = 9334
const WIDTH = 860
const argv = process.argv.slice(2)
const args = new Set(argv)
const dumpTo = argv.includes('--dump') ? argv[argv.indexOf('--dump') + 1] : null
/** --only a,b: run only these checks (sweep, rows, remount, expand, stream, parity), for iterating on one. */
const only = argv.includes('--only') ? new Set(argv[argv.indexOf('--only') + 1].split(',')) : null
const run = (name) => !only || only.has(name)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The bound on mounted rows (estimateRowSize.ts MAX_MOUNTED_ROWS); before the rebuild there is none, so Infinity. */
function rowBound() {
  const f = join(ROOT, 'src/renderer/src/lib/estimateRowSize.ts')
  if (!existsSync(f)) return Infinity
  const m = /export const MAX_MOUNTED_ROWS\s*=\s*(\d+)/.exec(readFileSync(f, 'utf8'))
  return m ? Number(m[1]) : Infinity
}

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
  const r = await cdp.send('Runtime.evaluate', { expression: `(async () => { ${HELPERS}; ${expression} })()`, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}

// In-page helpers. A "row" is a [data-row-key] element (the rebuild) or a [data-index] element (the old virtualizer).
const HELPERS = `
  const sc = () => document.querySelector('[data-testid="chat-scroll"]')
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()))
  const settle = async (n = 6) => { for (let i = 0; i < n; i++) await raf() }
  const rows = () => document.querySelectorAll('[data-row-key], [data-index]')
  /** Scroll top to bottom until find() returns an element (rows are windowed: it may not be mounted yet). */
  const seek = async (find) => { const s = sc(); let el = find(); for (let y = 0; !el && y <= s.scrollHeight; y += Math.round(s.clientHeight / 2)) { s.scrollTop = y; await settle(4); el = find() } return el }
  /** Per frame: scrollTop and the top of a reference element (whatever sits at the scroller's centre). */
  window.__startRec = () => {
    const s = sc(); const r = s.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2
    const rec = { frames: [], on: true }
    let prev = null
    const step = (t) => {
      if (!rec.on) return
      const st = s.scrollTop
      let moved = null
      if (prev && prev.el.isConnected) moved = prev.top - prev.el.getBoundingClientRect().top
      const hit = document.elementFromPoint(cx, cy)
      const el = hit && hit !== s && s.contains(hit) ? hit : null
      rec.frames.push({ t, st, sh: s.scrollHeight, dSt: prev ? st - prev.st : 0, moved, rows: rows().length, ref: prev && prev.el.isConnected ? (prev.el.closest('[data-row-key]')?.dataset.rowKey ?? prev.el.tagName) : null })
      prev = { el: el ?? { isConnected: false }, top: el ? el.getBoundingClientRect().top : 0, st }
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
    window.__rec = rec
  }
  window.__stopRec = () => { const rec = window.__rec; rec.on = false
    const f = rec.frames.slice(1)
    const jumps = f.filter((x) => x.moved !== null && Math.abs(x.moved - x.dSt) > 1)
    const gaps = f.map((x, i) => x.t - rec.frames[i].t)
    return { frames: f.length, jumpFrames: jumps.length, jumps: jumps.slice(0, 12).map((x) => ({ t: Math.round(x.t), dSt: Math.round(x.dSt), moved: Math.round(x.moved), sh: x.sh, ref: x.ref })),
      over50: gaps.filter((g) => g > 50).length, over33: gaps.filter((g) => g >= 33).length, maxGapMs: Math.round(Math.max(0, ...gaps)), maxRows: Math.max(0, ...f.map((x) => x.rows)) } }
`

/** Wheel the scroller in fixed steps until it stops moving (down, then up). */
async function sweep(cdp, dir, maxSteps = 2000, stepPx = 80) {
  const box = await evaluate(cdp, `const r = sc().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`)
  let still = 0, last = -1
  for (let i = 0; i < maxSteps && still < 8; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: dir * stepPx })
    await sleep(16)
    if (i % 4 === 3) {
      const st = await evaluate(cdp, `return sc().scrollTop`)
      still = Math.abs(st - last) < 1 ? still + 1 : 0
      last = st
    }
  }
}

/** Every anchor's position and size relative to the list, collected over the whole list (rows are windowed). */
const FINGERPRINT = `
  const s = sc(); const out = new Map()
  const kinds = {
    node: () => [...s.querySelectorAll('div')].filter((d) => d.style.width === '16px' && d.style.height === '16px' && d.style.borderRadius === '50%'),
    button: () => s.querySelectorAll('button'),
    label: () => s.querySelectorAll('button span'),
    chip: () => s.querySelectorAll('[data-testid="shell-status"], [data-testid="merged-search-counts"]'),
    md: () => s.querySelectorAll('.prose-chat :is(h1, h2, h3, p, ul, ol, pre, table, blockquote)'),
    chart: () => s.querySelectorAll('.diagram-block, img[alt="matplotlib chart"], .echarts-for-react, [data-testid="echarts-poster"]'),
    shell: () => s.querySelectorAll('[data-testid="shell-block"], [data-testid="shell-group"]'),
    user: () => s.querySelectorAll('.prose-user'),
  }
  /** Seen by the reader: not inside a fully transparent ancestor, nor clipped away by an overflow-hidden one. */
  const visible = (el, r) => { for (let a = el.parentElement; a && a !== s; a = a.parentElement) { const cs = getComputedStyle(a)
      if (Number(cs.opacity) === 0) return false
      if (cs.overflow !== 'visible' || cs.contain.includes('paint')) { const b = a.getBoundingClientRect(); if (r.bottom <= b.top + 0.5 || r.top >= b.bottom - 0.5) return false } }
    return true }
  const collect = () => { const o = s.getBoundingClientRect()
    for (const [k, q] of Object.entries(kinds)) for (const el of q()) { const r = el.getBoundingClientRect(); if ((!r.width && !r.height) || !visible(el, r)) continue
      const v = [r.left - o.left, r.top - o.top + s.scrollTop, r.width, r.height].map((n) => Math.round(n * 10) / 10)
      out.set(k + ':' + Math.round(v[1]) + ':' + Math.round(v[0]) + ':' + Math.round(v[2]), [k, ...v]) } }
  s.scrollTop = 0; await settle(10)
  for (let y = 0; ; y += Math.round(s.clientHeight / 2)) { s.scrollTop = y; await settle(4); await new Promise((r) => setTimeout(r, 30)); await settle(2); collect(); if (y >= s.scrollHeight - s.clientHeight) break }
  return [...out.values()].sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0].localeCompare(b[0]))
`

/**
 * Layout parity. x, width and height must match within 1 px. y is compared locally: going down the page (all anchor
 * kinds together), each anchor's drift (its y now minus its y in the baseline) may differ from the previous anchor's
 * by at most 1 px. Absolute y
 * cannot be compared over a long list: the old virtualizer placed each message at the sum of Math.round()ed heights
 * (@tanstack/virtual-core measureElement), so its positions carry up to 0.5 px of rounding per message above; the
 * rebuilt list is plain flow layout. maxDrift reports the absolute difference at the end.
 */
function compareFingerprints(base, now) {
  const by = (fp) => { const m = {}; for (const [k, ...v] of fp) (m[k] ??= []).push(v); return m }
  const a = by(base), b = by(now), diffs = [], pairs = []
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? [], y = b[k] ?? []
    if (x.length !== y.length) diffs.push({ kind: k, count: [x.length, y.length] })
    for (let i = 0; i < Math.min(x.length, y.length); i++) pairs.push({ kind: k, i, base: x[i], now: y[i] })
  }
  // In baseline order down the page, all kinds together: each anchor's drift against the one above it.
  pairs.sort((p, q) => p.base[1] - q.base[1] || p.base[0] - q.base[0])
  let prev = 0, maxDrift = 0
  for (const p of pairs) {
    const drift = p.now[1] - p.base[1]
    maxDrift = Math.max(maxDrift, Math.abs(drift))
    const d = Math.max(Math.abs(p.now[0] - p.base[0]), Math.abs(p.now[2] - p.base[2]), Math.abs(p.now[3] - p.base[3]), Math.abs(drift - prev))
    prev = drift
    if (d > 1) diffs.push({ kind: p.kind, i: p.i, base: p.base, now: p.now, d: Math.round(d * 10) / 10 })
  }
  return { diffs: diffs.slice(0, 20), maxDrift: Math.round(maxDrift * 10) / 10 }
}

async function main() {
  const vite = spawn('npx', ['vite', '--config', 'vite.preview.config.ts'], { cwd: ROOT, stdio: 'ignore', detached: true })
  const dir = mkdtempSync(join(tmpdir(), 'di-chat-scroll-'))
  writeFileSync(join(dir, 'main.js'), `const { app, BrowserWindow } = require('electron')
app.commandLine.appendSwitch('remote-debugging-port', '${PORT}')
app.whenReady().then(() => { const w = new BrowserWindow({ width: ${WIDTH + 40}, height: 900, useContentSize: true, show: true, backgroundColor: '#0f0f0f' }); w.loadURL('${BASE_URL}?w=${WIDTH}') })`)
  writeFileSync(join(dir, 'package.json'), '{"name":"di-chat-scroll","main":"main.js"}')
  let electron
  const results = {}
  try {
    await waitFor(async () => (await fetch(BASE_URL)).ok)
    electron = spawn(join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [dir, `--user-data-dir=${join(dir, 'profile')}`], { stdio: 'ignore', detached: true })
    const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && t.url.startsWith(BASE_URL)))
    const cdp = await connect(target.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    const load = async (query) => {
      await cdp.send('Page.navigate', { url: `${BASE_URL}?w=${WIDTH}${query}` })
      await waitFor(async () => evaluate(cdp, `return !!sc() && rows().length > 0`))
      await sleep(1500)
    }

    // Warm-up pass: every row measured once and every chart rendered, as a reader would have seen the chat before.
    await load('')
    if (run('sweep') || run('rows') || run('remount') || run('expand')) { await sweep(cdp, 1); await sweep(cdp, -1); await sleep(800) }

    // 1 and 2: the static sweep, down then up.
    if (run('sweep')) {
      await evaluate(cdp, `window.__startRec()`)
      await sweep(cdp, 1); await sweep(cdp, -1)
      results.sweep = await evaluate(cdp, `return window.__stopRec()`)
    }

    // 5: mounted rows at the top, the middle and the bottom.
    if (run('rows')) results.rows = await evaluate(cdp, `const s = sc(); const n = []
      for (const f of [0, 0.5, 1]) { s.scrollTop = f * (s.scrollHeight - s.clientHeight); await settle(8); n.push(rows().length) } return { counts: n, max: Math.max(...n) }`)

    // 4: remount. Scroll to the tall turn, record row heights and thinking labels, scroll away and back, compare.
    if (run('remount')) results.remount = await evaluate(cdp, `const s = sc()
      const tall = () => [...s.querySelectorAll('[data-testid="shell-group"]')][0]
      await seek(tall)
      tall().scrollIntoView({ block: 'center' }); await settle(10); await new Promise((r) => setTimeout(r, 300))
      const at = s.scrollTop
      const snap = () => ({ heights: [...rows()].map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10), labels: [...s.querySelectorAll('button span')].map((x) => x.textContent).filter((t) => /^(Thought|Reasoning)/.test(t)), tallTop: Math.round(tall()?.getBoundingClientRect().top ?? -1) })
      const before = snap()
      s.scrollTop = 0; await settle(10); await new Promise((r) => setTimeout(r, 300))
      s.scrollTop = at; await settle(10); await new Promise((r) => setTimeout(r, 300))
      const after = snap()
      return { same: JSON.stringify(before) === JSON.stringify(after), before, after }`)

    // 3: expand a nested shell group then a child, and a single-block group; per-frame times.
    if (run('expand')) results.expand = await evaluate(cdp, `const s = sc()
      const measure = async (click) => { const t = []; let last = performance.now(); let on = true
        const step = (now) => { t.push(now - last); last = now; if (on) requestAnimationFrame(step) }; requestAnimationFrame(step)
        await raf(); click(); await new Promise((r) => setTimeout(r, 600)); on = false
        const sorted = [...t].sort((a, b) => a - b); return { frames: t.length, p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10, max: Math.round(sorted[sorted.length - 1] * 10) / 10 } }
      const group = await seek(() => [...s.querySelectorAll('[data-testid="shell-group"]')][0])
      group.scrollIntoView({ block: 'start' }); await settle(10)
      const g = await measure(() => group.querySelector('[data-testid="shell-group-toggle"]').click())
      const child = group.querySelector('[data-testid="shell-header"]')
      const c = await measure(() => child.click())
      const solo = await seek(() => [...s.querySelectorAll('[data-testid="shell-block"]')].find((b) => !b.closest('[data-testid="shell-group"]')))
      solo.scrollIntoView({ block: 'start' }); await settle(10)
      const one = await measure(() => solo.querySelector('[data-testid="shell-header"]').click())
      return { group: g, child: c, single: one }`)

    // 1 (streaming): the tall turn streams at 60 Hz while the reader wheels up into it and back down.
    if (run('stream')) {
      // Cold (the check, and the old code's reproduction): the page opens at the bottom with the rows above never
      // measured. Warm (reported): the same after one pass up and back.
      await load('&stream=1')
      await evaluate(cdp, `sc().scrollTop = sc().scrollHeight`)
      await sleep(500)
      await evaluate(cdp, `window.__startRec()`)
      await sweep(cdp, -1, 150); await sweep(cdp, 1, 400)
      results.streamSweep = await evaluate(cdp, `return window.__stopRec()`)
      await load('&stream=1')
      await evaluate(cdp, `sc().scrollTop = sc().scrollHeight`)
      await sleep(300)
      await sweep(cdp, -1); await sweep(cdp, 1); await sleep(300)
      await evaluate(cdp, `window.__startRec()`)
      await sweep(cdp, -1, 150); await sweep(cdp, 1, 400)
      results.streamSweepWarm = await evaluate(cdp, `return window.__stopRec()`)
    }

    // 6: the layout fingerprint at 860 px (static page, after a warm-up pass).
    if ((args.has('--parity') || args.has('--write-baseline')) && run('parity')) {
      await load('')
      await sweep(cdp, 1); await sweep(cdp, -1); await sleep(800)
      results.fingerprint = await evaluate(cdp, FINGERPRINT)
    }
    cdp.close()
  } finally {
    try { process.kill(-electron?.pid, 'SIGTERM') } catch { /* gone */ }
    try { process.kill(-vite.pid, 'SIGTERM') } catch { /* gone */ }
    rmSync(dir, { recursive: true, force: true })
  }

  const bound = rowBound()
  const ex = results.expand
  const v = {}
  if (results.sweep) v.sweepNoJumps = results.sweep.jumpFrames === 0
  if (results.streamSweep) v.streamSweepNoJumps = results.streamSweep.jumpFrames === 0
  if (results.sweep || results.streamSweep) v.sweepNoFramesOver50 = [results.sweep, results.streamSweep].every((x) => !x || x.over50 === 0)
  if (ex) { v.expandP95Under20 = [ex.group, ex.child, ex.single].every((m) => m.p95 <= 20); v.expandNoneOver34 = [ex.group, ex.child, ex.single].every((m) => m.max <= 34) }
  if (results.remount) v.remountIdentical = results.remount.same
  if (results.rows || results.sweep) v.mountedRowsBounded = Math.max(results.rows?.max ?? 0, results.sweep?.maxRows ?? 0, results.streamSweep?.maxRows ?? 0) < bound
  results.verdict = v
  results.rowBound = bound
  if (args.has('--parity') && results.fingerprint) {
    const base = JSON.parse(readFileSync(BASELINE, 'utf8')).fingerprint
    results.parity = compareFingerprints(base, results.fingerprint)
    results.verdict.parityWithin1px = results.parity.diffs.length === 0
  }
  if (args.has('--write-baseline')) writeFileSync(BASELINE, JSON.stringify({ recordedAt: new Date().toISOString().slice(0, 10), width: WIDTH, ...results }, null, 1) + '\n')
  if (dumpTo) writeFileSync(dumpTo, JSON.stringify(results))
  const { fingerprint, ...printed } = results
  console.log(JSON.stringify({ ...printed, fingerprintAnchors: fingerprint?.length }, null, 2))
  process.exit(Object.values(results.verdict).every(Boolean) ? 0 : 1)
}

main().catch((e) => { console.error(e); process.exit(1) })
