// SKILLS spec §06 browser + §12 settings: list with filters and counts, enable switch (refusal shown in words),
// detail tabs, files viewer, master switch, "Always include in prompt" (SKILLS_SPEC_V2 §08), opening at a skill.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { SkillsSettingsPanel, pendingSkillSelection } from '../../renderer/src/components/settings/SkillsSettingsPanel'
import { defaultSkillsSettings, type SkillSummary } from '../../shared/skills'

const sk = (slug: string, o: Partial<SkillSummary> = {}): SkillSummary => ({
  id: slug, slug, description: `About ${slug}`, origin: 'created', enabled: true, tier: 'low', trustState: 'ready',
  indexTokens: 12, bodyTokens: 900, contentHash: 'abcdef1234567890', installedAt: 0, updatedAt: 0, ...o,
})
let api: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  api = {
    skillsList: vi.fn(async () => [sk('charts-echarts', { origin: 'builtin', tier: 'builtin' }), sk('weekly-report'), sk('repo-triage', { origin: 'imported', tier: 'elevated', enabled: false })]),
    skillsBudget: vi.fn(async () => ({ indexTokens: 12, indexCap: 1500, bodyBudget: 4000, indexEntries: 1 })),
    skillsGetSettings: vi.fn(async () => defaultSkillsSettings()),
    skillsSaveSettings: vi.fn(async (s) => s),
    skillsSetEnabled: vi.fn(async () => { throw new Error("Error invoking remote method 'skills:set-enabled': Error: \"repo-triage\" is rated elevated: enable it with an override") }),
    skillsFiles: vi.fn(async () => [{ path: 'SKILL.md', tokens: 900, bytes: 3000, kind: 'instructions' }, { path: 'scripts/run.sh', tokens: 4, bytes: 9, kind: 'script' }, { path: 'logo.png', tokens: 0, bytes: 2048, kind: 'binary' }]),
    skillsFileText: vi.fn(async () => 'echo hi'),
    skillsRemove: vi.fn(async () => {}),
    skillsSetPinned: vi.fn(async () => ({})),
    onSkillsChanged: vi.fn(() => () => {}),
  }
  ;(window as any).api = api
})
afterEach(() => cleanup())

const items = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.querySelector('.skp-n1 span')!.textContent)

describe('Skills browser', () => {
  it('lists every skill with filters and counts; built-ins have an enable switch like every skill (no "in base prompt")', async () => {
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(items()).toEqual(['charts-echarts', 'weekly-report', 'repo-triage']))
    expect([...document.querySelectorAll('.skp-seg button')].map((b) => b.textContent)).toEqual(['All 3', 'Built-in 1', 'Created 1', 'Imported 1'])
    expect(document.querySelectorAll('[role="option"]')[0].textContent).not.toContain('in base prompt')
    expect(document.querySelector('[aria-label="Enable charts-echarts"]')).not.toBeNull()
    act(() => { fireEvent.click(document.querySelectorAll('.skp-seg button')[3]) })
    expect(items()).toEqual(['repo-triage'])
  })

  it('a refused enable shows the reason in words', async () => {
    // Phase 4: a rated skill opens the override dialog instead (next test); a refusal from main for a skill that
    // needs no override is still shown in words.
    api.skillsList.mockResolvedValue([sk('weekly-report'), sk('repo-triage', { origin: 'imported', tier: 'low', enabled: false })])
    api.skillsSetEnabled.mockRejectedValueOnce(new Error("Error invoking remote method 'skills:set-enabled': Error: No such skill"))
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(items().length).toBe(2))
    act(() => { fireEvent.click(document.querySelector('[aria-label="Enable repo-triage"]')!) })
    await waitFor(() => expect(document.querySelector('[role="alert"]')!.textContent).toBe('No such skill'))
    expect(api.skillsSetEnabled).toHaveBeenCalledWith('repo-triage', true)
  })

  it('enabling a rated skill opens the override dialog and never calls set-enabled', async () => {
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(items().length).toBe(3))
    act(() => { fireEvent.click(document.querySelector('[aria-label="Enable repo-triage"]')!) })
    expect(document.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Enable repo-triage anyway?')
    expect(api.skillsSetEnabled).not.toHaveBeenCalled()
  })

  it('opens at the skill and tab a chat row asked for; Files lists kinds and opens a text file', async () => {
    pendingSkillSelection.value = { slug: 'weekly-report', tab: 'files' }
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(document.querySelector('.skp-name')!.textContent).toBe('weekly-report'))
    await waitFor(() => expect([...document.querySelectorAll('.skp-files li')].map((l) => l.textContent)).toEqual(['SKILL.mdinstructions900 tok', 'scripts/run.shscript4 tok', 'logo.pngcannot be screened2,048 B']))
    act(() => { fireEvent.click(document.querySelectorAll('.skp-files button')[1]) })
    await waitFor(() => expect(document.querySelector('.skp-viewer')!.textContent).toBe('echo hi'))
    expect(api.skillsFileText).toHaveBeenCalledWith('weekly-report', 'scripts/run.sh')
    expect(pendingSkillSelection.value).toBeNull()
  })

  it('master switch saves through skills:save-settings; no split, auto-select or similarity controls remain', async () => {
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(document.querySelector('[aria-label="Use skills"]')).not.toBeNull())
    act(() => { fireEvent.click(document.querySelector('[aria-label="Use skills"]')!) })
    await waitFor(() => expect(api.skillsSaveSettings).toHaveBeenCalledWith({ ...defaultSkillsSettings(), enabled: false }))
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Index limits'))!) })
    expect(document.querySelector('[aria-label="Split the base prompt"]')).toBeNull()
    expect(document.querySelector('[aria-label="Auto-select skills"]')).toBeNull()
    expect(document.body.textContent).not.toMatch(/similarity|bodies per turn/i)
  })

  it('"Always include in prompt": switch and cost line; turning it on calls skills:set-pinned', async () => {
    api.skillsList.mockResolvedValue([sk('weekly-report', { pinned: true, indexTokens: 12, bodyTokens: 900 })])
    render(<SkillsSettingsPanel />)
    await waitFor(() => expect(document.querySelector('[data-skill-pin]')).not.toBeNull())
    expect(document.querySelector('[data-skill-pin]')!.textContent).toContain('index 12 tok · body 900 tok · pinned adds 900 tokens to every turn')
    const sw = document.querySelector('[aria-label="Always include weekly-report in prompt"]')!
    expect(sw.getAttribute('aria-checked')).toBe('true')
    act(() => { fireEvent.click(sw) })
    expect(api.skillsSetPinned).toHaveBeenCalledWith('weekly-report', false)
  })
})
