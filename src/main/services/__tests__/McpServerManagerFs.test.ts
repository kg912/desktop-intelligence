// Multi-agent file access Phase 3 (spec 3.4 matrix, SA13): worker file tools and the permission layers.
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-mcp-fs-test' } }))

import { McpDeniedError, McpServerManager, type MultiAgentToolContext } from '../McpServerManager'
import type { McpToolPermissionRequest } from '../../../shared/types'

const ctx = (over: Partial<MultiAgentToolContext> = {}): MultiAgentToolContext => ({
  chatId: 'c1', runId: 'run-1', agentId: '1.1', role: 'Reader', model: 'm/w', requirePermissions: true, hitlTimeoutMs: 300_000, ...over,
})

/** Set the agent's run-scoped trust the way the dialog does: answer one prompted built-in call with it. */
async function setTrust(mgr: McpServerManager, trust: 'trust' | 'block'): Promise<void> {
  const once = (r: McpToolPermissionRequest): void => {
    mgr.off('permissionRequest', once)
    mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: false, userNote: '', agentTrust: trust })
  }
  mgr.on('permissionRequest', once)
  await mgr.callBuiltinForMultiAgent('web_search', {}, ctx(), async () => 'x').catch(() => {})
}

describe('authorizeWorkerFs', () => {
  it('reads and access requests never prompt, even with requirePermissions on (the grant / the access dialog is the consent)', () => {
    const mgr = new McpServerManager()
    const asked = vi.fn()
    mgr.on('permissionRequest', asked)
    expect(mgr.authorizeWorkerFs(ctx())).toEqual({ mode: 'auto', waitMs: 0 })
    expect(asked).not.toHaveBeenCalled()
  })

  it('a blocked agent is denied every file call, also with bypass-all on (SA13)', async () => {
    const mgr = new McpServerManager()
    await setTrust(mgr, 'block')
    mgr.setBypassPermissions(true)
    expect(() => mgr.authorizeWorkerFs(ctx())).toThrow(McpDeniedError)
    expect(() => mgr.authorizeWorkerFs(ctx())).toThrow('Tool call denied by user')
    try {
      mgr.authorizeWorkerFs(ctx())
    } catch (e) {
      expect((e as McpDeniedError).userNote).toBe('Reader is blocked for this run')
    }
    expect(mgr.authorizeWorkerFs(ctx({ agentId: '1.2' }))).toEqual({ mode: 'auto', waitMs: 0 })
  })

  it('a trusted agent is reported as trusted (for run timing)', async () => {
    const mgr = new McpServerManager()
    await setTrust(mgr, 'trust')
    expect(mgr.authorizeWorkerFs(ctx())).toEqual({ mode: 'trusted', waitMs: 0 })
  })
})

describe('requestFsEditPermission (spec 3.4 edits row)', () => {
  const args = { path: '/Users/you/p/a.ts', summary: 'Edited /Users/you/p/a.ts: replaced 1 occurrence (line 1).', diff: '-a\n+b' }
  const answer = (mgr: McpServerManager, response: Partial<{ approved: boolean; alwaysAllow: 'session' | false; userNote: string; agentTrust: 'trust' | 'block' }>, seen: McpToolPermissionRequest[] = []) =>
    mgr.on('permissionRequest', (r: McpToolPermissionRequest) => {
      seen.push(r)
      mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: false, userNote: '', ...response })
    })

  it('asks with the diff, the agent and the run timeout; requirePermissions does not matter', async () => {
    const mgr = new McpServerManager()
    const seen: McpToolPermissionRequest[] = []
    answer(mgr, {}, seen)
    const approval = await mgr.requestFsEditPermission('fs_edit', args, ctx({ requirePermissions: false, hitlTimeoutMs: 90_000 }))
    expect(approval.mode).toBe('asked')
    expect(seen.map((r) => ({ serverName: r.serverName, toolName: r.toolName, args: r.args, agent: r.agent, timeoutMs: r.timeoutMs }))).toEqual([
      { serverName: 'fs', toolName: 'fs_edit', args, agent: { runId: 'run-1', agentId: '1.1', role: 'Reader', model: 'm/w' }, timeoutMs: 90_000 },
    ])
  })

  it('bypass-all skips the dialog; agent trust skips it; the chat\'s session allow skips it for that tool', async () => {
    const asked = vi.fn()
    const a = new McpServerManager()
    a.on('permissionRequest', asked)
    a.setBypassPermissions(true)
    expect(await a.requestFsEditPermission('fs_edit', args, ctx())).toEqual({ mode: 'auto', waitMs: 0 })
    const b = new McpServerManager()
    await setTrust(b, 'trust')
    b.on('permissionRequest', asked)
    expect(await b.requestFsEditPermission('fs_edit', args, ctx())).toEqual({ mode: 'trusted', waitMs: 0 })
    expect(asked).not.toHaveBeenCalled()
    const c = new McpServerManager()
    answer(c, { alwaysAllow: 'session' })
    await c.requestFsEditPermission('fs_edit', args, ctx())
    c.removeAllListeners('permissionRequest')
    c.on('permissionRequest', asked)
    expect(await c.requestFsEditPermission('fs_edit', args, ctx())).toEqual({ mode: 'trusted', waitMs: 0 })
    await expect(c.requestFsEditPermission('fs_write', args, ctx({ hitlTimeoutMs: 20 }))).rejects.toBeInstanceOf(McpDeniedError)
    expect(asked).toHaveBeenCalledTimes(1) // fs_write was not session-allowed
  })

  it('a denial and a timeout reject with McpDeniedError', async () => {
    const mgr = new McpServerManager()
    answer(mgr, { approved: false, userNote: 'not this file' })
    await expect(mgr.requestFsEditPermission('fs_edit', args, ctx())).rejects.toMatchObject({ userNote: 'not this file', approval: { mode: 'asked' } })
    const slow = new McpServerManager()
    await expect(slow.requestFsEditPermission('fs_edit', args, ctx({ hitlTimeoutMs: 20 }))).rejects.toMatchObject({ userNote: 'Approval timed out' })
  })
})
