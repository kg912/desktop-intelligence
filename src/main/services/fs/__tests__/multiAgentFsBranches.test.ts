// Branch coverage for the multi-agent file access pure modules (spec section 8: ≥ 95% for workerFsTools,
// FsChangeJournal and the guard): the edges the behaviour suites do not reach.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, mkdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-ma-branches' } }))

import { createWorkerFsBridge } from '../workerFsTools'
import { FsChangeJournal, filesChangedBlock, revertRun } from '../FsChangeJournal'
import { ExfilGuard, isDeclaredLocal } from '../ExfilGuard'
import { FsToolError } from '../FsToolService'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'di-mab-'))
  dirs.push(d)
  return d
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const ctx = { chatId: 'c', runId: 'r', agentId: 'a', role: 'R', model: 'm', requirePermissions: true, hitlTimeoutMs: 1, writes: [] }

describe('workerFsTools bridge edges', () => {
  it('passes an edit\'s counts and an edit dialog\'s approval through; other errors propagate', async () => {
    const auth = () => ({ mode: 'auto' as const, waitMs: 0 })
    const ok = createWorkerFsBridge({ service: { call: async () => ({ text: 't', added: 2, approval: { mode: 'asked', waitMs: 9 } }) } as never, authorize: auth })
    expect(await ok.call('fs_edit', {}, ctx)).toEqual({ text: 't', approval: { mode: 'asked', waitMs: 9 }, added: 2, removed: 0 })
    const boom = createWorkerFsBridge({ service: { call: async () => { throw new Error('worker exploded') } } as never, authorize: auth })
    await expect(boom.call('fs_read', {}, ctx)).rejects.toThrow('worker exploded')
    const plain = createWorkerFsBridge({ service: { call: async () => { throw new FsToolError('x') } } as never, authorize: auth })
    expect((await plain.call('fs_read', {}, ctx)).toolError).toBe(true)
  })
})

describe('FsChangeJournal edges', () => {
  it('a torn last line is ignored; a long diff is capped; listing without a root and purge without one are harmless', () => {
    const root = join(tmp(), 'j')
    const j = new FsChangeJournal(root, { now: () => 5 })
    expect([j.findChat('r'), j.purge(), j.entries('c', 'r')]).toEqual([null, 0, []])
    const diff = Array.from({ length: 2_005 }, (_, i) => `+${i}`).join('\n')
    j.intent({ chatId: 'c', runId: 'r', agentId: 'a', tool: 'fs_write', path: '/p', pre: null, postSha256: 'h', diff, added: 1, removed: 0 })
    appendFileSync(join(root, 'c', 'r', 'journal.jsonl'), '{"seq": 2, "torn')
    const [e] = j.entries('c', 'r')
    expect([j.entries('c', 'r').length, e.diff.split('\n').length, e.diff.split('\n').at(-1)]).toEqual([1, 2_001, '… 5 more lines'])
    expect(filesChangedBlock(j.changes('c', 'r'))).toBe('') // an intent alone is not a committed change
  })

  it('purge keeps a fresh run and drops a run with no journal file; the cached totals survive across intents', () => {
    const root = join(tmp(), 'j')
    const j = new FsChangeJournal(root)
    j.intent({ chatId: 'c', runId: 'fresh', agentId: 'a', tool: 'fs_edit', path: '/p', pre: Buffer.from('x'), postSha256: 'h', diff: '', added: 0, removed: 0 })
    expect(j.intent({ chatId: 'c', runId: 'fresh', agentId: 'a', tool: 'fs_edit', path: '/p', pre: Buffer.from('y'), postSha256: 'h2', diff: '', added: 0, removed: 0 })).toBe(2)
    mkdirSync(join(root, 'c', 'empty'), { recursive: true })
    expect(j.purge()).toBe(1)
    expect(j.entries('c', 'fresh').length).toBe(2)
    expect(readFileSync(join(root, 'c', 'fresh', 'blobs', '2.pre'), 'utf8')).toBe('y')
  })

  it('its own caps refuse even when called directly (the service checks first)', () => {
    const j = new FsChangeJournal(join(tmp(), 'j'), { maxFileBytes: 2, maxRunBytes: 3 })
    const big = { chatId: 'c', runId: 'r', agentId: 'a', tool: 'fs_edit', path: '/p', postSha256: 'h', diff: '', added: 0, removed: 0 }
    expect(() => j.intent({ ...big, pre: Buffer.from('abc') })).toThrow('/p is too large to change in a multi-agent run (the undo journal keeps at most 2 B per file). Nothing was changed.')
    j.intent({ ...big, pre: Buffer.from('ab') })
    expect(() => j.intent({ ...big, pre: Buffer.from('ab') })).toThrow('The undo journal for this run is full (3 B). Nothing was changed.')
    expect(new FsChangeJournal(join(tmp(), 'j2'), { maxRunBytes: 3 * 1024 * 1024, maxFileBytes: 0 }).maxFileBytes).toBe(0)
  })

  it('listing leaves out aborted writes and names an agent once; sizes over 1 MB read in MB; an unknown run has no chat', () => {
    const j = new FsChangeJournal(join(tmp(), 'j'), { maxFileBytes: 1024 * 1024 })
    const e = { chatId: 'c', runId: 'r', agentId: 'a', tool: 'fs_edit', path: '/p', postSha256: 'h', diff: '', added: 1, removed: 1 }
    j.commit('c', 'r', j.intent({ ...e, pre: Buffer.from('x') }), 'h')
    j.commit('c', 'r', j.intent({ ...e, pre: Buffer.from('y') }), 'h')
    j.abort('c', 'r', j.intent({ ...e, pre: Buffer.from('z'), agentId: 'b' }))
    expect(j.changes('c', 'r').map((r) => [r.agents, r.changes.length, r.added])).toEqual([[['a'], 2, 2]])
    expect(() => j.intent({ ...e, pre: Buffer.alloc(2 * 1024 * 1024) })).toThrow('keeps at most 1 MB per file')
    expect(j.findChat('nope')).toBeNull()
  })

  it('revert reports a restore that throws for any reason as skipped with its message', async () => {
    const root = join(tmp(), 'j')
    const j = new FsChangeJournal(root)
    const seq = j.intent({ chatId: 'c', runId: 'r', agentId: 'a', tool: 'fs_edit', path: '/p', pre: Buffer.from('x'), postSha256: 'h', diff: '', added: 0, removed: 0 })
    j.commit('c', 'r', seq, 'h')
    expect(await revertRun(j, 'c', 'r', async () => { throw new Error('The tool sandbox is not running.') })).toEqual({ reverted: [], skipped: [{ path: '/p', reason: 'The tool sandbox is not running.' }] })
    writeFileSync(join(root, 'c', 'r', 'journal.jsonl'), '') // an emptied journal lists nothing
    expect(j.changes('c', 'r')).toEqual([])
  })
})

describe('ExfilGuard edges', () => {
  const guard = (ask = vi.fn(async () => ({ approved: true, userNote: '' }))) => ({
    g: new ExfilGuard({ settings: () => ({ exfiltrationGuard: 'ask', localOnlyTools: [] }), bypassAll: () => false, remoteServers: () => [], ask, grantOnce: () => {} }),
    ask,
  })
  it('arguments: JSON scalars shown raw, objects as given, anything else as nothing', async () => {
    const { g, ask } = guard()
    g.noteFileResult('c', 'fs_read')
    await g.gate({ chatId: 'c' }, 't', '42')
    await g.gate({ chatId: 'c' }, 't', { q: 1 })
    await g.gate({ chatId: 'c' }, 't', 7)
    expect(ask.mock.calls.map((c) => (c as unknown as [{ args: unknown }])[0].args)).toEqual([{ raw: '42' }, { q: 1 }, {}])
  })
  it('an agent scope without role or model, and a run that has no tainted agent', async () => {
    const { g, ask } = guard()
    expect(g.isTainted({ chatId: 'c', runId: 'r', agentId: 'a' })).toBe(false)
    g.noteFileResult('c', 'fs_glob', { runId: 'r', agentId: 'a' })
    await g.gate({ chatId: 'c', runId: 'r', agentId: 'a' }, 'notes__x', {})
    expect((ask.mock.calls[0] as unknown as [{ agent: unknown; timeoutMs?: number }])[0]).toMatchObject({ agent: { runId: 'r', agentId: 'a', role: '', model: '' } })
    expect('timeoutMs' in (ask.mock.calls[0] as unknown as [object])[0]).toBe(false)
    expect(isDeclaredLocal('web_search', ['web_search'], [])).toBe(false)
  })
})
