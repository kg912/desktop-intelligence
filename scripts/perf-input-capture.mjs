#!/usr/bin/env node
/**
 * perf-input-capture.mjs — composer checks C1, C2, C4, C5, C6 (specs/INPUT_BOX_SPEC.html §10)
 * against a running app on CDP. Zero dependencies (Node global fetch + WebSocket).
 *
 *   CDP_PORT=9222 node scripts/perf-input-capture.mjs <mode> [options]
 *
 *   typing  --prefill N [--keys 30] [--throttle 2] [--code 1]   C1 (N=4000), C6 (N=12000)
 *           --code 1 ends the prefill in an unclosed ~40-line ts fence (blank lines, a block comment and a
 *           1,500-char minified line), so the keys are typed inside syntax-coloured code (phase 2b).
 *   paste   --lines 5000 [--keys 10] [--throttle 2]  C5: paste, then type
 *   idle    [--secs 10]                              C2: trace the idle, focused, empty field
 *   commits [--keys 30] [--prefill N] [--code 1]     C4: React commits per component (dev build only)
 *
 * Keystroke cost = main-thread work the key causes, without the idle wait for vsync:
 *   (keydown start → end of the input event task) + (start of the next frame → end of that frame's
 *   style/layout/paint, seen by a MessageChannel task posted from the first rAF callback).
 * The rAF probe is registered in a capturing keydown listener, so it runs before any rAF the app
 * schedules for the same key (e.g. the textarea auto-resize) and that work is counted.
 * Each key is sent as CDP keyDown(text) + keyUp, 60 ms apart, so frames never overlap.
 */

const PORT = process.env.CDP_PORT || '9222'
const [mode, ...rest] = process.argv.slice(2)
const opt = (k, d) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? Number(rest[i + 1]) : d }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect() {
  for (let i = 0; i < 30; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page' && /^(http:\/\/localhost:\d+\/|file:\/\/)/.test(t.url) && !t.url.includes('print='))
      if (page) return session(page.webSocketDebuggerUrl)
    } catch { /* not up yet */ }
    await sleep(1000)
  }
  throw new Error(`no app page on :${PORT}`)
}

function session(url) {
  const ws = new WebSocket(url)
  let id = 0
  const pending = new Map(), listeners = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result) }
    else if (m.method) (listeners.get(m.method) ?? []).forEach((f) => f(m.params))
  }
  return new Promise((resolve) => {
    ws.onopen = () => resolve({
      send: (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })) }),
      on: (ev, f) => { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(f) },
      close: () => ws.close(),
    })
  })
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}

// Deterministic markdown-ish text: headings, bold, code, links, lists, a fence, skill-like tokens.
function sampleText(n) {
  const parts = [
    '# Release notes draft', '', 'Please tighten this **intro** and keep *tone* neutral. See [the spec](https://example.com/spec).', '',
    '- keep `version` pinned', '- drop the old section', '> quoted line from the ticket', '', '```ts', 'const x: number = 1', '```', '',
    'Then run /weekly-report on it and compare with /usr/local/bin output, plain prose that wraps across the width of the box.',
  ]
  let s = ''
  while (s.length < n) s += parts.join('\n') + '\n'
  return s.slice(0, n)
}

// ~40 lines of TypeScript with blank lines, a block comment and a 1,500-char minified line; left unclosed.
function codeBlock() {
  const body = [
    '/* Release helper', ' * spans lines', ' */', 'import { readFileSync } from "node:fs"', '',
    'export async function load(path: string): Promise<number> {', '  const raw = readFileSync(path, "utf8") // read', '  if (!raw) return 0', '',
    '  return JSON.parse(raw).count ?? null', '}', '',
  ]
  let min = 'const m={'
  for (let i = 0; min.length < 1_480; i++) min += `k${i}:"v${i}",n${i}:${i},f${i}:()=>g(${i}),`
  body.push(min.slice(0, 1_499) + '}')
  while (body.length < 40) body.push(`const v${body.length} = fn${body.length}('s', ${body.length}) /* c */`, '')
  return '```ts\n' + body.join('\n') + '\n'
}
const prefillText = (n) => {
  if (!opt('code', 0)) return sampleText(n)
  const code = codeBlock()
  return sampleText(Math.max(0, n - code.length - 1)) + '\n' + code
}

// Puts text into the composer the way a user edit would (native setter + input event), focuses it, caret at end.
const SET_TEXT = `(text) => {
  const ta = document.querySelector('textarea')
  if (!ta) throw new Error('no textarea')
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  set.call(ta, text)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  ta.focus(); ta.setSelectionRange(text.length, text.length)
  return ta.value.length
}`

const PROBE = `(() => {
  const ks = window.__ks = { rec: [], cur: null }
  window.addEventListener('keydown', () => {
    const r = { t0: performance.now() }; ks.cur = r
    requestAnimationFrame(() => {
      r.t2 = performance.now()
      const ch = new MessageChannel()
      ch.port1.onmessage = () => { r.t3 = performance.now(); ks.rec.push(r) }
      ch.port2.postMessage(0)
    })
  }, true)
  document.addEventListener('input', () => {
    const r = ks.cur; if (!r) return
    r.t1 = performance.now(); queueMicrotask(() => { r.t1 = performance.now() })
  })
  return true
})()`

const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100)

async function typeKeys(cdp, n) {
  const letters = 'the quick brown fox jumps over a lazy dog '
  for (let i = 0; i < n; i++) {
    const ch = letters[i % letters.length]
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    await sleep(60)
  }
  await sleep(200)
  const rec = await evaluate(cdp, 'window.__ks.rec.splice(0)')
  const cost = rec.filter((r) => r.t1 != null).map((r) => (r.t1 - r.t0) + (r.t3 - r.t2))
  const toFrame = rec.map((r) => r.t3 - r.t0)
  return { keys: rec.length, costMedian: r2(q(cost, 0.5)), costP95: r2(q(cost, 0.95)), costMax: r2(Math.max(...cost)), toFrameMedian: r2(q(toFrame, 0.5)), toFrameP95: r2(q(toFrame, 0.95)) }
}

async function prep(cdp) {
  await cdp.send('Runtime.enable')
  const throttle = opt('throttle', 0)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle || 1 })
  await evaluate(cdp, PROBE)
  return throttle || 1
}

const modes = {
  async typing(cdp) {
    const throttle = await prep(cdp)
    const prefill = opt('prefill', 0)
    await evaluate(cdp, `(${SET_TEXT})(${JSON.stringify(prefillText(prefill))})`)
    await sleep(400)
    const res = await typeKeys(cdp, opt('keys', 30))
    const state = await evaluate(cdp, `(() => { const m = document.querySelector('[data-ie-mirror]'); const w = m && m.parentElement; return { mirror: !!m, tier: w ? w.getAttribute('data-ie-tier') : null } })()`)
    await evaluate(cdp, `(${SET_TEXT})('')`)
    return { mode: 'typing', prefill, code: !!opt('code', 0), throttle, ...state, ...res }
  },

  async paste(cdp) {
    const throttle = await prep(cdp)
    const lines = opt('lines', 5000)
    await evaluate(cdp, `(${SET_TEXT})('')`)
    const text = Array.from({ length: lines }, (_, i) => `2026-11-17T01:${String(i % 60).padStart(2, '0')}:12Z INFO request id=${1000 + i} status=200 ms=${20 + (i % 90)}`).join('\n')
    const pasteMs = await evaluate(cdp, `(() => {
      const ta = document.querySelector('textarea'); ta.focus()
      const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)})
      const t = performance.now()
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      const handled = !ta.dispatchEvent(ev)
      // A paste the app does not take is inserted the way the browser would.
      if (!handled) { ta.setRangeText(dt.getData('text/plain'), ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })) }
      return { ms: performance.now() - t, handled, fieldChars: ta.value.length }
    })()`)
    await sleep(500)
    const res = await typeKeys(cdp, opt('keys', 10))
    const cards = await evaluate(cdp, `document.querySelectorAll('[data-snippet-card]').length`)
    return { mode: 'paste', lines, throttle, paste: { ...pasteMs, ms: r2(pasteMs.ms) }, cards, ...res }
  },

  async idle(cdp) {
    await cdp.send('Runtime.enable')
    await evaluate(cdp, `(${SET_TEXT})('')`)
    await sleep(1000)
    const events = []
    cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value))
    await cdp.send('Tracing.start', { traceConfig: { recordMode: 'recordContinuously', includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'toplevel', 'blink', 'cc'] }, transferMode: 'ReportEvents' })
    await sleep(opt('secs', 10) * 1000)
    await new Promise((res) => { cdp.on('Tracing.tracingComplete', res); cdp.send('Tracing.end') })
    const th = {}
    for (const e of events) if (e.name === 'thread_name') th[e.args.name] ??= [e.pid, e.tid]
    // The app's own renderer main thread: the CrRendererMain with the most events.
    const mains = events.filter((e) => e.name === 'thread_name' && e.args.name === 'CrRendererMain').map((e) => [e.pid, e.tid])
    const onT = (e, [p, t]) => e.pid === p && e.tid === t
    const main = mains.sort((a, b) => events.filter((e) => onT(e, b)).length - events.filter((e) => onT(e, a)).length)[0]
    const mine = events.filter((e) => main && onT(e, main))
    const count = (n) => mine.filter((e) => e.name === n && (e.ph === 'X' || e.ph === 'B' || e.ph === 'I' || e.ph === 'i')).length
    const tasks = mine.filter((e) => e.ph === 'X' && (e.name === 'ThreadControllerImpl::RunTask' || e.name === 'RunTask') && e.dur)
    return {
      mode: 'idle', secs: opt('secs', 10),
      fireAnimationFrame: count('FireAnimationFrame'), requestAnimationFrame: count('RequestAnimationFrame'),
      updateLayoutTree: count('UpdateLayoutTree'), layout: count('Layout'), paint: count('Paint'),
      tasks: tasks.length, busyMs: r2(tasks.reduce((s, e) => s + e.dur, 0) / 1000), longTasks: tasks.filter((e) => e.dur > 50_000).length,
    }
  },

  async commits(cdp) {
    await cdp.send('Runtime.enable'); await cdp.send('Page.enable')
    // A fake React DevTools hook; counts components that actually rendered in each commit.
    // Subtrees React bailed out of (child === alternate.child) are skipped: their flags are stale.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__commits = { on: false, counts: {}, roots: 0 }
      const nameOf = (f) => { const t = f.elementType || f.type; return (t && (t.displayName || t.name || (t.type && (t.type.displayName || t.type.name)))) || null }
      const walk = (f, out) => {
        while (f) {
          if ((f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 15) && (f.flags & 1)) { const n = nameOf(f); if (n) out[n] = (out[n] || 0) + 1 }
          if (f.child && !(f.alternate && f.alternate.child === f.child)) walk(f.child, out)
          f = f.sibling
        }
      }
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject() { return 1 }, checkDCE() {},
        onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
        onCommitFiberRoot(_id, root) { const c = window.__commits; if (!c.on) return; c.roots++; walk(root.current.child, c.counts) } }
    ` })
    await cdp.send('Page.reload')
    await sleep(6000)
    await evaluate(cdp, PROBE)
    await evaluate(cdp, `(${SET_TEXT})(${JSON.stringify(prefillText(opt('prefill', 0)))})`)
    await sleep(500)
    await evaluate(cdp, `window.__commits.on = true`)
    await typeKeys(cdp, opt('keys', 30))
    const c = await evaluate(cdp, `(() => { window.__commits.on = false; return window.__commits })()`)
    await evaluate(cdp, `(${SET_TEXT})('')`)
    return { mode: 'commits', keys: opt('keys', 30), commits: c.roots, components: c.counts }
  },
}

const run = modes[mode]
if (!run) { console.error(`usage: perf-input-capture.mjs <${Object.keys(modes).join('|')}> [options]`); process.exit(2) }
const cdp = await connect()
try { console.log(JSON.stringify(await run(cdp))) } finally {
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
  cdp.close()
}
