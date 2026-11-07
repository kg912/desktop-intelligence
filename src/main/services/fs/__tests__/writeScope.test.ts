// Multi-agent file access Phase 4 (spec 3.5, 3.6): resolving a step's declared write set, and edit approval for a worker.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { resolveWriteSet, realFsDeps, type FsPolicyDeps } from '../pathPolicy'
import { FsToolService, FsToolError, type FsActor } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { defaultFsAccessSettings, type FsAccessSettings } from '../../../../shared/fsAccess'

const REPO = resolve(__dirname, '../../../../..')
const WORKER = resolve(__dirname, '../fsWorker.ts')

let base: string
let root: string
let deps: FsPolicyDeps
const kids: ChildProcessWithoutNullStreams[] = []

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-wscope-')))
  root = join(base, 'root')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'one\ntwo\n')
  deps = realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: [] })
})
afterEach(() => {
  for (const k of kids.splice(0)) k.kill('SIGKILL')
  rmSync(base, { recursive: true, force: true })
})

describe('resolveWriteSet', () => {
  it('real paths for existing entries (through symlinks), the deepest existing ancestor for new files; bad entries dropped; once each', () => {
    symlinkSync(join(root, 'src'), join(base, 'link'))
    symlinkSync(join(base, 'nowhere'), join(root, 'broken'))
    expect(resolveWriteSet([join(base, 'link'), join(root, 'src', 'a.ts'), join(root, 'new', 'b.ts'), 'rel/x', join(root, 'broken', 'x'), 42, `${root}/src\0`, join(root, 'src')], deps))
      .toEqual([join(root, 'src'), join(root, 'src', 'a.ts'), join(root, 'new', 'b.ts')])
  })
})

describe('edit approval for a worker (spec 3.6)', () => {
  let svc: FsToolService
  let approvals: Array<{ chatId: string; tool: string; args: { path: string; summary: string }; actor?: FsActor }>
  let onApprove: () => Promise<void> = async () => {}
  const settings = (): FsAccessSettings => ({ ...defaultFsAccessSettings(), roots: [{ path: root, access: 'write', askBeforeEdit: true, addedAt: 1 }] })
  const actor = (agentId: string): FsActor => ({ runId: 'r1', agentId, role: 'Editor', model: 'm/w', writes: [root], hitlTimeoutMs: 60_000 })
  beforeEach(() => {
    approvals = []
    onApprove = async () => {}
    svc = new FsToolService({
      spawn: async (spec) => {
        const c = spawn(process.execPath, ['--import', 'tsx', WORKER], { cwd: REPO, env: { ...process.env, ...spec.env } })
        kids.push(c)
        return c
      },
      sandboxReady: () => true,
      getSettings: settings,
      grants: new FsGrantStore(),
      ledger: new FsReadLedger(),
      policyDeps: deps,
      userDataDir: join(base, 'ud'),
      worker: { args: ['--import', 'tsx', WORKER], codeDirs: [] },
      execPath: '/x/Electron',
      requestEditApproval: async (chatId, tool, args, a) => {
        approvals.push({ chatId, tool, args, actor: a })
        await onApprove()
        return { mode: 'asked', waitMs: 42 }
      },
    })
  })
  afterEach(() => svc.shutdown())
  const file = () => join(root, 'src', 'a.ts')

  it('the dialog gets the agent; the write happens after approval; the result carries how it was approved', async () => {
    const A = actor('A')
    await svc.call('fs_read', { path: file() }, { chatId: 'c1', actor: A })
    const r = await svc.call('fs_edit', { path: file(), old_string: 'one', new_string: 'ONE' }, { chatId: 'c1', actor: A })
    expect(approvals.map((x) => [x.chatId, x.tool, x.args.path, x.args.summary, x.actor?.agentId])).toEqual([['c1', 'fs_edit', file(), `Edited ${file()}: replaced 1 occurrence (line 1).`, 'A']])
    expect(r.approval).toEqual({ mode: 'asked', waitMs: 42 })
    expect(readFileSync(file(), 'utf8')).toBe('ONE\ntwo\n')
  })

  it('approval is never a bypass of the stale check: another agent edits while the dialog is open → stale, its change kept', async () => {
    const [A, B] = [actor('A'), actor('B')]
    await svc.call('fs_read', { path: file() }, { chatId: 'c1', actor: A })
    await svc.call('fs_read', { path: file() }, { chatId: 'c1', actor: B })
    onApprove = async () => {
      onApprove = async () => {}
      await svc.call('fs_edit', { path: file(), old_string: 'two', new_string: 'B-two' }, { chatId: 'c1', actor: B })
    }
    const p = svc.call('fs_edit', { path: file(), old_string: 'one', new_string: 'A-one' }, { chatId: 'c1', actor: A })
    await expect(p).rejects.toBeInstanceOf(FsToolError)
    await expect(p).rejects.toThrow('The file changed since you last read it. Read it again.')
    expect(readFileSync(file(), 'utf8')).toBe('one\nB-two\n')
  })
})
