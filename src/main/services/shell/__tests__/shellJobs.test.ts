// specs/agent-shell-and-parity.md 3.1 and 3.2.6 (D14; X30 at the service level): bash with background starts a job
// in the scope's shell after the usual approval; bash_output and bash_kill never prompt; the exit line opens the next
// result; jobs end with their scope; an idle stop never kills a scope with a running job; offering per 3.1.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools, type ShellDialog } from '../shellTools'
import { defaultShellToolingSettings, type ShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

function setup(over: Partial<ShellToolingSettings> = {}, idleMs = 60_000) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-shelljobs-')))
  const app = join(base, 'app')
  mkdirSync(app)
  const vm = new FakeShellBackend({
    responder: (cmd) => (cmd === 'npm run dev' ? { output: ['listening on 3000\n'], hang: true } : cmd === 'npm run build' ? { output: 'built\n', exitCode: 0, delayMs: 30 } : undefined),
  })
  const shell = new ShellService({ backends: { vm }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: idleMs, run: idleMs } })
  svcs.push(shell)
  const dialogs: ShellDialog[] = []
  const settings = { ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox' as const, ...over }
  const tools = new ShellTools({
    shell, settings: () => settings, ready: () => ({ ok: true }),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }], blockedNames: () => [],
    layers: () => ({ blocked: false, trusted: false, bypassAll: false }),
    dialog: async (d) => { dialogs.push(d); return { approved: true, userNote: '', alwaysAllow: false } },
  })
  return { tools, shell, vm, dialogs }
}
const chat = { chatId: 'c1' }
const names = (t: ShellTools, s?: Parameters<ShellTools['schemas']>[0]) => t.schemas(s).map((x) => x.function.name)

describe('offering (3.1)', () => {
  it('bash carries background when jobs are on; bash_output and bash_kill only while a job exists in the chat; workers always', async () => {
    const { tools } = setup()
    const bash = tools.schemas(chat).find((t) => t.function.name === 'bash')!
    expect(Object.keys((bash.function.parameters as { properties: object }).properties)).toEqual(['command', 'description', 'timeout_ms', 'restart', 'background'])
    expect(names(tools, chat)).toEqual(['bash', 'bash_request_network'])
    await tools.call('bash', { command: 'npm run dev', description: 'Dev server', background: true }, chat)
    expect(names(tools, chat)).toEqual(['bash', 'bash_request_network', 'bash_output', 'bash_kill'])
    expect(names(tools, { chatId: 'other' })).toEqual(['bash', 'bash_request_network'])
    expect(names(tools, 'worker')).toEqual(['bash', 'bash_request_network', 'bash_output', 'bash_kill'])
    const off = setup({ shellBackground: false })
    expect(Object.keys((off.tools.schemas(chat)[0].function.parameters as { properties: object }).properties)).toEqual(['command', 'description', 'timeout_ms', 'restart'])
    expect(names(off.tools, 'worker')).toEqual(['bash', 'bash_request_network'])
  })
})

describe('a job', () => {
  it('starts after the usual approval (the dialog says background), then output and kill never prompt', async () => {
    const { tools, dialogs } = setup({ shellApproval: 'ask' })
    const r = await tools.call('bash', { command: 'npm run dev', description: 'Dev server', background: true }, chat)
    expect(r.text).toBe('Started job j1 (Dev server). Read its output with bash_output { "job_id": "j1" }; stop it with bash_kill.\n')
    expect(dialogs.map((d) => [d.kind, (d.args as { background?: boolean }).background])).toEqual([['command', true]])
    expect((await tools.call('bash_output', { job_id: 'j1' }, chat)).text).toBe('job j1: running; next cursor 18\nlistening on 3000\n')
    expect((await tools.call('bash_output', { job_id: 'j1' }, chat)).text).toBe('job j1: running; next cursor 18\n(no new output)\n')
    expect((await tools.call('bash_kill', { job_id: 'j1' }, chat)).text).toBe('job j1: killed\n')
    expect(dialogs.length).toBe(1)
  })

  it('the exit line opens the next result of any shell tool in the scope, once', async () => {
    const { tools } = setup()
    await tools.call('bash', { command: 'npm run build', description: 'Build', background: true }, chat)
    await new Promise((r) => setTimeout(r, 80))
    const next = await tools.call('bash', { command: 'pwd', description: 'pwd' }, chat)
    expect(next.text).toMatch(/^\[job j1 exited 0 after 0 s\]\nexit 0 in \/work\/app\n/)
    expect((await tools.call('bash', { command: 'pwd', description: 'pwd' }, chat)).text.startsWith('[job')).toBe(false)
  })

  it('background jobs off: refused plainly; a missing job id: a plain answer', async () => {
    const { tools } = setup({ shellBackground: false })
    expect(await tools.call('bash', { command: 'npm run dev', description: 'x', background: true }, chat)).toEqual({ ok: false, text: 'Background jobs are off in Settings; run the command in the foreground or ask the user.' })
    const on = setup()
    expect(await on.tools.call('bash_output', { job_id: 'j9' }, chat)).toEqual({ ok: false, text: 'No job j9 in this shell.' })
    expect(await on.tools.call('bash_kill', {}, chat)).toEqual({ ok: false, text: 'bash_kill needs a "job_id".' })
  })

  it('X30: jobs die with their scope and the cap holds', async () => {
    const { tools, shell, vm } = setup({ shellMaxJobs: 2 })
    await tools.call('bash', { command: 'npm run dev', description: 'a', background: true }, chat)
    await tools.call('bash', { command: 'npm run dev', description: 'b', background: true }, chat)
    expect((await tools.call('bash', { command: 'npm run dev', description: 'c', background: true }, chat)).text).toBe('At most 2 background jobs can run at once; stop one with bash_kill first.\n')
    await shell.cancelChat('c1')
    expect([vm.live(), shell.jobCount('chat:c1')]).toEqual([0, 0])
  })

  it('an idle scope with a running job is not stopped', async () => {
    const { tools, vm } = setup({}, 40)
    await tools.call('bash', { command: 'npm run dev', description: 'srv', background: true }, chat)
    await new Promise((r) => setTimeout(r, 150))
    expect(vm.live()).toBe(1)
    await tools.call('bash_kill', { job_id: 'j1' }, chat)
    await tools.call('bash', { command: 'true', description: 't' }, chat)
    await new Promise((r) => setTimeout(r, 150))
    expect(vm.live()).toBe(0)
  })
})
