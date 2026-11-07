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
    const stats: Array<{ queueWaitMs?: number }> = []
    const svc = new FsToolService({
      spawn: (spec) => backend.spawnPersistent(spec),
      sandboxReady: () => true,
      getSettings: () => ({ ...defaultFsAccessSettings(), roots: [{ path: grant, access: 'write', askBeforeEdit: false, addedAt: 0 }] }),
      grants: new FsGrantStore(),
      ledger: new FsReadLedger(),
      policyDeps: realFsDeps({ homedir: realpathSync(homedir()), userDataDir: join(base, 'ud'), credentialEntries: BASELINE_DENY_READ }),
      userDataDir: join(base, 'ud'),
      timeouts: { default: 20_000, grep: 30_000, ready: 30_000 },
      ...({ onCallStats: (s: { queueWaitMs?: number }) => stats.push(s) } as object),
    })
    await svc.run('read', { path: join(grant, 'm0.ts') }, { chatId: 'warm' }) // worker start is not queue time
    stats.length = 0
    const latency: number[] = []
    const t0 = Date.now()
    await Promise.all(
      [0, 1, 2, 3].map(async (agent) => {
        for (let k = 0; k < 25; k++) {
          const at = Date.now()
          if (k % 2 === 0) await svc.run('read', { path: join(grant, `m${(agent * 25 + k) % 50}.ts`) }, { chatId: 'bench' })
          else await svc.run('grep', { pattern: `= ${agent * 7 + k}\\b`, path: grant, output_mode: 'content' }, { chatId: 'bench' })
          latency.push(Date.now() - at)
        }
      })
    )
    const total = Date.now() - t0
    const waits = stats.map((s) => s.queueWaitMs).filter((n): n is number => typeof n === 'number')
    console.log(
      `[fs bench] 100 calls in ${total} ms; latency p50 ${pct(latency, 0.5)} ms, p95 ${pct(latency, 0.95)} ms` +
        (waits.length ? `; queueWaitMs p50 ${pct(waits, 0.5)} ms, p95 ${pct(waits, 0.95)} ms` : '; queueWaitMs not recorded')
    )
    await svc.shutdown()
    expect(latency).toHaveLength(100)
  }, 180_000)
})
