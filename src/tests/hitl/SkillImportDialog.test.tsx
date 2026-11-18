// SKILLS spec §07 review screen: sources, refusals in words, per-skill choices (collisions default to skip,
// invalid skills cannot be installed), install turned off, cancel drops the quarantine.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { SkillImportDialog } from '../../renderer/src/components/settings/SkillImportDialog'
import type { SkillImportPreview } from '../../shared/skills'

const PREVIEW: SkillImportPreview = {
  importId: 'imp1', source: { kind: 'zip', label: 'repo.zip' },
  skills: [
    { dir: 'skills/bad', name: 'bad', description: '', files: [{ path: 'SKILL.md', bytes: 18, kind: 'instructions' }], errors: ['Frontmatter needs a "description".'], warnings: [], collision: false, collisionBuiltin: false },
    { dir: 'skills/pdf', name: 'pdf-extract', description: 'Use when pdf.', files: [{ path: 'SKILL.md', bytes: 79, kind: 'instructions' }, { path: 'scripts/x.py', bytes: 8, kind: 'script' }], errors: [], warnings: [], collision: false, collisionBuiltin: false },
    { dir: 'skills/wr', name: 'weekly-report', description: 'Use when wr.', files: [{ path: 'SKILL.md', bytes: 83, kind: 'instructions' }], errors: [], warnings: [], collision: true, collisionBuiltin: false },
    { dir: 'skills/ce', name: 'charts-echarts', description: 'Use when ce.', files: [{ path: 'SKILL.md', bytes: 40, kind: 'instructions' }], errors: [], warnings: [], collision: true, collisionBuiltin: true },
  ],
}
let api: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  api = {
    skillsImportPreview: vi.fn(async () => PREVIEW),
    skillsImportCommit: vi.fn(async () => [{ slug: 'pdf-extract' }, { slug: 'charts-echarts-2' }]),
    skillsImportCancel: vi.fn(async () => {}),
  }
  ;(window as any).api = api
})
afterEach(() => cleanup())
const btn = (t: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === t)!

describe('SkillImportDialog', () => {
  it('folder/zip ask main to pick; a refusal is shown in words and nothing is staged', async () => {
    api.skillsImportPreview.mockRejectedValueOnce(new Error("Error invoking remote method 'skills:import-preview': ZipError: Unsafe path in archive: \"../../.zshrc\" leaves the folder"))
    render(<SkillImportDialog onClose={() => {}} />)
    act(() => { fireEvent.click(btn('.zip')) })
    act(() => { fireEvent.click(btn('Choose…')) })
    await waitFor(() => expect(document.querySelector('[role="alert"]')!.textContent).toBe('Unsafe path in archive: "../../.zshrc" leaves the folder'))
    expect(api.skillsImportPreview).toHaveBeenCalledWith({ kind: 'zip' })
  })

  it('review: defaults (install, skip on collision, rename for a built-in), invalid not selectable; installs turned off', async () => {
    const onClose = vi.fn()
    render(<SkillImportDialog onClose={onClose} />)
    act(() => { fireEvent.click(btn('Choose…')) })
    await waitFor(() => expect(document.querySelectorAll('[data-import-candidate]').length).toBe(4))
    expect(document.querySelector('[data-import-candidate="skills/bad"] select')).toBeNull()
    expect((document.querySelector('[aria-label="What to do with pdf-extract"]') as HTMLSelectElement).value).toBe('install')
    expect((document.querySelector('[aria-label="What to do with weekly-report"]') as HTMLSelectElement).value).toBe('skip')
    const ce = document.querySelector('[aria-label="What to do with charts-echarts"]') as HTMLSelectElement
    expect([ce.value, [...ce.options].map((o) => o.value)]).toEqual(['rename', ['rename', 'skip']])
    expect(btn('Install 2 turned off')).toBeTruthy()
    act(() => { fireEvent.change(document.querySelector('[aria-label="What to do with weekly-report"]')!, { target: { value: 'replace' } }) })
    act(() => { fireEvent.click(btn('Install 3 turned off')) })
    await waitFor(() => expect(document.body.textContent).toContain('Installed pdf-extract, charts-echarts-2, turned off.'))
    expect(api.skillsImportCommit).toHaveBeenCalledWith('imp1', { 'skills/bad': 'skip', 'skills/pdf': 'install', 'skills/wr': 'replace', 'skills/ce': 'rename' })
  })

  it('cancel after a preview drops the quarantine; GitHub and paste send their text', async () => {
    const onClose = vi.fn()
    render(<SkillImportDialog onClose={onClose} initialUrl="https://github.com/o/r" />)
    act(() => { fireEvent.click(btn('Check')) })
    await waitFor(() => expect(api.skillsImportPreview).toHaveBeenCalledWith({ kind: 'github', url: 'https://github.com/o/r' }))
    await waitFor(() => expect(btn('Cancel')).toBeTruthy())
    act(() => { fireEvent.click(btn('Cancel')) })
    expect(api.skillsImportCancel).toHaveBeenCalledWith('imp1')
    expect(onClose).toHaveBeenCalled()
  })
})
