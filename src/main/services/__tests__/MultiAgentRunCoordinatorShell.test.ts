// specs/agent-shell-and-parity.md 3.4: the coordinator offers the worker shell tools after the file tools when the
// shell is available, routes their pauses to the shell bridge with the agent's write set, and ends each agent's shell
// at step end, failure, re-run, resume, run finish and abort. Unavailable: the request is exactly as before.
import { EventEmitter } from 'events'
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-coordinator-shell-test' } }))

import { MultiAgentRunCoordinator, type CoordinatorDeps } from '../MultiAgentRunCoordinator'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../../../shared/types'
import type { AgentEvent, AgentStep } from '../../../shared/types'
import { getWorkerFsToolSchemas } from '../fs/workerFsTools'
import { toWorkerShellSchemas, createWorkerShellBridge, isWorkerShellTool } from '../shell/workerShellTools'
import { BASH_TOOL, BASH_REQUEST_NETWORK_TOOL } from '../shell/shellTools'
import { McpDeniedError } from '../McpServerManager'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {}, required: [] } } })
const step = (id: string, writes?: string[]): AgentStep => ({ id, label: id, stage: 'worker', role: 'Coder', model: 'm/w', dependsOn: [], phase: 1, ...(writes ? { writes } : {}) })

function setup(shellOn = true) {
  const sidecar = Object.assign(new EventEmitter(), {
    startRun: vi.fn(async (req: { chatId: string }) => { sidecar.emit('runStarted', { runId: 'run-1', chatId: req.chatId }); return { ok: true as const, runId: 'run-1' } }),
    continueRun: vi.fn(), respondHitl: vi.fn(async () => {}), abortRun: vi.fn(async () => {}), quickPlan: vi.fn(), isAwaitingPlanApproval: vi.fn(() => false),
    listResumable: vi.fn(async () => []), discardRun: vi.fn(), lockStep: vi.fn(), getEvidence: vi.fn(async () => null), isAwaitingAssess: vi.fn(() => false), steer: vi.fn(),
  })
  const push = (e: Partial<AgentEvent> & { type: string; seq: number }): void => void sidecar.emit('event', { runId: 'run-1', ts: 1, ...e })
  const mcp = {
    getToolSchemasForMultiAgent: vi.fn(() => [tool('srv__x')]), getMultiAgentExclusions: vi.fn(() => []),
    callToolForMultiAgent: vi.fn(), callBuiltinForMultiAgent: vi.fn(async () => ({ text: 'builtin', images: [], userNote: '' })),
    clearRunTrust: vi.fn(), cancelRunPermissions: vi.fn(),
  }
  const fs = {
    available: () => true, context: () => ({ roots: [{ path: '/Users/you/p', access: 'write' as const }] }), schemas: () => getWorkerFsToolSchemas(), call: vi.fn(),
    cancelRun: vi.fn(), forgetRun: vi.fn(), forgetAgent: vi.fn(), resolveWrites: (e: string[]) => e.map((x) => `/Users/you/p/${x}`),
  }
  const shell = {
    schemas: vi.fn(() => (shellOn ? toWorkerShellSchemas([BASH_TOOL, BASH_REQUEST_NETWORK_TOOL]) : [])),
    call: vi.fn(async () => ({ approved: true, text: 'exit 0 in /work/p\nok\n' })),
    endAgent: vi.fn(async () => {}),
    endRun: vi.fn(async () => {}),
    context: vi.fn(() => ({ network: 'none' as const, isolation: 'vm' as const, approval: { mode: 'ask' as const }, jobs: false, pty: false, networkEscalation: true })),
  }
  const coordinator = new MultiAgentRunCoordinator({
    sidecar: sidecar as unknown as CoordinatorDeps['sidecar'], mcp: mcp as unknown as CoordinatorDeps['mcp'],
    builtin: { getToolSchemas: () => [tool('builtin__web_search')], call: vi.fn(async () => 's') },
    fs: fs as unknown as CoordinatorDeps['fs'], shell,
    sendEvent: () => {}, db: { begin: vi.fn(), saveTrace: vi.fn(), saveAssistantMessage: vi.fn(), getRun: vi.fn(() => null), claimMode: vi.fn(() => null) },
    observe: () => {}, settings: () => ({ backendProvider: 'openrouter', openRouterApiKey: 'k', openRouterModel: 'm/w' }), catalogue: async () => [], flushDelayMs: 5,
  })
  const start = (maxToolRounds: number | null = DEFAULT_MULTI_AGENT_CONFIG.maxToolRounds) =>
    coordinator.start({ chatId: 'chat-1', task: 't', config: { ...DEFAULT_MULTI_AGENT_CONFIG, maxToolRounds, models: { orchestrator: 'm/o', worker: 'm/w', reflection: 'm/r', synthesizer: 'm/s' } } })
  const sent = () => sidecar.startRun.mock.calls[0][0] as unknown as { tools: Array<{ name: string }>; fs?: { roots: unknown[]; shell?: Record<string, unknown> } }
  return { coordinator, sidecar, push, mcp, fs, shell, start, sent }
}
const pause = (toolName: string, args: Record<string, unknown> = { command: 'npm test', description: 'Run tests' }) =>
  ({ type: 'hitl_pause', seq: 5, agentId: '1.1', role: 'Coder', model: 'm/w', toolName, serverName: 'builtin', args, callId: 'call_1', toolRound: 0 }) as const

describe('offering (3.4)', () => {
  it('shell available: built-ins, file tools, the shell tools, then MCP', async () => {
    const t = setup(true)
    await t.start()
    expect(t.sent().tools.map((x) => x.name)).toEqual(['builtin__web_search', ...getWorkerFsToolSchemas().map((x) => x.function.name), 'builtin__bash', 'builtin__bash_request_network', 'srv__x'])
  })
  it('shell unavailable: exactly the tools of before', async () => {
    const t = setup(false)
    await t.start()
    expect(t.sent().tools.map((x) => x.name)).toEqual(['builtin__web_search', ...getWorkerFsToolSchemas().map((x) => x.function.name), 'srv__x'])
  })
})

describe('the request (3.4, D10)', () => {
  it('fs.shell carries the profile, approval, jobs, terminals, escalation and the shell round limit (12 by default becomes 30)', async () => {
    const t = setup(true)
    await t.start()
    expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }], shell: { network: 'none', isolation: 'vm', approval: { mode: 'ask' }, jobs: false, pty: false, networkEscalation: true, maxToolRounds: 100 } })
  })
  it('v3 W10: the shell context is built for the run\'s chat (its workspace map); worker fs_edit and fs_write name builtin__bash and the run panel', async () => {
    const t = setup(true)
    await t.start()
    expect(t.shell.context).toHaveBeenCalledWith('chat-1')
    const tools = t.sent().tools as Array<{ name: string; description: string }>
    expect(tools.find((x) => x.name === 'builtin__fs_edit')!.description).toContain("builtin__bash shell works on a private copy, so change files with this tool; the user commits from the run's changes panel.")
    expect(tools.find((x) => x.name === 'builtin__fs_read')!.description).not.toContain('builtin__bash')
    const off = setup(false)
    await off.start()
    expect((off.sent().tools as Array<{ name: string; description: string }>).find((x) => x.name === 'builtin__fs_edit')!.description).not.toContain('builtin__bash')
  })

  it('a user-set round limit is kept (capped at 100); unlimited stays unlimited', async () => {
    const a = setup(true); await a.start(20); expect(a.sent().fs?.shell?.maxToolRounds).toBe(20)
    const b = setup(true); await b.start(null); expect(b.sent().fs?.shell?.maxToolRounds).toBe(null)
  })
  it('no shell offered: no fs.shell, and the file access part is unchanged', async () => {
    const t = setup(false)
    await t.start()
    expect(t.sent().fs).toEqual({ roots: [{ path: '/Users/you/p', access: 'write' }] })
  })
})

describe('routing and lifecycle', () => {
  it('a step declared shell "read" gets a read-only shell; "none" is refused', async () => {
    const t = setup()
    await t.start()
    t.push({ type: 'orchestrator_plan', seq: 2, steps: [{ ...step('1.1', ['src']), shell: 'read' }, { ...step('1.2', ['lib']), shell: 'none' }] })
    t.push(pause('bash'))
    t.push({ ...pause('bash'), agentId: '1.2', seq: 6 })
    await tick(5)
    expect(t.shell.call).toHaveBeenCalledTimes(1)
    expect((t.shell.call.mock.calls[0] as unknown[])[2]).toMatchObject({ agentId: '1.1', writes: [] })
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.2', approved: false, result: 'This step has no shell.' })
  })

  it('builtin__bash goes to the shell bridge with the agent and its resolved write set, never the generic built-in path', async () => {
    const t = setup()
    await t.start()
    t.push({ type: 'orchestrator_plan', seq: 2, steps: [step('1.1', ['src'])] })
    t.push(pause('bash'))
    await tick(5)
    expect(t.shell.call).toHaveBeenCalledWith('bash', { command: 'npm test', description: 'Run tests' }, expect.objectContaining({ chatId: 'chat-1', runId: 'run-1', agentId: '1.1', role: 'Coder', writes: ['/Users/you/p/src'] }))
    expect(t.mcp.callBuiltinForMultiAgent).not.toHaveBeenCalled()
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.1', approved: true, result: 'exit 0 in /work/p\nok\n' })
  })

  it('a refusal or denial reaches the worker as not approved with the text', async () => {
    const t = setup()
    t.shell.call.mockResolvedValueOnce({ approved: false, text: 'Denied by your rule "npm *". Do not retry this command.' })
    await t.start()
    t.push(pause('bash'))
    await tick(5)
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.1', approved: false, result: 'Denied by your rule "npm *". Do not retry this command.' })
  })

  it('v3 Y4: a result with isError reaches the sidecar as a tool error (toolError), approved, with the banner text', async () => {
    const t = setup()
    const banner = '[1 change was NOT saved to your folder: /Users/you/p/.env (matches a blocked file name (.env)). Fix the cause or use fs_edit.]'
    t.shell.call.mockResolvedValueOnce({ approved: true, isError: true, text: `${banner}\nexit 0 in /work/p\n` } as never)
    await t.start()
    t.push(pause('bash'))
    await tick(5)
    expect(t.sidecar.respondHitl).toHaveBeenCalledWith({ runId: 'run-1', agentId: '1.1', approved: true, toolError: true, result: `${banner}\nexit 0 in /work/p\n` })
  })

  it('agent complete or failed ends that agent\'s shell; re-run and resume end the named steps; finish and abort end the run', async () => {
    const t = setup()
    await t.start()
    t.push({ type: 'orchestrator_plan', seq: 2, steps: [step('1.1'), step('1.2'), step('1.3')] })
    t.push({ type: 'agent_complete', seq: 3, agentId: '1.1', output: 'x', tokenCount: 0, costUsd: 0 } as never)
    t.push({ type: 'agent_failed', seq: 4, agentId: '1.2', reason: 'r' } as never)
    t.push({ type: 'rerun_start', seq: 5, steps: ['1.3'] } as never)
    t.push({ type: 'run_resumed', seq: 6, finishedSteps: ['1.1'] } as never)
    await tick(5)
    expect(t.shell.endAgent.mock.calls).toEqual([['run-1', '1.1'], ['run-1', '1.2'], ['run-1', '1.3'], ['run-1', '1.2'], ['run-1', '1.3']])
    await t.coordinator.abort('run-1')
    expect(t.shell.endRun).toHaveBeenCalledWith('run-1')
    t.push({ type: 'task_complete', seq: 9, finalOutput: 'done' } as never)
    await tick(5)
    expect(t.shell.endRun).toHaveBeenCalledTimes(2)
  })
})

describe('workerShellTools bridge', () => {
  it('the agent layer first (a blocked agent is refused before ShellTools is called), then ShellTools with the agent scope', async () => {
    const tools = { schemas: () => [BASH_TOOL], call: vi.fn(async () => ({ ok: true, text: 'ran' })) }
    const ctx = { chatId: 'c', runId: 'r', agentId: 'a', role: 'Coder', model: 'm', requirePermissions: true, hitlTimeoutMs: 1000, writes: ['/w'] }
    const blocked = createWorkerShellBridge({ tools, authorize: () => { throw new McpDeniedError('Coder is blocked for this run') } })
    expect(await blocked.call('bash', {}, ctx)).toEqual({ approved: false, text: 'Coder is blocked for this run.' })
    expect(tools.call).not.toHaveBeenCalled()
    const ok = createWorkerShellBridge({ tools, authorize: () => ({ trusted: false }) })
    expect(await ok.call('bash', { command: 'ls' }, ctx)).toEqual({ approved: true, text: 'ran' })
    expect(tools.call).toHaveBeenCalledWith('bash', { command: 'ls' }, { chatId: 'c', runId: 'r', agentId: 'a', role: 'Coder', model: 'm', writes: ['/w'], hitlTimeoutMs: 1000 }, {})
    expect(ok.schemas().map((s) => s.function.name)).toEqual(['builtin__bash'])
    expect(ok.schemas()[0].function.description).toContain("the shell cannot commit: the user commits from the run's changes panel.")
    expect(ok.schemas()[0].function.description).not.toContain('git_commit')
  })

  it('v3 Y4: not saved and other failures are tool errors (approved, isError); only a denial is not approved', async () => {
    const ctx = { chatId: 'c', runId: 'r', agentId: 'a', role: 'Coder', model: 'm', requirePermissions: true, hitlTimeoutMs: 1000, writes: [] }
    const with_ = (r: Record<string, unknown>) => createWorkerShellBridge({ tools: { schemas: () => [], call: vi.fn(async () => r) } as never, authorize: () => ({ trusted: false }) })
    expect(await with_({ ok: true, isError: true, text: 'B' }).call('bash', {}, ctx)).toEqual({ approved: true, isError: true, text: 'B' })
    expect(await with_({ ok: false, text: 'The shell is not available: x' }).call('bash', {}, ctx)).toEqual({ approved: true, isError: true, text: 'The shell is not available: x' })
    expect(await with_({ ok: false, denied: true, text: 'Tool call denied by user.' }).call('bash', {}, ctx)).toEqual({ approved: false, text: 'Tool call denied by user.' })
    expect([isWorkerShellTool('builtin', 'bash'), isWorkerShellTool('bash', 'bash'), isWorkerShellTool('builtin', 'fs_read')]).toEqual([true, false, false])
  })
})
