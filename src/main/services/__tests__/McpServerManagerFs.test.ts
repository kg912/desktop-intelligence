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
