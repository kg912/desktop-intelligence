// specs/agent-shell-v3.md W20 (Y26): the Settings copy says what the shell does with each folder and with git, and no
// new user-facing text says "DI". The "Ask before edits" chip no longer says "read only" (the incident's confusion).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { ShellToolingSettingsPanel } from '../../renderer/src/components/settings/ShellToolingSettingsPanel'
import { defaultShellToolingSettings } from '../../shared/agentTools'

afterEach(() => { cleanup(); delete (window as any).api })

describe('Shell Tooling copy (v3)', () => {
  it('folder chips, the VM line and the git paragraph', async () => {
    ;(window as any).api = {
      shellGetSettings: vi.fn(async () => ({ ...defaultShellToolingSettings(), shell: true })),
      fsGetSettings: vi.fn(async () => ({ home: '/Users/you', settings: { enabled: true, roots: [
        { path: '/Users/you/docs', access: 'read', askBeforeEdit: true }, { path: '/Users/you/repo', access: 'write', askBeforeEdit: true }, { path: '/Users/you/app', access: 'write', askBeforeEdit: false },
      ] } })),
      shellVmStatus: vi.fn(async () => ({ ok: true })), onShellVmProgress: () => () => {},
    }
    render(<ShellToolingSettingsPanel />)
    await waitFor(() => expect(screen.getAllByTestId('shell-root-chip').length).toBe(3))
    expect(screen.getAllByTestId('shell-root-chip').map((c) => c.textContent)).toEqual(['read only', 'commands work on a copy; edits ask first', 'changes applied'])
    expect(screen.getByText(/A Linux virtual machine with its own kernel\./).textContent).toBe('A Linux virtual machine with its own kernel. Agents work on a private copy of your folders; a change comes back only to a folder below whose commands can change it, and a result says when one did not. Nothing inside .git comes back.')
    expect(screen.getByTestId('shell-git-help').textContent).toBe('Git: commands can run git status, diff and log, but never commit, switch branches or change history in your folders. Commits are made by the app on your Mac when you approve them (git_commit in a chat, Commit… in a run\'s changes panel). Repository hooks are not run and nothing is pushed.')
  })
})

describe('Y26: no "DI" in new user-facing text', () => {
  it('the v3 components and the shell result strings', () => {
    const files = ['renderer/src/components/chat/ShellBlock.tsx', 'renderer/src/components/chat/ShellPane.tsx', 'renderer/src/components/chat/FsRunChangesPanel.tsx',
      'renderer/src/components/chat/ShellPermissionDialog.tsx', 'renderer/src/components/settings/ShellToolingSettingsPanel.tsx', 'main/services/shell/workspaceApply.ts',
      'main/services/shell/workspaceMap.ts', 'main/services/git/GitCommitService.ts', 'main/services/git/runCommit.ts']
    for (const f of files) {
      const code = readFileSync(join(__dirname, '../..', f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
      const strings = code.match(/(['"`])(?:(?!\1)[^\\\n]|\\.)*\1/g) ?? []
      expect(strings.filter((s) => /\bDI\b/.test(s)), f).toEqual([])
    }
  })
})
