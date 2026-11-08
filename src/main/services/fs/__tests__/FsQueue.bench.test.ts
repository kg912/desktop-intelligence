// Multi-agent file access, queue benchmark (spec Phase 0 item 5, section 7 budget D5). Real Seatbelt, the real
// worker: 4 agents x 25 interleaved fs_read / fs_grep calls, each agent waiting for its own result before the next
// call (as a worker does), all agents at once. Prints latency p50/p95 and the total time. Off by default:
//   DI_FS_BENCH=1 npx vitest run src/main/services/fs/__tests__/FsQueue.bench.test.ts
import { describe, it, expect, vi, afterAll } from 'vitest'
import { mkdirSync, writeFileSync, rmSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-fs-bench-userdata' } }))

import { SrtBackend } from '../../sandbox/SrtBackend'
import { BASELINE_DENY_READ } from '../../sandbox/BASELINE_DENY_READ'
import { FsToolService } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { realFsDeps } from '../pathPolicy'
import { defaultFsAccessSettings } from '../../../../shared/fsAccess'

const ON = process.env.DI_FS_BENCH === '1' && process.platform === 'darwin'
const pct = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p))]

describe.skipIf(!ON)('fs queue benchmark (4 agents x 25 calls, real sandbox)', () => {
  const base = join(realpathSync(homedir()), `.di-fs-bench-${randomBytes(4).toString('hex')}`)
  const grant = join(base, 'grant')
  const backend = new SrtBackend()
  afterAll(async () => {
    await backend.shutdown()
    rmSync(base, { recursive: true, force: true })
  })

  it('records per-call latency and total time', async () => {
    mkdirSync(join(base, 'ud'), { recursive: true })
    mkdirSync(grant, { recursive: true })
    for (let f = 0; f < 50; f++) writeFileSync(join(grant, `m${f}.ts`), Array.from({ length: 200 }, (_, i) => `export const v${i} = ${f * i} // line ${i}`).join('\n') + '\n')
    const svc = new FsToolService({
      spawn: (spec) => backend.spawnPersistent(spec),
      sandboxReady: () => true,
      getSettings: () => ({ ...defaultFsAccessSettings(), roots: [{ path: grant, access: 'write', askBeforeEdit: false, addedAt: 0 }] }),
      grants: new FsGrantStore(),
      ledger: new FsReadLedger(),
      policyDeps: realFsDeps({ homedir: realpathSync(homedir()), userDataDir: join(base, 'ud'), credentialEntries: BASELINE_DENY_READ }),
      userDataDir: join(base, 'ud'),
      timeouts: { default: 20_000, grep: 30_000, ready: 30_000 },
    })
    await svc.run('read', { path: join(grant, 'm0.ts') }, { chatId: 'warm' }) // worker start is not queue time
    const latency: number[] = []
    const waits: number[] = []
    const t0 = Date.now()
    await Promise.all(
      [0, 1, 2, 3].map(async (agent) => {
        for (let k = 0; k < 25; k++) {
          const at = Date.now()
          const opts = { chatId: 'bench', actor: { runId: 'r', agentId: `a${agent}`, role: 'r', model: 'm', writes: [], hitlTimeoutMs: 1 } }
          const r = k % 2 === 0
            ? await svc.run('read', { path: join(grant, `m${(agent * 25 + k) % 50}.ts`) }, opts)
            : await svc.run('grep', { pattern: `= ${agent * 7 + k}\\b`, path: grant, output_mode: 'content' }, opts)
          latency.push(Date.now() - at)
          if (typeof r.queueWaitMs === 'number') waits.push(r.queueWaitMs)
        }
      })
    )
    const total = Date.now() - t0
    console.log(
      `[fs bench] 100 calls in ${total} ms; latency p50 ${pct(latency, 0.5)} ms, p95 ${pct(latency, 0.95)} ms` +
        (waits.length ? `; queueWaitMs p50 ${pct(waits, 0.5)} ms, p95 ${pct(waits, 0.95)} ms` : '; queueWaitMs not recorded')
    )
    await svc.shutdown()
    expect(latency).toHaveLength(100)
  }, 180_000)
})

describe.skipIf(!ON)('journal overhead (spec section 7: under 5% of an edit\'s wall time)', () => {
  const base = join(realpathSync(homedir()), `.di-fs-jbench-${randomBytes(4).toString('hex')}`)
  const backend = new SrtBackend()
  afterAll(async () => {
    await backend.shutdown()
    rmSync(base, { recursive: true, force: true })
  })

  it('edits with and without the journal, with and without an approval step', async () => {
    const { FsChangeJournal } = await import('../FsChangeJournal')
    const grant = join(base, 'grant')
    mkdirSync(join(base, 'ud'), { recursive: true })
    mkdirSync(grant, { recursive: true })
    const make = (journal: boolean, ask: boolean) => new FsToolService({
      spawn: (spec) => backend.spawnPersistent(spec),
      sandboxReady: () => true,
      getSettings: () => ({ ...defaultFsAccessSettings(), roots: [{ path: grant, access: 'write', askBeforeEdit: ask, addedAt: 0 }] }),
      grants: new FsGrantStore(),
      ledger: new FsReadLedger(),
      policyDeps: realFsDeps({ homedir: realpathSync(homedir()), userDataDir: join(base, 'ud'), credentialEntries: BASELINE_DENY_READ }),
      userDataDir: join(base, 'ud'),
      ...(journal ? { journal: new FsChangeJournal(join(base, 'ud', `j-${ask}`)) } : {}),
      requestEditApproval: async () => ({ mode: 'asked' as const, waitMs: 0 }),
    })
    const median = async (journal: boolean, ask: boolean): Promise<number> => {
      const file = join(grant, `f-${journal}-${ask}.ts`)
      writeFileSync(file, Array.from({ length: 200 }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n')
      const svc = make(journal, ask)
      const actor = { runId: `r-${journal}-${ask}-${Math.random()}`, agentId: 'a', role: 'r', model: 'm', writes: [grant], hitlTimeoutMs: 1 }
      await svc.run('read', { path: file }, { chatId: 'c', actor })
      const ms: number[] = []
      for (let i = 0; i < 70; i++) {
        if (i % 35 === 0) actor.runId = `${actor.runId}-${i}` // two calls per edit: stay under the 80-call cap
        await svc.call('fs_read', { path: file }, { chatId: 'c', actor })
        const t = performance.now()
        await svc.call('fs_edit', { path: file, old_string: `v${i} = ${i}`, new_string: `v${i} = ${i + 1000}` }, { chatId: 'c', actor })
        ms.push(performance.now() - t)
      }
      await svc.shutdown()
      return pct(ms.slice(10), 0.5)
    }
    const [plain, journaled, askPlain, askJournaled] = [await median(false, false), await median(true, false), await median(false, true), await median(true, true)]
    console.log(`[journal bench] edit median: no approval ${plain.toFixed(2)} → ${journaled.toFixed(2)} ms with journal (+${(100 * (journaled / plain - 1)).toFixed(0)}%); ` +
      `with approval step ${askPlain.toFixed(2)} → ${askJournaled.toFixed(2)} ms (+${(100 * (askJournaled / askPlain - 1)).toFixed(0)}%)`)
    expect(journaled).toBeGreaterThan(0)
  }, 180_000)
})
