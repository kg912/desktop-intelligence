// specs/agent-shell-and-parity.md 3.6 (X17, VM half, at the service level): apply records every created, modified and
// deleted file in the change journal with pre-images, attributed to the agent (or chat) and the call; pre-images over
// the journal's caps send the command to the apply gate first; "Undo this command" reverts only that call, and only
// where each file is still exactly what the command wrote. Real FsChangeJournal, real folders, ShellService on Fake.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { FsChangeJournal } from '../../fs/FsChangeJournal'
import { ShellService } from '../ShellService'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { buildShellPolicy } from '../shellPolicy'
import { createApplyJournal, revertShellCall } from '../shellJournal'
import type { GateSummary } from '../applyGate'
import { createHash } from 'crypto'

/** The test's stand-in for FsToolService.restore (the product restores through path policy and the sandboxed worker). */
const localRestore = async (path: string, content: Buffer | null, expected: string | null, unchanged?: string | null): Promise<'restored' | 'unchanged'> => {
  const now = existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null
  if (now !== expected) {
    if (unchanged !== undefined && now === unchanged) return 'unchanged'
    throw new Error(`${path} has changed since the command wrote it; it was not reverted.`)
  }
  if (content === null) rmSync(path)
  else writeFileSync(path, content)
  return 'restored'
}

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

function setup(responder: FakeResponder, journalOpts: { maxFileBytes?: number; maxRunBytes?: number } = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-shelljournal-')))
  const real = join(base, 'app')
  mkdirSync(real)
  writeFileSync(join(real, 'keep.ts'), 'keep\n')
  writeFileSync(join(real, 'edit.ts'), 'before\n')
  writeFileSync(join(real, 'gone.ts'), 'gone\n')
  const journal = new FsChangeJournal(join(base, 'journal'), journalOpts)
  const shell = new ShellService({ backends: { vm: new FakeShellBackend({ responder }) }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
  svcs.push(shell)
  const policy = buildShellPolicy({ scope: 'run:r1:agent:a1', isolation: 'vm', scratch: shell.scratchFor('run:r1:agent:a1'), grants: [{ path: real, access: 'write', askBeforeEdit: false }], writeSet: [real], blockedNames: [], network: 'none', customHosts: [], approval: 'ask' })
  return { real, journal, shell, policy }
}
const guest = (edits: Record<string, string | null>): FakeResponder => (cmd, ctx) => {
  if (cmd !== 'go') return undefined
  const copy = ctx.mounts[0].hostPath
  for (const [p, t] of Object.entries(edits)) {
    if (t === null) rmSync(join(copy, p))
    else { writeFileSync(join(copy, p), t); utimesSync(join(copy, p), new Date(Date.now() + 5000), new Date(Date.now() + 5000)) }
  }
  return { output: '' }
}

describe('apply journal (3.6)', () => {
  it('records created, modified and deleted files with pre-images, attributed to the agent and the call, then commits', async () => {
    const { real, journal, shell, policy } = setup(guest({ 'new.ts': 'n\n', 'edit.ts': 'after\n', 'gone.ts': null }))
    // Deleting 1 of 3 files is over 5% of the folder: the apply gate asks (approved here).
    await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'call_7' }), askGate: async () => true })
    const entries = journal.entries('c1', 'r1')
    expect(entries.map((e) => [e.path, e.agentId, e.tool, e.created, e.state, e.preSha256 === null, e.postSha256 === null])).toEqual([
      [join(real, 'edit.ts'), 'a1', 'bash call_7', false, 'commit', false, false],
      [join(real, 'gone.ts'), 'a1', 'bash call_7', false, 'commit', false, true],
      [join(real, 'new.ts'), 'a1', 'bash call_7', true, 'commit', true, false],
    ])
    expect(journal.blob('c1', 'r1', entries[0].seq).toString()).toBe('before\n')
    expect(journal.blob('c1', 'r1', entries[1].seq).toString()).toBe('gone\n')
  })

  it('"Undo this command" puts the folder back: the edit reverted, the deleted file restored, the created file removed', async () => {
    const { real, journal, shell, policy } = setup(guest({ 'new.ts': 'n\n', 'edit.ts': 'after\n', 'gone.ts': null }))
    // Deleting 1 of 3 files is over 5% of the folder: the apply gate asks (approved here).
    await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'call_7' }), askGate: async () => true })
    const r = await revertShellCall(journal, 'c1', 'r1', 'call_7', localRestore)
    expect(r).toEqual({ reverted: [join(real, 'edit.ts'), join(real, 'gone.ts'), join(real, 'new.ts')], skipped: [] })
    expect([readFileSync(join(real, 'edit.ts'), 'utf8'), readFileSync(join(real, 'gone.ts'), 'utf8'), existsSync(join(real, 'new.ts'))]).toEqual(['before\n', 'gone\n', false])
  })

  it('a file modified since the command is not reverted, and the reason says so', async () => {
    const { real, journal, shell, policy } = setup(guest({ 'edit.ts': 'after\n' }))
    // Deleting 1 of 3 files is over 5% of the folder: the apply gate asks (approved here).
    await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'call_7' }), askGate: async () => true })
    writeFileSync(join(real, 'edit.ts'), 'user later\n')
    const r = await revertShellCall(journal, 'c1', 'r1', 'call_7', localRestore)
    expect(r.reverted).toEqual([])
    expect(r.skipped).toEqual([{ path: join(real, 'edit.ts'), reason: expect.stringContaining('changed since') }])
    expect(readFileSync(join(real, 'edit.ts'), 'utf8')).toBe('user later\n')
  })

  it('pre-images over the per-file cap ask the apply gate with the size; a denial applies nothing and records nothing', async () => {
    const { real, journal, shell, policy } = setup(guest({ 'edit.ts': 'after\n' }), { maxFileBytes: 3 })
    const asked: GateSummary[] = []
    const r = await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'c' }), askGate: async (g) => { asked.push(g); return false } })
    expect([asked[0].why, asked[0].undoBytes]).toEqual(['undo', 7])
    expect(r.gate).toBe('denied')
    expect(readFileSync(join(real, 'edit.ts'), 'utf8')).toBe('before\n')
    expect(journal.entries('c1', 'r1')).toEqual([])
  })

  it('approved over the cap: applied without undo, and nothing is journaled', async () => {
    const { real, journal, shell, policy } = setup(guest({ 'edit.ts': 'after\n' }), { maxRunBytes: 3 })
    await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'c' }), askGate: async () => true })
    expect(readFileSync(join(real, 'edit.ts'), 'utf8')).toBe('after\n')
    expect(journal.entries('c1', 'r1')).toEqual([])
  })

  it('undo of one call leaves another call\'s changes alone', async () => {
    let n = 0
    const { real, journal, shell, policy } = setup((cmd, ctx) => {
      if (cmd !== 'go') return undefined
      n++
      const f = join(ctx.mounts[0].hostPath, n === 1 ? 'edit.ts' : 'keep.ts')
      writeFileSync(f, `call ${n}\n`); utimesSync(f, new Date(Date.now() + 5000 * n), new Date(Date.now() + 5000 * n))
      return { output: '' }
    })
    await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'one' }) })
    await shell.run(policy, 'go', { journal: createApplyJournal({ journal, chatId: 'c1', runId: 'r1', agentId: 'a1', callId: 'two' }) })
    await revertShellCall(journal, 'c1', 'r1', 'one', localRestore)
    expect([readFileSync(join(real, 'edit.ts'), 'utf8'), readFileSync(join(real, 'keep.ts'), 'utf8')]).toEqual(['before\n', 'call 2\n'])
  })
})
