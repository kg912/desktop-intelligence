// specs/agent-shell-and-parity.md X37 (at the service level): every command, apply (counts and refusals), gate,
// escalation and profile choice is traced with the agent id, scope, backend, VM id and policy hash; no environment
// value (seeded fakes) appears in any event.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools } from '../shellTools'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
  delete process.env.DI_FAKE_SECRET
})

function setup(settings: Partial<ReturnType<typeof defaultShellToolingSettings>> = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-shelltrace-')))
  const app = join(base, 'app')
  mkdirSync(app)
  writeFileSync(join(app, 'a.txt'), 'a\n')
  process.env.DI_FAKE_SECRET = 'sk-fake-seeded-0123456789'
  const events: Record<string, unknown>[] = []
  const vm = new FakeShellBackend({
    responder: (cmd, ctx) => {
      if (cmd !== 'write') return undefined
      const f = join(ctx.mounts[0].hostPath, 'a.txt')
      writeFileSync(f, 'b\n'); utimesSync(f, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
      writeFileSync(join(ctx.mounts[0].hostPath, '.env'), 'X=1\n')
      return { output: 'done\n' }
    },
  })
  const shell = new ShellService({ backends: { vm, seatbelt: new FakeShellBackend() }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 }, trace: (e) => events.push(e) })
  svcs.push(shell)
  const tools = new ShellTools({
    shell,
    settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox', ...settings }),
    ready: () => ({ ok: true }),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }],
    blockedNames: () => ['.env'],
    layers: () => ({ blocked: false, trusted: false, bypassAll: false }),
    dialog: async () => ({ approved: true, userNote: '', alwaysAllow: false }),
    trace: (e) => events.push(e),
  })
  return { tools, events }
}
const agent = { chatId: 'c1', runId: 'r1', agentId: 'a1', role: 'Coder', model: 'm', writes: [] as string[], hitlTimeoutMs: 1000 }

describe('X37 trace', () => {
  it('decision, start, command with apply counts and refusals, each with agent, scope, backend, VM id and policy hash', async () => {
    const { tools, events } = setup()
    await tools.call('bash', { command: 'write', description: 'w' }, { ...agent, writes: [] }, { callId: 'k1' })
    const decision = events.find((e) => e.type === 'shell_decision')!
    const start = events.find((e) => e.type === 'shell_start')!
    const exec = events.find((e) => e.type === 'shell_exec')!
    expect(decision).toMatchObject({ scope: 'run:r1:agent:a1', agentId: 'a1', callId: 'k1', action: 'allow', source: 'mode', mode: 'auto-in-sandbox', isolation: 'vm', command: 'write', policyHash: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(start).toMatchObject({ scope: 'run:r1:agent:a1', agentId: 'a1', backend: 'fake', vmId: 'fake-1', policyHash: decision.policyHash })
    expect(exec).toMatchObject({ scope: 'run:r1:agent:a1', agentId: 'a1', backend: 'fake', vmId: 'fake-1', policyHash: decision.policyHash, exitCode: 0, timedOut: false,
      applied: [], refused: [{ path: '.env', reason: 'matches a blocked file name (.env)' }], notApplied: 1, durationMs: expect.any(Number) })
  })

  it('profile consent and network escalation are traced', async () => {
    const { tools, events } = setup({ shellIsolation: 'seatbelt', shellNetworkEscalation: true })
    await tools.call('bash', { command: 'true', description: 't' }, { chatId: 'c2' })
    await tools.call('bash_request_network', { hosts: ['example.org'], reason: 'r' }, { chatId: 'c2' })
    expect(events.find((e) => e.type === 'shell_profile')).toMatchObject({ scope: 'chat:c2', agentId: null, isolation: 'seatbelt', consented: true })
    expect(events.find((e) => e.type === 'shell_escalation')).toMatchObject({ scope: 'chat:c2', hosts: ['example.org'], approved: true })
  })

  it('no event carries an environment value or a seeded secret', async () => {
    const { tools, events } = setup()
    await tools.call('bash', { command: 'write', description: 'w' }, agent, { callId: 'k1' })
    const all = JSON.stringify(events)
    expect(all).not.toContain('sk-fake-seeded')
    expect(all).not.toContain('GIT_CONFIG_GLOBAL')
    expect(all).not.toContain('/home/agent')
  })

  it('v3 W12: shell_apply_report per command: per root mode and outcome counts, paths with outcome and reason, the banner kind, isError; never file contents', async () => {
    const { tools, events } = setup()
    await tools.call('bash', { command: 'write', description: 'w' }, { chatId: 'c3' }, { callId: 'k9' })
    const report = events.find((e) => e.type === 'shell_apply_report')!
    expect(report).toEqual({
      type: 'shell_apply_report', scope: 'chat:c3', agentId: null, callId: 'k9', isError: true, banner: ['error'],
      roots: [{ root: expect.stringMatching(/\/app$/), mode: 'saved', saved: 1, policy: 0, refused: 1, failed: 0, declined: 0 }],
      paths: [{ path: '.env', outcome: 'refused', why: 'matches a blocked file name (.env)' }, { path: 'a.txt', outcome: 'saved', why: 'modified' }],
    })
    // The guest wrote "X=1" into .env and "b" into a.txt: no event carries either.
    expect(JSON.stringify(events)).not.toContain('X=1')
  })

  it('v3 W12: git_commit is traced with the scope, files, branch and the hash or the error (no message text)', async () => {
    const events: Record<string, unknown>[] = []
    const { ShellTools: T } = await import('../shellTools')
    const { tools: base0 } = setup()
    const t = new T({
      shell: (base0 as unknown as { d: { shell: ShellService } }).d.shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true }), ready: () => ({ ok: true }),
      grants: () => [], blockedNames: () => [], layers: () => ({ blocked: false, trusted: false, bypassAll: true }), dialog: async () => ({ approved: true, userNote: '', alwaysAllow: false }),
      trace: (e) => events.push(e), committable: () => ['/Users/you/p/a.txt'],
      git: { preview: async () => ({ ok: true, repo: '/Users/you/p', branch: 'main' }), commit: async () => ({ ok: true, hash: 'f'.repeat(40), text: 'committed' }) },
    })
    await t.call('git_commit', { paths: ['/Users/you/p/a.txt'], message: 'secret-message-text' }, { chatId: 'c4' })
    expect(events.find((e) => e.type === 'git_commit')).toEqual({ type: 'git_commit', scope: 'chat:c4', agentId: null, ok: true, files: ['/Users/you/p/a.txt'], branch: 'main', hash: 'f'.repeat(40) })
    expect(JSON.stringify(events)).not.toContain('secret-message-text')
  })
})
