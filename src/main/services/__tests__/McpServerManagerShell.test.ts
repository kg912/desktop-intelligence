// specs/agent-shell-and-parity.md 3.3 "Implementation": the agent layer for shell commands (authorizeWorkerExec),
// the layer snapshot the shell tools decide with, and the shell dialog. A shell approval never becomes a tool-wide
// session allow (3.3: "Session allow is not offered as a tool-wide allow").
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-mcp-shell-test' } }))

import { McpDeniedError, McpServerManager, type MultiAgentToolContext } from '../McpServerManager'
import type { McpToolPermissionRequest } from '../../../shared/types'

const ctx = (over: Partial<MultiAgentToolContext> = {}): MultiAgentToolContext => ({
  chatId: 'c1', runId: 'run-1', agentId: '1.1', role: 'Coder', model: 'm/w', requirePermissions: true, hitlTimeoutMs: 300_000, ...over,
})
async function setTrust(mgr: McpServerManager, trust: 'trust' | 'block'): Promise<void> {
  const once = (r: McpToolPermissionRequest): void => {
    mgr.off('permissionRequest', once)
    mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: false, userNote: '', agentTrust: trust })
  }
  mgr.on('permissionRequest', once)
  await mgr.callBuiltinForMultiAgent('web_search', {}, ctx(), async () => 'x').catch(() => {})
}
const agent = { runId: 'run-1', agentId: '1.1', role: 'Coder', model: 'm/w' }

describe('authorizeWorkerExec and shellLayers', () => {
  it('a blocked agent is denied, also with bypass-all on (X11); trust is reported', async () => {
    const mgr = new McpServerManager()
    expect(mgr.authorizeWorkerExec(ctx())).toEqual({ trusted: false })
    await setTrust(mgr, 'block')
    mgr.setBypassPermissions(true)
    expect(() => mgr.authorizeWorkerExec(ctx())).toThrow(McpDeniedError)
    expect(mgr.shellLayers(agent)).toEqual({ blocked: true, trusted: false, bypassAll: true })
    const other = new McpServerManager()
    await setTrust(other, 'trust')
    expect(other.authorizeWorkerExec(ctx())).toEqual({ trusted: true })
    expect(other.shellLayers(agent)).toEqual({ blocked: false, trusted: true, bypassAll: false })
    expect(other.shellLayers()).toEqual({ blocked: false, trusted: false, bypassAll: false })
  })
})

describe('shellDialog', () => {
  it('raises a "shell" permission request with the kind as the tool name, the agent and the timeout', async () => {
    const mgr = new McpServerManager()
    const seen: McpToolPermissionRequest[] = []
    mgr.on('permissionRequest', (r: McpToolPermissionRequest) => { seen.push(r); mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: 'session', userNote: 'ok' }) })
    const a = await mgr.shellDialog({ kind: 'command', chatId: 'c1', agent, timeoutMs: 120_000, args: { command: 'ls', description: 'List', isolation: 'vm', network: 'none', writeScope: [], decidedBy: 'x', pattern: 'ls *' } })
    expect(a).toEqual({ approved: true, userNote: 'ok', alwaysAllow: 'session' })
    expect(seen).toEqual([{ serverName: 'shell', toolName: 'command', args: { command: 'ls', description: 'List', isolation: 'vm', network: 'none', writeScope: [], decidedBy: 'x', pattern: 'ls *' }, requestId: expect.any(String), chatId: 'c1', agent, timeoutMs: 120_000 }])
  })

  it('"allow for this chat" on a shell dialog never adds a tool-wide session allow', async () => {
    const mgr = new McpServerManager()
    mgr.on('permissionRequest', (r: McpToolPermissionRequest) => mgr.resolvePermission({ requestId: r.requestId, approved: true, alwaysAllow: 'session', userNote: '' }))
    await mgr.shellDialog({ kind: 'command', chatId: 'c1', timeoutMs: 1000, args: { command: 'ls', description: 'x', isolation: 'vm', network: 'none', writeScope: [], decidedBy: 'x', pattern: 'ls *' } })
    expect([...(mgr as unknown as { sessionAllowList: Set<string> }).sessionAllowList]).toEqual([])
  })

  it('an unanswered dialog is a denial after its timeout', async () => {
    vi.useFakeTimers()
    try {
      const mgr = new McpServerManager()
      const p = mgr.shellDialog({ kind: 'gate', chatId: 'c1', timeoutMs: 300_000, args: { root: '/r', why: 'deletes', created: 0, modified: 0, deleted: 21, paths: [], message: 'm' } })
      await vi.advanceTimersByTimeAsync(300_000)
      expect(await p).toEqual({ approved: false, userNote: '', alwaysAllow: false })
    } finally {
      vi.useRealTimers()
    }
  })
})
