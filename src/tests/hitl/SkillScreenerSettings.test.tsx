// SKILL_SCREENER_SPEC Phase 4 (§06 Consent, §08 Settings and other places, screen 6): the Scanning settings with the
// three layers and the availability table, "Ask before sending text off this machine" (also governing Jev's one-time
// confirmation), the import review with the same components and model layers "not run", the override dialog naming
// the layers behind the rating, and the copy sweep.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { SkillsSettingsPanel } from '../../renderer/src/components/settings/SkillsSettingsPanel'
import { OverrideDialog, layersBehind } from '../../renderer/src/components/settings/SkillSecurity'
import { SkillImportDialog } from '../../renderer/src/components/settings/SkillImportDialog'
import { SkillScreener } from '../../main/services/skills/SkillScreener'
import { compose } from '../../main/services/skills/screener'
import { makeService } from '../../main/services/skills/__tests__/helpers'
import { defaultSkillsSettings, type SkillImportPreview, type SkillSummary } from '../../shared/skills'

const sk = (o: Partial<SkillSummary> = {}): SkillSummary => ({ id: 'i', slug: 'repo-triage', description: 'd', origin: 'imported', enabled: false, tier: 'elevated', trustState: 'ready', indexTokens: 1, bodyTokens: 1, contentHash: 'a91f00', installedAt: 0, updatedAt: 0, scanLabel: 'jev+llm', ...o })
let api: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  api = {
    skillsList: vi.fn(async () => []),
    skillsBudget: vi.fn(async () => ({ indexTokens: 0, indexCap: 1500 })),
    skillsGetSettings: vi.fn(async () => defaultSkillsSettings()),
    skillsSaveSettings: vi.fn(async (s) => s),
    skillsOverride: vi.fn(async () => ({})),
    onSkillsChanged: vi.fn(() => () => {}),
  }
  ;(window as any).api = api
})
afterEach(() => cleanup())
const btn = (t: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(t)) as HTMLButtonElement

describe('Settings → Skills → Scanning (screen 6)', () => {
  const open = async () => {
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(btn('Index limits, scanning and scripts')).toBeTruthy())
    act(() => { fireEvent.click(btn('Index limits, scanning and scripts')) })
    return document.querySelector('[data-scanning-settings]')!
  }

  it('rule checks always, Scan with LLM always available, Jev switch, automatic scanning by layer, ask before sending', async () => {
    const el = await open()
    expect([...el.querySelectorAll('.skp-title')].map((t) => t.textContent)).toEqual(['Rule checks', 'Scan with LLM', 'Jev screener', 'Scan automatically', 'Ask before sending text off this machine'])
    expect([...el.querySelectorAll('select option')].map((o) => o.textContent)).toEqual(['Rules only', 'Rules + Jev on import and update', 'Rules + Jev on every change'])
    expect([...el.querySelectorAll('[data-availability] tbody tr')].map((r) => r.textContent)).toEqual([
      'No OpenRouter keyyes—yes', 'Key set, Jev offyesoffyes', 'Key set, Jev onyesyesyes', 'No model selected, or provider not set upyesif set up—',
    ])
    expect(el.querySelector('[aria-label="Ask before sending text off this machine"]')!.getAttribute('aria-checked')).toBe('true')
    act(() => { fireEvent.click(el.querySelector('[aria-label="Ask before sending text off this machine"]')!) })
    await waitFor(() => expect(api.skillsSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ askBeforeSendingOffMachine: false })))
  })

  it('"Don\'t ask again" for this machine can be undone here', async () => {
    api.skillsGetSettings.mockResolvedValue({ ...defaultSkillsSettings(), llmScanThisMachineConfirmed: true })
    const el = await open()
    act(() => { fireEvent.click([...el.querySelectorAll('button')].find((b) => b.textContent === 'Ask again')!) })
    await waitFor(() => expect(api.skillsSaveSettings).toHaveBeenCalledWith(expect.objectContaining({ llmScanThisMachineConfirmed: false })))
  })
})

describe('Jev confirmation follows "Ask before sending text off this machine"', () => {
  it('on: the one-time confirmation is needed; off: it is not', () => {
    const m = makeService({ modelScreener: true })
    const scr = new SkillScreener({ svc: m.svc, db: m.db, settings: () => m.settings as any, apiKey: () => 'k' })
    expect(scr.status().jev.consent).toBe(false)
    m.settings.askBeforeSendingOffMachine = false
    expect(scr.status().jev.consent).toBe(true)
  })
})

describe('override dialog names the layers and links to the findings', () => {
  it.each([['rules', 'the rule checks'], ['jev', 'the rule checks and Jev'], ['llm', 'the rule checks and Scan with LLM'], ['jev+llm', 'the rule checks, Jev and Scan with LLM']] as const)('%s → %s', (l, words) => {
    expect(layersBehind(l)).toBe(words)
  })
  it('shows the sentence and the link; the tier rules do not change', () => {
    const show = vi.fn()
    render(<OverrideDialog sk={sk()} findingsOpened={false} onDone={() => {}} onClose={() => {}} onShowFindings={show} />)
    expect(document.body.textContent).toContain('Rated elevated by the rule checks, Jev and Scan with LLM.')
    act(() => { fireEvent.click(btn('Show the findings')) })
    expect(show).toHaveBeenCalled()
    expect(document.querySelector('[aria-label="Type the skill name to confirm"]')).not.toBeNull()
  })
})

describe('import review (§08 other places)', () => {
  it('shows the risk bar and coverage list from the rules alone; Jev and LLM are "not run"; nothing is sent', async () => {
    const files = [{ path: 'SKILL.md', kind: 'instructions' as const, bytes: 900 }, { path: 'logo.png', kind: 'binary' as const, bytes: 300 }]
    const review = { contentHash: '', layers: {}, ...compose({ files, rules: { findings: [], hosts: [] } }) }
    const preview: SkillImportPreview = { importId: 'x', source: { kind: 'paste', label: 'pasted text' }, skills: [{ dir: '', name: 'pasted', description: 'd', files, errors: [], warnings: [], collision: false, collisionBuiltin: false, ruleTier: 'review', ruleFindings: [], review }] }
    api.skillsImportPreview = vi.fn(async () => preview)
    render(<SkillImportDialog onClose={() => {}} />)
    act(() => { fireEvent.click(btn('Paste SKILL.md')) })
    act(() => { fireEvent.change(document.querySelector('textarea')!, { target: { value: '---\nname: pasted\n---' } }) })
    act(() => { fireEvent.click(btn('Check')) })
    await waitFor(() => expect(document.querySelector('[data-import-review]')).not.toBeNull())
    const r = document.querySelector('[data-import-review]')!
    expect(r.querySelector('[data-risk-bar]')!.textContent).toContain('no model has looked at this skill yet')
    const rows = [...r.querySelectorAll('[data-coverage] tbody tr')]
    expect(rows.map((x) => x.getAttribute('data-file'))).toEqual(['SKILL.md', 'logo.png'])
    expect([...rows[0].querySelectorAll('.skp-cv')].map((c) => c.getAttribute('title'))).toEqual(['scanned', 'not run', 'not run'])
    expect(r.textContent).toContain('Jev and Scan with LLM have not run.')
  })
})

describe('copy sweep (§08, Appendix E)', () => {
  it('no source file uses the retired rating words, names the machine type, or calls the app "DI" in screener copy', () => {
    const root = join(__dirname, '..')
    const bad: string[] = []
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) { walk(p); continue }
        if (!/\.(ts|tsx|css)$/.test(n) || n.endsWith('.test.ts') || n.endsWith('.test.tsx')) continue
        const t = readFileSync(p, 'utf8')
        if (/\bcalibrat/i.test(t) || t.includes('on this ' + 'Mac')) bad.push(p)
        if (/(skills|settings[\\/]Skill|RiskBar|LayerCards|CoverageTable|ChecksGrid|FindingCards|RawDrawer|LlmScan|WhyThisRating)/.test(p) && /['"`>][^'"`<\n]*\bDI\b[^'"`<\n]*['"`<]/.test(t)) bad.push(p)
      }
    }
    walk(root)
    expect(bad).toEqual([])
  })
})
