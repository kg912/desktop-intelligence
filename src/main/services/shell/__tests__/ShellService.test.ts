// specs/agent-shell-and-parity.md 3.2.4, 3.2.8, 3.2B (scopes, caps, lifecycle) and section 10: ShellService over any
// ShellBackend. FakeShellBackend plays the guest by writing into the mounted working copy (what a VM's virtiofs mount
// does on the host); real temporary folders for the real side and the copies.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService, type ShellServiceDeps } from '../ShellService'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { buildShellPolicy, type ShellPolicy } from '../shellPolicy'
import type { GateSummary } from '../applyGate'

let base = ''
const services: ShellService[] = []
afterEach(async () => {
  for (const s of services.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

function world(over: Partial<ShellServiceDeps> = {}, responder?: FakeResponder) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-shellsvc-')))
  const real = join(base, 'projects', 'app')
  const docs = join(base, 'projects', 'docs')
  mkdirSync(join(real, 'src'), { recursive: true })
  mkdirSync(docs, { recursive: true })
  writeFileSync(join(real, 'src/a.ts'), 'a\n')
  writeFileSync(join(docs, 'readme.md'), 'docs\n')
  const vm = new FakeShellBackend(responder ? { responder } : {})
  const seatbelt = new FakeShellBackend(responder ? { responder } : {})
  const svc = new ShellService({ backends: { vm, seatbelt }, shellRoot: join(base, 'shell'), instanceId: 'test', maxLive: 6, queueTimeoutMs: 60_000, idleMs: { chat: 60_000, run: 60_000 }, ...over })
  services.push(svc)
  const policy = (scope = 'chat:c1', o: { isolation?: 'vm' | 'seatbelt'; writeSet?: string[] } = {}): ShellPolicy =>
    buildShellPolicy({
      scope,
      isolation: o.isolation ?? 'vm',
      scratch: svc.scratchFor(scope),
      grants: [
        { path: real, access: 'write', askBeforeEdit: false },
        { path: docs, access: 'read', askBeforeEdit: true },
      ],
      ...(o.writeSet ? { writeSet: o.writeSet } : {}),
      blockedNames: ['.env'],
      network: 'none',
      customHosts: [],
      approval: 'ask',
    })
  return { svc, vm, seatbelt, real, docs, policy }
}
/** A guest write: the responder receives the mounts and writes into the host side of /work/<name>. */
const guestWrites = (files: Record<string, string | null>): FakeResponder => (cmd, ctx) => {
  if (cmd !== 'write') return undefined
  for (const [guestPath, text] of Object.entries(files)) {
    const m = ctx.mounts.find((x) => guestPath.startsWith(`${x.guestPath}/`))!
    const host = join(m.hostPath, guestPath.slice(m.guestPath.length + 1))
    if (text === null) rmSync(host)
    else { mkdirSync(join(host, '..'), { recursive: true }); writeFileSync(host, text); utimesSync(host, new Date(Date.now() + 5000), new Date(Date.now() + 5000)) }
  }
  return { output: 'wrote\n' }
}

describe('ShellService: a VM scope', () => {
  it('stages each root into a private 0700 copy, mounts the copies and scratch, and formats the result', async () => {
    const { svc, vm, real, policy } = world()
    const p = policy()
    const r = await svc.run(p, 'pwd', {})
    expect(r.text).toBe('exit 0 in /work/app\n/work/app\n')
    const [{ mounts }] = vm.starts
    expect(mounts.map((m) => m.guestPath)).toEqual(['/work/app', '/work/docs', '/scratch'])
    expect(mounts.every((m) => m.readOnly === false && !m.hostPath.startsWith(join(base, 'projects')))).toBe(true)
    expect(readFileSync(join(mounts[0].hostPath, 'src/a.ts'), 'utf8')).toBe('a\n')
    expect(statSync(join(base, 'shell')).mode & 0o777).toBe(0o700)
    expect(mounts[2].hostPath).toBe(p.scratch)
    expect(readFileSync(join(real, 'src/a.ts'), 'utf8')).toBe('a\n')
  })

  it('applies guest changes to the write root after the command and says so; read-only roots keep theirs', async () => {
    const { svc, real, docs, policy } = world({}, guestWrites({ '/work/app/src/a.ts': 'changed\n', '/work/app/new.ts': 'n\n', '/work/docs/readme.md': 'edited\n', '/work/app/.git/config': '[core]\n' }))
    const r = await svc.run(policy(), 'write', {})
    expect(r.text).toBe([
      `[1 change was NOT saved to your folder: ${real}/.git/config (git configuration, hooks and Claude Code settings are never applied). Fix the cause or use fs_edit.]`,
      `[Nothing was written to your folder: ${docs} is read-only. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]`,
      // H9: the copy now differs from the read-only folder (git internals never count as drift).
      `[The sandbox copy differs from your folder at: ${docs}/readme.md. Those changes exist only in the copy; commands see the copy.]`,
      'exit 0 in /work/app',
      'wrote',
      `[applied to ${real}: 1 created, 1 modified, 0 deleted]`,
      '[refused: .git/config (git configuration, hooks and Claude Code settings are never applied)]',
      `[not applied: 1 file in ${docs} (read-only)]`,
      '',
    ].join('\n'))
    expect(readFileSync(join(real, 'src/a.ts'), 'utf8')).toBe('changed\n')
    expect(readFileSync(join(docs, 'readme.md'), 'utf8')).toBe('docs\n')
    expect(existsSync(join(real, '.git'))).toBe(false)
    expect(r.applied).toEqual([{ root: real, created: ['new.ts'], modified: ['src/a.ts'], deleted: [] }])
  })

  it('pulls real-side changes in before the command; changed on both sides, the real side wins and the result begins with the note', async () => {
    const { svc, real, docs, policy } = world({}, (cmd, ctx) =>
      cmd === 'ls' ? { output: `${readdirSync(join(ctx.mounts[0].hostPath, 'src')).sort().join(' ')} | ${readFileSync(join(ctx.mounts[1].hostPath, 'readme.md'), 'utf8')}` } : guestWrites({ '/work/docs/readme.md': 'guest\n' })(cmd, ctx))
    const p = policy()
    await svc.run(p, 'write', {})
    writeFileSync(join(real, 'src/b.ts'), 'b\n')
    writeFileSync(join(docs, 'readme.md'), 'user\n'); utimesSync(join(docs, 'readme.md'), new Date(Date.now() + 9000), new Date(Date.now() + 9000))
    const r = await svc.run(p, 'ls', {})
    expect(r.text).toBe('[/work/docs/readme.md changed outside the shell; your copy was replaced]\nexit 0 in /work/app\na.ts b.ts | user\n')
  })

  it('a timeout reports the reset; the next call starts a fresh shell with the restart note', async () => {
    const { svc, vm, policy } = world()
    const p = policy()
    const r = await svc.run(p, 'sleep 5', { timeoutMs: 1000 })
    expect([r.exitCode, r.text]).toEqual([null, 'Timed out after 1 s; the shell was reset (working folder and variables are lost). Run shorter commands or raise timeout_ms.\n'])
    expect((await svc.run(p, 'pwd', {})).text).toBe('[shell restarted; variables were reset]\nexit 0 in /work/app\n/work/app\n')
    expect(vm.starts.length).toBe(2)
  })

  it('a policy change (the grants changed) restarts the scope and says why', async () => {
    const { svc, vm, policy } = world()
    await svc.run(policy(), 'true', {})
    const p2 = { ...policy(), roots: policy().roots.slice(0, 1) }
    p2.hash = 'different'
    expect((await svc.run(p2, 'true', {})).text).toBe('[shell restarted; the folders it can use changed]\nexit 0 in /work/app\n')
    expect(vm.starts.length).toBe(2)
  })

  it('the backend comes from policy.isolation and is never substituted', async () => {
    const { svc, seatbelt, vm, policy } = world()
    await svc.run(policy('chat:s', { isolation: 'seatbelt' }), 'true', {})
    expect([seatbelt.starts.length, vm.starts.length, seatbelt.starts[0].mounts]).toEqual([1, 0, []])
    const only = new ShellService({ backends: { seatbelt }, shellRoot: join(base, 'shell2'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 1000, run: 1000 } })
    services.push(only)
    await expect(only.run(policy('chat:v'), 'true', {})).rejects.toThrow('The virtual machine is not available, so the shell cannot run.')
  })

  it('a folder too large to stage fails the start with the plain reason and leaves nothing', async () => {
    const { svc, real, policy } = world({ stageLimits: { maxFiles: 1 } })
    writeFileSync(join(real, 'src/b.ts'), 'b\n')
    await expect(svc.run(policy(), 'true', {})).rejects.toThrow(`${real} has more than 1 files, too many to copy for the shell. Grant a subfolder instead.`)
    expect(readdirSync(join(base, 'shell')).filter((n) => n !== 'temp-files.log')).toEqual([])
  })
})

describe('ShellService: the apply gate', () => {
  it('a mass delete asks; a denial leaves the real folder untouched and the result says so', async () => {
    const files: Record<string, null> = {}
    const { svc, real, policy } = world({}, (cmd, ctx) => (cmd === 'wipe' ? guestWrites(files)(  'write', ctx) : undefined))
    for (let i = 0; i < 25; i++) { writeFileSync(join(real, `f${i}.txt`), `${i}`); files[`/work/app/f${i}.txt`] = null }
    const asked: GateSummary[] = []
    const r = await svc.run(policy(), 'wipe', { askGate: async (s) => { asked.push(s); return false } })
    expect([asked.length, asked[0].deleted]).toEqual([1, 25])
    expect(r.text.split('\n')[0]).toMatch(/^\[25 changes were NOT saved to your folder: .*\(you declined these changes\), and 15 more\. Fix the cause or use fs_edit\.\]$/)
    expect(r.text.split('\n').slice(1).join('\n')).toBe(`exit 0 in /work/app\nwrote\n[not applied to ${real}: you declined the changes of this command; the copy was reset]\n`)
    expect(existsSync(join(real, 'f0.txt'))).toBe(true)
  })

  it('without an ask callback a gated command applies nothing (fail closed)', async () => {
    const files: Record<string, null> = {}
    const { svc, real, policy } = world({}, (cmd, ctx) => (cmd === 'wipe' ? guestWrites(files)('write', ctx) : undefined))
    for (let i = 0; i < 25; i++) { writeFileSync(join(real, `f${i}.txt`), `${i}`); files[`/work/app/f${i}.txt`] = null }
    await svc.run(policy(), 'wipe', {})
    expect(existsSync(join(real, 'f0.txt'))).toBe(true)
  })
})

describe('ShellService: caps, scopes and the fair queue', () => {
  it('60 commands per agent and 240 per run, checked before anything else', async () => {
    const { svc, vm, policy } = world()
    const p = policy('run:r1:agent:a1', { writeSet: [] })
    for (let i = 0; i < 60; i++) await svc.run(p, 'true', {})
    expect((await svc.run(p, 'true', {})).text).toBe('Command limit reached for this step. Write your findings now.\n')
    expect(vm.commands.length).toBe(60)
    for (let a = 2; a <= 4; a++) for (let i = 0; i < 60; i++) await svc.run(policy(`run:r1:agent:a${a}`, { writeSet: [] }), 'true', {})
    expect((await svc.run(policy('run:r1:agent:a5', { writeSet: [] }), 'true', {})).text).toBe('Command limit reached for this step. Write your findings now.\n')
    expect((await svc.run(policy('chat:c9'), 'true', {})).exitCode).toBe(0)
  }, 30_000)

  it('scopes are independent: cwd and copies per scope; endScope stops and deletes; cancelChat and endRun end theirs', async () => {
    const { svc, vm, policy } = world()
    await svc.run(policy('chat:c1'), 'cd src', {})
    expect((await svc.run(policy('chat:c2'), 'pwd', {})).text).toBe('exit 0 in /work/app\n/work/app\n')
    await svc.run(policy('run:r1:agent:a1', { writeSet: [] }), 'true', {})
    await svc.run(policy('run:r1:agent:a2', { writeSet: [] }), 'true', {})
    expect(svc.liveCount()).toBe(4)
    const dir = join(svc.scratchFor('chat:c1'), '..')
    await svc.cancelChat('c1')
    expect([existsSync(dir), svc.liveCount()]).toEqual([false, 3])
    await svc.endRun('r1')
    expect(svc.liveCount()).toBe(1)
    expect(vm.live()).toBe(1)
  })

  it('X35 at the service level: with a cap of 3 and 8 scopes, the 4th waits and boots in order as slots free; a wait over the limit fails plainly', async () => {
    // The order part waits through three scope ends (each deletes a copy): a realistic queue timeout. The timeout part
    // below uses its own service with a short one.
    const { svc, vm, policy } = world({ maxLive: 3, queueTimeoutMs: 10_000 })
    for (let i = 1; i <= 3; i++) await svc.run(policy(`chat:c${i}`), 'true', {})
    // The property is boot order (the queue's), not completion order (that depends on each scope's staging time).
    const waiting = [4, 5, 6].map((i) => svc.run(policy(`chat:c${i}`), 'true', {}))
    await new Promise((r) => setTimeout(r, 20))
    expect(svc.waitingCount()).toBe(3)
    // One slot at a time: the waiter that called first must get it (else it times out with the busy text).
    for (let k = 0; k < 3; k++) {
      await svc.endScope(`chat:c${k + 1}`)
      expect((await waiting[k]).text).toBe('exit 0 in /work/app\n')
    }
    expect(vm.starts.slice(3).map((x) => x.policy.scope)).toEqual(['chat:c4', 'chat:c5', 'chat:c6'])
    const short = new ShellService({ backends: { vm }, shellRoot: join(base, 'shell-short'), instanceId: 't2', maxLive: 1, queueTimeoutMs: 200, idleMs: { chat: 60_000, run: 60_000 } })
    services.push(short)
    await short.run(policy('chat:s1'), 'true', {})
    const late = await short.run(policy('chat:s2'), 'true', {})
    expect(late.text).toBe('All 1 shells are busy and none came free within 0 s. Try again shortly.\n')
  })

  it('an idle scope is stopped and the next call restarts in the last folder with the note', async () => {
    const { svc, vm, policy } = world({ idleMs: { chat: 50, run: 50 } })
    const p = policy()
    await svc.run(p, 'cd src', {})
    await new Promise((r) => setTimeout(r, 120))
    expect(vm.live()).toBe(0)
    expect((await svc.run(p, 'pwd', {})).text).toBe('[shell restarted; variables were reset]\nexit 0 in /work/app/src\n/work/app/src\n')
  })
})

describe('ShellService: launch sweep (X38 at the service level)', () => {
  it('deletes working copies with no live scope, temp files a crash left, and asks each backend to sweep its orphans', async () => {
    const { svc, vm, real } = world()
    const shellRoot = join(base, 'shell')
    mkdirSync(join(shellRoot, 'stale-scope', 'copies', 'x'), { recursive: true, mode: 0o700 })
    // v3 V13: the worker view store lives beside the scope folders and is not a leftover.
    mkdirSync(join(shellRoot, 'views', 'chat1'), { recursive: true }); writeFileSync(join(shellRoot, 'views', 'chat1', 'run1.json'), '[]')
    writeFileSync(join(real, '.di-apply-abc.tmp'), 'half')
    writeFileSync(join(shellRoot, 'temp-files.log'), `+${join(real, '.di-apply-abc.tmp')}\n+${join(real, 'not-ours.txt')}\n+${join(real, '.di-apply-gone.tmp')}\n-${join(real, '.di-apply-gone.tmp')}\n`)
    writeFileSync(join(real, 'not-ours.txt'), 'keep')
    let swept = ''
    ;(vm as unknown as { sweepOrphans: (id: string) => Promise<number> }).sweepOrphans = async (id) => { swept = id; return 2 }
    expect(await svc.init()).toEqual({ copies: 1, tempFiles: 1, orphans: 2 })
    expect([existsSync(join(shellRoot, 'stale-scope')), existsSync(join(real, '.di-apply-abc.tmp')), existsSync(join(real, 'not-ours.txt')), swept]).toEqual([false, false, true, 'test'])
    expect(existsSync(join(shellRoot, 'views', 'chat1', 'run1.json'))).toBe(true)
  })

  it('with the shell never used, the sweep creates nothing (section 6)', async () => {
    const { svc } = world()
    expect(await svc.init()).toEqual({ copies: 0, tempFiles: 0, orphans: 0 })
    expect(existsSync(join(base, 'shell'))).toBe(false)
  })
})
