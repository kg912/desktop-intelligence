// SKILLS_SPEC_V2 §08 script approval dialog: the exact file, interpreter, hash and arguments; Run once / Always allow
// this version / Deny, and no "Allow this session" (an approval is pinned to the file hash, never to a session).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import { McpPermissionDialog } from '../../renderer/src/components/chat/McpPermissionDialog'
import { SkillsSettingsPanel } from '../../renderer/src/components/settings/SkillsSettingsPanel'
import { defaultSkillsSettings, sanitizeSkillsSettings } from '../../shared/skills'
import type { McpToolPermissionRequest } from '../../shared/types'

afterEach(cleanup)

const sha = '3fa9' + '0'.repeat(58) + 'c1'
const request: McpToolPermissionRequest = {
  serverName: 'skill-script', toolName: 'run_skill_script', requestId: 'q1', chatId: 'c1', timeoutMs: 60_000,
  args: { skill: 'pdf-tools', script: 'scripts/extract.py', interpreter: 'python3', sha256: sha, args: ['report.pdf', '--pages', '1-3'] },
}

describe('script approval dialog', () => {
  it('shows the skill, file, interpreter, short hash and arguments, and the sandbox sentence', () => {
    render(<McpPermissionDialog request={request} onRespond={() => {}} />)
    expect(screen.getByText('Run a script from pdf-tools?')).toBeTruthy()
    expect(screen.getByTestId('script-file').textContent).toBe('scripts/extract.py · python3 · sha256 3fa9…c1')
    expect(screen.getByTestId('script-args').textContent).toBe('args: report.pdf --pages 1-3')
    expect(screen.getByText(/You are approving this exact file\. If it changes, you will be asked again\./)).toBeTruthy()
    expect(screen.queryByText('Allow this session')).toBeNull()
  })

  it.each([
    ['Run once', { approved: true, alwaysAllow: false }],
    ['Always allow this version', { approved: true, alwaysAllow: 'forever' }],
    ['Deny', { approved: false, alwaysAllow: false }],
  ])('%s answers %j', (label, want) => {
    const onRespond = vi.fn()
    render(<McpPermissionDialog request={request} onRespond={onRespond} />)
    fireEvent.click(screen.getByText(label))
    expect(onRespond).toHaveBeenCalledWith({ requestId: 'q1', userNote: '', ...want })
  })
})

describe('Settings → Skill scripts', () => {
  it('is a real switch, off by default, and saves scriptsEnabled', async () => {
    const save = vi.fn(async (x: unknown) => x)
    ;(window as any).api = {
      skillsList: vi.fn(async () => []), skillsBudget: vi.fn(async () => ({ indexTokens: 0, indexCap: 1500 })),
      skillsGetSettings: vi.fn(async () => defaultSkillsSettings()), skillsSaveSettings: save, onSkillsChanged: vi.fn(() => () => {}),
    }
    render(<SkillsSettingsPanel />)
    const find = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Index limits, scanning and scripts'))
    await waitFor(() => expect(find()).toBeTruthy())
    const more = find()!
    act(() => { fireEvent.click(more) })
    const sw = document.querySelector('[aria-label="Skill scripts"]') as HTMLButtonElement
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(sw.disabled).toBe(false)
    act(() => { fireEvent.click(sw) })
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ scriptsEnabled: true })))
  })

  it('an old settings file without the key reads as off; only literal true turns it on', () => {
    expect(sanitizeSkillsSettings({}).scriptsEnabled).toBe(false)
    expect(sanitizeSkillsSettings({ scriptsEnabled: 'yes' }).scriptsEnabled).toBe(false)
    expect(sanitizeSkillsSettings({ scriptsEnabled: true }).scriptsEnabled).toBe(true)
  })
})
