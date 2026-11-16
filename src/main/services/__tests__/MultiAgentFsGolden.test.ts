// Multi-agent file access, no-regression contract R1 (specs/multi-agent-file-system-access.md section 6): with file
// access off or the sandbox not ready, the request MultiAgentRunCoordinator.start sends to the sidecar (and so the
// worker tool list) stays byte-identical to the Phase 0 capture. The sidecar manager posts
// JSON.stringify({ runId, ...request, pricing }), so the request object below is the body minus the run id.
// Regenerate only on purpose: DI_WRITE_GOLDENS=1 npx vitest run <this file> (and name the reason in progress.md).
import { EventEmitter } from 'events'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-fs-golden-test' } }))
vi.mock('../SystemPromptService', () => ({ currentDateTimeLine: () => 'Current date and time: Monday, November 9, 2026, 9:00 AM GMT.' }))

import { MultiAgentRunCoordinator } from '../MultiAgentRunCoordinator'
import type { CoordinatorDeps } from '../MultiAgentRunCoordinator'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../../../shared/types'
import type { LMStudioTool } from '../McpServerManager'

export const GOLDEN_PATH = join(__dirname, 'fixtures', 'multi-agent-fs-golden', 'startRun.json')

const tool = (name: string, description: string, required: string[] = []): LMStudioTool => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties: Object.fromEntries(required.map((r) => [r, { type: 'string' }])), required } },
})

/** The fixed input: settings, catalogue, built-in and MCP tools. `extra` lets later phases add deps (file access off). */
/** The built-ins every golden run offers (web search and ticker). */
export const goldenBuiltin = () => ({ getToolSchemas: () => [tool('builtin__web_search', 'Search the web', ['query']), tool('builtin__get_ticker_price', 'Ticker price', ['symbol'])], call: vi.fn() })

export function goldenCoordinator(extra: Partial<CoordinatorDeps> = {}): { coordinator: MultiAgentRunCoordinator; sent: () => unknown } {
  const sidecar = Object.assign(new EventEmitter(), {
    startRun: vi.fn(async (req: { chatId: string }) => {
      sidecar.emit('runStarted', { runId: 'golden-run', chatId: req.chatId })
      return { ok: true as const, runId: 'golden-run' }
    }),
    respondHitl: vi.fn(), abortRun: vi.fn(), quickPlan: vi.fn(), isAwaitingPlanApproval: vi.fn(() => false), listResumable: vi.fn(async () => []),
    continueRun: vi.fn(), discardRun: vi.fn(), lockStep: vi.fn(), getEvidence: vi.fn(async () => null), isAwaitingAssess: vi.fn(() => false), steer: vi.fn(),
  })
  const models = ['m/orchestrator', 'm/worker', 'm/reflection', 'm/synthesizer']
  const coordinator = new MultiAgentRunCoordinator({
    sidecar: sidecar as unknown as CoordinatorDeps['sidecar'],
    mcp: {
      getToolSchemasForMultiAgent: () => [tool('notes__search', 'Search notes', ['query'])],
      getMultiAgentExclusions: () => [{ server: 'remote', reason: 'sandbox profile not reviewed' }],
      callToolForMultiAgent: vi.fn(), callBuiltinForMultiAgent: vi.fn(), clearRunTrust: vi.fn(), cancelRunPermissions: vi.fn(),
    } as unknown as CoordinatorDeps['mcp'],
    builtin: goldenBuiltin(),
    sendEvent: () => {},
    db: { begin: vi.fn(), saveTrace: vi.fn(), saveAssistantMessage: vi.fn(), getRun: vi.fn(() => null), claimMode: vi.fn(() => null) },
    observe: () => {},
    settings: () => ({ backendProvider: 'openrouter', openRouterApiKey: 'sk-or-golden', openRouterModel: 'm/worker' }),
    catalogue: async () => models.map((id, i) => ({ id, name: id, contextLength: 128_000, promptPrice: (i + 1) * 1e-6, completionPrice: (i + 2) * 1e-6, supportsTools: true })),
    flushDelayMs: 5,
    ...extra,
  })
  return { coordinator, sent: () => sidecar.startRun.mock.calls[0][0] }
}

export async function goldenRequestJson(extra: Partial<CoordinatorDeps> = {}): Promise<string> {
  const { coordinator, sent } = goldenCoordinator(extra)
  const config = { ...DEFAULT_MULTI_AGENT_CONFIG, models: { orchestrator: 'm/orchestrator', worker: 'm/worker', reflection: 'm/reflection', synthesizer: 'm/synthesizer' } }
  await coordinator.start({ chatId: 'chat-golden', task: 'Summarise the project notes', config })
  return JSON.stringify(sent(), null, 2) + '\n'
}

describe('multi-agent file access R1 golden (Phase 0)', () => {
  it('the startRun request with file access absent equals the Phase 0 capture', async () => {
    const got = await goldenRequestJson()
    if (process.env.DI_WRITE_GOLDENS === '1') {
      mkdirSync(join(GOLDEN_PATH, '..'), { recursive: true })
      writeFileSync(GOLDEN_PATH, got)
    }
    expect(got).toBe(readFileSync(GOLDEN_PATH, 'utf8'))
  })
})

describe('multi-agent file access R1 golden with the file bridge wired (Phase 3, SA9)', () => {
  const bridge = (available: boolean) => ({
    available: () => available, context: vi.fn(() => ({ roots: [] })), schemas: vi.fn(() => []), call: vi.fn(), cancelRun: vi.fn(), forgetRun: vi.fn(), forgetAgent: vi.fn(),
  })
  it('file access disabled or the sandbox not ready: the request still equals the Phase 0 capture byte for byte', async () => {
    const fs = bridge(false)
    expect(await goldenRequestJson({ fs } as Partial<CoordinatorDeps>)).toBe(readFileSync(GOLDEN_PATH, 'utf8'))
    expect(fs.context).not.toHaveBeenCalled()
    expect(fs.schemas).not.toHaveBeenCalled()
  })
})
