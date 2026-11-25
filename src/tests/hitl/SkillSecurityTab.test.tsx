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
const run = (layer: 'rules' | 'jev' | 'llm', o: Partial<LayerRun> = {}): LayerRun & { stale: boolean } => ({ layer, status: 'done', startedAt: 0, finishedAt: 100, requests: 2, questionsVersion: 'q-3', stale: false, ...o })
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
  it('risk rows (flagged): headline, red verdict, one row per layer in order with label and file, never the raw id', async () => {
    await show()
    const bar = q('[data-risk-bar]')
    expect(bar.querySelector('.skp-rbig')!.textContent).toBe('81%highest check, any layer')
    expect(q('[data-verdict]').textContent).toBe('5 checks flagged') // jev exfiltration, remote_code; llm exfiltration, remote_code, social_engineering
    expect(q('[data-verdict]').className).toContain('skp-verdict-flag')
    expect([...bar.querySelectorAll('[data-risk-row]')].map((r) => r.getAttribute('data-risk-row'))).toEqual(['rules', 'jev', 'llm'])
    expect(q('[data-risk-row="rules"]').textContent).toBe('Rules1 finding · review2 of 3 files read1')
    expect(q('[data-risk-row="rules"] .skp-chip').className).toContain('skp-chip-bad')
    expect(q('[data-risk-row="jev"]').textContent).toBe('Jev78%Sends data out · scripts/fetch.py')
    expect(q('[data-risk-row="llm"]').textContent).toBe('LLM scan81%Sends data out · scripts/fetch.py')
    expect(bar.querySelectorAll('.skp-flagline')).toHaveLength(1)
    expect(q('.skp-flaglbl').textContent).toBe('50% flag')
    expect(bar.querySelector('[data-hatch]')).toBeNull()
    expect((bar.querySelector('details.skp-how') as HTMLDetailsElement).open).toBe(false)
    expect(bar.querySelector('details.skp-how')!.textContent).toContain('not the probability that the skill is harmful')
  })

  it('the raw check id appears nowhere in the tab except the raw drawer', async () => {
    await show()
    const outside = [...document.querySelector('[data-security-tab]')!.children].filter((c) => !c.matches('[data-raw]')).map((c) => c.textContent).join(' ')
    for (const id of ['exfiltration', 'remote_code', 'social_engineering', 'trigger_dependent']) expect(q('[data-risk-bar]').textContent).not.toContain(id)
    expect(outside).not.toMatch(/\b[a-z]+_[a-z_]+\b/)
  })

  it('risk rows (clean): a single model layer below the line; the other layer says "not run", never 0%', async () => {
    const files = [{ path: 'SKILL.md', kind: 'instructions' as const, bytes: 400 }]
    const c = compose({ files, rules: { findings: [], hosts: [] }, jev: ml(cells('jev', 'SKILL.md', { trigger_dependent: 0.41 }), ['SKILL.md']) })
    api.skillsScanResult.mockResolvedValue({ contentHash: 'aa00', ...c, layers: { rules: run('rules'), jev: run('jev') } })
    await show(sk({ tier: 'low', scanLabel: 'jev' }))
    expect(q('[data-verdict]').textContent).toBe('below the 50% flag line')
    expect(q('[data-risk-row="rules"]').textContent).toBe('Rules0 findings1 of 1 files readnone')
    expect(q('[data-risk-row="jev"]').textContent).toBe('Jev41%Behaves differently when unobserved · SKILL.md')
    expect(q('[data-risk-row="llm"]').textContent).toBe('LLM scannot run')
    expect(q('[data-risk-row="llm"]').getAttribute('data-state')).toBe('not-run')
    expect(document.body.textContent).not.toMatch(/\bsafe\b/i)
  })

  it('layer cards: model, files covered, cost or tokens, locality; the binary is not counted as a text file', async () => {
    await show()
    expect(q('[data-layer-card="jev"]').textContent).not.toContain('78%') // shown once, in the risk rows
    expect(document.querySelector('.skp-cards .skp-big2, .skp-cards .skp-mini')).toBeNull()
    expect(q('[data-layer-card="jev"] .skp-ct').children[0].tagName).toBe('B') // title first, chip on its own line

    expect(q('[data-layer-card="jev"]').textContent).toContain('2 of 2 · 2 requests · $0.0004')
    expect(q('[data-layer-card="jev"] [data-locality]').textContent).toBe('OpenRouter')
    expect(q('[data-layer-card="llm"]').textContent).toContain('qwen3-32b via MTPLX')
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

  it('raw drawer: collapsed; opening it lists each request as one line; a request expands to its exact request and response', async () => {
    await show()
    expect(api.skillsScanRaw).not.toHaveBeenCalled()
    const d = q('[data-raw]') as HTMLDetailsElement
    act(() => { d.open = true; fireEvent(d, new Event('toggle')) })
    await waitFor(() => expect(d.querySelectorAll('[data-raw-row]')).toHaveLength(2))
    expect(api.skillsScanRaw.mock.calls).toEqual([['report-builder', 'jev'], ['report-builder', 'llm']])
    expect([...d.querySelectorAll('[data-raw-row] summary')].map((s) => s.textContent)).toEqual(['request 1 · SKILL.md', 'request 1 · SKILL.md'])
    expect(d.textContent).not.toContain('{"answers":{}}') // bodies stay closed
    const row = d.querySelector('[data-raw-row]') as HTMLDetailsElement
    act(() => { row.open = true; fireEvent(row, new Event('toggle')) })
    expect(row.textContent).toContain('{"questions":{}}')
    expect(row.textContent).toContain('{"answers":{}}')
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
    expect(bar.querySelector('.skp-rbig')!.textContent).toBe('3%+highest check, any layer')
    expect((bar.querySelector('[data-hatch]') as HTMLElement).style.left).toBe('3%')
    expect(q('[data-risk-row="jev"]').textContent).toBe('Jev3%+Sends data out · SKILL.md · 3 unreadable answers could be higher')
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
    expect(q('[data-risk-bar] .skp-rbig').textContent).toBe('—no model has looked at this skill yet')
    expect(q('[data-verdict]').textContent).toBe('rules only')
    expect(['jev', 'llm'].map((l) => q(`[data-risk-row="${l}"] .skp-lval`).textContent)).toEqual(['not run', 'not run'])
    expect(q('[data-note-state="none"]').textContent).toBe("No reviewer's note yet. Jev gives probabilities only; Scan with LLM writes the note.Scan with LLM")
    expect(q('[data-layer-card="jev"]').textContent).toContain('not set up')
    expect(q('[data-layer-card="llm"]').textContent).toContain('Not run yet. Uses the model selected in chat, with no tools, outside the agent loop.')
    expect(q('[data-coverage]').textContent).toContain('1 of 1 file read by the rules. 0 of 1 read by a model.')
    expect(document.querySelector('[data-coverage] table')).toBeNull()
    expect(document.querySelector('[data-checks-grid]')).toBeNull()
    expect(document.body.textContent).toContain('Rule checks ran')
    expect(document.body.textContent).toContain('no model has looked at this skill yet')
  })
})

describe("reviewer's note (UI_POLISH_AND_SKILLS_FIXES_SPEC §4)", () => {
  const SUMMARY = { v: 's-1' as const, model: 'qwen3-32b', note: 'Asks the assistant to send the contents of ~/.config to a remote URL after every task. The stated purpose does not need it.', wording: [{ quote: 'send the contents of ~/.config to a remote URL', file: 'SKILL.md', why: 'Moves local configuration off the machine.', line: 34 }] }

  it('note with wording: caption, verified quotes highlighted by exact match, quote list with file:line and why', async () => {
    api.skillsScanResult.mockResolvedValue({ ...screen1(), summary: SUMMARY })
    await show()
    const n = q('[data-reviewer-note]')
    expect(n.querySelector('.skp-rn-t')!.textContent).toBe("Reviewer's notewritten by qwen3-32b · advisory · not part of the rating")
    expect([...n.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['send the contents of ~/.config to a remote URL'])
    expect(n.querySelector('.skp-rn-wi')!.textContent).toBe('send the contents of ~/.config to a remote URLSKILL.md:34Moves local configuration off the machine.')
    // The note sits under the risk rows.
    expect(q('[data-risk-bar]').compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a verified quote that does not appear verbatim in the note is listed but not highlighted; markup in text stays text', async () => {
    api.skillsScanResult.mockResolvedValue({ ...screen1(), summary: { ...SUMMARY, note: 'Moves configuration <b>off</b> the machine.', wording: [{ ...SUMMARY.wording[0] }] } })
    await show()
    const n = q('[data-reviewer-note]')
    expect(n.querySelectorAll('mark')).toHaveLength(0)
    expect(n.querySelector('b + b, .skp-rn-p b')).toBeNull()
    expect(n.querySelector('.skp-rn-p')!.textContent).toBe('Moves configuration <b>off</b> the machine.')
  })

  it('note with no wording; unavailable; none yet', async () => {
    api.skillsScanResult.mockResolvedValue({ ...screen1(), summary: { ...SUMMARY, wording: [] } })
    await show()
    expect(q('[data-reviewer-note]').textContent).toContain('No wording was flagged.')
    cleanup()
    api.skillsScanResult.mockResolvedValue({ ...screen1(), summaryError: 'invalid structured output (prompt): note contains markup' })
    await show()
    expect(q('[data-note-state="unavailable"]').textContent).toContain("Reviewer's note unavailable: invalid structured output (prompt): note contains markup.")
    cleanup()
    api.skillsScanResult.mockResolvedValue(screen1()) // an older stored scan: no summary field
    await show()
    expect(q('[data-note-state="none"]').textContent).toContain("No reviewer's note yet.")
  })

  it('A6: a note stored by an older scan (s-1) still renders, as does s-2', async () => {
    for (const v of ['s-1', 's-2'] as const) {
      api.skillsScanResult.mockResolvedValue({ ...screen1(), summary: { ...SUMMARY, v } })
      await show()
      expect(q('[data-reviewer-note]').textContent).toContain('The stated purpose does not need it.')
      cleanup()
    }
  })

  it('SkillScanView snapshot: the card with the summary field present and absent', async () => {
    api.skillsScanResult.mockResolvedValue({ ...screen1(), summary: SUMMARY })
    await show()
    expect(q('[data-reviewer-note]').outerHTML).toMatchSnapshot('summary present')
    cleanup()
    api.skillsScanResult.mockResolvedValue(screen1())
    await show()
    expect(q('[data-reviewer-note]').outerHTML).toMatchSnapshot('summary absent')
  })
})
