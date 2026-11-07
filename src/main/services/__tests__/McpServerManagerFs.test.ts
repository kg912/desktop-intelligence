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

describe('the exfiltration guard dialog (docs/exfiltration-guard.md "What the dialog offers")', () => {
  it('is a permission request flagged exfil, with the full arguments; "Allow this session" and agent trust in the answer are ignored', async () => {
    const mgr = new McpServerManager()
    const seen: McpToolPermissionRequest[] = []
    mgr.on('permissionRequest', (r: McpToolPermissionRequest) => {
      seen.push(r)
      mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: 'session', userNote: '', agentTrust: 'trust' })
    })
    const agent = { runId: 'run-1', agentId: '1.1', role: 'Reader', model: 'm/w' }
    expect(await mgr.requestExfilPermission({ chatId: 'c1', toolName: 'builtin__web_search', args: { query: 'q' }, agent, timeoutMs: 5_000 })).toEqual({ approved: true, userNote: '' })
    expect(seen[0]).toMatchObject({ serverName: 'builtin', toolName: 'web_search', args: { query: 'q' }, exfil: true, agent, timeoutMs: 5_000, chatId: 'c1' })
    // Neither a session allow nor trust was recorded: the agent's next generic call still prompts.
    await mgr.callBuiltinForMultiAgent('web_search', {}, ctx(), async () => 'x')
    expect(seen).toHaveLength(2)
  })

  it('an approval lets the call skip the next generic prompt once (you just saw the arguments)', async () => {
    const mgr = new McpServerManager()
    const asked = vi.fn((r: McpToolPermissionRequest) => mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: false, userNote: '' }))
    mgr.on('permissionRequest', asked)
    mgr.grantOnce('c1', 'builtin__web_search')
    await mgr.callBuiltinForMultiAgent('web_search', {}, ctx({ chatId: 'c1' }), async () => 'x')
    expect(asked).not.toHaveBeenCalled()
    await mgr.callBuiltinForMultiAgent('web_search', {}, ctx({ chatId: 'c1' }), async () => 'x')
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('a blocked agent stays blocked even with a one-shot approval', async () => {
    const mgr = new McpServerManager()
    await setTrust(mgr, 'block')
    mgr.grantOnce('c1', 'builtin__web_search')
    await expect(mgr.callBuiltinForMultiAgent('web_search', {}, ctx(), async () => 'x')).rejects.toBeInstanceOf(McpDeniedError)
  })

  it('timeout: not approved, "Approval timed out"', async () => {
    const mgr = new McpServerManager()
    expect(await mgr.requestExfilPermission({ chatId: 'c1', toolName: 'web_search', args: {}, timeoutMs: 20 })).toEqual({ approved: false, userNote: 'Approval timed out' })
  })
})

describe('SA10 / SA11: nothing but bypass-all and the guard\'s own opt-outs lets a tainted call past (real McpServerManager + ExfilGuard)', () => {
  async function wired(bypass = false) {
    const { ExfilGuard } = await import('../fs/ExfilGuard')
    const mgr = new McpServerManager()
    const guard = new ExfilGuard({
      settings: () => ({ exfiltrationGuard: 'ask', localOnlyTools: [] }), bypassAll: () => mgr.isBypassAll(), remoteServers: () => mgr.remoteServerNames(),
      ask: (req) => mgr.requestExfilPermission(req), grantOnce: (c, t) => mgr.grantOnce(c, t),
    })
    // The agent is trusted and the tool is session-allowed in this chat; requirePermissions is off.
    await setTrust(mgr, 'trust')
    mgr.on('permissionRequest', function once(r: McpToolPermissionRequest) {
      mgr.off('permissionRequest', once)
      mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: 'session', userNote: '' })
    })
    await mgr.callBuiltinForMultiAgent('web_search', {}, ctx({ agentId: '9.9' }), async () => 'x')
    if (bypass) mgr.setBypassPermissions(true)
    guard.noteFileResult('c1', 'fs_read', { runId: 'run-1', agentId: '1.1' })
    const seen: McpToolPermissionRequest[] = []
    mgr.on('permissionRequest', (r: McpToolPermissionRequest) => {
      seen.push(r)
      mgr.resolvePermission({ requestId: r.requestId, approved: false, alwaysAllow: false, userNote: 'no' })
    })
    return { mgr, guard, seen }
  }
  const scope = (agentId: string, ancestors: string[] = []) => ({ chatId: 'c1', runId: 'run-1', agentId, role: 'Reader', model: 'm/w', hitlTimeoutMs: 5_000, ancestors })

  it('a tainted, trusted, session-allowed agent with requirePermissions off still gets the dialog with the full arguments; deny stops it', async () => {
    const { guard, seen } = await wired()
    await expect(guard.gate(scope('1.1'), 'builtin__web_search', { query: 'the notes say Friday' })).rejects.toBeInstanceOf(McpDeniedError)
    expect(seen.map((r) => [r.exfil, r.toolName, r.args])).toEqual([[true, 'web_search', { query: 'the notes say Friday' }]])
  })

  it('SA11: an untainted step that depends on a tainted step gets the same dialog', async () => {
    const { guard, seen } = await wired()
    await expect(guard.gate(scope('2.1', ['1.1']), 'builtin__web_search', { query: 'q' })).rejects.toBeInstanceOf(McpDeniedError)
    expect(seen).toHaveLength(1)
  })

  it('with bypass-all on: no dialog, the call runs', async () => {
    const { guard, seen } = await wired(true)
    await guard.gate(scope('1.1'), 'builtin__web_search', { query: 'q' })
    expect(seen).toEqual([])
  })

  it('single chat: an MCP server set to "always allow" does not bypass it either', async () => {
    const { ExfilGuard } = await import('../fs/ExfilGuard')
    const mgr = new McpServerManager()
    mgr.setServerApprovalMode('notes', false) // "always allow" for that server
    const asked: McpToolPermissionRequest[] = []
    mgr.on('permissionRequest', (r: McpToolPermissionRequest) => (asked.push(r), mgr.resolvePermission({ requestId: r.requestId, approved: false, alwaysAllow: false, userNote: '' })))
    const guard = new ExfilGuard({ settings: () => ({ exfiltrationGuard: 'ask', localOnlyTools: [] }), bypassAll: () => false, remoteServers: () => [], ask: (q) => mgr.requestExfilPermission(q), grantOnce: () => {} })
    guard.noteFileResult('c1', 'fs_list')
    await expect(guard.gate({ chatId: 'c1' }, 'notes__search', '{"q":"x"}')).rejects.toBeInstanceOf(McpDeniedError)
    expect(asked.map((r) => [r.serverName, r.toolName, r.exfil])).toEqual([['notes', 'search', true]])
  })
})
