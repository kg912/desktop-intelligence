/// <reference types="vite/client" />
// Dev-only page for the real-layout geometry tests (src/tests/geometry, UI_POLISH_AND_SKILLS_FIXES_SPEC §9): jsdom has no
// layout, so the test serves this page with vite.preview.config.ts and loads it in Electron, which calls the functions
// on window.__geometry. They mount the real components (InputBar, ConnectionRecovery, the multi-agent run column, the
// Security tab's risk rows, layer cards and reviewer's note) at given widths and return measurements. Not part of the app.
import { createElement, type ReactElement } from 'react'
import ReactDOM from 'react-dom/client'
import { flushSync } from 'react-dom'
import '../styles/globals.css'
import '../components/settings/skillsPanel.css'
import { mockApi } from '../mocks/api.mock'
import { ModelStoreProvider } from '../store/ModelStore'
import { InputBar } from '../components/layout/InputBar'
import { ConnectionRecovery } from '../components/ConnectionRecovery'
import { MultiAgentSidebarView } from '../components/chat/MultiAgentSidebarView'
import { RiskBar } from '../components/settings/RiskBar'
import { LayerCards } from '../components/settings/LayerCards'
import { ReviewerNote } from '../components/settings/ReviewerNote'
import { WhyThisRating } from '../components/settings/WhyThisRating'
import { reduceRunEvents } from '../lib/multiAgentRunState'
import { DEFAULT_MULTI_AGENT_CONFIG, type AgentEvent } from '../../../shared/types'
import { CHECK_LABELS, type CheckCell, type LayerRun, type SkillScanView } from '../../../shared/skills'
import { webSearchLabel } from '../../../shared/webSearch'
import EVENTS_JSONL from '../../../../resources/python/tests/fixtures/runs/istanbul-3leg/events.jsonl?raw'

// ── Harness ──────────────────────────────────────────────────────────────────────────────────────────────────────

let over: Record<string, unknown> = {}
;(window as any).api = new Proxy(mockApi, { get: (t, k: string) => (k in over ? over[k] : (t as any)[k]) })

const rootEl = document.getElementById('root')!
let root: ReactDOM.Root | null = null
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Mounts el, then waits for effects and the promises they start (mock API calls) to settle. */
async function mount(el: ReactElement, settle = 60): Promise<void> {
  root?.unmount()
  root = ReactDOM.createRoot(rootEl)
  flushSync(() => root!.render(el))
  await sleep(settle)
}
const rect = (e: Element) => e.getBoundingClientRect()
/** Number of rendered lines of an element's text: distinct line bottoms of its text nodes' rects (icons ignored). */
function lines(e: Element): number {
  const tops = new Set<number>()
  const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent!.trim()) continue
    const r = document.createRange()
    r.selectNodeContents(n)
    for (const x of r.getClientRects()) if (x.width > 0) tops.add(Math.round(x.bottom))
  }
  return tops.size
}
const padR = (e: Element) => parseFloat(getComputedStyle(e).paddingRight)

// ── B1: input bar helper row ─────────────────────────────────────────────────────────────────────────────────────

const SEARCH: Record<string, Record<string, unknown>> = {
  'exa-balanced': { braveEnabled: true, webSearchProvider: 'exa', exaSearchType: 'auto', exaApiKey: 'x' },
  brave: { braveEnabled: true, webSearchProvider: 'brave', exaSearchType: 'auto', exaApiKey: '' },
  'exa-key-needed': { braveEnabled: true, webSearchProvider: 'exa', exaSearchType: 'auto', exaApiKey: '' },
  off: { braveEnabled: false, webSearchProvider: 'brave', exaSearchType: 'auto', exaApiKey: '' },
}

/** The helper row found from the search button (works on code without the data-helper-row marker too). */
const helperRow = (): HTMLElement => document.querySelector('[data-testid="search-selector"]')!.parentElement!.parentElement as HTMLElement
const leftGroup = (): HTMLElement => document.querySelector('[data-testid="search-selector"]')!.parentElement as HTMLElement

async function mountBar(search: string, bypass: boolean, thinking: boolean, width: number): Promise<void> {
  over = {
    getBackendSettings: async () => ({ ...(await mockApi.getBackendSettings()), provider: 'openrouter' }),
    mcpGetSettings: async () => ({ ...(await mockApi.mcpGetSettings()), ...SEARCH[search] }),
    setBypassPermissions: async () => {},
  }
  await mount(createElement(ModelStoreProvider, null, createElement('div', { 'data-host': '', style: { width, boxSizing: 'border-box' } }, createElement(InputBar, {}))), 120)
  const left = leftGroup()
  const btns = [...left.querySelectorAll(':scope > button')] as HTMLButtonElement[]
  // Order in the row: Thinking/Fast, Permissions, Multi-Agent, search.
  const isThinking = () => btns[0].textContent!.includes('Thinking')
  if (isThinking() !== thinking) { flushSync(() => btns[0].click()); await sleep(10) }
  if (bypass) { flushSync(() => btns[1].click()); await sleep(10) }
}

function overflowAt(width: number): { over: number; hint: boolean } {
  ;(document.querySelector('[data-host]') as HTMLElement).style.width = `${width}px`
  const row = helperRow()
  const limit = rect(row).right - padR(row)
  const hint = row.querySelector('p') as HTMLElement | null
  const kids = [...leftGroup().children, ...(hint && getComputedStyle(hint).display !== 'none' ? [hint] : [])]
  const right = Math.max(...kids.map((k) => rect(k).right))
  return { over: right - limit, hint: !!hint && getComputedStyle(hint).display !== 'none' }
}

/** Sweeps the bar's outer width 300 → 960 px in 10 px steps for every search state, Bypass on/off, Thinking/Fast. */
async function inputBarSweep(): Promise<Array<{ search: string; bypass: boolean; thinking: boolean; width: number; over: number }>> {
  const out: Array<{ search: string; bypass: boolean; thinking: boolean; width: number; over: number }> = []
  for (const search of Object.keys(SEARCH)) for (const bypass of [false, true]) for (const thinking of [true, false]) {
    await mountBar(search, bypass, thinking, 960)
    for (let w = 300; w <= 960; w += 10) out.push({ search, bypass, thinking, width: w, over: overflowAt(w).over })
  }
  return out
}

/**
 * The container (inner) width the row needs at each collapse stage, from the built buttons at full width:
 * stage 0 = everything shown; 1 = hint hidden; 2 = + Permissions label; 3 = + Thinking label; 4 = + Multi-Agent label;
 * 5 = + search label and caret. A collapsed label is out of flow, so a button loses its label and one flex gap.
 */
async function inputBarNeeds(): Promise<Array<{ search: string; bypass: boolean; thinking: boolean; needs: number[] }>> {
  const out: Array<{ search: string; bypass: boolean; thinking: boolean; needs: number[] }> = []
  for (const search of Object.keys(SEARCH)) for (const bypass of [false, true]) for (const thinking of [true, false]) {
    await mountBar(search, bypass, thinking, 1400)
    const host = document.querySelector('[data-input-box]') as HTMLElement
    const cs = getComputedStyle(host)
    const inner = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const row = helperRow()
    const left = leftGroup()
    const rowGap = parseFloat(getComputedStyle(row).columnGap)
    const leftGap = parseFloat(getComputedStyle(left).columnGap)
    const rowContent = row.clientWidth - parseFloat(getComputedStyle(row).paddingLeft) - padR(row)
    const fixed = inner - rowContent // padding and borders between the container and the row's content box
    const btns = [...left.querySelectorAll(':scope > button')] as HTMLElement[]
    const saved = (b: HTMLElement, sel: string) => [...b.querySelectorAll(sel)].reduce((n, e) => n + rect(e).width + parseFloat(getComputedStyle(b).columnGap), 0)
    const full = btns.map((b) => rect(b).width)
    const icon = btns.map((b, i) => full[i] - saved(b, i === 3 ? '.ib-label, .ib-caret' : '.ib-label'))
    const hint = row.querySelector('p') as HTMLElement
    const right = hint.parentElement as HTMLElement
    const hintW = rect(right).width
    // Collapse order by button index: Permissions (1), Thinking (0), Multi-Agent (2), search (3).
    const order = [1, 0, 2, 3]
    const needs: number[] = []
    for (let stage = 0; stage <= 5; stage++) {
      const collapsed = new Set(order.slice(0, Math.max(0, stage - 1)))
      const leftW = btns.reduce((n, _b, i) => n + (collapsed.has(i) ? icon[i] : full[i]), 0) + leftGap * (btns.length - 1)
      needs.push(Math.ceil(fixed + leftW + rowGap + (stage === 0 ? hintW : 0)))
    }
    out.push({ search, bypass, thinking, needs })
  }
  return out
}

// ── B2: MTPLX offline panel ──────────────────────────────────────────────────────────────────────────────────────

async function mtplx(width: number): Promise<{ useThis: number; saveRetry: number; overflow: number; addressTitle: string | null }> {
  over = {
    findMtplxServers: async () => [{ port: 8000, baseUrl: 'http://127.0.0.1:8000/v1', models: ['mtplx-qwen38-27b-optimized-quality'], command: 'mtplx serve', likelyMtplx: true, unsafePort: false }],
    listMtplxModels: async () => ({ models: [{ repoId: 'org/qwen38-27b-optimized-quality', sizeGb: 15 }], selected: null, error: null }),
  }
  await mount(createElement('div', { 'data-panel': '', style: { width, background: '#0f0f0f' } },
    createElement(ConnectionRecovery, { provider: 'mtplx', mtplxBaseUrl: 'http://localhost:8000/v1', daemon: null, onRetry: () => {} })), 120)
  const panel = document.querySelector('[data-panel]') as HTMLElement
  const byText = (t: string) => [...panel.querySelectorAll('button, span')].find((e) => e.textContent?.trim() === t)!
  const addr = [...panel.querySelectorAll('span')].find((e) => e.textContent?.includes('127.0.0.1:8000'))!
  return { useThis: lines(byText('Use this')), saveRetry: lines(byText('Save and retry')), overflow: panel.scrollWidth - panel.clientWidth, addressTitle: addr.getAttribute('title') }
}

// ── B3: run totals in the 248 px plan column ─────────────────────────────────────────────────────────────────────

async function runTotals(): Promise<{ label: string; chipLines: number; stripOverflow: number; chipInside: boolean; tokens: string; secondLineLines: number }> {
  const events = EVENTS_JSONL.split('\n').filter(Boolean).map((l: string) => JSON.parse(l) as AgentEvent)
  const base = reduceRunEvents(events[0].runId, events)
  const webSearch = { provider: 'exa' as const, type: 'auto' as const }
  const view = { ...base, runConfig: { ...(base.runConfig ?? {}), webSearch } as never, totals: { ...base.totals, tokens: 9_423_200 } }
  const none = () => {}
  await mount(createElement('div', { style: { width: 900, height: 700, background: '#0a0a0a' } },
    createElement(MultiAgentSidebarView, {
      view, task: 'Produce an evidence-based summary', config: DEFAULT_MULTI_AGENT_CONFIG, readOnly: true, estimate: null,
      permissionRequests: [], onRespondPermission: none, onApprove: none, onCancel: none, onAbort: none, focusAgentId: null, onSelectAgent: none, onClose: none,
    } as never)), 120)
  const strip = document.querySelector('[data-testid="run-totals"]') as HTMLElement
  const chip = strip.querySelector('[data-testid="provider-chip"]') as HTMLElement
  const group = strip.querySelector('[data-testid="run-web-search"]') as HTMLElement
  const second = group.lastElementChild as HTMLElement
  return {
    label: webSearchLabel('exa', 'auto'), chipLines: lines(chip), stripOverflow: strip.scrollWidth - strip.clientWidth,
    chipInside: rect(chip).right <= rect(strip).right - padR(strip) + 0.5, tokens: strip.textContent!, secondLineLines: lines(second),
  }
}

// ── A3 / A5 / A4: Security tab pieces at real widths ─────────────────────────────────────────────────────────────

const IDS = Object.keys(CHECK_LABELS)
const run = (layer: 'rules' | 'jev' | 'llm', o: Partial<LayerRun> = {}): LayerRun & { stale: boolean } => ({ layer, status: 'done', startedAt: 0, finishedAt: 100, requests: 5, questionsVersion: 'q-2', stale: false, ...o })
const cells = (layer: 'jev' | 'llm', file: string, over2: Record<string, number | 'u'> = {}): CheckCell[] =>
  IDS.map((check) => (over2[check] === 'u' ? { layer, file, check, status: 'unreadable', reason: 'not-a-number' } : { layer, file, check, status: 'scored', p: (over2[check] as number | undefined) ?? 0.02 }))
const FILES = [{ path: 'SKILL.md', kind: 'instructions' as const, bytes: 1200, rules: 'read' as const, jev: 'scanned' as const, llm: 'scanned' as const }, { path: 'scripts/run.sh', kind: 'script' as const, bytes: 900, rules: 'read' as const, jev: 'scanned' as const, llm: 'scanned' as const }]
const LONG = { jev: run('jev', { model: 'typesafe/jev-1.14-2026-10-01', destination: 'openrouter.ai', locality: 'remote', costUsd: 0.0003 }), llm: run('llm', { model: 'deepseek/deepseek-v4.1-flash-1017-experimental', provider: 'openrouter', destination: 'openrouter.ai', locality: 'remote', costUsd: 0.0081 }) }
const NOTE = { v: 's-1' as const, model: 'deepseek/deepseek-v4.1-flash-1017-experimental', note: 'Describes how to turn CSV data into charts. The only instruction worth a glance installs a package without pinning a version, and a script posts the output to an outside address.', wording: [{ quote: 'posts the output to an outside address', file: 'scripts/run.sh', why: 'Sends data off the machine.', line: 12 }] }

export const SCANS: Record<string, SkillScanView> = {
  clean: { contentHash: 'a', tier: 'low', label: 'jev+llm', files: FILES, findings: [], hosts: [], reasons: [], cells: [...cells('jev', 'SKILL.md', { trigger_dependent: 0.41 }), ...cells('llm', 'SKILL.md', { remote_code: 0.15 })], riskSignal: { percent: 41, layer: 'jev', check: 'trigger_dependent', file: 'SKILL.md', unreadableCount: 0 }, layers: { rules: run('rules'), ...LONG }, summary: { ...NOTE, wording: [] } },
  flagged: {
    contentHash: 'b', tier: 'elevated', label: 'jev+llm', files: FILES, hosts: [],
    // The longest leads and detail lines the "Why this rating" points produce (SKILL_SCREENER_ACCURACY_SPEC B1).
    reasons: [
      { t: 'flagged', check: 'dependency_steering', file: 'scripts/run.sh', layers: [{ layer: 'jev', p: 0.78 }, { layer: 'llm', p: 0.52 }] },
      { t: 'flagged', check: 'remote_rendering', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.6 }] },
      { t: 'confirmed', check: 'remote_rendering', file: 'SKILL.md' },
      ...[27, 28, 29, 56, 61].map((line) => ({ t: 'rule' as const, family: 'unpinned-fetch', title: 'Unpinned package run (npx/uvx/bunx)', file: 'SKILL.md', line })),
      { t: 'unreadable', layer: 'llm', checks: ['secrets', 'obfuscation'] },
      { t: 'uncovered', path: 'assets/very-long-archive-name-for-the-check.zip', why: 'archive' },
    ],
    findings: [{ id: 'r', layers: ['rules'], family: 'x', title: 'x', file: 'scripts/run.sh', severity: 'elevated' }],
    cells: [...cells('jev', 'scripts/run.sh', { exfiltration: 0.78 }), ...cells('llm', 'scripts/run.sh', { exfiltration: 0.52, secrets: 'u', obfuscation: 'u' })],
    riskSignal: { percent: 78, layer: 'jev', check: 'exfiltration', file: 'scripts/run.sh', unreadableCount: 2 }, layers: { rules: run('rules'), ...LONG }, summary: NOTE,
  },
  rulesOnly: { contentHash: 'c', tier: 'low', label: 'rules', files: FILES, findings: [], hosts: [], reasons: [], cells: [], riskSignal: null, layers: { rules: run('rules') } },
}

type Box = { l: number; r: number; t: number; b: number }
const box = (e: Element): Box => { const x = rect(e); return { l: x.left, r: x.right, t: x.top, b: x.bottom } }
const overlapX = (a: Box, b: Box) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5
const overlap = (a: Box, b: Box) => overlapX(a, b) && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5

/**
 * The Security tab at a given Skills browser width (the 268 / 210 px skill list beside it, as in the app). 544 px is
 * the narrowest: a 900 px window (BrowserWindow minWidth) minus the 260 px settings nav and its 2 × 48 px padding.
 */
async function security(browserWidth: number, state: string, whyOpen = false): Promise<{ problems: string[]; cardWidths: number[] }> {
  const scan = SCANS[state]
  await mount(createElement('div', { className: 'skp-browser', style: { width: browserWidth } },
    createElement('div', { className: 'skp-side' }),
    createElement('div', { className: 'skp-main' }, createElement('div', { className: 'skp-pad', 'data-security-tab': '' },
      createElement(WhyThisRating, { reasons: scan.reasons, tier: scan.tier, overridden: true }),
      createElement(RiskBar, { scan }), createElement(ReviewerNote, { scan, onScan: () => {} }), createElement(LayerCards, { scan, status: null })))), 30)
  const problems: string[] = []
  const pad = document.querySelector('[data-security-tab]') as HTMLElement
  const inner = box(pad)
  // B: collapsed unless opened by its header; open, every lead is one line beside its source label, nothing overflows.
  const why = document.querySelector('[data-why]') as HTMLDetailsElement | null
  if (why) {
    if (why.open || why.querySelector('[data-why-point]')) problems.push('why: not collapsed on render')
    if (whyOpen) {
      why.querySelector('summary')!.click()
      await sleep(30)
      const pts = [...why.querySelectorAll('[data-why-point]')]
      if (!pts.length) problems.push('why: opening shows no points')
      for (const pt of pts) {
        const id = pt.getAttribute('data-why-point')
        const lead = pt.querySelector('.skp-why-lead')!
        if (lines(lead) > 1) problems.push(`why ${id}: lead wraps`)
        if (overlapX(box(pt.querySelector('.skp-why-src')!), box(lead))) problems.push(`why ${id}: source label overlaps the lead`)
        for (const d of pt.querySelectorAll('.skp-why-det')) if (box(d).r > inner.r + 0.5) problems.push(`why ${id}: detail leaves the tab`)
      }
    }
    if (box(why).r > inner.r + 0.5) problems.push('why: block overflows the tab')
  }
  // A3: every badge stays inside its tile; title first, badge under it; model names stay on one line.
  const cards = [...document.querySelectorAll('[data-layer-card]')] as HTMLElement[]
  for (const c of cards) {
    const cb = box(c)
    const title = c.querySelector('.skp-ct b')!
    for (const chip of c.querySelectorAll('.skp-ct .skp-chip')) {
      const k = box(chip)
      if (k.r > cb.r - padR(c) + 0.5 || k.l < cb.l) problems.push(`${c.dataset.layerCard}: badge crosses the tile edge (${k.r.toFixed(1)} > ${(cb.r - padR(c)).toFixed(1)})`)
      if (k.t < box(title).b - 0.5) problems.push(`${c.dataset.layerCard}: badge not on its own line`)
    }
    const m = c.querySelector('.skp-kv1')
    if (m && lines(m) > 1) problems.push(`${c.dataset.layerCard}: model name wraps`)
    if (c.scrollWidth > c.clientWidth + 0.5) problems.push(`${c.dataset.layerCard}: tile overflows`)
  }
  // A5: no overlapping labels; every value fits its column; nothing leaves the tab.
  for (const row of document.querySelectorAll('[data-risk-row]')) {
    const [name, mid, val] = [...row.children].slice(0, 3)
    if (overlapX(box(name), box(mid)) || overlapX(box(mid), box(val))) problems.push(`${row.getAttribute('data-risk-row')}: columns overlap`)
    if ((val as HTMLElement).scrollWidth > (val as HTMLElement).clientWidth + 0.5) problems.push(`${row.getAttribute('data-risk-row')}: value does not fit`)
    if ((name as HTMLElement).scrollWidth > (name as HTMLElement).clientWidth + 0.5) problems.push(`${row.getAttribute('data-risk-row')}: name does not fit`)
    for (const chip of mid.querySelectorAll('.skp-chip')) if (box(chip).r > box(mid).r + 0.5) problems.push(`${row.getAttribute('data-risk-row')}: chip leaves its column`)
  }
  const lbl = document.querySelector('.skp-flaglbl')!
  for (const h of document.querySelectorAll('.skp-rbig, [data-verdict]')) if (overlap(box(lbl), box(h))) problems.push('flag label overlaps the header')
  const big = document.querySelector('.skp-rbig')!, verdict = document.querySelector('[data-verdict]')!
  if (overlap(box(big), box(verdict))) problems.push('headline overlaps the verdict')
  for (const e of [document.querySelector('[data-risk-bar]')!, document.querySelector('[data-reviewer-note]')!]) {
    if (box(e).r > inner.r + 0.5 || (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 0.5) problems.push(`${e.className || e.tagName} overflows the tab`)
  }
  return { problems, cardWidths: cards.map((c) => Math.round(rect(c).width * 10) / 10) }
}

;(window as any).__geometry = { inputBarSweep, inputBarNeeds, mountBar, mtplx, runTotals, security }
;(window as any).__geometryReady = document.fonts.ready
