// specs/agent-shell-and-parity.md 3.2.6 (D14; X30 at the pure level): background jobs per scope, a 1 MB ring with a
// monotonic cursor, at most N live, a lifetime, exit lines once, waiting reads, and everything ends with the scope.
import { describe, it, expect } from 'vitest'
import { JobTable } from '../JobTable'
import type { JobEnd, JobSink } from '../ShellBackend'

/** A handle whose startJob hands the sink to the test. */
function handle() {
  const sinks = new Map<string, JobSink>()
  const killed: string[] = []
  return {
    sinks,
    killed,
    h: {
      startJob: async (id: string, _cmd: string, sink: JobSink) => { sinks.set(id, sink) },
      killJob: async (id: string) => { killed.push(id); sinks.get(id)?.onExit({ kind: 'killed' }) },
    },
  }
}
const mk = (over: Partial<ConstructorParameters<typeof JobTable>[0]> = {}) => new JobTable({ maxJobs: 4, lifetimeMs: 60_000, ringChars: 1000, readChars: 300, ...over })

describe('JobTable', () => {
  it('starts numbered jobs per scope and refuses past the cap', async () => {
    const t = mk({ maxJobs: 2 })
    const { h } = handle()
    expect(await t.start('chat:c', h, 'npm run dev')).toEqual({ ok: true, jobId: 'j1' })
    expect(await t.start('chat:c', h, 'tail -f x')).toEqual({ ok: true, jobId: 'j2' })
    expect(await t.start('chat:c', h, 'x')).toEqual({ ok: false, reason: 'At most 2 background jobs can run at once; stop one with bash_kill first.' })
    expect(await t.start('chat:d', h, 'y')).toEqual({ ok: true, jobId: 'j1' })
    expect([t.count('chat:c'), t.count('chat:d'), t.count('chat:e')]).toEqual([2, 1, 0])
  })

  it('reads by cursor: new output since the last read, the next cursor, and the state', async () => {
    const t = mk()
    const { h, sinks } = handle()
    await t.start('s', h, 'srv')
    sinks.get('j1')!.onOutput('listening on 3000\n')
    expect(await t.read('s', 'j1')).toEqual({ ok: true, output: 'listening on 3000\n', cursor: 18, dropped: false, state: 'running' })
    sinks.get('j1')!.onOutput('GET /\n')
    expect(await t.read('s', 'j1')).toEqual({ ok: true, output: 'GET /\n', cursor: 24, dropped: false, state: 'running' })
    expect(await t.read('s', 'j1', 0)).toMatchObject({ output: 'listening on 3000\nGET /\n', cursor: 24 })
    expect(await t.read('s', 'nope')).toEqual({ ok: false, reason: 'No job nope in this shell.' })
  })

  it('the ring keeps the last N characters and says older output was dropped; a read returns at most readChars', async () => {
    const t = mk({ ringChars: 100, readChars: 30 })
    const { h, sinks } = handle()
    await t.start('s', h, 'loud')
    for (let i = 0; i < 50; i++) sinks.get('j1')!.onOutput('0123456789')
    const r = await t.read('s', 'j1', 0)
    expect(r).toMatchObject({ ok: true, output: '012345678901234567890123456789', cursor: 430, dropped: true })
    expect(t.heldChars('s', 'j1')).toBeLessThanOrEqual(110)
  })

  it('100 MB of job output is held in the ring without stalling', async () => {
    const t = mk({ ringChars: 1024 * 1024, readChars: 30_000 })
    const { h, sinks } = handle()
    await t.start('s', h, 'flood')
    const chunk = 'z'.repeat(64 * 1024)
    const t0 = performance.now()
    for (let i = 0; i < 1600; i++) sinks.get('j1')!.onOutput(chunk)
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(t.heldChars('s', 'j1')).toBeLessThanOrEqual(1024 * 1024 + 64 * 1024)
  })

  it('wait_ms returns early on new output or exit; exit lines are reported once, on the next result', async () => {
    let now = 1_000
    const t = mk({ now: () => now })
    const { h, sinks } = handle()
    await t.start('s', h, 'build')
    setTimeout(() => sinks.get('j1')!.onOutput('done\n'), 20)
    const t0 = Date.now()
    expect(await t.read('s', 'j1', undefined, 5000)).toMatchObject({ output: 'done\n', state: 'running' })
    expect(Date.now() - t0).toBeLessThan(1000)
    now = 42_000
    setTimeout(() => sinks.get('j1')!.onExit({ kind: 'exited', code: 0 }), 20)
    expect(await t.read('s', 'j1', undefined, 5000)).toMatchObject({ output: '', state: 'exited 0' })
    expect(t.exitLines('s')).toEqual(['[job j1 exited 0 after 41 s]'])
    expect(t.exitLines('s')).toEqual([])
  })

  it('kill, lifetime and scope end: killed or timed out, the job is gone from the count', async () => {
    const t = mk({ lifetimeMs: 30 })
    const { h, killed } = handle()
    await t.start('s', h, 'a')
    await t.start('s', h, 'b')
    expect(await t.kill('s', 'j1')).toEqual({ ok: true, state: 'killed' })
    await new Promise((r) => setTimeout(r, 80))
    expect((await t.read('s', 'j2'))).toMatchObject({ state: 'timed out' })
    expect(t.count('s')).toBe(0)
    await t.start('s', h, 'c')
    await t.endScope('s')
    expect(killed).toEqual(['j1', 'j2', 'j3'])
    expect([t.count('s'), await t.read('s', 'j3')]).toEqual([0, { ok: false, reason: 'No job j3 in this shell.' }])
  })
})

export type { JobEnd }

describe('list (the chat jobs strip)', () => {
  it('lists a scope\'s jobs with command, state and start time, newest last', async () => {
    const t = new JobTable({ maxJobs: 4, lifetimeMs: 60_000, ringChars: 1000, readChars: 1000, now: () => 5 })
    let exit: ((e: { kind: 'exited'; code: number }) => void) | undefined
    const handle = { startJob: async (_id: string, _c: string, s: { onExit: (e: { kind: 'exited'; code: number }) => void }) => { exit ??= s.onExit }, killJob: async () => {} }
    await t.start('s', handle as never, 'npm run dev')
    await t.start('s', handle as never, 'npm run build')
    exit!({ kind: 'exited', code: 0 })
    expect(t.list('s')).toEqual([{ id: 'j1', command: 'npm run dev', state: 'exited 0', startedAt: 5 }, { id: 'j2', command: 'npm run build', state: 'running', startedAt: 5 }])
    expect(t.list('other')).toEqual([])
    await t.endScope('s')
  })
})
