// Multi-agent file access Phase 3 (spec 3.4, 3.11 item 3, SA6–SA8): access requests from workers name the agent, use
// the run's HITL timeout, share the chat's denial memory and FIFO, and are cancelled with their run.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { FsAccessBroker, type FsAccessRequestEvent } from '../FsAccessBroker'
import { FsGrantStore } from '../FsGrantStore'
import { mergeGrants, realFsDeps, type FsPolicyDeps } from '../pathPolicy'
import { FsToolError } from '../FsToolService'

let base: string
let home: string
let deps: FsPolicyDeps
let grants: FsGrantStore
let requests: FsAccessRequestEvent[]
let broker: FsAccessBroker
let ids: number
const agent = (agentId: string, runId = 'run-1') => ({ runId, agentId, role: 'Reader', model: 'm/w' })
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-broker-a-')))
  home = join(base, 'Users', 'u')
  for (const d of ['projects/foo', '.ssh']) mkdirSync(join(home, d), { recursive: true })
  deps = { ...realFsDeps({ homedir: home, userDataDir: join(home, 'ud'), credentialEntries: ['~/.ssh'] }), systemDirs: ['/System'] }
  grants = new FsGrantStore()
  requests = []
  ids = 0
  broker = new FsAccessBroker({
    policyDeps: deps,
    grants,
    effectiveGrants: (chatId) => mergeGrants([], grants.getGrants(chatId)),
    blockedNames: () => [],
    addPersistentRoot: () => {},
    timeoutMs: 120_000,
    newId: () => `r${++ids}`,
  })
  broker.on('request', (r: FsAccessRequestEvent) => requests.push(r))
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const ask = (agentId: string, access: 'read' | 'write' = 'read', runId = 'run-1', path = join(home, 'projects/foo')) =>
  broker.request('c1', { path, access, reason: 'The task names this folder.' }, { agent: agent(agentId, runId), timeoutMs: 5_000 })

describe('access requests from workers', () => {
  it('the dialog names the agent and uses the run\'s HITL timeout (SA8: a write request shows the dialog)', async () => {
    void ask('1.1', 'write')
    await flush()
    expect(requests).toEqual([{ requestId: 'r1', chatId: 'c1', path: join(home, 'projects/foo'), access: 'write', reason: 'The task names this folder.', timeoutMs: 5_000, agent: agent('1.1') }])
  })

  it('SA6: home, "/" and a credential folder are refused with a reason and no dialog', async () => {
    for (const path of [home, '/', join(home, '.ssh')]) {
      await expect(broker.request('c1', { path, access: 'read', reason: 'x' }, { agent: agent('1.1'), timeoutMs: 5_000 })).rejects.toBeInstanceOf(FsToolError)
    }
    expect(requests).toEqual([])
  })

  it('SA7: a denial is remembered for the chat: another agent asking again is auto-denied, no second dialog', async () => {
    const first = ask('1.1')
    await flush()
    broker.respond({ requestId: 'r1', decision: 'deny', access: 'read', path: join(home, 'projects/foo') })
    expect(await first).toBe(`Access to ${join(home, 'projects/foo')} was denied by the user. Do not request it again in this chat.`)
    expect(await ask('1.2')).toBe(`Access to ${join(home, 'projects/foo')} was already denied in this chat. Do not request it again.`)
    expect(requests).toHaveLength(1)
  })

  it('two agents asking for the same folder: one dialog; the second is answered "already accessible"', async () => {
    const a = ask('1.1')
    const b = ask('1.2')
    await flush()
    expect(requests).toHaveLength(1)
    broker.respond({ requestId: 'r1', decision: 'chat', access: 'read', path: join(home, 'projects/foo') })
    expect(await a).toMatch(/^Access granted: /)
    expect(await b).toBe(`${join(home, 'projects/foo')} is already accessible (read-only) through ${join(home, 'projects/foo')}. Use the fs_ tools directly; no request is needed.`)
    expect(requests).toHaveLength(1)
  })

  it('cancelRun answers that run\'s open and queued requests "No answer from the user." and leaves another run\'s', async () => {
    const mine = ask('1.1', 'read', 'run-1')
    const queuedMine = ask('1.2', 'write', 'run-1')
    const other = ask('1.1', 'write', 'run-2')
    await flush()
    broker.cancelRun('run-1')
    expect([await mine, await queuedMine]).toEqual(['No answer from the user.', 'No answer from the user.'])
    await flush()
    expect(requests.map((r) => r.agent?.runId)).toEqual(['run-1', 'run-2'])
    broker.respond({ requestId: 'r2', decision: 'chat', access: 'write', path: join(home, 'projects/foo') })
    expect(await other).toMatch(/^Access granted: /)
  })
})
