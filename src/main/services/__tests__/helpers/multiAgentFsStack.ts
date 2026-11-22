// Test helper (not a test file): the real multi-agent file stack for integration tests — the REAL sidecar under the REAL
// srt sandbox, the REAL coordinator and McpServerManager, the REAL sandboxed file worker — against a local fake OpenRouter.
import { createServer, type Server } from 'http'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import type { AgentEvent, MultiAgentConfig, McpToolPermissionRequest } from '../../../../shared/types'
import { MultiAgentSidecarManager, findFreePort } from '../../MultiAgentSidecarManager'
import { MultiAgentRunCoordinator, type CoordinatorDeps } from '../../MultiAgentRunCoordinator'
import { McpServerManager } from '../../McpServerManager'
import { srtBackend } from '../../sandbox/sandboxServiceInstance'
import { BASELINE_DENY_READ } from '../../sandbox/BASELINE_DENY_READ'
import type { SandboxRunSpec } from '../../sandbox/types'
import { FsToolService, type FsToolServiceOptions } from '../../fs/FsToolService'
import { FsGrantStore } from '../../fs/FsGrantStore'
import { FsReadLedger } from '../../fs/FsReadLedger'
import { FsAccessBroker } from '../../fs/FsAccessBroker'
import { realFsDeps, resolveWriteSet } from '../../fs/pathPolicy'
import { createWorkerFsBridge, getWorkerFsToolSchemas } from '../../fs/workerFsTools'
import type { FsAccessSettings } from '../../../../shared/fsAccess'

const ROOT = resolve(__dirname, '../../../../..')
export const SCRIPT = join(ROOT, 'resources/python/multi_agent_sidecar.py')
export const PYTHON = process.env.DI_SIDECAR_PYTHON ?? join(ROOT, 'node_modules/.cache/di-sidecar-venv/bin/python')

export function canRunSidecar(): boolean {
  if (process.platform !== 'darwin' || !existsSync(PYTHON)) return false
  try {
    execFileSync('which', ['sandbox-exec'], { stdio: 'ignore' })
    execFileSync(PYTHON, ['-c', 'import fastapi, uvicorn, langgraph'], { stdio: 'ignore', timeout: 30_000 })
    return true
  } catch {
    return false
  }
}

export type Body = { messages: Array<{ role: string; content: string; tool_calls?: unknown[] }>; tools?: Array<{ function: { name: string } }> }
export interface Reply { content?: string; toolCalls?: Array<{ id: string; name: string; args: string }>; delayMs?: number }

export function fakeOpenRouter(route: (body: Body) => Reply): Promise<{ url: string; bodies: Body[]; close: () => Promise<void> }> {
  const bodies: Body[] = []
  const server: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw) as Body
      bodies.push(body)
      const reply = route(body)
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (o: unknown): void => void res.write(`data: ${JSON.stringify(o)}\n\n`)
        if (reply.content) send({ choices: [{ index: 0, delta: { content: reply.content } }] })
        reply.toolCalls?.forEach((c, index) => send({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: c.args } }] } }] }))
        send({ choices: [{ index: 0, delta: {}, finish_reason: reply.toolCalls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0001 } })
        res.end('data: [DONE]\n\n')
      }, reply.delayMs ?? 0)
    })
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => {
    const a = server.address()
    r({ url: `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`, bodies, close: () => new Promise<void>((c) => server.close(() => c())) })
  }))
}

export const subtaskOf = (body: Body): string => /Your subtask \(([^)]+)\)/.exec(body.messages.find((m) => m.role === 'user')?.content ?? '')?.[1] ?? ''
export const roleOf = (body: Body): string => {
  const sys = body.messages[0]?.content ?? ''
  return sys.includes('orchestrator of a team') ? 'planner' : sys.includes('strict reviewer') ? 'judge' : sys.includes('synthesize') ? 'synth' : sys.includes('You assess whether') ? 'assess' : 'worker'
}
export const answer = (text: string, claims: unknown[]): string => `${text}\n\n\`\`\`claims\n${JSON.stringify(claims)}\n\`\`\``
export const toolMessages = (body: Body): string[] => body.messages.filter((m) => m.role === 'tool').map((m) => m.content)

export const baseConfig = (over: Partial<MultiAgentConfig> = {}): MultiAgentConfig => ({
  maxAgents: 4, maxToolRounds: 6, budgetCapUsd: 5, models: { orchestrator: 'f/o', worker: 'f/w', reflection: 'f/r', synthesizer: 'f/s' },
  reflectionPassThreshold: 3, maxRetriesPerAgent: 0, hitlTimeoutMs: 30_000, requirePermissions: true, reasoningEffort: 'off',
  onRetryExhausted: 'degrade', claimFormat: 'snippet', judgeEvidenceMode: 'excerpts', dataCollection: 'allow', ...over,
})

export interface Stack {
  svc: FsToolService
  mcp: McpServerManager
  coordinator: MultiAgentRunCoordinator
  fake: Awaited<ReturnType<typeof fakeOpenRouter>>
  events: AgentEvent[]
  workerSpecs: SandboxRunSpec[]
  sidecarSpecs: SandboxRunSpec[]
  permissionRequests: McpToolPermissionRequest[]
  /** Start a run and wait for its terminal event. */
  run(chatId: string, task: string, config: MultiAgentConfig): Promise<AgentEvent[]>
  stop(): Promise<void>
}

export async function startStack(o: {
  base: string
  home: string
  settings: () => FsAccessSettings
  route: (body: Body) => Reply
  /** Extra FsToolService options (e.g. a journal in later phases). */
  service?: Partial<FsToolServiceOptions>
  /** Answer edit / guard dialogs; default: none answered. */
  onPermission?: (r: McpToolPermissionRequest, mcp: McpServerManager) => void
  coordinator?: Partial<CoordinatorDeps>
}): Promise<Stack> {
  const policyDeps = realFsDeps({ homedir: o.home, userDataDir: join(o.base, 'ud'), credentialEntries: BASELINE_DENY_READ })
  const grants = new FsGrantStore()
  const mcp = new McpServerManager()
  const permissionRequests: McpToolPermissionRequest[] = []
  mcp.on('permissionRequest', (r: McpToolPermissionRequest) => {
    permissionRequests.push(r)
    o.onPermission?.(r, mcp)
  })
  const workerSpecs: SandboxRunSpec[] = []
  const sidecarSpecs: SandboxRunSpec[] = []
  const svc: FsToolService = new FsToolService({
    spawn: async (spec) => (workerSpecs.push(spec), srtBackend.spawnPersistent(spec)),
    sandboxReady: () => true,
    getSettings: o.settings,
    grants,
    ledger: new FsReadLedger(),
    policyDeps,
    userDataDir: join(o.base, 'ud'),
    timeouts: { default: 20_000, grep: 20_000, ready: 30_000 },
    broker: new FsAccessBroker({ policyDeps, grants, effectiveGrants: (c) => svc.effectiveGrants(c), blockedNames: () => [], addPersistentRoot: () => {} }),
    requestEditApproval: (chatId, toolName, args, actor) =>
      actor
        ? mcp.requestFsEditPermission(toolName, args, { chatId, runId: actor.runId, agentId: actor.agentId, role: actor.role, model: actor.model, requirePermissions: true, hitlTimeoutMs: actor.hitlTimeoutMs })
        : mcp.requestBuiltinPermission('fs', toolName, args, chatId),
    ...o.service,
  })
  const bridge = createWorkerFsBridge({ service: svc, authorize: (ctx) => mcp.authorizeWorkerFs(ctx) })
  const fake = await fakeOpenRouter(o.route)
  const mgr = new MultiAgentSidecarManager({ healthIntervalMs: 60_000, findPort: () => findFreePort(0) /* parallel suites race for 7823 */, spawnSidecar: async (spec) => (sidecarSpecs.push(spec), srtBackend.spawnPersistent(spec)) })
  mgr.configure({ scriptPath: SCRIPT, workspaceDir: mkdtempSync(join(tmpdir(), 'di-mafs-it-')), pythonPath: PYTHON, openRouterBaseUrl: fake.url })
  await mgr.start()
  const events: AgentEvent[] = []
  const coordinator: MultiAgentRunCoordinator = new MultiAgentRunCoordinator({
    sidecar: mgr as unknown as CoordinatorDeps['sidecar'],
    mcp,
    builtin: { getToolSchemas: () => [], call: async () => '' },
    fs: {
      available: () => svc.isAvailable(),
      context: (chatId) => ({ roots: svc.effectiveGrants(chatId).map((g) => ({ path: g.path, access: g.access })) }),
      schemas: getWorkerFsToolSchemas,
      call: bridge.call,
      cancelRun: (r) => svc.cancelRun(r),
      forgetRun: (c, r) => svc.forgetRun(c, r),
      forgetAgent: (c, r, a) => svc.forgetAgent(c, r, a),
      resolveWrites: (entries) => resolveWriteSet(entries, policyDeps),
    },
    sendEvent: (e) => {
      events.push(e)
      if (e.type === 'hitl_pause' && e.agentId === 'orchestrator') void coordinator.respondToPlan(e.runId, true)
    },
    db: { begin: () => {}, saveTrace: () => {}, saveAssistantMessage: () => {}, getRun: () => null, claimMode: () => null },
    observe: () => {},
    settings: () => ({ backendProvider: 'openrouter', openRouterApiKey: 'sk-or-test', openRouterModel: 'f/w' }),
    catalogue: async () => [],
    flushDelayMs: 5,
    ...o.coordinator,
  })
  return {
    svc, mcp, coordinator, fake, events, workerSpecs, sidecarSpecs, permissionRequests,
    async run(chatId, task, config) {
      const from = events.length
      const started = await coordinator.start({ chatId, task, config })
      if (!started.ok) throw new Error(started.reason)
      await new Promise<void>((r) => {
        const check = setInterval(() => {
          if (events.slice(from).some((e) => e.type === 'task_complete' || e.type === 'task_failed')) clearInterval(check), r()
        }, 25)
      })
      return events.slice(from)
    },
    async stop() {
      await mgr.stop()
      await svc.shutdown()
      await fake.close()
    },
  }
}
