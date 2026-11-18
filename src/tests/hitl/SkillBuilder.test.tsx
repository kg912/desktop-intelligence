// SKILLS spec §08 builder editor (mockup 2): live check from main (linter, index/body tokens, injected text), Publish
// only when valid, Save draft, rule checks, Test in chat (draft forced active via the chip store, Settings closes),
// and "Draft with the model" prefilling /skill-builder.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { SkillBuilder, CLOSE_SETTINGS_EVENT } from '../../renderer/src/components/settings/SkillBuilder'
import { getTestDraft, setTestDraft, COMPOSE_EVENT } from '../../renderer/src/lib/skillTestDraft'

let api: Record<string, ReturnType<typeof vi.fn>>
const check = (errors: string[] = []) => ({ errors, lint: [{ ok: true, text: 'names a trigger ("Use when …")' }, { ok: false, text: 'under 1,024 chars' }], indexTokens: 34, bodyTokens: 412, injected: '[Skill: weekly-report]\nSteps.\n[End of skill: weekly-report]' })
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  api = {
    skillsCheckDraft: vi.fn(async () => check()),
    skillsSaveDraft: vi.fn(async (d) => ({ id: '11111111-1111-1111-1111-111111111111', author: 'user', updatedAt: 0, ...d })),
    skillsPublishDraft: vi.fn(async () => ({ slug: 'weekly-report' })),
    skillsDraftRules: vi.fn(async () => ({ tier: 'elevated', findings: [{ title: 'Remote image in skill text', line: 7 }], hosts: [] })),
    skillsDeleteDraft: vi.fn(async () => {}),
  }
  ;(window as any).api = api
})
afterEach(() => { cleanup(); vi.useRealTimers(); setTestDraft(null) })
const btn = (t: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement
const type = (label: string, v: string) => act(() => { fireEvent.change(document.querySelector(`[aria-label="${label}"]`)!, { target: { value: v } }) })
const settle = async () => { await act(async () => { vi.advanceTimersByTime(350) }); await waitFor(() => expect(api.skillsCheckDraft).toHaveBeenCalled()) }

describe('SkillBuilder', () => {
  it('shows the index cost, linter, body tokens and the exact injected text from main', async () => {
    render(<SkillBuilder draft={null} onDone={() => {}} />)
    type('Skill name', 'Weekly-Report'); type('Skill description', 'Use when notes.'); type('Skill body', 'Steps.')
    await settle()
    await waitFor(() => expect(document.body.textContent).toContain('34 tok'))
    expect(api.skillsCheckDraft).toHaveBeenLastCalledWith({ name: 'weekly-report', description: 'Use when notes.', body: 'Steps.' })
    expect(document.querySelector('.skp-lint')!.textContent).toContain('✓ names a trigger ("Use when …")✗ under 1,024 chars')
    expect(document.querySelector('[aria-label="Injected text"]')!.textContent).toBe('[Skill: weekly-report]\nSteps.\n[End of skill: weekly-report]')
    expect(document.body.textContent).toContain('body 412 tok · files 1')
  })

  it('Publish is disabled while there are errors; when valid it saves then publishes', async () => {
    api.skillsCheckDraft.mockResolvedValue(check(['A skill named "weekly-report" already exists.']))
    const onDone = vi.fn()
    const { rerender } = render(<SkillBuilder draft={null} onDone={onDone} />)
    type('Skill name', 'weekly-report')
    await settle()
    await waitFor(() => expect(btn('Publish skill').disabled).toBe(true))
    expect(document.body.textContent).toContain('A skill named "weekly-report" already exists.')
    api.skillsCheckDraft.mockResolvedValue(check())
    type('Skill body', 'Steps.')
    await settle()
    await waitFor(() => expect(btn('Publish skill').disabled).toBe(false))
    act(() => { fireEvent.click(btn('Publish skill')) })
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ slug: 'weekly-report' }))
    expect(api.skillsPublishDraft).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111')
    rerender(<></>)
  })

  it('rule checks on the draft are shown in words', async () => {
    render(<SkillBuilder draft={null} onDone={() => {}} />)
    act(() => { fireEvent.click(btn('Run rule checks')) })
    await waitFor(() => expect(document.querySelector('[data-draft-rules]')!.textContent).toBe('Rule checks: elevated. Remote image in skill text (line 7)'))
  })

  it('Test in chat saves, forces the draft active and closes Settings; Draft with the model prefills /skill-builder', async () => {
    const closed = vi.fn(); const composed = vi.fn()
    window.addEventListener(CLOSE_SETTINGS_EVENT, closed); window.addEventListener(COMPOSE_EVENT, composed)
    render(<SkillBuilder draft={{ id: '22222222-2222-2222-2222-222222222222', name: 'weekly-report', description: 'Use when notes.', body: 'Steps.', author: 'model', updatedAt: 0 }} onDone={() => {}} />)
    await settle()
    act(() => { fireEvent.click(btn('Test in chat')) })
    await waitFor(() => expect(getTestDraft()).toEqual({ id: '22222222-2222-2222-2222-222222222222', name: 'weekly-report', tokens: 412 }))
    expect(api.skillsSaveDraft).toHaveBeenCalledWith({ id: '22222222-2222-2222-2222-222222222222', name: 'weekly-report', description: 'Use when notes.', body: 'Steps.' })
    expect(closed).toHaveBeenCalled()
    act(() => { fireEvent.click(btn('Draft with the model instead')) })
    expect(composed.mock.calls[0][0].detail).toEqual({ text: '/skill-builder ' })
    window.removeEventListener(CLOSE_SETTINGS_EVENT, closed); window.removeEventListener(COMPOSE_EVENT, composed)
  })
})
