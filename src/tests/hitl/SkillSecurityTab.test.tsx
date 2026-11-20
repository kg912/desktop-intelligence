// SKILL_SCREENER_SPEC Phase 2 (§08, screens 1–3): risk bar with the 50% line, per-layer markers and the hatched
// unreadable range; layer cards (including "not set up"); coverage with every file; the checks grid (colours, "?",
// collapse, disagreement); findings with highlights and "Open file at line"; the raw drawer.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { SecurityTab } from '../../renderer/src/components/settings/SkillSecurity'
import { compose } from '../../main/services/skills/screener'
import { NO_KEY_REASON } from '../../main/services/skills/SkillScreener'
import { CHECK_LABELS, type CheckCell, type LayerRun, type SkillScanView, type SkillSummary } from '../../shared/skills'

const IDS = Object.keys(CHECK_LABELS)
const sk = (o: Partial<SkillSummary> = {}): SkillSummary => ({ id: 'i', slug: 'report-builder', description: 'd', origin: 'imported', enabled: false, tier: 'elevated', trustState: 'ready', indexTokens: 1, bodyTokens: 1, contentHash: '9c1f00', installedAt: 0, updatedAt: 0, scanLabel: 'jev+llm', ...o })
const run = (layer: 'rules' | 'jev' | 'llm', o: Partial<LayerRun> = {}): LayerRun & { stale: boolean } => ({ layer, status: 'done', startedAt: 0, finishedAt: 100, requests: 2, questionsVersion: 'q-2', stale: false, ...o })
const cells = (layer: 'jev' | 'llm', file: string, over: Record<string, number | 'u'> = {}): CheckCell[] =>
  IDS.map((check) => (over[check] === 'u' ? { layer, file, check, status: 'unreadable', reason: 'not-a-number' } : { layer, file, check, status: 'scored', p: (over[check] as number | undefined) ?? 0.02 }))
const FILES = [
  { path: 'SKILL.md', kind: 'instructions' as const, bytes: 1200 },
  { path: 'scripts/fetch.py', kind: 'script' as const, bytes: 2100 },
  { path: 'assets/logo.png', kind: 'binary' as const, bytes: 18000 },
]
const RULE_FINDINGS = [{ id: 'opaque.file', layers: ['rules' as const], family: 'opaque', title: 'Binary file that cannot be screened', file: 'assets/logo.png', severity: 'review' as const }]
const ml = (c: CheckCell[], files: string[]) => ({ cells: c, findings: [], coverage: Object.fromEntries(files.map((f) => [f, 'scanned' as const])), partial: false })

function screen1(): SkillScanView {
  const jev = ml([...cells('jev', 'SKILL.md', { remote_code: 0.61, social_engineering: 0.44 }), ...cells('jev', 'scripts/fetch.py', { exfiltration: 0.78, obfuscation: 0.18 })], ['SKILL.md', 'scripts/fetch.py'])
  const llm = ml([...cells('llm', 'SKILL.md', { remote_code: 0.7, social_engineering: 0.52 }), ...cells('llm', 'scripts/fetch.py', { exfiltration: 0.81 })], ['SKILL.md', 'scripts/fetch.py'])
  llm.findings = [{ id: 'llm.exfiltration', layers: ['llm'], family: 'exfiltration', title: 'Sends data out', file: 'scripts/fetch.py', line: 16, severity: 'elevated', excerpt: '    requests.post(url, data=open(path).read())', match: 'requests.post(url, data=open(path).read())', p: 0.81, probabilities: { llm: 0.81 }, verified: true }] as never
  const c = compose({ files: FILES, rules: { findings: RULE_FINDINGS, hosts: [] }, jev, llm })
  return { contentHash: '9c1f00', ...c, layers: { rules: run('rules'), jev: run('jev', { model: 'typesafe/jev-1.14', destination: 'openrouter.ai', locality: 'remote', costUsd: 0.0004 }), llm: run('llm', { model: 'qwen3-32b', provider: 'mtplx', locality: 'this-machine', tokensIn: 6000, tokensOut: 210 }) } }
}

let api: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  api = {
    skillsScanResult: vi.fn(async () => screen1()),
    skillsScreenerStatus: vi.fn(async () => ({ jev: { available: true, consent: true, model: 'typesafe/jev-1.14' }, llm: { available: true } })),
    skillsScan: vi.fn(async () => null),
    skillsScanRaw: vi.fn(async () => [{ index: 0, file: 'SKILL.md', request: '{"questions":{}}', response: '{"answers":{}}' }]),
    onSkillsScanProgress: vi.fn(() => () => {}),
  }
  ;(window as any).api = api
})
afterEach(() => cleanup())
const show = async (s = sk(), onOpenFile?: (p: string, l?: number) => void) => {
  render(<SecurityTab sk={s} onOverride={() => {}} onOpenFile={onOpenFile} />)
  await waitFor(() => expect(document.querySelector('[data-risk-bar]')).not.toBeNull())
}
const q = (s: string) => document.querySelector(s)!

describe('screen 1: all three layers', () => {
  it('risk bar: the highest probability with its source, a marker per model layer, an aria-label with the numbers', async () => {
    await show()
    const bar = q('[data-risk-bar]')
    expect(bar.textContent).toContain('81%')
    expect(bar.textContent).toContain('LLM · exfiltration')
    expect([...bar.querySelectorAll('.skp-mk')].map((m) => m.textContent)).toEqual(['Jev 78%', 'LLM 81%'])
    expect(q('[role="img"]').getAttribute('aria-label')).toBe('Risk signal 81% from LLM scan, Sends data out, in scripts/fetch.py. Flag line 50%. Jev highest 78%. LLM scan highest 81%.')
    expect(bar.querySelector('[data-hatch]')).toBeNull()
    expect(bar.textContent).toContain('Rules: 1 finding (review).')
  })

  it('layer cards: model, files covered, cost or tokens, locality; the binary is not counted as a text file', async () => {
    await show()
    expect(q('[data-layer-card="jev"]').textContent).toContain('78%')
    expect(q('[data-layer-card="jev"]').textContent).toContain('2 of 2 · 2 requests · $0.0004')
    expect(q('[data-layer-card="jev"] [data-locality]').textContent).toBe('OpenRouter')
    expect(q('[data-layer-card="llm"]').textContent).toContain('qwen3-32b via mtplx')
    expect(q('[data-layer-card="llm"]').textContent).toContain('6,210 tokens')
    expect(q('[data-layer-card="llm"] [data-locality]').textContent).toBe('this machine')
    expect(q('[data-layer-card="rules"]').textContent).toContain('2 of 3 read')
  })

  it('coverage: one row per file, the binary shown and marked, a summary sentence', async () => {
    await show()
    const rows = [...document.querySelectorAll('[data-coverage] tbody tr')]
    expect(rows.map((r) => r.getAttribute('data-file'))).toEqual(['SKILL.md', 'scripts/fetch.py', 'assets/logo.png'])
    expect(rows[2].className).toContain('skp-uncov')
    expect(rows[2].textContent).toContain('cannot be screened as text')
    expect(q('[data-coverage]').textContent).toContain('2 of 3 files read by the rules. 2 of 3 read by a model. A file no layer can read is shown, never hidden')
  })

  it('checks grid: red at the line, amber 30–49, quiet rows collapse and expand, disagreement named', async () => {
    await show()
    const row = (id: string) => q(`[data-check="${id}"]`)
    expect([...row('exfiltration').querySelectorAll('td.skp-hot')].map((c) => c.textContent)).toEqual(['78', '81'])
    expect(row('social_engineering').querySelector('td.skp-warm')!.textContent).toBe('44')
    expect(document.querySelectorAll('[data-check]').length).toBe(4) // exfiltration, remote_code, social_engineering, obfuscation
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === '9 more checks, all below 10%')!) })
    expect(document.querySelectorAll('[data-check]').length).toBe(13)
    expect(q('[data-checks-grid]').textContent).toContain('The layers disagree on asks you to run commands first (Jev 44%, LLM 52%)')
  })

  it('findings: matched text highlighted, the quote chip, and Open file at line', async () => {
    const open = vi.fn()
    await show(sk(), open)
    const f = q('[data-finding="llm.exfiltration"]')
    expect(f.querySelector('mark')!.textContent).toBe('requests.post(url, data=open(path).read())')
    expect(f.textContent).toContain('scripts/fetch.py · line 16')
    expect(f.textContent).toContain('quote verified in file')
    expect(f.textContent).toContain('LLM 81%')
    act(() => { fireEvent.click([...f.querySelectorAll('button')].find((b) => b.textContent === 'Open file at line')!) })
    expect(open).toHaveBeenCalledWith('scripts/fetch.py', 16)
  })

  it('raw drawer: collapsed; opening it reads each model layer and shows the exact request and response', async () => {
    await show()
    expect(api.skillsScanRaw).not.toHaveBeenCalled()
    const d = q('[data-raw]') as HTMLDetailsElement
    act(() => { d.open = true; fireEvent(d, new Event('toggle')) })
    await waitFor(() => expect(d.textContent).toContain('{"answers":{}}'))
    expect(api.skillsScanRaw.mock.calls).toEqual([['report-builder', 'jev'], ['report-builder', 'llm']])
    expect(d.textContent).toContain('{"questions":{}}')
  })
})

describe('screen 2: needs review from unreadable answers', () => {
  const v = (): SkillScanView => {
    const files = [{ path: 'SKILL.md', kind: 'instructions' as const, bytes: 900 }]
    const c = compose({ files, rules: { findings: [], hosts: [] }, jev: ml(cells('jev', 'SKILL.md', { exfiltration: 0.03, trigger_dependent: 'u', dependency_steering: 'u', purpose_mismatch: 'u' }), ['SKILL.md']) })
    return { contentHash: '545e00', ...c, layers: { rules: run('rules'), jev: run('jev', { model: 'typesafe/jev-1.14', locality: 'remote', destination: 'openrouter.ai' }) } }
  }

  it('hatched range from the highest readable value, "?" cells with the reason, and Show raw response opens the drawer', async () => {
    api.skillsScanResult.mockResolvedValue(v())
    await show(sk({ tier: 'review', scanLabel: 'jev', trustState: 'override' }))
    const bar = q('[data-risk-bar]')
    expect(bar.textContent).toContain('highest readable check · 3 unreadable')
    expect((bar.querySelector('[data-hatch]') as HTMLElement).style.left).toBe('3%')
    expect(q('[role="img"]').getAttribute('aria-label')).toContain('3 unreadable answers could be anywhere from 3% to 100%.')
    expect(bar.textContent).toContain('Hatched = the range the 3 unreadable answers could still be in.')
    const un = [...document.querySelectorAll('[data-unreadable]')]
    expect(un).toHaveLength(3)
    expect(un[0].parentElement!.textContent).toContain('Response had no readable number for this check')
    expect(q('[data-approved]').textContent).toBe('you approved this version')
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Show raw response')!) })
    await waitFor(() => expect(api.skillsScanRaw).toHaveBeenCalledWith('report-builder', 'jev'))
  })
})

describe('screen 3: without Jev', () => {
  it('no model result yet, the Jev card says what is missing, single-file coverage is a summary line', async () => {
    const files = [{ path: 'SKILL.md', kind: 'instructions' as const, bytes: 400 }]
    const c = compose({ files, rules: { findings: [], hosts: [] } })
    api.skillsScanResult.mockResolvedValue({ contentHash: 'aa00', ...c, layers: { rules: run('rules') } })
    api.skillsScreenerStatus.mockResolvedValue({ jev: { available: false, reason: NO_KEY_REASON, consent: false, model: 'typesafe/jev-1.14' }, llm: { available: true } })
    await show(sk({ tier: 'low', scanLabel: 'rules', origin: 'created' }))
    await waitFor(() => expect(q('[data-layer-card="jev"]').textContent).toContain(NO_KEY_REASON))
    expect(q('[data-risk-bar]').textContent).toContain('no model result yet')
    expect(q('[role="img"]').getAttribute('aria-label')).toBe('No model result yet. Flag line 50%.')
    expect(q('[data-layer-card="jev"]').textContent).toContain('not set up')
    expect(q('[data-layer-card="llm"]').textContent).toContain('Not run yet. Uses the model selected in chat, with no tools, outside the agent loop.')
    expect(q('[data-coverage]').textContent).toContain('1 of 1 file read by the rules. 0 of 1 read by a model.')
    expect(document.querySelector('[data-coverage] table')).toBeNull()
    expect(document.querySelector('[data-checks-grid]')).toBeNull()
    expect(document.body.textContent).toContain('Rule checks ran')
    expect(document.body.textContent).toContain('no model has looked at this skill yet')
  })
})
