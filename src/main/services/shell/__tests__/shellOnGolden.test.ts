// specs/agent-shell-v3.md Y16 (shell on): the single-chat SHELL part and tool list with the shell offered, as reviewed
// in the progress row of the unit that changed them. Regenerate only on purpose: DI_WRITE_GOLDENS=1 npx vitest run
// <this file> (and name the reason in progress.md). The shell-off goldens are ChatServiceShellGolden / MultiAgentShellGolden.
import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools, fsSchemasWithShell } from '../shellTools'
import { FS_TOOLS } from '../../fs/fsToolSchemas'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'

const GOLDEN = join(__dirname, '..', '..', '__tests__', 'fixtures', 'agent-shell-golden', 'singleChat-shellOn-v3.json')

describe('Y16 golden: single chat with the shell on (v3)', () => {
  it('SHELL part and tool list equal the reviewed capture', () => {
    const shell = new ShellService({ backends: { vm: new FakeShellBackend() }, shellRoot: '/Users/you/Library/Application Support/x/shell', instanceId: 't', maxLive: 1, queueTimeoutMs: 1, idleMs: { chat: 1, run: 1 } })
    const t = new ShellTools({
      shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true }), ready: () => ({ ok: true }),
      grants: () => [{ path: '/Users/you/projects/app', access: 'write', askBeforeEdit: false }, { path: '/Users/you/notes', access: 'read', askBeforeEdit: true }],
      blockedNames: () => ['.env'], layers: () => ({ blocked: false, trusted: false, bypassAll: false }), dialog: async () => ({ approved: false, userNote: '', alwaysAllow: false }),
      git: { preview: async () => ({ ok: false, text: '' }), commit: async () => ({ ok: false, text: '' }) },
    })
    const got = { systemPart: t.systemPart('chat-golden'), tools: [...fsSchemasWithShell(FS_TOOLS), ...t.schemas({ chatId: 'chat-golden' })] }
    if (process.env.DI_WRITE_GOLDENS) { mkdirSync(join(GOLDEN, '..'), { recursive: true }); writeFileSync(GOLDEN, JSON.stringify(got, null, 2) + '\n') }
    expect(got).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')))
  })
})
