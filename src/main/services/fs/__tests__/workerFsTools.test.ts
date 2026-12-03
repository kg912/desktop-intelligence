// Multi-agent file access Phase 3 (spec 3.1, 3.4): the worker file tool schemas and the bridge the coordinator calls.
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-worker-fs-test' } }))

import { getWorkerFsToolSchemas, WORKER_FS_TOOL_NAMES, isWorkerFsTool, createWorkerFsBridge, WORKER_FS_MAX_CHARS } from '../workerFsTools'
import { FS_TOOLS } from '../fsToolSchemas'
import { FsToolError } from '../FsToolService'
import { McpDeniedError, type MultiAgentToolContext } from '../../McpServerManager'

const ctx: MultiAgentToolContext & { writes: string[] } = {
  chatId: 'c1', runId: 'r1', agentId: '1.1', role: 'Reader', model: 'm/w', requirePermissions: true, hitlTimeoutMs: 300_000, writes: ['/Users/you/p/src'],
}

describe('worker file tool schemas', () => {
  it('all nine (H10: fs_move, fs_delete), prefixed builtin__, in the single-chat order, schemas identical apart from the name', () => {
    const tools = getWorkerFsToolSchemas()
    expect(tools.map((t) => t.function.name)).toEqual([
      'builtin__fs_request_access', 'builtin__fs_list', 'builtin__fs_glob', 'builtin__fs_grep', 'builtin__fs_read', 'builtin__fs_edit', 'builtin__fs_write',
      'builtin__fs_move', 'builtin__fs_delete',
    ])
    tools.forEach((t, i) => expect({ ...t.function, name: FS_TOOLS[i].function.name }).toEqual(FS_TOOLS[i].function))
    expect([...WORKER_FS_TOOL_NAMES]).toEqual(FS_TOOLS.map((t) => t.function.name))
  })

  it('isWorkerFsTool: server builtin and an fs tool name only (an MCP server called fs is not it)', () => {
    expect(isWorkerFsTool('builtin', 'fs_read')).toBe(true)
    expect(isWorkerFsTool('fs', 'read')).toBe(false)
    expect(isWorkerFsTool('fs', 'fs_read')).toBe(false)
    expect(isWorkerFsTool('builtin', 'web_search')).toBe(false)
  })
})

describe('worker file bridge', () => {
  const make = (call = vi.fn(async () => ({ text: 'File: /x — lines 1–1 of 1.' })), authorize = vi.fn(() => ({ mode: 'auto' as const, waitMs: 0 }))) => ({
    bridge: createWorkerFsBridge({ service: { call } as never, authorize }),
    call,
    authorize,
  })

  it('a read runs with the agent as actor, the OpenRouter result limit and no prompt', async () => {
    const { bridge, call, authorize } = make()
    expect(await bridge.call('fs_read', { path: '/x' }, ctx)).toEqual({ text: 'File: /x — lines 1–1 of 1.', approval: { mode: 'auto', waitMs: 0 } })
    expect(authorize).toHaveBeenCalledWith(ctx)
    expect(call).toHaveBeenCalledWith('fs_read', { path: '/x' }, {
      chatId: 'c1', maxChars: WORKER_FS_MAX_CHARS,
      actor: { runId: 'r1', agentId: '1.1', role: 'Reader', model: 'm/w', writes: ['/Users/you/p/src'], hitlTimeoutMs: 300_000 },
    })
    expect(WORKER_FS_MAX_CHARS).toBe(50_000)
  })

  it('a file tool error comes back as plain text marked toolError (recoverable, not a denial)', async () => {
    const { bridge } = make(vi.fn(async () => { throw new FsToolError('/x does not exist.') }))
    expect(await bridge.call('fs_read', { path: '/x' }, ctx)).toEqual({ text: '/x does not exist.', toolError: true, approval: { mode: 'auto', waitMs: 0 } })
  })

  it('a blocked agent is denied before the file service is touched (SA13)', async () => {
    const { bridge, call } = make(undefined, vi.fn(() => { throw new McpDeniedError('Reader is blocked for this run') }))
    await expect(bridge.call('fs_read', { path: '/x' }, ctx)).rejects.toBeInstanceOf(McpDeniedError)
    expect(call).not.toHaveBeenCalled()
  })
})
