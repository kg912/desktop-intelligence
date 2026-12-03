// Multi-agent file access Phase 3 (spec 3.1, 3.3, 3.4): the coordinator offers the worker file tools when file access
// is available, routes their pauses to the file bridge, and cancels / forgets a run's file work at the right moments.
import { EventEmitter } from 'events'
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-coordinator-fs-test' } }))

import { MultiAgentRunCoordinator, type CoordinatorDeps } from '../MultiAgentRunCoordinator'
import { McpDeniedError } from '../McpServerManager'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../../../shared/types'
import type { AgentEvent, AgentStep, MultiAgentRunRecord } from '../../../shared/types'
import { getWorkerFsToolSchemas, type WorkerFsCallContext } from '../fs/workerFsTools'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {}, required: [] } } })
const step = (id: string, dependsOn: string[] = []): AgentStep => ({ id, label: id, stage: 'worker', role: 'Reader', model: 'm/w', dependsOn, phase: 1 })

function setup(fsOn = true, extra: Partial<CoordinatorDeps> = {}) {
  const sidecar = Object.assign(new EventEmitter(), {
    startRun: vi.fn(async (req: { chatId: string }) => {
      sidecar.emit('runStarted', { runId: 'run-1', chatId: req.chatId })
      return { ok: true as const, runId: 'run-1' }
    }),
    continueRun: vi.fn(async (runId: string, chatId: string) => {
      sidecar.emit('runContinued', { runId, chatId })
      return { ok: true as const, runId }
    }),
    respondHitl: vi.fn(async () => {}), abortRun: vi.fn(async () => {}), quickPlan: vi.fn(), isAwaitingPlanApproval: vi.fn(() => false),
    listResumable: vi.fn(async () => []), discardRun: vi.fn(), lockStep: vi.fn(), getEvidence: vi.fn(async () => null), isAwaitingAssess: vi.fn(() => false), steer: vi.fn(),
  })
  const push = (e: Partial<AgentEvent> & { type: string; seq: number }): void => void sidecar.emit('event', { runId: 'run-1', ts: 1, ...e })
  const mcp = {
    getToolSchemasForMultiAgent: vi.fn(() => [tool('fs__read')]), getMultiAgentExclusions: vi.fn(() => []),
    callToolForMultiAgent: vi.fn(async () => ({ text: 'mcp-output', images: [], userNote: '' })),
    callBuiltinForMultiAgent: vi.fn(async (_t: string, _a: unknown, _c: unknown, run: () => Promise<string>) => ({ text: await run(), images: [], userNote: '' })),
    clearRunTrust: vi.fn(), cancelRunPermissions: vi.fn(),
  }
  const fs = {
    available: vi.fn(() => fsOn),
    context: vi.fn(() => ({ roots: [{ path: '/Users/you/p', access: 'write' as const }] })),
    schemas: vi.fn(() => getWorkerFsToolSchemas()),
    call: vi.fn(async (_tool: string, _args: Record<string, unknown>, _ctx: WorkerFsCallContext): Promise<{ text: string; approval?: { mode: 'auto' | 'trusted' | 'asked'; waitMs: number }; toolError?: boolean }> => ({ text: 'File: /Users/you/p/a.md — lines 1–1 of 1.', approval: { mode: 'auto', waitMs: 0 } })),
    cancelRun: vi.fn(), forgetRun: vi.fn(), forgetAgent: vi.fn(),
    projectContext: vi.fn(async (): Promise<Array<{ path: string; text: string; truncated: boolean }>> => [{ path: '/Users/you/p/CLAUDE.md', text: 'Use pnpm.', truncated: false }]),
  }
  const saved: { record: MultiAgentRunRecord | null } = { record: null }
  const builtin = { getToolSchemas: vi.fn(() => [tool('builtin__web_search')]), call: vi.fn(async () => 'search') }
  const coordinator = new MultiAgentRunCoordinator({
    sidecar: sidecar as unknown as CoordinatorDeps['sidecar'], mcp: mcp as unknown as CoordinatorDeps['mcp'], builtin, fs: fs as unknown as CoordinatorDeps['fs'],
    sendEvent: () => {},
    db: { begin: vi.fn(), saveTrace: vi.fn(), saveAssistantMessage: vi.fn(), getRun: vi.fn(() => saved.record), claimMode: vi.fn(() => null) },
    observe: () => {},
    settings: () => ({ backendProvider: 'openrouter', openRouterApiKey: 'k', openRouterModel: 'm/w' }),
    catalogue: async () => [],
    flushDelayMs: 5,
    ...extra,
  })
  const start = () => coordinator.start({ chatId: 'chat-1', task: 't', config: { ...DEFAULT_MULTI_AGENT_CONFIG, models: { orchestrator: 'm/o', worker: 'm/w', reflection: 'm/r', synthesizer: 'm/s' } } })
  const sent = () => sidecar.startRun.mock.calls[0][0] as unknown as { tools: Array<{ name: string }>; fs?: unknown }
  return { coordinator, sidecar, push, mcp, fs, builtin, saved, start, sent }
}

const pause = (toolName: string, serverName = 'builtin', args: Record<string, unknown> = { path: '/Users/you/p/a.md' }) =>
  ({ type: 'hitl_pause', seq: 5, agentId: '1.1', role: 'Reader', model: 'm/w', toolName, serverName, args, callId: 'call_1', toolRound: 0 }) as const

describe('offering the worker file tools (spec 3.1)', () => {
  it('file access available: built-ins, then the seven file tools, then MCP; the request carries the chat\'s grants', async () => {
    const t = setup(true)
    await t.start()
    expect(t.sent().tools.map((x) => x.name)).toEqual(['builtin__web_search', ...getWorkerFsToolSchemas().map((x) => x.function.name), 'fs__read'])
    expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }] })
    expect(t.fs.context).toHaveBeenCalledWith('chat-1')
  })

  it('file access off or the sandbox not ready: no file tool, no fs context, nothing asked of the bridge', async () => {
    const t = setup(false)
    await t.start()
    expect(t.sent().tools.map((x) => x.name)).toEqual(['builtin__web_search', 'fs__read'])
    expect('fs' in t.sent()).toBe(false)
    expect(t.fs.context).not.toHaveBeenCalled()
  })
})

describe('routing a worker file tool call (spec 3.4)', () => {
  it('builtin__fs_read goes to the bridge with the agent and its write set; the reply carries the result and timing', async () => {
    const t = setup()
    await t.start()
    t.push({ type: 'orchestrator_plan', seq: 2, steps: [step('1.1')] })
    t.push(pause('fs_read'))
    await tick(5)
    expect(t.fs.call).toHaveBeenCalledWith('fs_read', { path: '/Users/you/p/a.md' }, {
      chatId: 'chat-1', runId: 'run-1', agentId: '1.1', role: 'Reader', model: 'm/w', requirePermissions: true, hitlTimeoutMs: DEFAULT_MULTI_AGENT_CONFIG.hitlTimeoutMs, writes: [],
    })
    expect(t.mcp.callBuiltinForMultiAgent).not.toHaveBeenCalled()
    expect(t.builtin.call).not.toHaveBeenCalled()
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.1', approved: true, result: 'File: /Users/you/p/a.md — lines 1–1 of 1.', approvalMode: 'auto', waitMs: 0, toolMs: expect.any(Number) })
  })

  it('a file tool error is answered as a recoverable error (toolError), not a denial', async () => {
    const t = setup()
    t.fs.call.mockResolvedValueOnce({ text: '/Users/you/p/x does not exist.', toolError: true, approval: { mode: 'auto', waitMs: 0 } })
    await t.start()
    t.push(pause('fs_read'))
    await tick(5)
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.1', approved: true, result: '/Users/you/p/x does not exist.', toolError: true, approvalMode: 'auto', waitMs: 0, toolMs: expect.any(Number) })
  })

  it('a denial (blocked agent) is a denial', async () => {
    const t = setup()
    t.fs.call.mockRejectedValueOnce(new McpDeniedError('Reader is blocked for this run', { mode: 'trusted', waitMs: 0 }))
    await t.start()
    t.push(pause('fs_read'))
    await tick(5)
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.1', approved: false, result: 'Reader is blocked for this run', approvalMode: 'trusted', waitMs: 0, toolMs: expect.any(Number) })
  })

  it('an MCP server called fs still goes to MCP', async () => {
    const t = setup()
    await t.start()
    t.push(pause('read', 'fs'))
    await tick(5)
    expect(t.mcp.callToolForMultiAgent).toHaveBeenCalled()
    expect(t.fs.call).not.toHaveBeenCalled()
  })
})

describe('a run\'s file work ends with the run (spec 3.2, 3.3)', () => {
  it('finish cancels the run\'s file calls and forgets its counters and ledgers', async () => {
    const t = setup()
    await t.start()
    t.push({ type: 'task_complete', seq: 9, finalOutput: 'done', totalCostUsd: 0, totalTokens: 0 })
    expect(t.fs.cancelRun).toHaveBeenCalledWith('run-1')
    expect(t.fs.forgetRun).toHaveBeenCalledWith('chat-1', 'run-1')
  })

  it('abort cancels the run\'s file calls at once', async () => {
    const t = setup()
    await t.start()
    await t.coordinator.abort('run-1')
    expect(t.fs.cancelRun).toHaveBeenCalledWith('run-1')
  })

  it('rerun_start clears the ledger of every step it names', async () => {
    const t = setup()
    await t.start()
    t.push({ type: 'rerun_start', seq: 3, stepId: '1.2', withDependents: true, steps: ['1.2', '2.1'], stale: [] })
    expect(t.fs.forgetAgent.mock.calls).toEqual([['chat-1', 'run-1', '1.2'], ['chat-1', 'run-1', '2.1']])
  })

  it('run_resumed clears the ledger of every step without a finished result', async () => {
    const t = setup()
    t.saved.record = { mode: 'multi-agent', runStatus: 'running', agentGraph: [step('1.1'), step('1.2'), step('2.1', ['1.1'])], executionTrace: [] }
    await t.coordinator.resume('run-1', 'chat-1', DEFAULT_MULTI_AGENT_CONFIG)
    t.push({ type: 'run_resumed', seq: 3, finishedSteps: ['1.1'], wave: 1 })
    expect(t.fs.forgetAgent.mock.calls).toEqual([['chat-1', 'run-1', '1.2'], ['chat-1', 'run-1', '2.1']])
  })
})

describe('declared write sets reach the file tools (spec 3.5)', () => {
  const withWrites = (id: string, writes: string[], deps: string[] = []) => ({ ...step(id, deps), writes })

  it('from the plan, the edited plan and follow-up waves, resolved through the bridge; each call carries its own step\'s set', async () => {
    const t = setup()
    const resolveWrites = vi.fn((entries: string[]) => entries.filter((e) => e.startsWith('/')).map((e) => e.replace('/link', '/real')))
    Object.assign(t.fs, { resolveWrites })
    await t.start()
    t.push({ type: 'orchestrator_plan', seq: 2, steps: [withWrites('1.1', ['/Users/you/link/a.ts', 'rel']), withWrites('1.2', [])] })
    t.push({ ...pause('fs_edit'), seq: 3 })
    await tick(5)
    expect(t.fs.call.mock.calls[0][2]).toMatchObject({ agentId: '1.1', writes: ['/Users/you/real/a.ts'] })
    t.push({ type: 'orchestrator_plan', seq: 4, edited: true, steps: [withWrites('1.1', []), withWrites('1.2', ['/Users/you/p/b.ts'])] })
    t.push({ ...pause('fs_edit'), seq: 5 })
    t.push({ ...pause('fs_write'), seq: 6, agentId: '1.2' })
    t.push({ type: 'wave_start', seq: 7, n: 2, steps: [withWrites('2.1', [])] })
    t.push({ ...pause('fs_read'), seq: 8, agentId: '2.1' })
    t.push({ ...pause('fs_read'), seq: 9, agentId: 'unknown' })
    await tick(5)
    expect(t.fs.call.mock.calls.slice(1).map((c) => [c[2].agentId, c[2].writes])).toEqual([['1.1', []], ['1.2', ['/Users/you/p/b.ts']], ['2.1', []], ['unknown', []]])
  })

  it('a resumed run takes the write sets from its saved plan', async () => {
    const t = setup()
    Object.assign(t.fs, { resolveWrites: (e: string[]) => e })
    t.saved.record = { mode: 'multi-agent', runStatus: 'running', agentGraph: [withWrites('1.1', ['/Users/you/p/a.ts'])], executionTrace: [] }
    await t.coordinator.resume('run-1', 'chat-1', DEFAULT_MULTI_AGENT_CONFIG)
    t.push({ ...pause('fs_edit'), seq: 3 })
    await tick(5)
    expect(t.fs.call.mock.calls[0][2]).toMatchObject({ agentId: '1.1', writes: ['/Users/you/p/a.ts'] })
  })
})

describe('the saved answer lists the files the run changed (spec 3.9)', () => {
  it('appends the journal\'s block to the saved message, for a completed and a failed run; nothing when no file changed', async () => {
    const t = setup()
    const block = vi.fn((_c: string, _r: string) => 'Files changed in this run:\n- /Users/you/p/a.ts (+1 −1, 1.1)')
    Object.assign(t.fs, { changedFilesBlock: block })
    await t.start()
    t.push({ type: 'task_complete', seq: 9, finalOutput: 'Done [1.1].', totalCostUsd: 0, totalTokens: 0 })
    const db = (t.coordinator as unknown as { deps: { db: { saveAssistantMessage: ReturnType<typeof vi.fn> } } }).deps.db
    expect(db.saveAssistantMessage.mock.calls[0][2]).toBe('Done [1.1].\n\nFiles changed in this run:\n- /Users/you/p/a.ts (+1 −1, 1.1)')
    expect(block).toHaveBeenCalledWith('chat-1', 'run-1')

    const f = setup()
    Object.assign(f.fs, { changedFilesBlock: () => 'Files changed in this run:\n- /x (+1 −0, 1.1)' })
    await f.start()
    f.push({ type: 'task_failed', seq: 9, reason: 'boom', partialOutputs: {} })
    const fdb = (f.coordinator as unknown as { deps: { db: { saveAssistantMessage: ReturnType<typeof vi.fn> } } }).deps.db
    expect(fdb.saveAssistantMessage.mock.calls[0][2]).toBe('**Multi-agent run failed:** boom\n\nFiles changed in this run:\n- /x (+1 −0, 1.1)')

    const n = setup()
    Object.assign(n.fs, { changedFilesBlock: () => '' })
    await n.start()
    n.push({ type: 'task_complete', seq: 9, finalOutput: 'Done.', totalCostUsd: 0, totalTokens: 0 })
    expect((n.coordinator as unknown as { deps: { db: { saveAssistantMessage: ReturnType<typeof vi.fn> } } }).deps.db.saveAssistantMessage.mock.calls[0][2]).toBe('Done.')
  })
})

describe('project instructions in the run request (agent parity part 2, 3.2 and X21)', () => {
  const on = { agentTools: () => ({ projectContext: true, webFetch: false }) }

  it('on: fs carries the files after the roots', async () => {
    const t = setup(true, on)
    await t.start()
    expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }], projectContext: [{ path: '/Users/you/p/CLAUDE.md', text: 'Use pnpm.', truncated: false }] })
    expect(t.fs.projectContext).toHaveBeenCalledWith('chat-1')
  })

  it('no file found: no field', async () => {
    const t = setup(true, on)
    t.fs.projectContext.mockResolvedValue([])
    await t.start()
    expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }] })
  })

  it('the setting off, or no setting wired: never read, no field', async () => {
    for (const extra of [{ agentTools: () => ({ projectContext: false, webFetch: true }) }, {}]) {
      const t = setup(true, extra)
      await t.start()
      expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }] })
      expect(t.fs.projectContext).not.toHaveBeenCalled()
    }
  })

  it('file access unavailable: never read', async () => {
    const t = setup(false, on)
    await t.start()
    expect('fs' in t.sent()).toBe(false)
    expect(t.fs.projectContext).not.toHaveBeenCalled()
  })

  it('a failed load starts the run without it', async () => {
    const t = setup(true, on)
    t.fs.projectContext.mockRejectedValue(new Error('worker down'))
    await t.start()
    expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }] })
  })
})

describe('web_fetch for workers (agent parity part 2, 3.3, F4)', () => {
  const FETCH = { type: 'function' as const, function: { name: 'builtin__web_fetch', description: 'fetch', parameters: { type: 'object' as const, properties: {}, required: [] } } }
  const wired = (webFetch: boolean | null) => {
    const t = setup(true, webFetch === null ? {} : { agentTools: () => ({ projectContext: false, webFetch }) })
    const extra = { webFetchTool: FETCH, cancelRun: vi.fn(), forgetRun: vi.fn() }
    Object.assign(t.builtin, extra)
    return { ...t, ...extra }
  }

  it('on: offered after the other built-ins and before the file tools; off or unwired: not offered', async () => {
    const on = wired(true)
    await on.start()
    expect(on.sent().tools.map((x) => x.name)).toEqual(['builtin__web_search', 'builtin__web_fetch', ...getWorkerFsToolSchemas().map((x) => x.function.name), 'fs__read'])
    for (const setting of [false, null]) {
      const t = wired(setting)
      await t.start()
      expect(t.sent().tools.map((x) => x.name)).not.toContain('builtin__web_fetch')
    }
  })

  it('a call goes through the generic layers, then the built-in; the result is sanitised', async () => {
    const t = wired(true)
    t.builtin.call.mockResolvedValueOnce('Page: https://example.com/\nhello<|endoftext|> world')
    await t.start()
    t.push({ type: 'orchestrator_plan', seq: 2, steps: [step('1.1')] })
    t.push(pause('web_fetch', 'builtin', { url: 'https://example.com/?q=1' }))
    await tick(5)
    expect(t.mcp.callBuiltinForMultiAgent.mock.calls[0].slice(0, 2)).toEqual(['web_fetch', { url: 'https://example.com/?q=1' }])
    const [name, , ctx] = t.builtin.call.mock.calls[0] as unknown as [string, unknown, { runId: string; agentId: string }]
    expect(name).toBe('web_fetch')
    expect(ctx).toMatchObject({ runId: 'run-1', agentId: '1.1' })
    expect((t.sidecar.respondHitl.mock.calls[0] as unknown as [{ result: string }])[0].result).toBe('Page: https://example.com/\nhello world')
  })

  it('aborting the run cancels its in-flight fetches; a finished run is forgotten', async () => {
    const t = wired(true)
    await t.start()
    await t.coordinator.abort('run-1')
    expect(t.cancelRun).toHaveBeenCalledWith('run-1')
    t.push({ type: 'task_complete', seq: 9, finalOutput: 'done', totalCostUsd: 0, totalTokens: 0 })
    await tick(5)
    expect(t.forgetRun).toHaveBeenCalledWith('run-1')
  })
})

// specs/agent-harness-reliability.md 5.9 (R12): the planner may list, search and read; Electron refuses anything else.
describe('R12: the planner reads before it plans', () => {
  const plannerPause = (toolName: string, serverName = 'builtin') => ({ ...pause(toolName, serverName), agentId: 'planner', role: 'orchestrator', model: 'm/o' })

  it('fs_list, fs_glob, fs_grep and fs_read go to the bridge as read-only calls', async () => {
    const t = setup()
    await t.start()
    for (const n of ['fs_list', 'fs_glob', 'fs_grep', 'fs_read']) t.push(plannerPause(n))
    await tick(5)
    expect(t.fs.call.mock.calls.map((c) => [c[0], c[2].agentId, c[2].writes])).toEqual(['fs_list', 'fs_glob', 'fs_grep', 'fs_read'].map((n) => [n, 'planner', []]))
  })

  it('a write, the shell, search or an MCP tool from the planner is refused without running', async () => {
    const t = setup()
    await t.start()
    for (const [n, s] of [['fs_write', 'builtin'], ['fs_move', 'builtin'], ['web_search', 'builtin'], ['read', 'fs']]) t.push(plannerPause(n, s))
    await tick(5)
    expect(t.fs.call).not.toHaveBeenCalled()
    expect(t.mcp.callToolForMultiAgent).not.toHaveBeenCalled()
    expect(t.mcp.callBuiltinForMultiAgent).not.toHaveBeenCalled()
    expect(t.sidecar.respondHitl.mock.calls.map((c) => (c as unknown as [{ approved: boolean; result: string }])[0])).toEqual(
      Array(4).fill({ runId: 'run-1', agentId: 'planner', approved: false, result: 'The planner may only list, search and read files.' }))
  })
})
