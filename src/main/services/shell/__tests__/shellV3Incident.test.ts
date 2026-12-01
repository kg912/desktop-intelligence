// specs/agent-shell-v3.md W1: the 2026-12-01 incident, reproduced. Each case is `it.fails` until the unit that fixes
// it (W3 banner, W4 worker error path, W6 git refusal) turns it into `it`. FakeShellBackend under ShellService; real
// temporary folders.
import { describe, it, expect, afterEach } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { ShellTools } from '../shellTools'
import { createWorkerShellBridge } from '../workerShellTools'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

/** The guest appends to a file in the first root's copy (what `echo x >> progress.md` does in the VM). */
const appendIn = (name: string): FakeResponder => (cmd, ctx) => {
  if (!cmd.startsWith('echo x >>')) return undefined
  appendFileSync(join(ctx.mounts[0].hostPath, name), 'x\n')
  return { output: '' }
}

function setup(o: { askBeforeEdit: boolean; responder?: FakeResponder }) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-v3incident-')))
  const repo = join(base, 'repo')
  mkdirSync(repo)
  writeFileSync(join(repo, 'progress.md'), 'p'.repeat(1024 * 1024))
  const vm = new FakeShellBackend(o.responder ? { responder: o.responder } : {})
  const shell = new ShellService({ backends: { vm }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 4, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
  svcs.push(shell)
  const tools = new ShellTools({
    shell,
    settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox' }),
    ready: () => ({ ok: true }),
    grants: () => [{ path: repo, access: 'write', askBeforeEdit: o.askBeforeEdit }],
    blockedNames: () => ['.env'],
    layers: () => ({ blocked: false, trusted: false, bypassAll: false }),
    dialog: async () => ({ approved: false, userNote: '', alwaysAllow: false }),
  })
  return { tools, vm, repo }
}

describe('W1: the incident of 2026-12-01', () => {
  it('cause of "(read-only)": a writable root with "Ask before edits" is never applied; the note now names that, not read-only', async () => {
    const { tools, repo } = setup({ askBeforeEdit: true, responder: appendIn('progress.md') })
    const r = await tools.call('bash', { command: 'echo x >> progress.md', description: 'Append' }, { chatId: 'c1' })
    expect(r.text).toContain(`[not applied: 1 file in ${repo} (edits there ask first; use fs_edit)]`)
    expect(r.text).not.toContain('(read-only)')
    expect(readFileSync(join(repo, 'progress.md'), 'utf8').endsWith('x\n')).toBe(false)
  })

  it('Y2: the result starts with the policy banner naming the root and fs_edit; not an error', async () => {
    const { tools, repo } = setup({ askBeforeEdit: true, responder: appendIn('progress.md') })
    const r = await tools.call('bash', { command: 'echo x >> progress.md', description: 'Append' }, { chatId: 'c1' })
    expect(r.text.split('\n')[0]).toBe(`[Nothing was written to your folder: ${repo} is one you edit with fs_edit, which asks you first. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]`)
    expect((r as { isError?: boolean }).isError).toBeFalsy()
  })

  it('Y6: a guest git commit is refused before it runs, naming git_commit', async () => {
    const { tools, vm } = setup({ askBeforeEdit: false })
    const r = await tools.call('bash', { command: 'git add -A && git commit -m "docs"', description: 'Commit' }, { chatId: 'c1' })
    expect(r.text).toBe('git add is not run in the sandbox: it would not reach your repository. Use the git_commit tool. Do not retry this command.')
    expect(vm.commands).toEqual([])
  })

  it('Y7 at apply: a guest commit on a writable root never reaches the host .git (HEAD, refs, objects, index)', async () => {
    const { tools, repo } = setup({
      askBeforeEdit: false,
      responder: (cmd, ctx) => {
        if (cmd !== 'fake-commit') return undefined
        const g = join(ctx.mounts[0].hostPath, '.git')
        writeFileSync(join(g, 'HEAD'), 'ref: refs/heads/evil\n')
        mkdirSync(join(g, 'refs/heads'), { recursive: true })
        writeFileSync(join(g, 'refs/heads/evil'), 'f'.repeat(40) + '\n')
        mkdirSync(join(g, 'objects/ff'), { recursive: true })
        writeFileSync(join(g, 'objects/ff/' + 'f'.repeat(38)), 'blob')
        writeFileSync(join(g, 'index'), 'guest index')
        return { output: '' }
      },
    })
    mkdirSync(join(repo, '.git/refs/heads'), { recursive: true })
    writeFileSync(join(repo, '.git/HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(repo, '.git/index'), 'host index')
    await tools.call('bash', { command: 'fake-commit', description: 'Commit' }, { chatId: 'c1' })
    expect(readFileSync(join(repo, '.git/HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
    expect(readFileSync(join(repo, '.git/index'), 'utf8')).toBe('host index')
    expect(existsSync(join(repo, '.git/refs/heads/evil'))).toBe(false)
    expect(existsSync(join(repo, '.git/objects'))).toBe(false)
  })

  it('Y4: a worker whose change was refused gets a tool error, not "approved: false" (which the sidecar shows as denied)', async () => {
    const { tools } = setup({ askBeforeEdit: false, responder: (cmd, ctx) => (cmd === 'leak' ? (writeFileSync(join(ctx.mounts[0].hostPath, '.env'), 'K=1\n'), { output: '' }) : undefined) })
    const bridge = createWorkerShellBridge({ tools, authorize: () => ({ trusted: true }) })
    const r = await bridge.call('bash', { command: 'leak', description: 'Write' }, { chatId: 'c1', runId: 'r1', agentId: 'a1', role: 'coder', model: 'm', requirePermissions: false, hitlTimeoutMs: 1000, writes: [join(base, 'repo')] })
    expect(r).toMatchObject({ approved: true, isError: true })
  })

  it('Y6/Y13 (worker): a git commit gets the run-panel refusal as a tool error, and nothing runs', async () => {
    const { tools, vm } = setup({ askBeforeEdit: false })
    const bridge = createWorkerShellBridge({ tools, authorize: () => ({ trusted: true }) })
    const r = await bridge.call('bash', { command: 'git commit -am "x"', description: 'Commit' }, { chatId: 'c1', runId: 'r1', agentId: 'a1', role: 'coder', model: 'm', requirePermissions: false, hitlTimeoutMs: 1000, writes: [join(base, 'repo')] })
    expect(r).toEqual({ approved: true, isError: true, text: "git commit is not run in the sandbox: it would not reach your repository. The user commits from the run's changes panel. Do not retry this command." })
    expect(vm.commands).toEqual([])
  })
})
