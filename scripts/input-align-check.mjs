#!/usr/bin/env node
/**
 * input-align-check.mjs — caret/highlight alignment and viewport sweep for the composer
 * (specs/INPUT_BOX_SPEC.html §9) against a running app on CDP. Zero dependencies.
 *
 *   CDP_PORT=9222 node scripts/input-align-check.mjs [outDir]
 *
 * For each scenario (dock width, window size, zoom) it fills the field with wrapping text (long URL,
 * a 300-char unbroken string, CJK, emoji/ZWJ, tabs, markdown, /skill tokens), then screenshots the field
 * twice: glyphs drawn only by the mirror (highlight colours neutralised, geometry kept) and glyphs drawn
 * only by the textarea. The page decodes both screenshots and compares glyph masks; aligned layers give a
 * near-zero mismatch, a one-character drift gives a large one. Also reports page overflow, the shared
 * 14 px left edge, and (when present) the snippet tray. Zoom is emulated with device metrics
 * (CSS viewport = window / zoom, device scale × zoom), which is the same layout as ⌘+.
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.env.CDP_PORT || '9222'
const OUT = process.argv[2]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && /^(http:\/\/localhost:\d+\/|file:\/\/)/.test(t.url) && !t.url.includes('print='))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result) } }
await new Promise((r) => (ws.onopen = r))
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })) })
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value }

const TEXT = [
  '# Heading with **bold** and `code` and a link [spec](https://example.com/a/very/long/path?query=string&more=values#fragment)',
  'https://example.com/' + 'segment-'.repeat(20) + 'end',
  'x'.repeat(300),
  '中文文本测试，这是一段很长的中文句子用于检查换行是否一致。日本語のテキストも混ぜます。',
  'emoji 👩‍👩‍👧‍👦 family, flags 🇬🇧🇯🇵, skin 👍🏽 and text after them',
  '\tTabbed\tcolumns\there and *italic* and _under_ and /weekly-report then /usr/local/bin',
  '> quoted line that is long enough to wrap at narrow widths for sure, really quite long indeed',
  '- list item with **unclosed bold that runs on',
  '```ts', 'const x: number = 1 // inside a fence /not-a-command', '```',
  '',
].join('\n')

const FIELD_TEXT = process.env.ALIGN_TEXT ?? TEXT
const ONLY = process.env.ALIGN_ONLY // run one scenario by name
const SET = `(text) => { const ta = document.querySelector('textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0; return true }`

const COMPARE = `async (a, b) => {
  const load = (d) => createImageBitmap(new Blob([Uint8Array.from(atob(d), (c) => c.charCodeAt(0))], { type: 'image/png' }))
  const [ia, ib] = await Promise.all([load(a), load(b)])
  const px = (img) => { const c = new OffscreenCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data }
  const da = px(ia), db = px(ib)
  let union = 0, xor = 0
  for (let i = 0; i < da.length; i += 4) {
    const la = (da[i] + da[i + 1] + da[i + 2]) / 3 > 110, lb = (db[i] + db[i + 1] + db[i + 2]) / 3 > 110
    if (la || lb) union++
    if (la !== lb) xor++
  }
  // Per-glyph horizontal shift: column ink per line band (24 CSS px), split into ink runs, centroid difference.
  const W = ia.width, H = ia.height, band = Math.round(24 * devicePixelRatio)
  const ink = (d, x, y) => Math.max(0, (d[(y * W + x) * 4] + d[(y * W + x) * 4 + 1] + d[(y * W + x) * 4 + 2]) / 3 - 40)
  let maxShift = 0
  for (let y0 = 0; y0 < H; y0 += band) {
    const ca = new Float64Array(W), cb = new Float64Array(W)
    for (let x = 0; x < W; x++) for (let y = y0; y < Math.min(H, y0 + band); y++) { ca[x] += ink(da, x, y); cb[x] += ink(db, x, y) }
    for (let x = 0; x < W; x++) {
      if (!(ca[x] + cb[x])) continue
      let s = x, sa = 0, sb = 0, ma = 0, mb = 0
      while (x < W && ca[x] + cb[x]) { sa += ca[x]; sb += cb[x]; ma += x * ca[x]; mb += x * cb[x]; x++ }
      if (sa && sb) maxShift = Math.max(maxShift, Math.abs(ma / sa - mb / sb))
      else maxShift = Math.max(maxShift, x - s) // ink in one layer only: a whole glyph is missing or moved
    }
  }
  return { w: W, h: H, glyphPx: union, mismatchPct: union ? Math.round(xor / union * 10000) / 100 : 0, maxGlyphShiftCssPx: Math.round(maxShift / devicePixelRatio * 100) / 100 }
}`

async function shot(clip) {
  const r = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 }, captureBeyondViewport: false })
  return r.data
}

const scenarios = [
  { name: 'dock-320', win: [1280, 800], zoom: 1, dock: 320 },
  { name: 'dock-420', win: [1280, 800], zoom: 1, dock: 420 },
  { name: 'dock-760', win: [1280, 800], zoom: 1, dock: 760 },
  { name: 'dock-1000', win: [1280, 800], zoom: 1, dock: 1000 },
  { name: 'win-900x600', win: [900, 600], zoom: 1, dock: null },
  { name: 'win-900x600-zoom200', win: [900, 600], zoom: 2, dock: null },
  { name: 'win-900x600-zoom200-sidebar-closed', win: [900, 600], zoom: 2, dock: null, closeSidebar: true },
]

if (OUT) mkdirSync(OUT, { recursive: true })
await send('Runtime.enable'); await send('Page.enable')
const { result: dpr } = await send('Runtime.evaluate', { expression: 'devicePixelRatio', returnByValue: true })
const results = []
// ALIGN_SNIPPETS=1: put two cards and one oversized card (amber warning when the context size is known)
// in the tray first, through the real paste path, so the sweep covers the tray at every width.
if (process.env.ALIGN_SNIPPETS) {
  const rows = (n) => Array.from({ length: n }, (_, i) => `2026-11-17T01:${String(i % 60).padStart(2, '0')}:12Z INFO request id=${1000 + i} status=200`).join('\n')
  for (const n of [20, 480, 5000]) {
    await ev(`(() => { const ta = document.querySelector('textarea'); ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(rows(n))}); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true })()`)
  }
  await sleep(300)
}
for (const s of scenarios.filter((x) => !ONLY || x.name === ONLY)) {
  await send('Emulation.setDeviceMetricsOverride', { width: Math.round(s.win[0] / s.zoom), height: Math.round(s.win[1] / s.zoom), deviceScaleFactor: dpr.value * s.zoom, mobile: false })
  await ev(`(() => { const d = document.querySelector('.ib-cq'); d.style.width = ${s.dock ? `'${s.dock}px'` : `''`}; d.style.alignSelf = ${s.dock ? `'flex-start'` : `''`}; return true })()`)
  if (s.closeSidebar) await ev(`(() => { const b = document.querySelector('[title="Close sidebar"]'); if (b) b.click(); return !!b })()`)
  await ev(`(${SET})(${JSON.stringify(FIELD_TEXT)})`)
  await sleep(400)
  const geo = await ev(`(() => {
    const ta = document.querySelector('textarea'), m = document.querySelector('[data-ie-mirror]'), dock = document.querySelector('.ib-cq')
    const r = ta.getBoundingClientRect(), box = dock.firstElementChild.getBoundingClientRect()
    const edge = (el) => el ? Math.round((el.getBoundingClientRect().left - box.left) * 10) / 10 : null
    const helperFirst = [...dock.querySelectorAll('button')].find((b) => /Thinking|Fast/.test(b.title))
    const tray = dock.querySelector('[data-snippet-tray]')
    return {
      clip: { x: r.left, y: r.top, width: r.width, height: r.height },
      dockWidth: Math.round(dock.getBoundingClientRect().width),
      sameWidth: !m || m.clientWidth === ta.clientWidth, taH: Math.round(r.height),
      pageOverflow: document.documentElement.scrollWidth > innerWidth,
      edges: { text: edge(ta), helperToggle: edge(helperFirst), firstCard: edge(tray && tray.querySelector('[data-snippet-card]')) },
      tray: tray ? { cards: tray.querySelectorAll('[data-snippet-card]').length, warnings: [...tray.querySelectorAll('[data-snippet-card]')].filter((c) => c.textContent.includes('exceeds context')).length, cardWidth: Math.round(tray.querySelector('[data-snippet-card]')?.getBoundingClientRect().width ?? 0), scrollsX: tray.scrollWidth > tray.clientWidth, height: Math.round(tray.getBoundingClientRect().height) } : null,
      tier: m ? m.parentElement.getAttribute('data-ie-tier') : null,
    }
  })()`)
  // A: glyphs from the mirror only (highlight colours neutralised; spans and their geometry kept).
  await ev(`(() => { const st = document.createElement('style'); st.id = '__align'; st.textContent = '.ie-mirror, .ie-mirror * { color: #fff !important; background: none !important; box-shadow: none !important; text-decoration: none !important } .ie-input { caret-color: transparent !important }'; document.head.appendChild(st); return true })()`)
  await sleep(150)
  const a = await shot(geo.clip)
  // B: glyphs from the textarea only.
  await ev(`(() => { document.getElementById('__align').textContent += ' .ie-mirror { visibility: hidden !important } .ie-input { color: #fff !important }'; return true })()`)
  await sleep(150)
  const b = await shot(geo.clip)
  await ev(`document.getElementById('__align').remove()`)
  const cmp = await ev(`(${COMPARE})(${JSON.stringify(a)}, ${JSON.stringify(b)})`)
  if (OUT) {
    await sleep(100)
    const dock = await ev(`(() => { const r = document.querySelector('.ib-cq').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })()`)
    writeFileSync(join(OUT, `${s.name}.png`), Buffer.from(await shot(dock), 'base64'))
    writeFileSync(join(OUT, `${s.name}-mirror.png`), Buffer.from(a, 'base64'))
    writeFileSync(join(OUT, `${s.name}-textarea.png`), Buffer.from(b, 'base64'))
  }
  const { clip, ...rest } = geo
  results.push({ scenario: s.name, ...rest, align: cmp })
  console.log(JSON.stringify(results.at(-1)))
}
await ev(`(() => { const d = document.querySelector('.ib-cq'); d.style.width = ''; d.style.alignSelf = ''; return true })()`)
await ev(`(${SET})('')`)
await ev(`(() => { const b = document.querySelector('[title="Open sidebar"]'); if (b) b.click(); return true })()`)
await send('Emulation.clearDeviceMetricsOverride')
if (process.env.ALIGN_SNIPPETS) { await send('Page.reload'); await sleep(4000) } // drop the test cards
ws.close()
