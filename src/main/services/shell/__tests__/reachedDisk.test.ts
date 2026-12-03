// specs/agent-shell-v3.md 3.1 (V1, V2), Y1: every path a command changed appears exactly once in reachedDisk with an
// outcome and, unless saved, a reason. Seeded random mixes over real temporary folders, FakeShellBackend as the guest.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { buildShellPolicy } from '../shellPolicy'
import type { PathOutcome } from '../workspaceApply'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

const mulberry32 = (a: number) => () => {
  a |= 0; a = (a + 0x6d2b79f5) | 0
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

type Cat = 'created' | 'modified' | 'deleted' | 'oversized' | 'blocked' | 'control' | 'git' | 'readonly' | 'askfirst' | 'outside'
const CATS: Cat[] = ['created', 'modified', 'deleted', 'oversized', 'blocked', 'control', 'git', 'readonly', 'askfirst', 'outside']

function world(responder: FakeResponder) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-reached-')))
  const app = join(base, 'app'), docs = join(base, 'docs'), notes = join(base, 'notes')
  for (const d of [join(app, 'src'), join(app, 'other'), join(app, '.git/refs/heads'), docs, notes]) mkdirSync(d, { recursive: true })
  writeFileSync(join(app, '.git/HEAD'), 'ref: refs/heads/main\n')
  const vm = new FakeShellBackend({ responder })
  const seatbelt = new FakeShellBackend()
  const svc = new ShellService({
    backends: { vm, seatbelt }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 4, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 },
    applyLimits: { maxFileBytes: 64, maxTotalBytes: 1_000_000, maxFiles: 5000 },
  })
  svcs.push(svc)
  const policy = (worker: boolean, isolation: 'vm' | 'seatbelt' = 'vm', gateAll = false) => buildShellPolicy({
    scope: worker ? 'run:r1:agent:a1' : 'chat:c1', isolation, scratch: svc.scratchFor(worker ? 'run:r1:agent:a1' : 'chat:c1'),
    grants: [{ path: app, access: 'write', askBeforeEdit: false }, { path: docs, access: 'read', askBeforeEdit: true }, { path: notes, access: 'write', askBeforeEdit: true }],
    ...(worker ? { writeSet: [join(app, 'src')] } : {}),
    blockedNames: ['.env'], network: 'none', customHosts: [], approval: 'ask',
    ...(gateAll ? { applyGate: { changedFiles: 1 } } : {}),
  })
  return { svc, app, docs, notes, policy }
}

describe('Y1: nothing dropped silently', () => {
  it('30 seeded mixes: each changed path appears exactly once, with a reason unless saved', async () => {
    let declinedSeen = 0
    for (let seed = 1; seed <= 30; seed++) {
      const rnd = mulberry32(seed)
      const worker = rnd() < 0.4
      const decline = rnd() < 0.2
      const plan: { cat: Cat; guest: string; rel: string; root: 'app' | 'docs' | 'notes' }[] = []
      const n = 3 + Math.floor(rnd() * 10)
      for (let i = 0; i < n; i++) {
        let cat = CATS[Math.floor(rnd() * CATS.length)]
        if (cat === 'outside' && !worker) cat = 'created'
        const sub = worker && ['created', 'modified', 'deleted', 'oversized'].includes(cat) ? 'src' : 'other'
        const rel = {
          created: `${sub}/new${i}.txt`, modified: `${sub}/m${i}.txt`, deleted: `${sub}/d${i}.txt`, oversized: `${sub}/big${i}.bin`,
          blocked: `${sub}/.env`, control: `.git/hooks/pre-commit`, git: `.git/refs/heads/b${i}`, readonly: `r${i}.md`, askfirst: `n${i}.md`, outside: `other/o${i}.txt`,
        }[cat]
        if (plan.some((p) => p.rel === rel)) continue
        plan.push({ cat, rel, root: cat === 'readonly' ? 'docs' : cat === 'askfirst' ? 'notes' : 'app', guest: '' })
      }
      const w = world((cmd, ctx) => {
        if (cmd !== 'mix') return undefined
        for (const p of plan) {
          const host = join(ctx.mounts.find((m) => m.guestPath === `/work/${p.root}`)!.hostPath, p.rel)
          if (p.cat === 'deleted') { rmSync(host); continue }
          mkdirSync(dirname(host), { recursive: true })
          writeFileSync(host, p.cat === 'oversized' ? 'x'.repeat(200) : `guest ${p.rel}\n`)
          utimesSync(host, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
        }
        return { output: '' }
      })
      // Pre-existing files for modify and delete, plus padding so the 5 % delete gate trips only when declining matters.
      for (const p of plan) if (p.cat === 'modified' || p.cat === 'deleted') { mkdirSync(dirname(join(w.app, p.rel)), { recursive: true }); writeFileSync(join(w.app, p.rel), 'old\n') }
      for (let i = 0; i < 200; i++) writeFileSync(join(w.app, `pad${i}.txt`), 'p')
      // Declining trials gate every command with more than one change (the threshold's floor is 1).
      const r = await w.svc.run(w.policy(worker, 'vm', decline), 'mix', { askGate: async () => !decline })
      const all = r.reachedDisk.flatMap((x) => x.paths.map((o) => ({ root: x.root, ...o })))
      const key = (root: string, path: string) => `${root}\0${path}`
      expect(new Set(all.map((o) => key(o.root, o.path))).size, `seed ${seed}: duplicates`).toBe(all.length)
      const rootOf = { app: w.app, docs: w.docs, notes: w.notes }
      for (const p of plan) {
        const o = all.find((x) => x.root === rootOf[p.root] && x.path === p.rel) as (PathOutcome & { root: string }) | undefined
        expect(o, `seed ${seed}: ${p.cat} ${p.rel} missing`).toBeDefined()
        if (o!.outcome !== 'saved') expect((o as { why: string }).why, `seed ${seed}: ${p.rel} has no reason`).toBeTruthy()
        const want = {
          created: 'saved', modified: 'saved', deleted: 'saved', oversized: 'refused', blocked: 'refused', control: 'refused',
          // H8: an ask-first folder's changes go through the apply dialog (this test answers it with !decline).
          git: 'policy', readonly: 'policy', askfirst: worker ? 'policy' : decline ? 'declined' : 'saved', outside: 'policy',
        }[p.cat]
        const savedCount = plan.filter((x) => ['created', 'modified', 'deleted'].includes(x.cat)).length
        const gated = p.cat !== 'askfirst' && decline && want === 'saved' && savedCount > 1
        expect(o!.outcome, `seed ${seed}: ${p.cat} ${p.rel}`).toBe(gated ? 'declined' : want)
        if (gated) declinedSeen++
        if (p.cat === 'readonly') expect(o).toMatchObject({ why: 'read-only-root' })
        if (p.cat === 'askfirst' && (worker || decline)) expect(o).toMatchObject({ why: worker ? 'outside-write-set' : 'gate-denied' })
        if (p.cat === 'outside') expect(o).toMatchObject({ why: 'outside-write-set' })
        if (p.cat === 'git') expect(o).toMatchObject({ why: 'git' })
      }
      // Nothing extra: every reported path is one the command changed.
      expect(all.length, `seed ${seed}: extra paths ${JSON.stringify(all.map((a) => a.path))}`).toBe(plan.length)
      await w.svc.shutdown()
      rmSync(base, { recursive: true, force: true })
    }
    expect(declinedSeen).toBeGreaterThan(0)
  }, 60_000)

  it('modes: a VM write root is saved, a read root none, an ask-first root saved (H8); Seatbelt write roots are direct, with no paths', async () => {
    const w = world(() => undefined)
    const vm = await w.svc.run(w.policy(false), 'true', {})
    expect(vm.reachedDisk.map((x) => [x.root, x.mode])).toEqual([[w.app, 'saved'], [w.docs, 'none'], [w.notes, 'saved']])
    const sb = await w.svc.run(w.policy(false, 'seatbelt'), 'true', {})
    expect(sb.reachedDisk).toEqual([{ root: w.app, mode: 'direct', paths: [] }, { root: w.docs, mode: 'none', paths: [] }, { root: w.notes, mode: 'none', paths: [] }])
  })

  it('git internals written by the guest never reach the host .git (tightened at apply); the note says so', async () => {
    const w = world((cmd, ctx) => {
      if (cmd !== 'commit') return undefined
      writeFileSync(join(ctx.mounts[0].hostPath, '.git/HEAD'), 'ref: refs/heads/evil\n')
      return { output: '' }
    })
    const r = await w.svc.run(w.policy(false), 'commit', {})
    expect(readFileSync(join(w.app, '.git/HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
    expect(r.reachedDisk[0].paths).toEqual([{ path: '.git/HEAD', outcome: 'policy', why: 'git' }])
    expect(r.text).toContain(`[not applied: 1 file in ${w.app} (git internals; your repository is unchanged)]`)
    expect(existsSync(join(w.app, '.git/refs/heads/evil'))).toBe(false)
  })

  it('a refused change is reported once: later commands (and the pull before them) do not report it again', async () => {
    const w = world((cmd, ctx) => {
      if (cmd !== 'link') return undefined
      symlinkSync('/etc/passwd', join(ctx.mounts[0].hostPath, 'pw'))
      return { output: '' }
    })
    const first = await w.svc.run(w.policy(false), 'link', {})
    expect(first.reachedDisk[0].paths).toEqual([{ path: 'pw', outcome: 'refused', why: 'a symlink that points outside the folder' }])
    writeFileSync(join(w.app, 'user-edit.txt'), 'u\n')
    const second = await w.svc.run(w.policy(false), 'true', {})
    // Not reported again; the copy still holds it, so the drift line (H9) says so.
    expect([second.reachedDisk[0].paths, second.banner]).toEqual([[], [`[The sandbox copy differs from your folder at: ${w.app}/pw. Those changes exist only in the copy; commands see the copy.]`]])
  })
})
