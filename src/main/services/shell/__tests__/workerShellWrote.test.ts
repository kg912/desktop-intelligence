// H7 (specs/agent-harness-reliability.md 5.5): a worker's command whose changes reached the folder tells the sidecar
// "wrote", so the no-progress detector does not count that round as idle.
import { describe, it, expect } from 'vitest'
import { createWorkerShellBridge } from '../workerShellTools'

const ctx = { chatId: 'c', runId: 'r', agentId: '1.1', role: 'coder', model: 'm', requirePermissions: false, hitlTimeoutMs: 1000, writes: [] }
const bridge = (reachedDisk: unknown) => createWorkerShellBridge({
  authorize: () => ({ trusted: true }),
  tools: { schemas: () => [], call: async () => ({ ok: true, text: 'done', run: { exitCode: 0, reachedDisk } }) } as never,
})

describe('worker shell bridge: wrote', () => {
  it('is set when a path was saved to the folder', async () => {
    const r = await bridge([{ root: '/Users/you/project', mode: 'saved', paths: [{ path: 'a.md', outcome: 'saved', kind: 'modified' }] }]).call('bash', { command: 'x' }, ctx)
    expect(r).toEqual({ approved: true, text: 'done', wrote: true })
  })
  it('is absent when nothing was saved', async () => {
    const r = await bridge([{ root: '/Users/you/project', mode: 'none', paths: [{ path: 'a.md', outcome: 'policy', why: 'read-only-root' }] }]).call('bash', { command: 'x' }, ctx)
    expect(r).toEqual({ approved: true, text: 'done' })
  })
})
