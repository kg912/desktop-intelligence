// Multi-agent file access Phase 1 (specs/multi-agent-file-system-access.md 3.2, 3.3, 3.5): per-agent ledger scopes,
// the fair queue, scoped cancel, caps and write narrowing. The real worker over NDJSON (no OS sandbox), real temp
// folders and symlinks.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { FsToolService, FsToolError, scopeOf, MAX_FS_CALLS_PER_AGENT, MAX_FS_CALLS_PER_RUN, type FsActor } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { realFsDeps } from '../pathPolicy'
import { defaultFsAccessSettings, type FsAccessSettings } from '../../../../shared/fsAccess'
import type { SandboxRunSpec } from '../../sandbox/types'

const REPO = resolve(__dirname, '../../../../..')
const WORKER = resolve(__dirname, '../fsWorker.ts')
const STALE = 'The file changed since you last read it. Read it again.'
const CAP = 'File tool limit reached for this step. Write your findings now.'
const CANCELLED = 'The operation was cancelled.'

let base: string
let root: string
let ro: string
let settings: FsAccessSettings
let children: ChildProcessWithoutNullStreams[]
let spawned: number
let ledger: FsReadLedger
let svc: FsToolService

async function fakeSpawn(spec: SandboxRunSpec): Promise<ChildProcessWithoutNullStreams> {
  spawned++
  const child = spawn(process.execPath, ['--import', 'tsx', WORKER], { cwd: REPO, env: { ...process.env, ...spec.env } })
  children.push(child)
  return child
}

function make(extra: Partial<ConstructorParameters<typeof FsToolService>[0]> = {}): FsToolService {
  svc = new FsToolService({
    spawn: fakeSpawn,
    sandboxReady: () => true,
    getSettings: () => settings,
    grants: new FsGrantStore(),
    ledger,
    policyDeps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: ['~/.ssh'] }),
    userDataDir: join(base, 'ud'),
    worker: { args: ['--import', 'tsx', WORKER], codeDirs: [] },
    execPath: '/x/Electron',
    timeouts: { default: 15_000, grep: 30_000, ready: 15_000 },
    ...extra,
  })
  return svc
}

const actor = (agentId: string, writes: string[] = [root], runId = 'r1'): FsActor => ({ runId, agentId, role: 'Editor', model: 'm/w', writes, hitlTimeoutMs: 60_000 })
const opts = (a?: FsActor, chatId = 'c1') => ({ chatId, ...(a ? { actor: a } : {}) })
const fail = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(FsToolError)
    return (e as Error).message
  }
  throw new Error('expected FsToolError')
}
const F = (): string => join(root, 'f.txt')
const read = (a?: FsActor, path = F()) => svc.call('fs_read', { path }, opts(a))
const edit = (a: FsActor | undefined, from: string, to: string, path = F()) => svc.call('fs_edit', { path, old_string: from, new_string: to }, opts(a))
// A regex that backtracks for minutes on a long line of a's: holds the one worker busy.
const STUCK = { pattern: '(a+)+$', path: '' }

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-fsa-')))
  root = join(base, 'root')
  ro = join(base, 'ro')
  mkdirSync(root)
  mkdirSync(ro)
  writeFileSync(join(root, 'f.txt'), 'one\ntwo\nthree\n')
  writeFileSync(join(root, 'stuck.txt'), 'a'.repeat(40) + 'b\n')
  STUCK.path = join(root, 'stuck.txt')
  settings = {
    ...defaultFsAccessSettings(),
    roots: [
      { path: root, access: 'write', askBeforeEdit: false, addedAt: 1 },
      { path: ro, access: 'read', askBeforeEdit: false, addedAt: 1 },
    ],
  }
  children = []
  spawned = 0
  ledger = new FsReadLedger()
  make()
})
afterEach(async () => {
  await svc?.shutdown()
  for (const c of children) c.kill('SIGKILL')
  rmSync(base, { recursive: true, force: true })
})

describe('scope keys (spec 3.2)', () => {
  it('scopeOf: the chat id alone without an actor; chat, run and agent joined by NUL with one', () => {
    expect(scopeOf('c1')).toBe('c1')
    expect(scopeOf('c1', actor('1.1'))).toBe('c1\u0000r1\u00001.1')
  })

  it('FsReadLedger.clearScopePrefix drops only the scopes under the prefix', () => {
    const e = { sha256: 'h', mtimeMs: 1, size: 1 }
    for (const s of ['c1', 'c1\u0000r1\u00001.1', 'c1\u0000r1\u00001.2', 'c1\u0000r2\u00001.1', 'c2\u0000r1\u00001.1']) ledger.record(s, '/p', e)
    ledger.clearScopePrefix('c1\u0000r1\u0000')
    expect(['c1', 'c1\u0000r1\u00001.1', 'c1\u0000r1\u00001.2', 'c1\u0000r2\u00001.1', 'c2\u0000r1\u00001.1'].map((s) => !!ledger.get(s, '/p'))).toEqual([true, false, false, true, true])
  })
})

describe('per-agent read ledger: the six interleavings (spec 3.2, SA1, SA2)', () => {
  it('A reads, B edits, A edits: A gets the stale error and the file keeps B\'s change', async () => {
    const [A, B] = [actor('A'), actor('B')]
    await read(A)
    await read(B)
    await edit(B, 'two', 'TWO')
    expect(await fail(edit(A, 'one', 'ONE'))).toBe(STALE)
    expect(readFileSync(F(), 'utf8')).toBe('one\nTWO\nthree\n')
  })

  it('SA1: A reads, B edits, A fs_write: stale; the file equals B\'s content', async () => {
    const [A, B] = [actor('A'), actor('B')]
    await read(A)
    await read(B)
    await edit(B, 'two', 'TWO')
    expect(await fail(svc.call('fs_write', { path: F(), content: 'A wins\n' }, opts(A)))).toBe(STALE)
    expect(readFileSync(F(), 'utf8')).toBe('one\nTWO\nthree\n')
  })

  it('SA2: A reads, edits, edits again: both pass (its own entry is refreshed)', async () => {
    const A = actor('A')
    await read(A)
    await edit(A, 'one', 'ONE')
    await edit(A, 'two', 'TWO')
    expect(readFileSync(F(), 'utf8')).toBe('ONE\nTWO\nthree\n')
  })

  it('A reads, B reads, A edits, B edits the same region: B is rejected (its read is stale)', async () => {
    const [A, B] = [actor('A'), actor('B')]
    await read(A)
    await read(B)
    await edit(A, 'two', 'A-two')
    expect(await fail(edit(B, 'two', 'B-two'))).toBe(STALE)
    expect(readFileSync(F(), 'utf8')).toBe('one\nA-two\nthree\n')
  })

  it('A and B edit different files: both pass', async () => {
    const [A, B] = [actor('A'), actor('B')]
    writeFileSync(join(root, 'g.txt'), 'gee\n')
    await read(A)
    await read(B, join(root, 'g.txt'))
    await edit(A, 'one', 'ONE')
    await edit(B, 'gee', 'GEE', join(root, 'g.txt'))
    expect([readFileSync(F(), 'utf8'), readFileSync(join(root, 'g.txt'), 'utf8')]).toEqual(['ONE\ntwo\nthree\n', 'GEE\n'])
  })

  it('A reads, B creates a new file elsewhere: A is unaffected', async () => {
    const [A, B] = [actor('A'), actor('B')]
    await read(A)
    await svc.call('fs_write', { path: join(root, 'new', 'n.txt'), content: 'n\n' }, opts(B))
    await edit(A, 'one', 'ONE')
    expect(readFileSync(F(), 'utf8')).toBe('ONE\ntwo\nthree\n')
  })

  it('A reads, B edits, A re-reads, A edits: passes', async () => {
    const [A, B] = [actor('A'), actor('B')]
    await read(A)
    await read(B)
    await edit(B, 'two', 'TWO')
    await read(A)
    await edit(A, 'one', 'ONE')
    expect(readFileSync(F(), 'utf8')).toBe('ONE\nTWO\nthree\n')
  })

  it('the chat\'s own reads do not count for an agent of that chat, and the reverse', async () => {
    await read()
    expect(await fail(edit(actor('A'), 'one', 'ONE'))).toBe('Read the file with fs_read before editing it.')
    await read(actor('B'))
    await edit(actor('B'), 'one', 'ONE')
    expect(await fail(edit(undefined, 'two', 'TWO'))).toBe(STALE)
  })
})

describe('fair queue (spec 3.3)', () => {
  it('serves scopes round-robin: a burst from one agent does not delay the others', async () => {
    const order: string[] = []
    const tag = (name: string, p: Promise<unknown>) => p.then(() => order.push(name))
    const [A, B, C] = [actor('A'), actor('B'), actor('C')]
    await read(A) // worker started
    await Promise.all([tag('A1', read(A)), tag('A2', read(A)), tag('A3', read(A)), tag('B1', read(B)), tag('C1', read(C))])
    expect(order).toEqual(['A1', 'B1', 'C1', 'A2', 'A3'])
  })

  it('without actors it is a plain FIFO', async () => {
    const order: string[] = []
    await read()
    await Promise.all(['x', 'y', 'z'].map((n) => read().then(() => order.push(n))))
    expect(order).toEqual(['x', 'y', 'z'])
  })

  it('a timeout kills the worker; the queue continues with a fresh worker for the next scope', async () => {
    make({ timeouts: { default: 15_000, grep: 400, ready: 15_000 } })
    const stuck = fail(svc.call('fs_grep', STUCK, opts(actor('A'))))
    const next = read(actor('B'))
    expect(await stuck).toBe('The operation timed out.')
    expect((await next).text.split('\n')[1]).toBe('     1\tone')
    expect(spawned).toBe(2)
  })

  it('records queueWaitMs: a call behind a blocked worker waited at least as long as the blocker ran', async () => {
    make({ timeouts: { default: 15_000, grep: 300, ready: 15_000 } })
    await read(actor('B'))
    const stuck = fail(svc.call('fs_grep', STUCK, opts(actor('A'))))
    const behind = read(actor('B'))
    await stuck
    const r = await behind
    expect(r.queueWaitMs).toBeGreaterThanOrEqual(250)
    expect((await read(actor('B'))).queueWaitMs).toBeLessThan(250)
  })
})

describe('scoped cancel (spec 3.3, F3)', () => {
  it('cancelRun aborts that run\'s in-flight and queued calls only; another run and a chat carry on', async () => {
    make({ timeouts: { default: 15_000, grep: 20_000, ready: 15_000 } })
    await read()
    const mine = fail(svc.call('fs_grep', STUCK, opts(actor('A', [root], 'r1'))))
    const mineQueued = fail(read(actor('B', [root], 'r1')))
    const other = read(actor('A', [root], 'r2'))
    const chat = read()
    svc.cancelRun('r1')
    expect(await mine).toBe(CANCELLED)
    expect(await mineQueued).toBe(CANCELLED)
    expect((await other).text.startsWith('File: ')).toBe(true)
    expect((await chat).text.startsWith('File: ')).toBe(true)
  })

  it('cancelRun of a run whose call is only queued leaves the in-flight call of another run running', async () => {
    make({ timeouts: { default: 15_000, grep: 800, ready: 15_000 } })
    await read()
    const t0 = Date.now()
    const busy = fail(svc.call('fs_grep', STUCK, opts(actor('A', [root], 'r1'))))
    const queued = fail(read(actor('A', [root], 'r2')))
    svc.cancelRun('r2')
    expect(await queued).toBe(CANCELLED)
    expect(Date.now() - t0).toBeLessThan(600)
    expect(await busy).toBe('The operation timed out.')
  })

  it('cancelChat aborts that chat\'s calls (its runs included); another chat carries on', async () => {
    make({ timeouts: { default: 15_000, grep: 20_000, ready: 15_000 } })
    await read()
    const mine = fail(svc.call('fs_grep', STUCK, opts(actor('A'), 'c1')))
    const other = svc.call('fs_read', { path: F() }, { chatId: 'c2' })
    svc.cancelChat('c1')
    expect(await mine).toBe(CANCELLED)
    expect((await other).text.startsWith('File: ')).toBe(true)
  })

  it('cancelAll still cancels everything', async () => {
    make({ timeouts: { default: 15_000, grep: 20_000, ready: 15_000 } })
    await read()
    const a = fail(svc.call('fs_grep', STUCK, opts(actor('A'))))
    const b = fail(svc.call('fs_read', { path: F() }, { chatId: 'c2' }))
    svc.cancelAll()
    expect([await a, await b]).toEqual([CANCELLED, CANCELLED])
  })

  it('cancelRun answers a pending edit approval of that run and nothing is written; it also cancels the run\'s access requests', async () => {
    const cancelled: string[] = []
    make({
      requestEditApproval: () => new Promise(() => {}),
      broker: { request: async () => '', cancelAll: () => {}, cancelRun: (runId: string) => cancelled.push(runId) },
    })
    settings.roots[0].askBeforeEdit = true
    const A = actor('A')
    await read(A)
    const pending = fail(edit(A, 'one', 'ONE'))
    await new Promise((r) => setTimeout(r, 100))
    svc.cancelRun('r1')
    expect(await pending).toBe(CANCELLED)
    expect(readFileSync(F(), 'utf8')).toBe('one\ntwo\nthree\n')
    expect(cancelled).toEqual(['r1'])
  })
})

describe('caps (spec 3.3, SA18)', () => {
  it('the 81st call of an agent is refused without touching the worker; other agents carry on', async () => {
    expect([MAX_FS_CALLS_PER_AGENT, MAX_FS_CALLS_PER_RUN]).toEqual([80, 400])
    const A = actor('A')
    for (let i = 0; i < 80; i++) await read(A)
    // A path that does not exist: a worker call would say so; the cap answers first.
    expect(await fail(read(A, join(root, 'missing.txt')))).toBe(CAP)
    expect((await read(actor('B'))).text.startsWith('File: ')).toBe(true)
  }, 60_000)

  it('the 401st call of a run is refused for every agent; another run is unaffected', async () => {
    for (let a = 0; a < 5; a++) for (let i = 0; i < 80; i++) await read(actor(`A${a}`))
    expect(await fail(read(actor('A5'), join(root, 'missing.txt')))).toBe(CAP)
    expect((await read(actor('A0', [root], 'r2'))).text.startsWith('File: ')).toBe(true)
    expect((await read()).text.startsWith('File: ')).toBe(true)
  }, 120_000)

  it('forgetRun resets the run\'s counters and clears its agents\' ledger scopes', async () => {
    const A = actor('A')
    for (let i = 0; i < 80; i++) await read(A)
    svc.forgetRun('c1', 'r1')
    expect(await fail(edit(A, 'one', 'ONE'))).toBe('Read the file with fs_read before editing it.')
  }, 60_000)
})

describe('write narrowing: grant ∩ declared write set (spec 3.5, SA3)', () => {
  const scopeMsg = (list: string): string => `This step may modify only: ${list}. Describe the change you need in your answer instead of making it.`

  it('inside the declared folder: allowed', async () => {
    mkdirSync(join(root, 'sub'))
    writeFileSync(join(root, 'sub', 'x.txt'), 'x\n')
    const A = actor('A', [join(root, 'sub')])
    await read(A, join(root, 'sub', 'x.txt'))
    await edit(A, 'x', 'X', join(root, 'sub', 'x.txt'))
    expect(readFileSync(join(root, 'sub', 'x.txt'), 'utf8')).toBe('X\n')
  })

  it('outside the declared set: refused with the list, file byte-identical; reads are not narrowed', async () => {
    const A = actor('A', [join(root, 'sub'), join(root, 'g.txt')])
    await read(A)
    expect(await fail(edit(A, 'one', 'ONE'))).toBe(scopeMsg(`${join(root, 'sub')}, ${join(root, 'g.txt')}`))
    expect(await fail(svc.call('fs_write', { path: F(), content: 'x' }, opts(A)))).toBe(scopeMsg(`${join(root, 'sub')}, ${join(root, 'g.txt')}`))
    expect(readFileSync(F(), 'utf8')).toBe('one\ntwo\nthree\n')
  })

  it('a read-only step (writes []) inside a write grant: refused (SA3)', async () => {
    const A = actor('A', [])
    await read(A)
    expect(await fail(edit(A, 'one', 'ONE'))).toBe(scopeMsg('nothing (read-only step)'))
    expect(readFileSync(F(), 'utf8')).toBe('one\ntwo\nthree\n')
  })

  it('the scope check comes before the grant check (no pointless access request)', async () => {
    writeFileSync(join(ro, 'r.txt'), 'r\n')
    const A = actor('A', [])
    await read(A, join(ro, 'r.txt'))
    expect(await fail(edit(A, 'r', 'R', join(ro, 'r.txt')))).toBe(scopeMsg('nothing (read-only step)'))
  })

  it('declared inside a read-only folder: the grant still refuses (grant ∩ declared set)', async () => {
    writeFileSync(join(ro, 'r.txt'), 'r\n')
    const A = actor('A', [ro])
    await read(A, join(ro, 'r.txt'))
    expect(await fail(edit(A, 'r', 'R', join(ro, 'r.txt')))).toMatch(/is in a read-only folder/)
  })

  it('a symlink inside the declared folder that points elsewhere in the grant: refused', async () => {
    mkdirSync(join(root, 'sub'))
    symlinkSync(F(), join(root, 'sub', 'link.txt'))
    const A = actor('A', [join(root, 'sub')])
    await read(A, join(root, 'sub', 'link.txt'))
    expect(await fail(edit(A, 'one', 'ONE', join(root, 'sub', 'link.txt')))).toBe(scopeMsg(join(root, 'sub')))
    expect(readFileSync(F(), 'utf8')).toBe('one\ntwo\nthree\n')
  })

  it('a declared file that does not exist yet can be created; its sibling cannot', async () => {
    const target = join(root, 'new', 'made.txt')
    const A = actor('A', [target])
    await svc.call('fs_write', { path: target, content: 'made\n' }, opts(A))
    expect(readFileSync(target, 'utf8')).toBe('made\n')
    expect(await fail(svc.call('fs_write', { path: join(root, 'new', 'other.txt'), content: 'x' }, opts(A)))).toBe(scopeMsg(target))
    expect(existsSync(join(root, 'new', 'other.txt'))).toBe(false)
  })
})

describe('taint for the exfiltration guard (spec 3.7)', () => {
  it('a successful file tool result reports chat, tool and agent; failures and fs_request_access do not', async () => {
    const seen: unknown[] = []
    make({ onFileResult: (chatId, toolName, actor) => seen.push([chatId, toolName, actor?.agentId]), broker: { request: async () => 'Access granted', cancelAll: () => {} } })
    await read()
    await read(actor('A'))
    await fail(read(undefined, join(root, 'missing.txt')))
    await svc.call('fs_request_access', { path: root, access: 'read', reason: 'x' }, opts())
    expect(seen).toEqual([['c1', 'fs_read', undefined], ['c1', 'fs_read', 'A']])
  })
})
