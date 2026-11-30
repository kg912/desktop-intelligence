// specs/agent-shell-and-parity.md 3.2.2: FakeShellBackend is deterministic and follows the ShellHandle contract the
// real backends follow (cwd persists, a timeout or cancel kills the shell, jobs and terminals end with the scope).
import { describe, it, expect } from 'vitest'
import { FakeShellBackend } from '../FakeShellBackend'
import { buildShellPolicy } from '../shellPolicy'
import type { JobEnd } from '../ShellBackend'

const policy = buildShellPolicy({
  scope: 'chat:c1',
  isolation: 'vm',
  scratch: '/data/shell/c1/scratch',
  grants: [{ path: '/Users/you/projects/app', access: 'write', askBeforeEdit: false }],
  blockedNames: [],
  network: 'none',
  customHosts: [],
  approval: 'ask',
})
const mounts = [{ hostPath: '/data/shell/c1/copies/app', guestPath: '/work/app', readOnly: false }]

describe('FakeShellBackend', () => {
  it('records each start with its policy and mounts, and numbers handles', async () => {
    const b = new FakeShellBackend()
    const h1 = await b.start(policy, mounts)
    const h2 = await b.start(policy, [])
    expect([h1.id, h2.id, h1.backend, b.name]).toEqual(['fake-1', 'fake-2', 'fake', 'fake'])
    expect(b.starts).toEqual([{ policy, mounts }, { policy, mounts: [] }])
    expect(b.live()).toBe(2)
  })

  it('default commands: cd persists (starting in the first write root), echo, pwd, true, false, unknown', async () => {
    const h = await new FakeShellBackend().start(policy, mounts)
    expect(await h.exec('pwd', { timeoutMs: 1000 })).toEqual({ exitCode: 0, cwd: '/work/app', output: '/work/app\n' })
    expect(await h.exec('cd src', { timeoutMs: 1000 })).toEqual({ exitCode: 0, cwd: '/work/app/src', output: '' })
    expect(await h.exec('cd /tmp', { timeoutMs: 1000 })).toEqual({ exitCode: 0, cwd: '/tmp', output: '' })
    expect(await h.exec('echo hi there', { timeoutMs: 1000 })).toEqual({ exitCode: 0, cwd: '/tmp', output: 'hi there\n' })
    expect((await h.exec('false', { timeoutMs: 1000 })).exitCode).toBe(1)
    expect(await h.exec('npm test', { timeoutMs: 1000 })).toEqual({ exitCode: 127, cwd: '/tmp', output: 'fake: command not found: npm\n' })
  })

  it('a responder scripts replies; output streams in chunks and is capped', async () => {
    const b = new FakeShellBackend({ responder: (cmd) => (cmd === 'big' ? { output: ['a'.repeat(20_000), 'b'.repeat(20_000)] } : { output: `ran ${cmd}\n`, exitCode: 3 }) })
    const h = await b.start(policy, mounts)
    const chunks: string[] = []
    const r = await h.exec('big', { timeoutMs: 1000, onOutput: (c) => chunks.push(c) })
    expect(chunks.map((c) => c.length)).toEqual([20_000, 20_000])
    expect(r.output).toBe('a'.repeat(8000) + '\n[... 24000 characters omitted ...]\n' + 'b'.repeat(8000))
    expect(await h.exec('x', { timeoutMs: 1000 })).toEqual({ exitCode: 3, cwd: '/work/app', output: 'ran x\n' })
    expect(b.commands).toEqual(['big', 'x'])
  })

  it('a timeout ends the shell; the next exec is refused', async () => {
    const h = await new FakeShellBackend().start(policy, mounts)
    expect(await h.exec('sleep 1', { timeoutMs: 20 })).toEqual({ exitCode: null, cwd: '/work/app', output: '', timedOut: true })
    expect(h.alive).toBe(false)
    await expect(h.exec('true', { timeoutMs: 1000 })).rejects.toThrow('The shell is not running.')
  })

  it('an abort cancels like a timeout; a shell that exits reports died', async () => {
    const b = new FakeShellBackend()
    const h = await b.start(policy, mounts)
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 10)
    expect(await h.exec('sleep 1', { timeoutMs: 5000, signal: ac.signal })).toMatchObject({ exitCode: null, cancelled: true })
    expect(h.alive).toBe(false)
    const h2 = await b.start(policy, mounts)
    expect(await h2.exec('exit 4', { timeoutMs: 1000 })).toEqual({ exitCode: 4, cwd: '/work/app', output: '', died: true })
    expect([h2.alive, b.live()]).toEqual([false, 0])
  })

  it('jobs stream to their sink, can be killed, and end with the shell', async () => {
    const b = new FakeShellBackend({ responder: (cmd) => (cmd === 'server' ? { output: ['listening\n'], hang: true } : { output: 'done\n', exitCode: 0, delayMs: 5 }) })
    const h = await b.start(policy, mounts)
    const ends: Record<string, JobEnd> = {}
    const out: Record<string, string> = { j1: '', j2: '', j3: '' }
    const sink = (id: string) => ({ onOutput: (c: string) => { out[id] += c }, onExit: (e: JobEnd) => { ends[id] = e } })
    await h.startJob('j1', 'build', sink('j1'))
    await h.startJob('j2', 'server', sink('j2'))
    await h.startJob('j3', 'server', sink('j3'))
    await new Promise((r) => setTimeout(r, 30))
    expect(ends).toEqual({ j1: { kind: 'exited', code: 0 } })
    await h.killJob('j2')
    expect(ends.j2).toEqual({ kind: 'killed' })
    await h.stop()
    expect([ends.j3, out]).toEqual([{ kind: 'killed' }, { j1: 'done\n', j2: 'listening\n', j3: 'listening\n' }])
  })

  it('a terminal echoes input, resizes, and dies with the shell', async () => {
    const b = new FakeShellBackend()
    const h = await b.start(policy, mounts)
    let out = ''
    let exit: number | null | undefined
    const pty = await h.openPty('python3', { cols: 80, rows: 24 }, { onOutput: (c) => { out += c }, onExit: (c) => { exit = c } })
    await pty.write('print(1)\n')
    await pty.resize(120, 40)
    expect([out, b.ptySizes]).toEqual(['print(1)\n', [{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }]])
    await h.kill()
    expect([exit, h.alive]).toEqual([null, false])
  })

  it('network grants and metrics are recorded per handle', async () => {
    const b = new FakeShellBackend()
    const h = await b.start(policy, mounts)
    await h.applyNetworkGrant(['example.com'])
    expect([b.networkGrants, await h.metrics()]).toEqual([[{ id: 'fake-1', hosts: ['example.com'] }], { memoryMb: 100, cpuPercent: 0 }])
  })

  it('a start can be made to fail (backend not ready)', async () => {
    await expect(new FakeShellBackend({ failStart: 'The VM image is missing.' }).start(policy, mounts)).rejects.toThrow('The VM image is missing.')
  })
})
