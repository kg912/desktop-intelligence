// specs/agent-shell-and-parity.md 3.1 (tool surface, offering rules), 3.3 (decision order), D2 and X34 (profile
// consent), X11/X12 (block beats bypass; per-command consent), X33 (network escalation). The shared choke point both
// surfaces call; FakeShellBackend under ShellService, a scripted dialog.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools, BASH_TOOL, PUBLIC_INTERNET_CONSENT, type ShellDialog, type ShellToolsDeps } from '../shellTools'
import { defaultShellToolingSettings, type ShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

function setup(over: { settings?: Partial<ShellToolingSettings>; ready?: ShellToolsDeps['ready']; answers?: ((d: ShellDialog) => { approved: boolean; userNote?: string; alwaysAllow?: 'session' | false })[]; bypass?: boolean; trusted?: boolean; blocked?: boolean } = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-shelltools-')))
  const app = join(base, 'app')
  mkdirSync(app)
  writeFileSync(join(app, 'a.txt'), 'a\n')
  const vm = new FakeShellBackend()
  const seatbelt = new FakeShellBackend()
  const shell = new ShellService({ backends: { vm, seatbelt }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 4, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
  svcs.push(shell)
  const dialogs: ShellDialog[] = []
  const answers = [...(over.answers ?? [])]
  const settings = { ...defaultShellToolingSettings(), shell: true, ...over.settings }
  const tools = new ShellTools({
    shell,
    settings: () => settings,
    ready: over.ready ?? (() => ({ ok: true })),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }],
    blockedNames: () => ['.env'],
    layers: (agent) => {
      if (agent && over.blocked) return { blocked: true, trusted: false, bypassAll: !!over.bypass }
      return { blocked: false, trusted: !!agent && !!over.trusted, bypassAll: !!over.bypass }
    },
    dialog: async (d) => {
      dialogs.push(d)
      const a = answers.shift()
      return a ? { userNote: '', alwaysAllow: false, ...a(d) } : { approved: false, userNote: '', alwaysAllow: false }
    },
  })
  return { tools, shell, vm, seatbelt, dialogs, app, settings }
}
const chat = { chatId: 'c1' }
const agent = { chatId: 'c1', runId: 'r1', agentId: 'a1', role: 'coder', model: 'm', writes: [] as string[], hitlTimeoutMs: 120_000 }
const yes = () => ({ approved: true })

describe('offering rules (3.1)', () => {
  it('bash is offered only with the shell on and the selected backend ready; never another backend in its place', () => {
    expect(setup().tools.schemas().map((t) => t.function.name)).toEqual(['bash'])
    expect(setup({ settings: { shell: false } }).tools.schemas()).toEqual([])
    expect(setup({ ready: (iso) => (iso === 'vm' ? { ok: false, reason: 'The virtual machine is not set up yet.' } : { ok: true }) }).tools.schemas()).toEqual([])
    // Escalation is hidden by the settings sanitiser (NAMED_HOSTS_HTTPS); the tool itself still works when set.
    expect(setup({ settings: { shellNetworkEscalation: true } }).tools.schemas().map((t) => t.function.name)).toEqual(['bash', 'bash_request_network'])
    expect(BASH_TOOL.function.parameters).toEqual({
      type: 'object',
      properties: {
        command: { type: 'string', description: expect.any(String) },
        description: { type: 'string', description: expect.any(String) },
        timeout_ms: { type: 'number', description: expect.any(String) },
        restart: { type: 'boolean', description: expect.any(String) },
      },
      required: ['command', 'description'],
    })
  })
})

describe('decision order (3.3) in single chat', () => {
  it('ask mode: every command shows the dialog with the full command, folder, isolation, network and write scope; approve runs it', async () => {
    const { tools, dialogs, app } = setup({ answers: [yes] })
    const r = await tools.call('bash', { command: 'echo hi; ls', description: 'List' }, chat)
    expect(dialogs).toEqual([{ kind: 'command', chatId: 'c1', timeoutMs: 60_000, args: { command: 'echo hi; ls', description: 'List', isolation: 'vm', network: 'none', writeScope: [app], decidedBy: 'Asks before every command.', pattern: null } }])
    // The first result of a scope starts with the workspace map (v3 V6).
    expect(r).toMatchObject({ ok: true, text: '[/work/app: files read and edit | shell changes are saved here]\n[network is off]\nexit 0 in /work/app\nhi; ls\n' })
  })

  it('a denial returns the user note to the model and runs nothing; an unanswered dialog is a denial', async () => {
    const { tools, vm } = setup({ answers: [() => ({ approved: false, userNote: 'not now' })] })
    expect(await tools.call('bash', { command: 'rm x', description: 'Remove' }, chat)).toEqual({ ok: false, denied: true, text: 'Tool call denied by user.\nUser reason: "not now"\nDo not attempt this tool call again in this conversation.' })
    expect(await tools.call('bash', { command: 'rm y', description: 'Remove' }, chat)).toEqual({ ok: false, denied: true, text: 'Tool call denied by user.\nDo not attempt this tool call again in this conversation.' })
    expect(vm.commands).toEqual([])
  })

  it('a deny rule denies without a dialog, also under bypass-all; bypass-all skips the dialog otherwise', async () => {
    const { tools, dialogs } = setup({ settings: { shellRules: { deny: ['npm publish *'], ask: [], allow: [] } }, bypass: true })
    expect(await tools.call('bash', { command: 'npm publish x', description: 'Publish' }, chat)).toEqual({ ok: false, denied: true, text: 'Denied by your rule "npm publish *". Do not retry this command.' })
    expect((await tools.call('bash', { command: 'echo ok', description: 'Echo' }, chat)).ok).toBe(true)
    expect(dialogs).toEqual([])
  })

  it('"Allow <pattern> for this chat" adds a chat-scoped allow rule from the parsed command, never a tool-wide allow', async () => {
    const { tools, dialogs } = setup({ answers: [() => ({ approved: true, alwaysAllow: 'session' })] })
    await tools.call('bash', { command: 'npm run build', description: 'Build' }, chat)
    expect((dialogs[0].args as { pattern: string | null }).pattern).toBe('npm run *')
    expect((await tools.call('bash', { command: 'npm run test', description: 'Test' }, chat)).ok).toBe(true)
    expect(dialogs.length).toBe(1)
    await tools.call('bash', { command: 'curl x', description: 'Fetch' }, chat)
    expect(dialogs.length).toBe(2)
    expect((await tools.call('bash', { command: 'npm run x', description: 'X' }, { chatId: 'c2' })).ok).toBe(false)
  })

  it('restart: true discards the session first', async () => {
    const { tools, vm } = setup({ settings: { shellApproval: 'auto-in-sandbox' } })
    await tools.call('bash', { command: 'cd /tmp', description: 'cd' }, chat)
    const r = await tools.call('bash', { command: 'pwd', description: 'pwd', restart: true }, chat)
    // restart ends the scope, so the fresh one starts with the workspace map again (v3 V6).
    expect([r.text, vm.starts.length]).toEqual(['[/work/app: files read and edit | shell changes are saved here]\n[network is off]\nexit 0 in /work/app\n/work/app\n', 2])
  })

  it('missing or malformed arguments are refused plainly before anything else', async () => {
    const { tools } = setup()
    expect(await tools.call('bash', { command: '', description: 'x' }, chat)).toEqual({ ok: false, text: 'bash needs a non-empty "command" and a one-sentence "description".' })
    expect(await tools.call('bash', { command: 'ls' }, chat)).toEqual({ ok: false, text: 'bash needs a non-empty "command" and a one-sentence "description".' })
  })
})

describe('hard denials and agent layers (X11)', () => {
  it('the shell not ready is a hard denial', async () => {
    const { tools } = setup({ ready: () => ({ ok: false, reason: 'The virtual machine is not set up yet.' }) })
    expect(await tools.call('bash', { command: 'ls', description: 'ls' }, chat)).toEqual({ ok: false, text: 'The shell is not available: The virtual machine is not set up yet.' })
  })

  it('a blocked agent is denied with bypass-all on; a trusted agent skips only the dialog', async () => {
    const blocked = setup({ blocked: true, bypass: true })
    expect(await blocked.tools.call('bash', { command: 'ls', description: 'ls' }, agent)).toEqual({ ok: false, denied: true, text: 'coder is blocked for this run.' })
    const trusted = setup({ trusted: true, settings: { shellRules: { deny: ['rm -rf *'], ask: ['npm publish *'], allow: [] } }, answers: [() => ({ approved: false })] })
    expect((await trusted.tools.call('bash', { command: 'ls', description: 'ls' }, agent)).ok).toBe(true)
    expect((await trusted.tools.call('bash', { command: 'rm -rf /', description: 'x' }, agent)).ok).toBe(false)
    expect((await trusted.tools.call('bash', { command: 'npm publish x', description: 'x' }, agent)).ok).toBe(false)
    expect(trusted.dialogs.map((d) => (d.args as { command: string }).command)).toEqual(['npm publish x'])
  })

  it('a worker dialog names the agent and uses the run timeout; its scope is its own', async () => {
    const { tools, dialogs, shell } = setup({ answers: [yes] })
    await tools.call('bash', { command: 'ls', description: 'ls' }, agent)
    expect(dialogs[0]).toMatchObject({ kind: 'command', agent: { runId: 'r1', agentId: 'a1', role: 'coder', model: 'm' }, timeoutMs: 120_000, args: { writeScope: [] } })
    expect(shell.handleFor('run:r1:agent:a1')).not.toBe(null)
  })
})

describe('profile consent (D2, X34)', () => {
  it('the Seatbelt profile asks once per chat; a denial refuses; auto-in-sandbox is refused on it (asks instead)', async () => {
    const { tools, dialogs, seatbelt } = setup({ settings: { shellIsolation: 'seatbelt', shellApproval: 'auto-in-sandbox' }, answers: [() => ({ approved: false }), yes, yes, yes] })
    expect(await tools.call('bash', { command: 'ls', description: 'ls' }, chat)).toEqual({ ok: false, denied: true, text: 'The user did not allow commands to run directly on the Mac for this chat.' })
    expect(dialogs.map((d) => d.kind)).toEqual(['isolation'])
    expect((await tools.call('bash', { command: 'ls', description: 'ls' }, chat)).ok).toBe(true)
    expect(dialogs.map((d) => d.kind)).toEqual(['isolation', 'isolation', 'command'])
    await tools.call('bash', { command: 'pwd', description: 'pwd' }, chat)
    expect(dialogs.map((d) => d.kind)).toEqual(['isolation', 'isolation', 'command', 'command'])
    expect(seatbelt.starts.length).toBe(1)
  })

  it('a chat keeps the profile it started with when the setting changes; the VM is never used in its place', async () => {
    const { tools, settings, vm, seatbelt } = setup({ settings: { shellIsolation: 'seatbelt', shellApproval: 'auto-in-sandbox' }, answers: [yes, yes] })
    await tools.call('bash', { command: 'ls', description: 'ls' }, chat)
    settings.shellIsolation = 'vm'
    await tools.call('bash', { command: 'ls', description: 'ls' }, chat)
    expect([seatbelt.starts.length, vm.starts.length]).toEqual([1, 0])
  })
})

describe('public internet (D19 g)', () => {
  it('asks once per chat with the warning, also under bypass-all; approved: that chat is public; denied: offline, and the command still asks as usual', async () => {
    const { tools, dialogs, vm } = setup({ settings: { shellNetwork: 'public', shellApproval: 'auto-in-sandbox' }, bypass: true, answers: [yes] })
    await tools.call('bash', { command: 'true', description: 'd' }, chat)
    await tools.call('bash', { command: 'true', description: 'd' }, chat)
    expect(dialogs.map((d) => d.kind)).toEqual(['internet'])
    expect(dialogs[0]).toMatchObject({ timeoutMs: 300_000, args: { message: PUBLIC_INTERNET_CONSENT } })
    expect(vm.starts.at(-1)!.policy.network.mode).toBe('public')
    expect(tools.policyFor({ chatId: 'c2' }, 'vm').network.mode).toBe('none')
    const b = setup({ settings: { shellNetwork: 'public', shellApproval: 'auto-in-sandbox' }, answers: [() => ({ approved: false })] })
    expect((await b.tools.call('bash', { command: 'true', description: 'd' }, chat)).ok).toBe(true)
    expect([b.dialogs.length, b.vm.starts.at(-1)!.policy.network.mode]).toEqual([1, 'none'])
    expect(b.tools.systemPart('c1')).toContain('The shell is offline.')
  })

  it('a run asks once for all its agents; the Seatbelt profile never gets public (no dialog, offline)', async () => {
    const { tools, dialogs, vm } = setup({ settings: { shellNetwork: 'public', shellApproval: 'auto-in-sandbox' }, answers: [yes] })
    await tools.call('bash', { command: 'true', description: 'd' }, agent)
    await tools.call('bash', { command: 'true', description: 'd' }, { ...agent, agentId: 'a2' })
    expect([dialogs.map((d) => d.kind), vm.starts.map((s) => s.policy.network.mode)]).toEqual([['internet'], ['public', 'public']])
    expect(tools.systemPart('c9')).toBeTruthy()
    const sb = setup({ settings: { shellNetwork: 'public', shellIsolation: 'seatbelt' }, answers: [yes, yes] })
    await sb.tools.call('bash', { command: 'true', description: 'd' }, chat)
    expect([sb.dialogs.map((d) => d.kind), sb.seatbelt.starts.at(-1)!.policy.network.mode]).toEqual([['isolation', 'command'], 'none'])
  })
})

describe('network escalation (X33)', () => {
  it('refuses IPs, wildcards, local, private, metadata and host-alias names with no dialog', async () => {
    const { tools, dialogs } = setup({ settings: { shellNetworkEscalation: true } })
    for (const h of ['1.2.3.4', '[::1]', '*', '*.example.com', 'localhost', 'printer.local', 'metadata.google.internal', 'host.docker.internal', 'example.com:1234', '10.0.0.1']) {
      expect(await tools.call('bash_request_network', { hosts: [h], reason: 'x' }, chat)).toEqual({ ok: false, text: `Refused without asking: ${h} is not a public host name.` })
    }
    expect(dialogs).toEqual([])
  })

  it('asks even under bypass-all, with the hosts and reason; approved hosts apply to that scope only', async () => {
    const { tools, dialogs, vm } = setup({ settings: { shellNetworkEscalation: true }, bypass: true, answers: [yes] })
    await tools.call('bash', { command: 'true', description: 'boot' }, chat)
    expect(await tools.call('bash_request_network', { hosts: ['registry.example.org'], reason: 'install deps' }, chat)).toEqual({ ok: true, text: 'Allowed for this chat: registry.example.org.' })
    expect(dialogs).toEqual([{ kind: 'network', chatId: 'c1', timeoutMs: 300_000, args: { hosts: ['registry.example.org'], reason: 'install deps' } }])
    expect(vm.networkGrants).toEqual([{ id: 'fake-1', hosts: ['registry.example.org'] }])
  })
})

describe('the apply gate dialog', () => {
  it('asks with a 5-minute auto-deny even under bypass-all', async () => {
    const { tools, dialogs } = setup({ bypass: true })
    const ask = tools.gateAsker({ chatId: 'c1' })
    expect(await ask({ root: '/r', why: 'deletes', created: 0, modified: 0, deleted: 25, paths: ['a'] })).toBe(false)
    expect(dialogs).toEqual([{ kind: 'gate', chatId: 'c1', timeoutMs: 300_000, args: { root: '/r', why: 'deletes', created: 0, modified: 0, deleted: 25, paths: ['a'], message: 'This command would delete 25 files in /r. Nothing is applied until you approve.' } }])
  })
})

describe('the change journal (3.6)', () => {
  it('each command asks for its call\'s journal with the scope and call id, and passes it to the service', async () => {
    const { tools, shell } = setup({ settings: { shellApproval: 'auto-in-sandbox' } })
    const seen: unknown[] = []
    ;(tools as unknown as { d: ShellToolsDeps }).d.journal = (scope, callId) => { seen.push([scope, callId]); return { before: async () => ({ ok: true }), after: () => {} } }
    const run = shell.run.bind(shell)
    const opts: unknown[] = []
    shell.run = (p, c, o) => { opts.push(o.journal !== undefined); return run(p, c, o) }
    await tools.call('bash', { command: 'true', description: 'x' }, chat, { callId: 'call_9' })
    await tools.call('bash', { command: 'true', description: 'x' }, chat)
    expect([seen, opts]).toEqual([[[chat, 'call_9']], [true, false]])
  })
})

