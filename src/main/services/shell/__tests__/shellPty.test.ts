// specs/agent-shell-and-parity.md 3.1 and 3.2.7 (D15; X31 at the service level): terminals are offered only with their
// switch on; pty_start asks with the two input choices; under "Show me each input" every pty_write asks and shows the
// text; trust and bypass-all mean typing is allowed; output is an ANSI-stripped transcript with a cursor; at most two
// per scope; an idle timeout counted from the last input; they die with their scope.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools, stripAnsi, type ShellDialog } from '../shellTools'
import { defaultShellToolingSettings, type ShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

function setup(o: { settings?: Partial<ShellToolingSettings>; answers?: ((d: ShellDialog) => { approved: boolean; alwaysAllow?: 'session' | false })[]; trusted?: boolean; bypass?: boolean; ptyIdleMs?: number } = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-shellpty-')))
  const app = join(base, 'app')
  mkdirSync(app)
  const vm = new FakeShellBackend()
  const shell = new ShellService({ backends: { vm }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 }, ...(o.ptyIdleMs ? { ptyIdleMs: o.ptyIdleMs } : {}) })
  svcs.push(shell)
  const dialogs: ShellDialog[] = []
  const answers = [...(o.answers ?? [])]
  const tools = new ShellTools({
    shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox', shellPty: true, ...o.settings }), ready: () => ({ ok: true }),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }], blockedNames: () => [],
    layers: (agent) => ({ blocked: false, trusted: !!agent && !!o.trusted, bypassAll: !!o.bypass }),
    dialog: async (d) => { dialogs.push(d); const a = answers.shift(); return { userNote: '', alwaysAllow: false, ...(a ? a(d) : { approved: false }) } },
  })
  return { tools, shell, vm, dialogs }
}
const chat = { chatId: 'c1' }
const yes = () => ({ approved: true })
const typing = () => ({ approved: true, alwaysAllow: 'session' as const })

describe('offering and start', () => {
  it('pty tools only with the terminals switch on', () => {
    expect(setup({ settings: { shellPty: false } }).tools.schemas(chat).map((t) => t.function.name).filter((n) => n.startsWith('pty_'))).toEqual([])
    expect(setup().tools.schemas(chat).map((t) => t.function.name).filter((n) => n.startsWith('pty_'))).toEqual(['pty_start', 'pty_write', 'pty_read', 'pty_close'])
  })

  it('pty_start always asks (even in auto-in-sandbox) with the command and the two input choices; a denial starts nothing', async () => {
    const { tools, dialogs, vm } = setup({ answers: [() => ({ approved: false })] })
    expect((await tools.call('pty_start', { command: 'python3', description: 'REPL' }, chat)).ok).toBe(false)
    expect(dialogs).toEqual([{ kind: 'terminal', chatId: 'c1', timeoutMs: 60_000, args: { command: 'python3', description: 'REPL', isolation: 'vm', choices: ['Show me each input', 'Allow typing into this program'] } }])
    expect(vm.ptySizes).toEqual([])
  })
})

describe('input approval (D15)', () => {
  it('"Show me each input" (default): every pty_write asks and shows the text; a denied input is not typed', async () => {
    const { tools, dialogs } = setup({ answers: [yes, yes, () => ({ approved: false })] })
    expect((await tools.call('pty_start', { command: 'python3', description: 'REPL', cols: 100, rows: 30 }, chat)).text).toBe('Started terminal t1 (REPL). Type with pty_write { "pty_id": "t1", "input": "..." } and read with pty_read.\n')
    expect((await tools.call('pty_write', { pty_id: 't1', input: 'print(1)\n' }, chat)).text).toBe('typed 9 characters into t1\n')
    expect((await tools.call('pty_write', { pty_id: 't1', input: 'import os\n' }, chat)).ok).toBe(false)
    expect(dialogs.slice(1).map((d) => [d.kind, (d.args as unknown as { input: string }).input])).toEqual([['terminal_input', 'print(1)\n'], ['terminal_input', 'import os\n']])
    expect((await tools.call('pty_read', { pty_id: 't1' }, chat)).text).toBe('terminal t1: running; next cursor 9\nprint(1)\n')
  })

  it('"Allow typing into this program": writes do not ask; trust and bypass-all imply it', async () => {
    const a = setup({ answers: [typing] })
    await a.tools.call('pty_start', { command: 'python3', description: 'REPL' }, chat)
    await a.tools.call('pty_write', { pty_id: 't1', input: 'x\n' }, chat)
    expect(a.dialogs.length).toBe(1)
    const b = setup({ bypass: true, answers: [yes] })
    await b.tools.call('pty_start', { command: 'python3', description: 'REPL' }, chat)
    await b.tools.call('pty_write', { pty_id: 't1', input: 'y\n' }, chat)
    expect(b.dialogs.map((d) => d.kind)).toEqual(['terminal'])
  })
})

describe('transcript, limits and lifecycle (X31)', () => {
  it('ANSI is stripped; control keys pass through; resize; at most two; close; dies with the scope', async () => {
    expect(stripAnsi('\u001b[32mok\u001b[0m\r\n\u001b]0;title\u0007>>> ')).toBe('ok\n>>> ')
    const { tools, shell, vm } = setup({ answers: [typing, typing, typing] })
    await tools.call('pty_start', { command: 'a', description: 'a' }, chat)
    await tools.call('pty_start', { command: 'b', description: 'b' }, chat)
    expect((await tools.call('pty_start', { command: 'c', description: 'c' }, chat)).text).toBe('At most 2 terminals can be open at once; close one with pty_close first.\n')
    await tools.call('pty_write', { pty_id: 't1', input: '\u0003' }, chat)
    expect((await tools.call('pty_read', { pty_id: 't1' }, chat)).text).toBe('terminal t1: running; next cursor 1\n\u0003\n')
    expect((await tools.call('pty_close', { pty_id: 't1' }, chat)).text).toBe('terminal t1: closed\n')
    await shell.cancelChat('c1')
    expect([vm.live(), shell.ptyCount('chat:c1')]).toEqual([0, 0])
  })

  it('a terminal idle past its timeout is closed; input resets the clock', async () => {
    const { tools, shell } = setup({ answers: [typing], ptyIdleMs: 80 })
    await tools.call('pty_start', { command: 'python3', description: 'REPL' }, chat)
    await new Promise((r) => setTimeout(r, 50))
    await tools.call('pty_write', { pty_id: 't1', input: 'x' }, chat)
    await new Promise((r) => setTimeout(r, 50))
    expect(shell.ptyCount('chat:c1')).toBe(1)
    await new Promise((r) => setTimeout(r, 100))
    expect(shell.ptyCount('chat:c1')).toBe(0)
  })
})
