// Multi-agent file access Phase 6 (spec 3.9, SA16, SA17): the change journal and per-run revert. Real temp folders, the
// real worker over NDJSON (no OS sandbox), a real journal directory.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync, readdirSync, chmodSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { createHash } from 'crypto'
import { FsChangeJournal, revertRun, filesChangedBlock, JOURNAL_MAX_FILE_BYTES, JOURNAL_MAX_RUN_BYTES } from '../FsChangeJournal'
import { FsToolService, FsToolError, type FsActor } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { FS_TOOL_NAMES } from '../fsToolSchemas'
import { realFsDeps } from '../pathPolicy'
import { defaultFsAccessSettings, type FsAccessSettings } from '../../../../shared/fsAccess'

const REPO = resolve(__dirname, '../../../../..')
const WORKER = resolve(__dirname, '../fsWorker.ts')
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')

let base: string
let root: string
let jdir: string
let journal: FsChangeJournal
let svc: FsToolService
let settings: FsAccessSettings
let onApprove: () => Promise<void>
const kids: ChildProcessWithoutNullStreams[] = []

function make(j: FsChangeJournal | undefined = journal): FsToolService {
  svc = new FsToolService({
    spawn: async (spec) => {
      const c = spawn(process.execPath, ['--import', 'tsx', WORKER], { cwd: REPO, env: { ...process.env, ...spec.env } })
      kids.push(c)
      return c
    },
    sandboxReady: () => true,
    getSettings: () => settings,
    grants: new FsGrantStore(),
    ledger: new FsReadLedger(),
    policyDeps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: [] }),
    userDataDir: join(base, 'ud'),
    worker: { args: ['--import', 'tsx', WORKER], codeDirs: [] },
    execPath: '/x/Electron',
    requestEditApproval: async () => {
      await onApprove()
      return { mode: 'asked', waitMs: 1 }
    },
    ...(j ? { journal: j } : {}),
  })
  return svc
}
const actor = (agentId = '1.1', runId = 'r1'): FsActor => ({ runId, agentId, role: 'Editor', model: 'm/w', writes: [root], hitlTimeoutMs: 60_000 })
const opts = (a?: FsActor) => ({ chatId: 'c1', ...(a ? { actor: a } : {}) })
const F = () => join(root, 'a.txt')
const read = (a?: FsActor, p = F()) => svc.call('fs_read', { path: p }, opts(a))
const edit = (a: FsActor | undefined, from: string, to: string, p = F()) => svc.call('fs_edit', { path: p, old_string: from, new_string: to }, opts(a))
const restoreVia = (chatId: string) => (path: string, content: Buffer | null, expected: string | null, unchanged?: string | null) => svc.restore(chatId, path, content, expected, unchanged)
const fail = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(FsToolError)
    return (e as Error).message
  }
  throw new Error('expected FsToolError')
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-journal-')))
  root = join(base, 'root')
  jdir = join(base, 'ud', 'fs-journal')
  mkdirSync(root, { recursive: true })
  writeFileSync(F(), 'one\ntwo\n')
  settings = { ...defaultFsAccessSettings(), roots: [{ path: root, access: 'write', askBeforeEdit: false, addedAt: 1 }] }
  onApprove = async () => {}
  journal = new FsChangeJournal(jdir)
  make()
})
afterEach(async () => {
  await svc.shutdown()
  for (const k of kids.splice(0)) k.kill('SIGKILL')
  chmodSync(base, 0o700)
  rmSync(base, { recursive: true, force: true })
})

describe('journaling a worker\'s writes', () => {
  it('blob, then intent, then the write, then commit; the entry has hashes, counts, diff and the agent', async () => {
    const A = actor()
    await read(A)
    await edit(A, 'one', 'ONE')
    const [e] = journal.entries('c1', 'r1')
    expect({ ...e, ts: 0, diff: e.diff.split('\n').slice(2).join('\n') }).toEqual({
      seq: 1, ts: 0, chatId: 'c1', runId: 'r1', agentId: '1.1', tool: 'fs_edit', path: F(), created: false,
      preSha256: sha('one\ntwo\n'), postSha256: sha('ONE\ntwo\n'), preSize: 8, added: 1, removed: 1, diff: '@@ -1,2 +1,2 @@\n-one\n+ONE\n two', state: 'commit',
    })
    expect(readFileSync(join(jdir, 'c1', 'r1', 'blobs', '1.pre'), 'utf8')).toBe('one\ntwo\n')
    const lines = readFileSync(join(jdir, 'c1', 'r1', 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).state)
    expect(lines).toEqual(['intent', 'commit'])
  })

  it('single-chat calls are never journaled', async () => {
    await read()
    await edit(undefined, 'one', 'ONE')
    expect(existsSync(jdir)).toBe(false)
  })

  it('a created file is journaled as created, with no pre-image blob', async () => {
    await svc.call('fs_write', { path: join(root, 'new.txt'), content: 'hi\n' }, opts(actor()))
    const [e] = journal.entries('c1', 'r1')
    expect([e.created, e.preSha256, e.preSize, e.state]).toEqual([true, null, 0, 'commit'])
    expect(existsSync(join(jdir, 'c1', 'r1', 'blobs', '1.pre'))).toBe(false)
  })

  it('SA17: a journal that cannot be written refuses the edit and leaves the file untouched', async () => {
    mkdirSync(join(jdir, 'c1', 'r1', 'blobs'), { recursive: true })
    chmodSync(join(jdir, 'c1', 'r1'), 0o500)
    const A = actor()
    await read(A)
    expect(await fail(edit(A, 'one', 'ONE'))).toMatch(/^The undo journal could not be written \(.+\)\. Nothing was changed\.$/)
    expect(readFileSync(F(), 'utf8')).toBe('one\ntwo\n')
    chmodSync(join(jdir, 'c1', 'r1'), 0o700)
  })

  it('SA17: the per-run cap and the per-file cap refuse the edit with a plain message', async () => {
    expect([JOURNAL_MAX_FILE_BYTES, JOURNAL_MAX_RUN_BYTES]).toEqual([5 * 1024 * 1024, 200 * 1024 * 1024])
    make(new FsChangeJournal(jdir, { maxRunBytes: 10 }))
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(20) + '\n')
    const A = actor()
    await read(A, join(root, 'big.txt'))
    expect(await fail(edit(A, 'x'.repeat(20), 'y', join(root, 'big.txt')))).toBe('The undo journal for this run is full (10 B). Nothing was changed.')
    make(new FsChangeJournal(jdir, { maxFileBytes: 10 }))
    await read(A, join(root, 'big.txt'))
    expect(await fail(edit(A, 'x'.repeat(20), 'y', join(root, 'big.txt')))).toBe(`${join(root, 'big.txt')} is too large to change in a multi-agent run (the undo journal keeps at most 10 B per file). Nothing was changed.`)
    expect(readFileSync(join(root, 'big.txt'), 'utf8')).toBe('x'.repeat(20) + '\n')
  })

  it('the pre-image guard: an approved edit is refused when the file changed after the diff it showed (same agent, two edits)', async () => {
    settings.roots[0].askBeforeEdit = true
    const A = actor()
    await read(A)
    // The second edit's dry run (and its diff) sees the file before the first edit lands; it is approved afterwards.
    let second: Promise<unknown> | undefined
    let secondAsked!: () => void
    let releaseSecond!: () => void
    const asked = new Promise<void>((r) => (secondAsked = r))
    const released = new Promise<void>((r) => (releaseSecond = r))
    onApprove = async () => {
      if (!second) {
        second = edit(A, 'two', 'TWO')
        await asked
      } else {
        secondAsked()
        await released
      }
    }
    await edit(A, 'one', 'ONE')
    releaseSecond()
    expect(await fail(second!)).toBe('The file changed while waiting for approval. Read it again.')
    expect(readFileSync(F(), 'utf8')).toBe('ONE\ntwo\n')
    expect(journal.entries('c1', 'r1').map((e) => e.state)).toEqual(['commit', 'abort'])
  })

  it('restore is not reachable by a tool name', async () => {
    expect(FS_TOOL_NAMES.has('fs_restore')).toBe(false)
    expect(await fail(svc.call('fs_restore', { path: F() }, opts(actor())))).toBe('Unknown file tool fs_restore.')
    expect(await fail(svc.call('restore', { path: F() }, opts(actor())))).toBe('Unknown file tool restore.')
  })
})

describe('revert (SA16)', () => {
  it('restores byte-identical content, reverting two edits of one file newest first', async () => {
    writeFileSync(F(), Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('one\r\ntwo\r\n')]))
    const original = readFileSync(F())
    const A = actor()
    await read(A)
    await edit(A, 'one', 'ONE')
    await edit(A, 'two', 'TWO')
    const r = await revertRun(journal, 'c1', 'r1', restoreVia('c1'))
    expect(r).toEqual({ reverted: [F()], skipped: [] })
    expect(readFileSync(F()).equals(original)).toBe(true)
    expect(journal.entries('c1', 'r1').map((e) => e.state)).toEqual(['reverted', 'reverted'])
  })

  it('a created file is removed, but only while it is exactly what the run wrote', async () => {
    const A = actor()
    await svc.call('fs_write', { path: join(root, 'made.txt'), content: 'made\n' }, opts(A))
    await svc.call('fs_write', { path: join(root, 'kept.txt'), content: 'kept\n' }, opts(A))
    writeFileSync(join(root, 'kept.txt'), 'hand edit\n')
    const r = await revertRun(journal, 'c1', 'r1', restoreVia('c1'))
    expect(r).toEqual({ reverted: [join(root, 'made.txt')], skipped: [{ path: join(root, 'kept.txt'), reason: 'Changed after this run edited it; left as it is.' }] })
    expect(existsSync(join(root, 'made.txt'))).toBe(false)
    expect(readFileSync(join(root, 'kept.txt'), 'utf8')).toBe('hand edit\n')
  })

  it('a file changed by hand afterwards is skipped and left untouched; only the chosen paths are reverted', async () => {
    writeFileSync(join(root, 'b.txt'), 'bee\n')
    const A = actor()
    await read(A)
    await read(A, join(root, 'b.txt'))
    await edit(A, 'one', 'ONE')
    await edit(A, 'bee', 'BEE', join(root, 'b.txt'))
    writeFileSync(F(), 'someone else\n')
    expect(await revertRun(journal, 'c1', 'r1', restoreVia('c1'), [join(root, 'b.txt')])).toEqual({ reverted: [join(root, 'b.txt')], skipped: [] })
    expect(await revertRun(journal, 'c1', 'r1', restoreVia('c1'))).toEqual({ reverted: [], skipped: [{ path: F(), reason: 'Changed after this run edited it; left as it is.' }] })
    expect([readFileSync(F(), 'utf8'), readFileSync(join(root, 'b.txt'), 'utf8')]).toEqual(['someone else\n', 'bee\n'])
  })

  it('a crash between intent and commit is resolved at revert: written → restored; never written → nothing to undo', async () => {
    const A = actor()
    await read(A)
    await edit(A, 'one', 'ONE')
    // Simulate a crash after the write but before the commit line: drop the commit line.
    const file = join(jdir, 'c1', 'r1', 'journal.jsonl')
    writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter((l) => !l.includes('"commit"')).join('\n'))
    // And an intent whose write never happened.
    journal.intent({ chatId: 'c1', runId: 'r1', agentId: '1.2', tool: 'fs_edit', path: join(root, 'z.txt'), pre: Buffer.from('z\n'), postSha256: sha('Z\n'), diff: '', added: 1, removed: 1 })
    writeFileSync(join(root, 'z.txt'), 'z\n')
    expect(journal.entries('c1', 'r1').map((e) => e.state)).toEqual(['intent', 'intent'])
    expect(await revertRun(journal, 'c1', 'r1', restoreVia('c1'))).toEqual({ reverted: [F(), join(root, 'z.txt')], skipped: [] })
    expect([readFileSync(F(), 'utf8'), readFileSync(join(root, 'z.txt'), 'utf8')]).toEqual(['one\ntwo\n', 'z\n'])
  })

  it('reverting again finds nothing left to revert', async () => {
    const A = actor()
    await read(A)
    await edit(A, 'one', 'ONE')
    await revertRun(journal, 'c1', 'r1', restoreVia('c1'))
    expect(await revertRun(journal, 'c1', 'r1', restoreVia('c1'))).toEqual({ reverted: [], skipped: [] })
  })
})

describe('listing, the final-message block, retention and chat delete', () => {
  it('per-run changes: one row per file with summed counts, agents, created flag and each change\'s diff', async () => {
    const [A, B] = [actor('1.1'), actor('1.2')]
    await read(A)
    await edit(A, 'one', 'ONE')
    await read(B)
    await edit(B, 'two', 'TWO')
    await svc.call('fs_write', { path: join(root, 'n.txt'), content: 'n\nn\n' }, opts(B))
    const rows = journal.changes('c1', 'r1')
    expect(rows.map((r) => [r.path, r.created, r.added, r.removed, r.agents, r.reverted, r.changes.length])).toEqual([
      [F(), false, 2, 2, ['1.1', '1.2'], false, 2],
      [join(root, 'n.txt'), true, 2, 0, ['1.2'], false, 1],
    ])
    expect(journal.findChat('r1')).toBe('c1')
    expect(filesChangedBlock(rows)).toBe(`Files changed in this run:\n- ${F()} (+2 −2, 1.1, 1.2)\n- ${join(root, 'n.txt')} (created, +2 −0, 1.2)`)
    expect(filesChangedBlock([])).toBe('')
  })

  it('retention: runs older than 14 days are purged at start; a deleted chat loses its journal', async () => {
    const A = actor('1.1', 'old')
    await read(A)
    await edit(A, 'one', 'ONE')
    await svc.call('fs_write', { path: join(root, 'x.txt'), content: 'x' }, { chatId: 'c2', actor: actor('1.1', 'r2') })
    const old = (Date.now() - 15 * 24 * 3600_000) / 1000
    utimesSync(join(jdir, 'c1', 'old', 'journal.jsonl'), old, old)
    expect(new FsChangeJournal(jdir).purge()).toBe(1)
    expect(readdirSync(jdir).sort()).toEqual(['c2'])
    journal.forgetChat('c2')
    expect(readdirSync(jdir)).toEqual([])
  })
})
