// specs/agent-shell-v3.md 3.5 (V5), Y12, Y13 first half: the git_commit tool. Single chat only; the user approves every
// call in a dialog in every mode (rules and trust cannot approve it); only the chat's bypass-all skips the dialog.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools, type ShellDialog, type ShellToolsDeps } from '../shellTools'
import { createWorkerShellBridge } from '../workerShellTools'
import { defaultShellToolingSettings, type ShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => { for (const s of svcs.splice(0)) await s.shutdown(); if (base) rmSync(base, { recursive: true, force: true }) })

function setup(o: { settings?: Partial<ShellToolingSettings>; bypass?: boolean; trusted?: boolean; approve?: boolean; preview?: { ok: boolean; text?: string } } = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-gitcommit-tool-')))
  const app = join(base, 'app'); mkdirSync(app)
  const shell = new ShellService({ backends: { vm: new FakeShellBackend() }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
  svcs.push(shell)
  const dialogs: ShellDialog[] = []
  const git = {
    preview: vi.fn(async () => (o.preview ?? { ok: true, branch: 'main', repo: app }) as never),
    commit: vi.fn(async () => ({ ok: true, hash: 'a'.repeat(40), branch: 'main', files: 1, text: 'committed aaaaaaa on main: 1 file; hooks not run; not pushed.' }) as never),
  }
  const deps: ShellToolsDeps = {
    shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true, ...o.settings }), ready: () => ({ ok: true }),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }], blockedNames: () => [],
    layers: () => ({ blocked: false, trusted: !!o.trusted, bypassAll: !!o.bypass }),
    dialog: async (d) => { dialogs.push(d); return { approved: o.approve ?? true, userNote: '', alwaysAllow: false } },
    git, committable: () => [join(app, 'CLAUDE.md')],
  }
  return { tools: new ShellTools(deps), dialogs, git, app }
}
const args = (app: string) => ({ paths: [join(app, 'CLAUDE.md')], message: 'docs: rewrite CLAUDE.md' })

describe('Y12: approval is not skippable', () => {
  it('offered in a chat, never to workers', () => {
    const { tools } = setup()
    expect(tools.schemas({ chatId: 'c1' }).map((t) => t.function.name)).toContain('git_commit')
    expect(tools.schemas('worker').map((t) => t.function.name)).not.toContain('git_commit')
  })

  it('every mode, an allow-all rule and trust still open the dialog with message, files, branch and the hooks sentence', async () => {
    for (const mode of ['ask', 'ask-unless-safe', 'auto-in-sandbox'] as const) {
      const { tools, dialogs, git, app } = setup({ settings: { shellApproval: mode, shellRules: { deny: [], ask: [], allow: ['*', 'git_commit *'] } }, trusted: true })
      const r = await tools.call('git_commit', args(app), { chatId: 'c1' })
      expect(dialogs).toEqual([{ kind: 'git', chatId: 'c1', timeoutMs: 300_000, args: { message: 'docs: rewrite CLAUDE.md', files: [join(app, 'CLAUDE.md')], branch: 'main', repo: app, note: 'Commits only these files. Git hooks are not run (the app does not run repository scripts on your Mac). Nothing is pushed.' } }])
      expect(git.commit).toHaveBeenCalledWith({ paths: [join(app, 'CLAUDE.md')], message: 'docs: rewrite CLAUDE.md', allowed: [join(app, 'CLAUDE.md')] })
      expect(r).toEqual({ ok: true, text: `committed aaaaaaa on main: 1 file; hooks not run; not pushed.\nHEAD is now ${'a'.repeat(40)}.` })
      await svcs.splice(0)[0].shutdown(); rmSync(base, { recursive: true, force: true }); base = ''
    }
  })

  it("the chat's bypass-all commits without the dialog", async () => {
    const { tools, dialogs, git, app } = setup({ bypass: true })
    expect((await tools.call('git_commit', args(app), { chatId: 'c1' })).ok).toBe(true)
    expect([dialogs.length, git.commit.mock.calls.length]).toEqual([0, 1])
  })

  it('declining is a plain refusal and nothing is committed; a check that fails never asks', async () => {
    const d = setup({ approve: false })
    expect(await d.tools.call('git_commit', args(d.app), { chatId: 'c1' })).toEqual({ ok: false, denied: true, text: 'Tool call denied by user.\nDo not attempt this tool call again in this conversation.' })
    expect(d.git.commit).not.toHaveBeenCalled()
    await svcs.splice(0)[0].shutdown(); rmSync(base, { recursive: true, force: true })
    const f = setup({ preview: { ok: false, text: 'Git has no user.name and user.email for this repository.' } })
    expect(await f.tools.call('git_commit', args(f.app), { chatId: 'c1' })).toEqual({ ok: false, isError: true, text: 'Git has no user.name and user.email for this repository.' })
    expect([f.dialogs.length, f.git.commit.mock.calls.length]).toEqual([0, 0])
  })

  it('bad arguments are refused without asking', async () => {
    const { tools, dialogs, app } = setup()
    expect(await tools.call('git_commit', { paths: [], message: 'm' }, { chatId: 'c1' })).toEqual({ ok: false, isError: true, text: 'git_commit needs "paths" (absolute paths of files changed in this chat) and a "message".' })
    expect(await tools.call('git_commit', { paths: [join(app, 'a')], message: ' ' }, { chatId: 'c1' })).toMatchObject({ ok: false })
    expect(dialogs).toEqual([])
  })
})

describe('Y13 (first half): workers never commit', () => {
  it('a worker calling git_commit (not offered) is refused as a tool error and nothing runs', async () => {
    const { tools, git, app } = setup({ bypass: true })
    const bridge = createWorkerShellBridge({ tools, authorize: () => ({ trusted: true }) })
    expect(await bridge.call('git_commit', args(app), { chatId: 'c1', runId: 'r', agentId: 'a', role: 'Coder', model: 'm', requirePermissions: false, hitlTimeoutMs: 1000, writes: [app] }))
      .toEqual({ approved: true, isError: true, text: "Workers cannot commit; the user commits from the run's changes panel." })
    expect([git.preview.mock.calls.length, git.commit.mock.calls.length]).toEqual([0, 0])
  })
})

describe('section 6: nothing of GitCommitService is loaded with the shell off', () => {
  it('it is reachable only through a dynamic import (type-only imports elsewhere)', async () => {
    const { readFileSync, readdirSync, statSync } = await import('fs')
    const files: string[] = []
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== '__tests__') walk(p) } else if (p.endsWith('.ts')) files.push(p) } }
    walk(join(__dirname, '..', '..', '..'))
    const statics = files.filter((f) => !f.endsWith('GitCommitService.ts') && /^import (?!type )[^\n]*['"][./]*(?:git\/)?GitCommitService['"]/m.test(readFileSync(f, 'utf8')))
    expect(statics).toEqual([])
    expect(readFileSync(join(__dirname, '..', 'shellInstance.ts'), 'utf8')).toContain("import('../git/GitCommitService')")
  })
})
