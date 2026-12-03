// H10 (specs/agent-harness-reliability.md 5.7): fs_move and fs_delete. The worker ops on real temp folders, then the
// service: both ends inside write grants and a worker's write set, single-chat delete always asks, a worker's move and
// delete are journaled and the run revert puts everything back (a case-only rename included).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, realpathSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { fsMove, fsDelete, fsRead, FsOpError, type FsOpsContext } from '../fsOps'
import { realFsDeps } from '../pathPolicy'
import { FsToolService, FsToolError, type FsActor } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { FsChangeJournal, revertRun } from '../FsChangeJournal'
import { FS_TOOLS, FS_WRITE_TOOL_NAMES } from '../fsToolSchemas'
import { DEFAULT_BLOCKED_NAMES, FS_TOOL_NAME_LIST, defaultFsAccessSettings, type FsAccessSettings } from '../../../../shared/fsAccess'
import type { SandboxRunSpec } from '../../sandbox/types'

const REPO = resolve(__dirname, '../../../../..')
const WORKER = resolve(__dirname, '../fsWorker.ts')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x00, 0x10])

let base: string
let root: string
let ro: string
let ctx: FsOpsContext
const w = (rel: string, content: string | Buffer, at = root): string => {
  const p = join(at, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, content)
  return p
}
const err = async (p: Promise<unknown>, cls: new (...a: never[]) => Error = FsOpError): Promise<string> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(cls)
    return (e as Error).message
  }
  throw new Error('expected a failure')
}
/** APFS default and HFS+: case-insensitive. Measured on the temp folder, not assumed. */
const caseInsensitive = (): boolean => {
  const p = w('CaseProbe.txt', 'x')
  const yes = existsSync(join(root, 'caseprobe.txt'))
  rmSync(p)
  return yes
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-mv-')))
  root = join(base, 'root')
  ro = join(base, 'ro')
  mkdirSync(root)
  mkdirSync(ro)
  ctx = {
    grants: [{ path: root, access: 'write', askBeforeEdit: false }, { path: ro, access: 'read', askBeforeEdit: true }],
    blockedNames: [...DEFAULT_BLOCKED_NAMES],
    deps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: ['~/.ssh'] }),
  }
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('fsMove (worker op)', () => {
  it('renames a binary file into a new folder; the source is gone and the bytes are identical', async () => {
    const from = w('img/logo-sml.png', PNG)
    const to = join(root, 'assets', 'logo-small.png')
    const r = await fsMove(ctx, { from, to })
    expect(r.text).toBe(`Moved ${from} to ${to}.`)
    expect(existsSync(from)).toBe(false)
    expect(readFileSync(to).equals(PNG)).toBe(true)
  })

  it('refuses to overwrite an existing file, a folder, a missing source, and a read-only end; nothing moves', async () => {
    const a = w('a.txt', 'a')
    const b = w('b.txt', 'b')
    expect(await err(fsMove(ctx, { from: a, to: b }))).toBe(`${b} already exists; fs_move does not overwrite. Delete it first with fs_delete if it should go.`)
    mkdirSync(join(root, 'dir'))
    expect(await err(fsMove(ctx, { from: join(root, 'dir'), to: join(root, 'dir2') }))).toBe(`${join(root, 'dir')} is a folder; fs_move moves files.`)
    expect(await err(fsMove(ctx, { from: join(root, 'nope.txt'), to: join(root, 'x.txt') }))).toBe(`${join(root, 'nope.txt')} does not exist.`)
    expect(await err(fsMove(ctx, { from: a, to: join(ro, 'a.txt') }))).toMatch(/read-only/)
    const r = w('r.txt', 'r', ro)
    expect(await err(fsMove(ctx, { from: r, to: join(root, 'r.txt') }))).toMatch(/read-only/)
    expect(readFileSync(a, 'utf8')).toBe('a')
    expect(readFileSync(b, 'utf8')).toBe('b')
  })

  it('a case-only rename works on a case-insensitive volume, and leaves the new spelling on disk', async () => {
    if (!caseInsensitive()) return
    const from = w('Readme.md', 'hi')
    const r = await fsMove(ctx, { from, to: join(root, 'README.md') })
    expect(r.text).toBe(`Moved ${from} to ${join(root, 'README.md')}.`)
    expect(readdirSync(root)).toEqual(['README.md'])
  })

  it('a dry run moves nothing and captures the pre-image for the journal', async () => {
    const from = w('a.txt', 'alpha')
    const r = await fsMove(ctx, { from, to: join(root, 'b.txt'), dryRun: true, capturePre: 1024 })
    expect(existsSync(from)).toBe(true)
    expect(Buffer.from(r.pre!.base64!, 'base64').toString()).toBe('alpha')
    expect(r.postSha256).toBe(r.pre!.sha256)
  })
})

describe('fsDelete (worker op)', () => {
  it('deletes a file, binary or text; a file read since must be unchanged', async () => {
    const png = w('x.png', PNG)
    expect((await fsDelete(ctx, { path: png })).text).toBe(`Deleted ${png}.`)
    expect(existsSync(png)).toBe(false)
    const t = w('t.txt', 'one')
    const seen = (await fsRead(ctx, { path: t })).ledger!.sha256
    writeFileSync(t, 'two')
    expect(await err(fsDelete(ctx, { path: t, expectedSha256: seen }))).toBe('The file changed since you last read it. Read it again.')
    expect(existsSync(t)).toBe(true)
  })

  it('refuses folders, missing files and read-only roots', async () => {
    mkdirSync(join(root, 'd'))
    expect(await err(fsDelete(ctx, { path: join(root, 'd') }))).toBe(`${join(root, 'd')} is a folder; fs_delete deletes files.`)
    expect(await err(fsDelete(ctx, { path: join(root, 'gone.txt') }))).toBe(`${join(root, 'gone.txt')} does not exist.`)
    expect(await err(fsDelete(ctx, { path: w('k.txt', 'k', ro) }))).toMatch(/read-only/)
  })
})

describe('schemas', () => {
  it('fs_move and fs_delete are offered with the other file tools, and count as writes', () => {
    const names = FS_TOOLS.map((t) => t.function.name)
    expect(names).toEqual(['fs_request_access', 'fs_list', 'fs_glob', 'fs_grep', 'fs_read', 'fs_edit', 'fs_write', 'fs_move', 'fs_delete'])
    expect([...FS_TOOL_NAME_LIST]).toEqual(names)
    expect([...FS_WRITE_TOOL_NAMES]).toEqual(['fs_edit', 'fs_write', 'fs_move', 'fs_delete'])
    const move = FS_TOOLS.find((t) => t.function.name === 'fs_move')!.function.parameters
    expect(move.required).toEqual(['from', 'to'])
  })
})

// ── the service ────────────────────────────────────────────────────────────────────────────────────────────────────
let settings: FsAccessSettings
let children: ChildProcessWithoutNullStreams[] = []
let svc: FsToolService
let asked: Array<{ toolName: string; path: string }>
let journal: FsChangeJournal
async function fakeSpawn(spec: SandboxRunSpec): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(process.execPath, ['--import', 'tsx', WORKER], { cwd: REPO, env: { ...process.env, ...spec.env } })
  children.push(child)
  return child
}
function make(askBeforeEdit = false): FsToolService {
  settings = { ...defaultFsAccessSettings(), roots: [{ path: root, access: 'write', askBeforeEdit, addedAt: 1 }, { path: ro, access: 'read', askBeforeEdit: true, addedAt: 1 }] }
  asked = []
  journal = new FsChangeJournal(join(base, 'ud', 'fs-journal'))
  svc = new FsToolService({
    spawn: fakeSpawn, sandboxReady: () => true, getSettings: () => settings, grants: new FsGrantStore(), ledger: new FsReadLedger(),
    policyDeps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: ['~/.ssh'] }),
    userDataDir: join(base, 'ud'), worker: { args: ['--import', 'tsx', WORKER], codeDirs: [] }, execPath: '/x/Electron',
    timeouts: { default: 15_000, grep: 30_000, ready: 15_000 },
    requestEditApproval: async (_c, toolName, a) => { asked.push({ toolName, path: a.path }) },
    journal,
  })
  return svc
}
afterEach(async () => {
  await svc?.shutdown()
  for (const c of children) c.kill('SIGKILL')
  children = []
})
const actor = (writes: string[]): FsActor => ({ runId: 'r1', agentId: '1.1', role: 'Editor', model: 'm/w', writes, hitlTimeoutMs: 5_000 })
const restore = (s: FsToolService) => (p: string, content: Buffer | null, expected: string | null, unchanged?: string | null) =>
  s.restore('c1', p, content, expected, unchanged)

describe('FsToolService: fs_move / fs_delete', () => {
  it('single chat: a move in a root that does not ask runs without a dialog and is tracked for git_commit (both paths)', async () => {
    const from = w('a.txt', 'a')
    const s = make()
    const r = await s.call('fs_move', { from, to: join(root, 'b.txt') }, { chatId: 'c1' })
    expect(r.text).toBe(`Moved ${from} to ${join(root, 'b.txt')}.`)
    expect(asked).toEqual([])
    expect(s.writtenPaths('c1')).toEqual([from, join(root, 'b.txt')])
  })

  it('single chat: delete always asks, even where edits do not', async () => {
    const p = w('old.txt', 'x')
    const s = make()
    await s.call('fs_delete', { path: p }, { chatId: 'c1' })
    expect(asked).toEqual([{ toolName: 'fs_delete', path: p }])
    expect(existsSync(p)).toBe(false)
  })

  it('a move into a read-only root is refused before the worker runs', async () => {
    const from = w('a.txt', 'a')
    expect(await err(make().call('fs_move', { from, to: join(ro, 'a.txt') }, { chatId: 'c1' }), FsToolError)).toMatch(/read-only/)
    expect(existsSync(from)).toBe(true)
  })

  it('a worker: both ends must be inside its write set', async () => {
    const from = w('docs/a.txt', 'a')
    const s = make()
    const msg = await err(s.call('fs_move', { from, to: join(root, 'other', 'a.txt') }, { chatId: 'c1', actor: actor([join(root, 'docs')]) }), FsToolError)
    expect(msg).toBe(`This step may modify only: ${join(root, 'docs')}. Describe the change you need in your answer instead of making it.`)
    expect(existsSync(from)).toBe(true)
  })

  it('a worker: move and delete are journaled, show in the run changes, and revert restores both', async () => {
    const from = w('img/Logo-sml.png', PNG)
    const gone = w('img/unused.png', PNG)
    const to = join(root, 'img', 'logo-small.png')
    const s = make()
    await s.call('fs_move', { from, to }, { chatId: 'c1', actor: actor([root]) })
    await s.call('fs_delete', { path: gone }, { chatId: 'c1', actor: actor([root]) })
    expect(asked).toEqual([]) // a worker's delete follows the root's setting
    const rows = journal.changes('c1', 'r1').map((c) => ({ path: c.path, created: c.created, tools: c.changes.map((x) => x.state) }))
    expect(rows).toEqual([
      { path: to, created: true, tools: ['commit'] },
      { path: from, created: false, tools: ['commit'] },
      { path: gone, created: false, tools: ['commit'] },
    ])
    const out = await revertRun(journal, 'c1', 'r1', restore(s))
    expect(out.skipped).toEqual([])
    expect(readFileSync(from).equals(PNG)).toBe(true)
    expect(readFileSync(gone).equals(PNG)).toBe(true)
    expect(existsSync(to)).toBe(false)
  })

  it('a worker: a case-only rename on a case-insensitive volume reverts to the old spelling', async () => {
    if (!caseInsensitive()) return
    const from = w('Readme.md', 'hi')
    const s = make()
    await s.call('fs_move', { from, to: join(root, 'README.md') }, { chatId: 'c1', actor: actor([root]) })
    expect(readdirSync(root)).toEqual(['README.md'])
    expect((await revertRun(journal, 'c1', 'r1', restore(s))).skipped).toEqual([])
    expect(readdirSync(root)).toEqual(['Readme.md'])
    expect(readFileSync(from, 'utf8')).toBe('hi')
  })
})
