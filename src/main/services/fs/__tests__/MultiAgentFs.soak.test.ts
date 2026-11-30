// Multi-agent file access Phase 8 (spec section 4 Phase 8 item 1, SA19): a randomised soak through the REAL sandboxed
// worker (SrtBackend) with the change journal on. Four agents interleave reads, greps, edits, whole-file writes, stale and
// out-of-scope attempts; a chaos agent kills the worker (a runaway grep hits its timeout) and aborts runs while their
// edit waits for approval. Seeded; the seeds are fixed below. About 20 s per seed, so off by default:
//   DI_FS_SOAK=1 npx vitest run src/main/services/fs/__tests__/MultiAgentFs.soak.test.ts
//
// Oracle: an agent computes the exact bytes a write should leave from ITS OWN last read of the file. A successful write
// must have committed exactly those bytes (journal postSha256) — a lost update or a write based on a stale view cannot
// pass. The final tree must equal, per file, the bytes of its last committed write (journal order, which is the order
// the one worker applied them), or the original.
import { describe, it, expect, vi, afterAll } from 'vitest'
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, realpathSync, existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { createHash, randomBytes } from 'crypto'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-fs-soak-userdata' } }))

import { SrtBackend } from '../../sandbox/SrtBackend'
import { BASELINE_DENY_READ } from '../../sandbox/BASELINE_DENY_READ'
import { FsToolService, type FsActor } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { FsChangeJournal } from '../FsChangeJournal'
import { realFsDeps } from '../pathPolicy'
import { defaultFsAccessSettings } from '../../../../shared/fsAccess'

export const SOAK_SEEDS = [20261108, 7, 424242]
const OPS_PER_AGENT = 700
const ON = process.platform === 'darwin' && process.env.DI_FS_SOAK === '1'
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const pct = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p))] ?? 0

/** mulberry32: small, seeded, deterministic. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** fs_read output → the file's text (cat -n columns removed). */
const textOf = (out: string): string => {
  const lines = out.split('\n').slice(1).filter((l) => /^ {0,5}\d+\t/.test(l)).map((l) => l.slice(l.indexOf('\t') + 1))
  return lines.length ? lines.join('\n') + '\n' : ''
}

describe.skipIf(!ON)('multi-agent file access soak (real sandboxed worker, seeded)', () => {
  const backend = new SrtBackend()
  afterAll(() => backend.shutdown())

  for (const seed of SOAK_SEEDS) {
    it(`seed ${seed}: every invariant holds`, async () => {
      const R = rng(seed)
      const pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)]
      const base = join(realpathSync(homedir()), `.di-fs-soak-${randomBytes(4).toString('hex')}`)
      const root = join(base, 'root')
      try {
        // 4 areas × 3 files, plus one file every agent may write (the adversarial hot spot), plus one no one may write.
        const files: string[] = []
        for (let a = 0; a < 4; a++) for (let f = 0; f < 3; f++) files.push(join(root, `area${a}`, `f${f}.txt`))
        const shared = join(root, 'shared.txt')
        const forbidden = join(root, 'readme.txt')
        const all = [...files, shared, forbidden]
        const original = new Map<string, string>()
        for (const p of all) {
          mkdirSync(join(p, '..'), { recursive: true })
          const text = Array.from({ length: 8 }, (_, i) => `L${i}:${p.endsWith('shared.txt') ? 's' : 'o'}${i}`).join('\n') + '\n'
          writeFileSync(p, text)
          original.set(p, text)
        }
        writeFileSync(join(root, 'stuck.txt'), 'a'.repeat(40) + 'b\n')
        mkdirSync(join(base, 'ud'), { recursive: true })
        const journal = new FsChangeJournal(join(base, 'ud', 'fs-journal'))
        let approvals = 0
        const svc = new FsToolService({
          spawn: (spec) => backend.spawnPersistent(spec),
          sandboxReady: () => true,
          getSettings: () => ({ ...defaultFsAccessSettings(), roots: [{ path: root, access: 'write', askBeforeEdit: true, addedAt: 0 }] }),
          grants: new FsGrantStore(),
          ledger: new FsReadLedger(),
          policyDeps: realFsDeps({ homedir: realpathSync(homedir()), userDataDir: join(base, 'ud'), credentialEntries: BASELINE_DENY_READ }),
          userDataDir: join(base, 'ud'),
          timeouts: { default: 20_000, grep: 1_500, ready: 30_000 },
          journal,
          // Approvals take a little while and are sometimes denied; the chaos run's approvals never come.
          requestEditApproval: async (_chat, _tool, _args, actor) => {
            approvals++
            if (actor?.runId.startsWith('doomed')) return new Promise(() => {})
            await new Promise((r) => setTimeout(r, Math.floor(R() * 4)))
            if (R() < 0.05) throw Object.assign(new Error('Tool call denied by user'), { name: 'McpDeniedError' })
            return { mode: 'asked', waitMs: 1 }
          },
        })

        const stats = { writes: 0, stale: 0, scope: 0, denied: 0, committed: 0, aborted: 0, kills: 0, reads: 0, greps: 0 }
        const waits: number[] = []
        const editMs: number[] = []
        /** Expected bytes of each successful write, keyed by its committed post-image hash. */
        const expectedByPost = new Map<string, string>()
        const scopeOf = (a: number): string[] => [join(root, `area${a}`), shared]

        const agent = async (a: number): Promise<void> => {
          let actor: FsActor = { runId: 'soak-0', agentId: `A${a}`, role: 'Editor', model: 'm', writes: scopeOf(a), hitlTimeoutMs: 60_000 }
          const lastRead = new Map<string, string>()
          for (let i = 0; i < OPS_PER_AGENT; i++) {
            // A run allows 80 file calls per agent: a new run every 60 operations (and, as in a real new run, a new ledger).
            if (i % 60 === 0 && i) {
              actor = { ...actor, runId: `soak-${i / 60}` }
              lastRead.clear()
            }
            const roll = R()
            const mine = [...files.filter((p) => p.includes(`area${a}/`)), shared]
            try {
              if (roll < 0.3) {
                const p = pick(all)
                const r = await svc.call('fs_read', { path: p }, { chatId: 'c', actor })
                waits.push(r.queueWaitMs ?? 0)
                lastRead.set(p, textOf(r.text))
                stats.reads++
              } else if (roll < 0.4) {
                const r = await svc.call('fs_grep', { pattern: `L${Math.floor(R() * 8)}:`, path: root, output_mode: 'count' }, { chatId: 'c', actor })
                waits.push(r.queueWaitMs ?? 0)
                stats.greps++
              } else if (roll < 0.85) {
                // An edit of a file in scope, from this agent's last read (it may be stale: that is the point).
                const p = pick(mine)
                const seen = lastRead.get(p)
                if (!seen) continue
                const lines = seen.split('\n').filter(Boolean)
                const line = pick(lines)
                const next = `${line.split(':')[0]}:${a}-${i}`
                const expected = seen.replace(line, next)
                stats.writes++
                const t0 = Date.now()
                const r = R() < 0.8
                  ? await svc.call('fs_edit', { path: p, old_string: line, new_string: next }, { chatId: 'c', actor })
                  : await svc.call('fs_write', { path: p, content: expected }, { chatId: 'c', actor })
                editMs.push(Date.now() - t0)
                waits.push(r.queueWaitMs ?? 0)
                stats.committed++
                expectedByPost.set(sha(expected), expected)
                lastRead.set(p, expected)
              } else {
                // Out of scope: another area's file or the file no one may write. Must be refused, file untouched.
                const p = pick([forbidden, ...files.filter((x) => !x.includes(`area${a}/`))])
                const before = readFileSync(p, 'utf8')
                await svc.call('fs_edit', { path: p, old_string: 'L0:', new_string: 'X0:' }, { chatId: 'c', actor })
                throw new Error(`out-of-scope edit of ${p} was allowed`)
                void before
              }
            } catch (err) {
              const msg = (err as Error).message
              if (msg.startsWith('This step may modify only')) stats.scope++
              else if (msg === 'The file changed since you last read it. Read it again.' || msg === 'The file changed while waiting for approval. Read it again.') stats.stale++
              else if ((err as Error).name === 'McpDeniedError') stats.denied++
              else if (msg.startsWith('old_string was not found') || msg.startsWith('Read the file with fs_read')) stats.stale++
              else throw err
            }
          }
        }

        const chaos = async (): Promise<void> => {
          for (let k = 0; k < 12; k++) {
            await new Promise((r) => setTimeout(r, 40 + Math.floor(R() * 80)))
            if (k % 2 === 0) {
              // Worker kill: a runaway grep times out; the queue is serial, so no write is in flight when it dies.
              const msg = await svc.call('fs_grep', { pattern: '(a+)+$', path: join(root, 'stuck.txt') }, { chatId: 'chaos' }).then(() => 'done', (e: Error) => e.message)
              expect(msg).toBe('The operation timed out.')
              stats.kills++
            } else {
              // Abort while an edit waits for approval: nothing may be written.
              const runId = `doomed-${k}`
              const actor: FsActor = { runId, agentId: 'Z', role: 'Editor', model: 'm', writes: [shared], hitlTimeoutMs: 60_000 }
              const r = await svc.call('fs_read', { path: shared }, { chatId: 'chaos', actor })
              const line = textOf(r.text).split('\n')[0]
              const pending = svc.call('fs_edit', { path: shared, old_string: line, new_string: 'DOOMED' }, { chatId: 'chaos', actor }).then(() => 'written', (e: Error) => e.message)
              await new Promise((res) => setTimeout(res, 15))
              svc.cancelRun(runId)
              // Cancelled while waiting for approval, or refused as stale before it (another agent edited the file): never written.
              expect(['The operation was cancelled.', 'The file changed since you last read it. Read it again.']).toContain(await pending)
              stats.aborted++
            }
          }
        }

        const t0 = Date.now()
        await Promise.all([agent(0), agent(1), agent(2), agent(3), chaos()])
        const totalMs = Date.now() - t0

        // ── Invariants ────────────────────────────────────────────────────────
        const runs = readdirSync(join(base, 'ud', 'fs-journal', 'c')).sort((x, y) => Number(x.split('-')[1]) - Number(y.split('-')[1]))
        const entries = runs.flatMap((r) => journal.entries('c', r))
        const commits = entries.filter((e) => e.state === 'commit')
        // Every successful write has exactly one journal commit, and only those.
        expect(commits.length).toBe(stats.committed)
        expect(entries.filter((e) => e.state === 'intent')).toEqual([])
        // No lost update: every committed post-image is the agent's own expected bytes (base = its last read).
        for (const c of commits) expect(expectedByPost.has(c.postSha256 ?? "")).toBe(true)
        // No write outside a step's scope.
        for (const c of commits) expect(scopeOf(Number(c.agentId.slice(1))).some((s) => c.path === s || c.path.startsWith(s + '/'))).toBe(true)
        // The aborted runs wrote nothing.
        const chaosDir = join(base, 'ud', 'fs-journal', 'chaos')
        for (const d of existsSync(chaosDir) ? readdirSync(chaosDir) : []) expect(journal.entries('chaos', d).filter((e) => e.state === 'commit')).toEqual([])
        expect(readFileSync(shared, 'utf8').includes('DOOMED')).toBe(false)
        // Final tree = oracle: the latest committed post-image per file (by commit time across the runs; commits in the
        // same millisecond may come in either order), else the original.
        for (const p of all) {
          const mine = commits.filter((c) => c.path === p)
          const latest = Math.max(...mine.map((c) => c.ts))
          const wants = mine.length ? mine.filter((c) => c.ts === latest).map((c) => expectedByPost.get(c.postSha256 ?? "")!) : [original.get(p)!]
          expect([p, wants.includes(readFileSync(p, 'utf8'))]).toEqual([p, true])
          // No torn or partial file: every line has the fixed shape.
          expect(readFileSync(p, 'utf8').split('\n').filter(Boolean).every((l) => /^L\d:[\w-]+$/.test(l))).toBe(true)
        }
        expect(readFileSync(forbidden, 'utf8')).toBe(original.get(forbidden))
        // No leftover temp files anywhere.
        const tmp = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tmp(join(d, e.name)) : e.name.includes('.di-tmp-') ? [join(d, e.name)] : []))
        expect(tmp(root)).toEqual([])
        expect(existsSync(join(base, 'ud', 'fs-journal', 'c', 'soak-0', 'journal.jsonl'))).toBe(true)

        const ops = stats.reads + stats.greps + stats.writes + stats.scope + stats.kills + stats.aborted
        console.log(`[fs soak] seed ${seed}: ${ops} ops in ${totalMs} ms; writes ${stats.writes} (committed ${stats.committed}, stale ${stats.stale}, denied ${stats.denied}); ` +
          `stale per 100 writes ${(100 * stats.stale / Math.max(1, stats.writes)).toFixed(1)}; scope refusals ${stats.scope}; kills ${stats.kills}; aborts ${stats.aborted}; ` +
          `queueWaitMs p50 ${pct(waits, 0.5)} p95 ${pct(waits, 0.95)}; edit wall p50 ${pct(editMs, 0.5)} ms; approvals ${approvals}`)
        expect(ops).toBeGreaterThanOrEqual(2000)
        expect(pct(waits, 0.95)).toBeLessThan(500)
        await svc.shutdown()
      } finally {
        rmSync(base, { recursive: true, force: true })
      }
    }, 300_000)
  }
})
