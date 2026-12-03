/**
 * Electron-side owner of multi-agent runs (MULTI_AGENT_SPEC.html §03, §07, §08).
 *
 *  - start: resolves role models against the live OpenRouter catalogue
 *    (empty → the active OpenRouter model; unknown → the run does not start), supplies per-token
 *    pricing so the sidecar can enforce the budget cap, and passes the built-in
 *    tools (web search, when configured) plus the running MCP tool schemas a worker can
 *    actually call; servers left out are named in `excludedServers`.
 *  - events: forwarded to the renderer; worker tool pauses are executed here
 *    through McpServerManager (→ SandboxService) with the agent's identity and
 *    the run's HITL settings — the sidecar never touches a tool.
 *  - persistence: traces are buffered in memory and written in one statement
 *    at meaningful boundaries; consecutive token events are coalesced (their
 *    text is kept, per-token granularity is not — it is fully recoverable
 *    from agent_complete/task_complete).
 *  - termination: exactly once per run — final answer saved to the chat,
 *    pending approvals cancelled, run-scoped agent trust dropped.
 */
import { randomUUID } from 'crypto'
import type {
  AgentEvent,
  AgentStep,
  HitlResponse,
  MultiAgentConfig,
  MultiAgentRunRecord,
  EvidenceRecord,
  AssessAction,
  MultiAgentStartPayload,
  ResumableRun,
  RunStatus,
  StartRunResult,
} from '../../shared/types'
import { isTerminalAgentEvent } from '../../shared/agentEvents'
import { MODEL_ROLES, resolveRoleModels } from '../../shared/multiAgentModels'
import type { ModelPricing, ModelRole, OpenRouterModelInfo } from '../../shared/multiAgentModels'
import type { ContinueRunBody, RunStartRequest } from './MultiAgentSidecarManager'
import { currentDateTimeLine } from './SystemPromptService'
import { BUILTIN_SERVER, McpDeniedError, buildApprovedToolResult } from './McpServerManager'
import type { LMStudioTool, McpToolResult, MultiAgentToolContext, ToolApproval } from './McpServerManager'
import { workerSearchInfo } from './MultiAgentRunLogger'
import type { SearchRecord } from './MultiAgentRunLogger'
import { runWebSearchSnapshot } from '../../shared/webSearch'
import type { FsRunContext, ProjectContextFile } from '../../shared/fsAccess'
import type { AgentToolsSettings } from '../../shared/agentTools'
import { isWorkerFsTool, type WorkerFsCallContext, type WorkerFsResult } from './fs/workerFsTools'
import { isWorkerShellTool, type WorkerShellCallContext } from './shell/workerShellTools'

const PLANNER_FS_TOOLS: ReadonlySet<string> = new Set(['fs_list', 'fs_glob', 'fs_grep', 'fs_read'])
import { fsSchemasWithShell } from './shell/shellTools'
import type { ShellRunContext } from '../../shared/fsAccess'
import { shellToolRounds } from '../../shared/multiAgentModels'
import type { ExaSearchType, RunWebSearch, WebSearchKeys, WebSearchProvider, WorkerSearchInfo } from '../../shared/webSearch'

type TokenEvent = Extract<AgentEvent, { type: 'agent_token' | 'agent_reasoning' | 'synthesis_token' | 'plan_reasoning' }>

/** Stored token/reasoning events are coalesced per agent and attempt into one per window. */
export const COALESCE_WINDOW_MS = 250

/** ChatService's OpenRouter tool-result limit; workers always run on OpenRouter. */
export const TOOL_RESULT_MAX_CHARS = 50_000
// Same set ChatService strips: fetched pages can contain literal EOS tokens that end a generation early.
const EOS_TOKENS_RE = /<\|(?:endoftext|im_end|eot_id|end)\|>/gi

/** A tool result as single chat would send it: EOS tokens removed, then capped at 50K chars. */
export function sanitizeToolResult(text: string): string {
  const clean = text.replace(EOS_TOKENS_RE, '')
  return clean.length > TOOL_RESULT_MAX_CHARS
    ? clean.slice(0, TOOL_RESULT_MAX_CHARS) + `\n\n[Result truncated at ${TOOL_RESULT_MAX_CHARS.toLocaleString('en-US')} chars to fit provider limit.]`
    : clean
}

export interface BuiltinCallContext {
  runId: string
  chatId: string
  agentId: string
  attempt?: number
  toolRound?: number
  callId?: string
  record: (record: unknown) => void
  /** Provider and depth pinned at run start: a change in Settings mid-run applies to the next run. */
  searchSettings?: SearchPin
}

/** The saved provider and Exa type a run started with (no keys). */
export interface SearchPin {
  webSearchProvider?: WebSearchProvider
  exaSearchType?: ExaSearchType
}

export interface CoordinatorDeps {
  sidecar: {
    on(event: 'event', listener: (event: AgentEvent) => void): unknown
    on(event: 'runStarted', listener: (info: { runId: string; chatId: string }) => void): unknown
    on(event: 'runContinued', listener: (info: { runId: string; chatId: string }) => void): unknown
    on(event: 'obsRecord', listener: (info: { runId: string; chatId: string; record: unknown }) => void): unknown
    startRun(request: RunStartRequest): Promise<StartRunResult>
    respondHitl(response: HitlResponse): Promise<void>
    abortRun(runId: string): Promise<void>
    quickPlan(runId: string): Promise<void>
    isAwaitingPlanApproval(runId: string): boolean
    // Spec B Phase 5
    listResumable(): Promise<ResumableRun[]>
    continueRun(runId: string, chatId: string, body: ContinueRunBody): Promise<StartRunResult>
    discardRun(runId: string): Promise<void>
    lockStep(runId: string, stepId: string, locked: boolean): Promise<void>
    getEvidence(runId: string, agentId: string, callId: string): Promise<EvidenceRecord | null>
    isAwaitingAssess(runId: string): boolean
    steer(runId: string, agentId: string, message: string): Promise<void>
  }
  mcp: {
    /** Running MCP schemas a worker can actually call (see multiAgentExclusionReason). */
    getToolSchemasForMultiAgent(): LMStudioTool[]
    getMultiAgentExclusions(): { server: string; reason: string }[]
    callToolForMultiAgent(
      serverName: string,
      toolName: string,
      args: Record<string, unknown>,
      ctx: MultiAgentToolContext
    ): Promise<McpToolResult>
    callBuiltinForMultiAgent(
      toolName: string,
      args: Record<string, unknown>,
      ctx: MultiAgentToolContext,
      run: () => Promise<string>
    ): Promise<McpToolResult>
    clearRunTrust(runId: string): void
    cancelRunPermissions(runId: string): void
  }
  /** Electron-side tools workers may call (server "builtin"), e.g. web search when configured. */
  builtin: {
    getToolSchemas(): LMStudioTool[]
    /** ctx: which run, agent and tool round the call belongs to; `record` appends a call record to the run log. */
    call(toolName: string, args: Record<string, unknown>, ctx?: BuiltinCallContext): Promise<string>
    /** builtin__web_fetch (agent parity part 2, 3.3): offered only while agentTools().webFetch is on. */
    webFetchTool?: LMStudioTool
    /** Abort: the run's in-flight built-in calls (web_fetch) end now. */
    cancelRun?(runId: string): void
    /** Run finished: cancel and drop its per-run state (web_fetch caps). */
    forgetRun?(runId: string): void
  }
  /** Multi-agent file access (specs/multi-agent-file-system-access.md): absent or unavailable, runs are exactly as before. */
  fs?: {
    /** File access enabled in Settings and the sandbox ready. */
    available(): boolean
    /** The chat's effective grants at run start (persistent roots ∪ chat grants). */
    context(chatId: string): FsRunContext
    schemas(): LMStudioTool[]
    call(toolName: string, args: Record<string, unknown>, ctx: WorkerFsCallContext): Promise<WorkerFsResult>
    cancelRun(runId: string): void
    forgetRun(chatId: string, runId: string): void
    forgetAgent(chatId: string, runId: string, agentId: string): void
    /** A step's declared write set as real paths; unresolvable entries dropped (pathPolicy.resolveWriteSet). */
    resolveWrites?(entries: string[]): string[]
    /** "Files changed in this run: …" from the change journal ('' when nothing changed); appended to the saved answer. */
    changedFilesBlock?(chatId: string, runId: string): string
    /** Project instructions (CLAUDE.md, else AGENTS.md) of the chat's granted roots (agent parity part 2, 3.2). */
    projectContext?(chatId: string): Promise<ProjectContextFile[]>
  }
  /**
   * The agent shell (specs/agent-shell-and-parity.md 3.4): absent, or no schemas (the setting off or its backend not
   * ready), and runs are exactly as before. One shell per agent, ended at the agent's end and with the run.
   */
  shell?: {
    schemas(): LMStudioTool[]
    call(toolName: string, args: Record<string, unknown>, ctx: WorkerShellCallContext): Promise<{ approved: boolean; text: string; isError?: true; wrote?: true }>
    endAgent(runId: string, agentId: string): Promise<void> | void
    endRun(runId: string): Promise<void> | void
    /** The run's shell context for the sidecar (prompt wording); the round limit is added here (D10). */
    context(chatId: string): Omit<ShellRunContext, 'maxToolRounds'>
  }
  /** Agent tool settings, read when a run starts. Absent: project instructions and web_fetch are off. */
  agentTools?(): AgentToolsSettings
  /** Push to the renderer (MULTI_AGENT_EVENT). */
  sendEvent(event: AgentEvent): void
  db: {
    begin(chatId: string, run: { runId: string; task: string; config: MultiAgentConfig }): void
    saveTrace(chatId: string, trace: AgentEvent[], status: RunStatus, steps?: AgentStep[]): void
    saveAssistantMessage(chatId: string, id: string, content: string): void
    getRun(chatId: string, runId?: string): MultiAgentRunRecord | null
    /** Mode lock: refusal message when the chat is a regular chat with messages, else null. */
    claimMode(chatId: string): string | null
  }
  observe(chatId: string, event: AgentEvent): void
  /** Per-run call logs (observability spec). Decided once per run at start; a failure here never reaches the run. */
  runLog?: {
    enabled(): boolean
    begin(run: { runId: string; chatId: string; task: string; config: MultiAgentConfig }): void
    record(runId: string, record: unknown): void
  }
  settings(): { backendProvider: string; openRouterApiKey: string; openRouterModel: string }
  /** Web search settings, read when a run starts or continues for its provider snapshot (absent: no snapshot). */
  webSearchSettings?(): WebSearchKeys & { exaSearchType?: ExaSearchType }
  catalogue(apiKey: string): Promise<OpenRouterModelInfo[]>
  flushDelayMs?: number
}

interface RunContext {
  runId: string
  chatId: string
  config: MultiAgentConfig
  trace: AgentEvent[]
  pendingTokens: Map<string, TokenEvent>
  steps?: AgentStep[]
  openPauses: number
  flushTimer: ReturnType<typeof setTimeout> | null
  search?: RunSearch
  /** callId → its search_call record summarised, until the sidecar's tool_done for it arrives. */
  searches: Map<string, WorkerSearchInfo>
  /** stepId → its declared write set, resolved (multi-agent file access spec 3.5). No entry: read-only. */
  writes: Map<string, string[]>
  /** Agent shell (3.4): each step's shell access, declared or derived from its writes. */
  shellAccess?: Map<string, 'none' | 'read' | 'write'>
  /** callId → a worker file call's path and counts, until the sidecar's tool_done for it arrives (the agent view's pill). */
  fsCalls?: Map<string, { path: string; added?: number; removed?: number }>
}

interface RunSearch { pin: SearchPin; snapshot: RunWebSearch | null }

export class MultiAgentRunCoordinator {
  private readonly runs = new Map<string, RunContext>()
  /** chatId → config and task for a run whose id the sidecar has not assigned yet. */
  private readonly starting = new Map<string, { config: MultiAgentConfig; task: string; observe: boolean; search?: RunSearch }>()
  /** runId → the saved trace a resumed or re-run run continues (spec B Phase 5). */
  private readonly continuing = new Map<string, { config: MultiAgentConfig; trace: AgentEvent[]; steps: AgentStep[]; search?: RunSearch }>()
  private readonly flushDelayMs: number

  constructor(private readonly deps: CoordinatorDeps) {
    this.flushDelayMs = deps.flushDelayMs ?? 500
    // runStarted is emitted synchronously inside startRun, before any event
    // can stream — so a run's context always exists before its first event.
    deps.sidecar.on('runStarted', ({ runId, chatId }) => {
      const pending = this.starting.get(chatId)
      if (!pending) return
      const { config, task, observe, search } = pending
      this.starting.delete(chatId)
      this.runs.set(runId, {
        runId, chatId, config, trace: [], pendingTokens: new Map(), openPauses: 0, flushTimer: null, search, searches: new Map(), writes: new Map(),
      })
      deps.db.begin(chatId, { runId, task, config })
      if (observe) this.guard(() => deps.runLog?.begin({ runId, chatId, task, config }))
    })
    deps.sidecar.on('runContinued', ({ runId, chatId }) => {
      const saved = this.continuing.get(runId)
      if (!saved) return
      this.continuing.delete(runId)
      // The same run row: its trace grows from where it stopped; no new history entry.
      const run: RunContext = { runId, chatId, config: saved.config, trace: saved.trace, steps: saved.steps, pendingTokens: new Map(), openPauses: 0, flushTimer: null, search: saved.search, searches: new Map(), writes: new Map() }
      this.noteWrites(run, saved.steps) // a resumed or re-run run edits only what its approved plan declared
      this.runs.set(runId, run)
    })
    deps.sidecar.on('event', (event) => this.onEvent(event))
    deps.sidecar.on('obsRecord', ({ runId, record }) => this.guard(() => deps.runLog?.record(runId, record)))
  }

  async start(payload: MultiAgentStartPayload): Promise<StartRunResult> {
    const { backendProvider, openRouterApiKey, openRouterModel } = this.deps.settings()
    if (backendProvider !== 'openrouter') {
      return { ok: false, reason: 'Multi-agent mode requires the OpenRouter backend (Settings → Provider)' }
    }
    if (!openRouterApiKey) {
      return { ok: false, reason: 'OpenRouter API key is not configured — add it in Settings → Provider' }
    }
    if ([...this.runs.values()].some((r) => r.chatId === payload.chatId) || this.starting.has(payload.chatId)) {
      return { ok: false, reason: 'A multi-agent run is already in progress for this chat' }
    }
    const modeError = this.deps.db.claimMode(payload.chatId)
    if (modeError) return { ok: false, reason: modeError }

    let catalogue: OpenRouterModelInfo[] = []
    try {
      catalogue = await this.deps.catalogue(openRouterApiKey)
    } catch (err) {
      console.warn('[MultiAgent] catalogue unavailable — using configured model ids as-is:', err)
    }
    const known = new Map(catalogue.map((m) => [m.id, m]))
    const catalogueChecked = known.size > 0
    const resolved = resolveRoleModels(payload.config.models, openRouterModel, catalogueChecked ? new Set(known.keys()) : null)
    // No silent swap: a configured model the catalogue does not list stops the run.
    const notListed = MODEL_ROLES.filter((role) => resolved[role].source === 'missing')
    if (notListed.length) {
      const which = notListed.map((role) => `${role} model "${resolved[role].model}"`).join(', ')
      return { ok: false, reason: `Not in the OpenRouter catalogue: ${which} — choose another in Settings → Multi-Agent` }
    }
    const models = Object.fromEntries(MODEL_ROLES.map((role) => [role, resolved[role].model])) as MultiAgentConfig['models']
    // Optional escalation model (spec A Phase 5): checked like a role model, priced, and sent only when set.
    const escalation = payload.config.models.escalation?.trim()
    if (escalation) {
      if (catalogueChecked && !known.has(escalation)) {
        return { ok: false, reason: `Not in the OpenRouter catalogue: escalation model "${escalation}" — choose another in Settings → Multi-Agent` }
      }
      models.escalation = escalation
    }
    // Spec B 7f: the assess model (default: the reflection model in the sidecar), checked and priced the same way.
    const assess = payload.config.models.assess?.trim()
    if (assess) {
      if (catalogueChecked && !known.has(assess)) {
        return { ok: false, reason: `Not in the OpenRouter catalogue: assess model "${assess}" — choose another in Settings → Multi-Agent` }
      }
      models.assess = assess
    }
    const missing = MODEL_ROLES.filter((role) => !models[role])
    if (missing.length) {
      return { ok: false, reason: `No OpenRouter model for: ${missing.join(', ')} — choose one in Settings` }
    }
    if (!catalogueChecked) console.warn('[MultiAgent] catalogue unavailable — configured model ids are used unverified')

    const pricing: Record<string, ModelPricing> = {}
    for (const model of new Set(Object.values(models))) {
      const info = known.get(model)
      if (info?.promptPrice != null && info.completionPrice != null) {
        pricing[model] = { prompt: info.promptPrice, completion: info.completionPrice, contextLength: info.contextLength }
      }
    }

    const config: MultiAgentConfig = { ...payload.config, models }
    const observe = this.guard(() => this.deps.runLog?.enabled()) ?? false
    const excludedServers = this.deps.mcp.getMultiAgentExclusions()
    // File tools are offered only while file access is on and the sandbox is ready; otherwise the request is as before (R1).
    const fs = this.deps.fs?.available() ? this.deps.fs.context(payload.chatId) : null
    this.starting.set(payload.chatId, { config, task: payload.task, observe, search: this.searchSnapshot() })
    // The shell rides on file access (RunRequest.fs.shell): without it, no shell tool and no shell context.
    const shellTools = fs ? this.shellTools() : []
    const fsShell = shellTools.length && this.deps.shell ? { shell: { ...this.deps.shell.context(payload.chatId), maxToolRounds: shellToolRounds(config.maxToolRounds) } } : {}
    try {
      const projectContext = fs ? await this.projectContext(payload.chatId) : []
      const result = await this.deps.sidecar.startRun({
        chatId: payload.chatId,
        task: payload.task,
        config,
        tools: [...this.deps.builtin.getToolSchemas(), ...this.webFetchTools(), ...(fs ? (shellTools.length ? fsSchemasWithShell(this.deps.fs!.schemas(), 'worker') : this.deps.fs!.schemas()) : []), ...shellTools, ...this.deps.mcp.getToolSchemasForMultiAgent()].map((tool) => ({
          name: tool.function.name,
          description: tool.function.description,
          parameters: tool.function.parameters as unknown as Record<string, unknown>,
        })),
        openRouterApiKey,
        pricing,
        noReasoning: [...new Set(Object.values(models))].filter((m) => known.get(m)?.supportsReasoning === false),
        modelSources: Object.fromEntries(MODEL_ROLES.map((role) => [role, resolved[role].source])) as Record<ModelRole, 'saved' | 'default' | 'active'>,
        catalogueChecked,
        observe,
        currentDateTime: currentDateTimeLine(),
        excludedServers,
        ...(fs ? { fs: { ...fs, ...(projectContext.length ? { projectContext } : {}), ...fsShell } } : {}),
      })
      if (!result.ok) return result
      // runStarted fired inside startRun, so this run is already in the history.
      const runIds = this.deps.db.getRun(payload.chatId)?.runIds
      return { ...result, config, ...(excludedServers.length ? { excludedServers } : {}), ...(this.deps.runLog ? { recorded: observe } : {}), ...(runIds ? { runIds } : {}) }
    } finally {
      this.starting.delete(payload.chatId)
    }
  }

  /** Renderer-owned pre-flight answer. Tool pauses can never be answered from the renderer. Spec B 7d: an approval
   *  may carry the plan as the user edited it; the sidecar validates it like the planner's. */
  async respondToPlan(runId: string, approved: boolean, steps?: AgentStep[]): Promise<void> {
    if (!this.deps.sidecar.isAwaitingPlanApproval(runId)) {
      throw new Error('This run is not waiting for plan approval')
    }
    await this.deps.sidecar.respondHitl({ runId, agentId: 'orchestrator', approved, ...(approved && steps ? { result: JSON.stringify({ steps }) } : {}) })
  }

  /** Spec B 7d: steer a running agent (delivered at its next round). */
  steer(runId: string, agentId: string, message: string): Promise<void> {
    if (!this.runs.has(runId)) return Promise.reject(new Error('No such live run'))
    return this.deps.sidecar.steer(runId, agentId, message.trim())
  }

  abort(runId: string): Promise<void> {
    this.deps.fs?.cancelRun(runId)
    this.endShells(runId)
    this.guard(() => this.deps.builtin.cancelRun?.(runId))
    return this.deps.sidecar.abortRun(runId)
  }

  /** Spec B 7b: answer the assess pause (Run follow-up, possibly with edited steps / Finish now / an ask_user reply). */
  async respondAssess(runId: string, action: AssessAction): Promise<void> {
    if (!this.deps.sidecar.isAwaitingAssess(runId)) throw new Error('This run is not waiting for an assess decision')
    const reply = action.kind === 'finish' ? { approved: false, result: '' }
      : action.kind === 'answer' ? { approved: true, result: action.answer }
      : { approved: true, result: action.steps?.length ? JSON.stringify(action.steps) : '' }
    await this.deps.sidecar.respondHitl({ runId, agentId: 'assess', ...reply })
  }

  /** Slow-plan escape hatch: stop the orchestrator; its fallback plan still goes through approval. */
  quickPlan(runId: string): Promise<void> {
    if (!this.runs.has(runId)) return Promise.reject(new Error('No such live run'))
    return this.deps.sidecar.quickPlan(runId)
  }

  // ── Resume, re-run and lock (spec B Phase 5) ─────────────────────────────

  /** Runs a sidecar restart interrupted that this app still has a chat for. */
  async resumable(): Promise<ResumableRun[]> {
    const runs = await this.deps.sidecar.listResumable()
    return runs.filter((r) => this.deps.db.getRun(r.chatId, r.runId) !== null && !this.runs.has(r.runId))
  }

  resume(runId: string, chatId: string, config: MultiAgentConfig): Promise<StartRunResult> {
    return this.continueSaved(runId, chatId, config, {})
  }

  rerunStep(runId: string, chatId: string, stepId: string, config: MultiAgentConfig, options: { model?: string; withDependents?: boolean }): Promise<StartRunResult> {
    return this.continueSaved(runId, chatId, config, { stepId, ...(options.model ? { model: options.model } : {}), withDependents: options.withDependents === true })
  }

  discard(runId: string): Promise<void> {
    return this.deps.sidecar.discardRun(runId)
  }

  /** A live run announces the lock itself (step_locked); a finished one gets it recorded here, after its last event.
   *  Unused by UI since rectification R3; kept so old runs' locks and step_locked events still load. */
  async lockStep(runId: string, stepId: string, locked: boolean, chatId?: string): Promise<void> {
    await this.deps.sidecar.lockStep(runId, stepId, locked)
    if (this.runs.has(runId) || !chatId) return
    const saved = this.deps.db.getRun(chatId, runId)
    if (!saved || (saved.runIds && saved.runIds.at(-1) !== runId)) return
    const seq = saved.executionTrace.reduce((max, e) => Math.max(max, e.seq), 0) + 1
    const event = { runId, seq, ts: Date.now(), type: 'step_locked' as const, agentId: stepId, locked }
    this.deps.db.saveTrace(chatId, [...saved.executionTrace, event], saved.runStatus, saved.agentGraph)
    this.deps.sendEvent(event)
  }

  /** Spec B 7a: a cited tool result for the evidence drawer (lazy). */
  getEvidence(runId: string, agentId: string, callId: string): Promise<EvidenceRecord | null> {
    return this.deps.sidecar.getEvidence(runId, agentId, callId)
  }

  private async continueSaved(runId: string, chatId: string, config: MultiAgentConfig, rest: Omit<ContinueRunBody, 'openRouterApiKey' | 'lastSeq'>): Promise<StartRunResult> {
    const { openRouterApiKey } = this.deps.settings()
    if (!openRouterApiKey) return { ok: false, reason: 'OpenRouter API key is not configured — add it in Settings → Provider' }
    if ([...this.runs.values()].some((r) => r.chatId === chatId)) return { ok: false, reason: 'A multi-agent run is already in progress for this chat' }
    const saved = this.deps.db.getRun(chatId, runId)
    if (!saved) return { ok: false, reason: 'No saved run to continue' }
    // The trace is saved to the chat's latest run row, so only that run can continue.
    if (saved.runIds && saved.runIds.at(-1) !== runId) return { ok: false, reason: 'Only the latest run of a chat can be resumed or re-run' }
    const lastSeq = saved.executionTrace.reduce((max, e) => Math.max(max, e.seq), 0)
    this.continuing.set(runId, { config, trace: [...saved.executionTrace], steps: saved.agentGraph, search: this.searchSnapshot() })
    const result = await this.deps.sidecar.continueRun(runId, chatId, { openRouterApiKey, lastSeq, ...rest })
    if (!result.ok) this.continuing.delete(runId)
    return result
  }

  /** The chat's live run, else its latest saved one; `runId` picks a specific (earlier) run. */
  getRun(chatId: string, runId?: string): MultiAgentRunRecord | null {
    const live = [...this.runs.values()].find((r) => r.chatId === chatId)
    if (live && (runId === undefined || runId === live.runId)) {
      const saved = this.deps.db.getRun(chatId, live.runId)
      return {
        mode: 'multi-agent', runStatus: this.status(live), agentGraph: live.steps ?? [], executionTrace: this.snapshot(live),
        ...(saved?.runIds ? { runId: live.runId, runIds: saved.runIds } : {}),
      }
    }
    return runId === undefined ? this.deps.db.getRun(chatId) : this.deps.db.getRun(chatId, runId)
  }

  /** Ids of runs still in flight — e.g. to warn before quitting. */
  activeRunIds(): string[] {
    return [...this.runs.keys()]
  }

  // ── Event handling ──────────────────────────────────────────────────────

  private onEvent(sidecarEvent: AgentEvent): void {
    const run = this.runs.get(sidecarEvent.runId)
    if (!run) return
    const event = this.withSearch(run, sidecarEvent)
    this.deps.sendEvent(event)

    if (event.type === 'agent_token' || event.type === 'agent_reasoning' || event.type === 'synthesis_token' || event.type === 'plan_reasoning') {
      const key = event.type === 'synthesis_token' || event.type === 'plan_reasoning' ? event.type : `${event.type}:${event.agentId}:${event.attempt ?? 0}`
      const pending = run.pendingTokens.get(key)
      if (pending && event.ts - pending.ts < COALESCE_WINDOW_MS) {
        run.pendingTokens.set(key, { ...pending, token: pending.token + event.token })
      } else {
        if (pending) this.record(run, pending)
        run.pendingTokens.set(key, event)
      }
      return
    }

    this.flushTokens(run)
    this.record(run, event)
    if (event.type === 'orchestrator_plan') run.steps = event.steps
    if (event.type === 'wave_start') run.steps = [...(run.steps ?? []), ...event.steps]
    if (event.type === 'orchestrator_plan' || event.type === 'wave_start') this.noteWrites(run, event.steps)
    // A step that runs again starts with an empty read ledger: its earlier reads may be stale (spec 3.2).
    if (event.type === 'rerun_start') for (const id of event.steps) { this.deps.fs?.forgetAgent(run.chatId, run.runId, id); this.endShell(run.runId, id) }
    if (event.type === 'run_resumed') {
      for (const s of run.steps ?? []) if (!event.finishedSteps.includes(s.id)) { this.deps.fs?.forgetAgent(run.chatId, run.runId, s.id); this.endShell(run.runId, s.id) }
    }
    if (event.type === 'agent_complete' || event.type === 'agent_failed') this.endShell(run.runId, event.agentId)
    if (event.type === 'hitl_pause') run.openPauses++
    if (event.type === 'hitl_resume') run.openPauses = Math.max(0, run.openPauses - 1)

    if (event.type === 'hitl_pause' && event.serverName !== 'multi-agent') {
      void this.proxyToolCall(run, event)
    }

    if (isTerminalAgentEvent(event)) {
      this.finish(run, event)
      return
    }
    // Pauses and the plan must be durable immediately; the rest is debounced.
    if (event.type === 'hitl_pause' || event.type === 'orchestrator_plan') this.flush(run)
    else this.scheduleFlush(run)
  }

  /** The provider snapshot on run_config, and a worker search's record summary on its tool_done (spec search-selector §4). */
  private withSearch(run: RunContext, event: AgentEvent): AgentEvent {
    if (event.type === 'run_config' && run.search) return { ...event, webSearch: run.search.snapshot }
    if (event.type === 'tool_done') {
      const search = run.searches.get(event.callId)
      if (search) {
        run.searches.delete(event.callId)
        return { ...event, search }
      }
      const fs = run.fsCalls?.get(event.callId)
      if (fs) {
        run.fsCalls!.delete(event.callId)
        return { ...event, fs }
      }
    }
    return event
  }

  /** builtin__web_fetch when the setting is on and the tool is wired; nothing otherwise (the request is as before). */
  private shellTools(): LMStudioTool[] {
    return this.guard(() => this.deps.shell?.schemas()) ?? []
  }

  /** An agent's shell ends with the agent (finished, failed, or about to run again); a failure here never fails a run. */
  private endShell(runId: string, agentId: string): void {
    void Promise.resolve(this.guard(() => this.deps.shell?.endAgent(runId, agentId))).catch((e) => console.warn('[MultiAgent] shell end failed:', e))
  }

  private endShells(runId: string): void {
    void Promise.resolve(this.guard(() => this.deps.shell?.endRun(runId))).catch((e) => console.warn('[MultiAgent] shell end failed:', e))
  }

  private webFetchTools(): LMStudioTool[] {
    const tool = this.deps.builtin.webFetchTool
    return tool && (this.guard(() => this.deps.agentTools?.().webFetch) ?? false) ? [tool] : []
  }

  /** Project instructions for a run start: none when the setting is off or unwired; a failed load adds nothing. */
  private async projectContext(chatId: string): Promise<ProjectContextFile[]> {
    if (!this.deps.fs?.projectContext || !(this.guard(() => this.deps.agentTools?.().projectContext) ?? false)) return []
    try {
      return await this.deps.fs.projectContext(chatId)
    } catch (err) {
      console.warn('[MultiAgent] project instructions not loaded:', (err as Error).message)
      return []
    }
  }

  private searchSnapshot(): RunSearch | undefined {
    const s = this.guard(() => this.deps.webSearchSettings?.())
    if (!s) return undefined
    return { pin: { webSearchProvider: s.webSearchProvider, exaSearchType: s.exaSearchType }, snapshot: runWebSearchSnapshot(s) }
  }

  /** The steps' declared write sets, resolved to real paths; a step without one is read-only (spec 3.5). */
  private noteWrites(run: RunContext, steps: AgentStep[]): void {
    for (const s of steps) {
      run.shellAccess = run.shellAccess ?? new Map()
      run.shellAccess.set(s.id, s.shell ?? (s.writes?.length ? 'write' : 'read'))
      const writes = s.writes?.length && this.deps.fs?.resolveWrites ? this.deps.fs.resolveWrites(s.writes) : []
      if (writes.length) run.writes.set(s.id, writes)
      else run.writes.delete(s.id)
    }
  }

  private record(run: RunContext, event: AgentEvent): void {
    run.trace.push(event)
    this.guard(() => this.deps.observe(run.chatId, event))
  }

  /** Observability calls: a logger failure must never fail a run. */
  private guard<T>(fn: () => T): T | undefined {
    try {
      return fn()
    } catch (err) {
      console.warn('[MultiAgent] observability failed:', err)
      return undefined
    }
  }

  private flushTokens(run: RunContext): void {
    for (const token of run.pendingTokens.values()) this.record(run, token)
    run.pendingTokens.clear()
  }

  private snapshot(run: RunContext): AgentEvent[] {
    return [...run.trace, ...run.pendingTokens.values()].sort((a, b) => a.seq - b.seq)
  }

  private status(run: RunContext): RunStatus {
    const last = run.trace.at(-1)
    if (last?.type === 'task_complete') return 'completed'
    if (last?.type === 'task_failed') return 'failed'
    return run.openPauses > 0 ? 'paused_hitl' : 'running'
  }

  private scheduleFlush(run: RunContext): void {
    if (run.flushTimer) return
    run.flushTimer = setTimeout(() => {
      run.flushTimer = null
      this.flush(run)
    }, this.flushDelayMs)
    run.flushTimer.unref?.()
  }

  private flush(run: RunContext): void {
    if (run.flushTimer) clearTimeout(run.flushTimer)
    run.flushTimer = null
    try {
      this.deps.db.saveTrace(run.chatId, this.snapshot(run), this.status(run), run.steps)
    } catch (err) {
      console.warn('[MultiAgent] trace persistence failed:', err)
    }
  }

  private async proxyToolCall(run: RunContext, pause: Extract<AgentEvent, { type: 'hitl_pause' }>): Promise<void> {
    const started = Date.now()
    // Spec A Phase 9: how the call was approved, the person's wait, and the rest of the time (the tool itself).
    const timing = (approval: ToolApproval | undefined): Pick<HitlResponse, 'approvalMode' | 'waitMs' | 'toolMs'> =>
      approval ? { approvalMode: approval.mode, waitMs: approval.waitMs, toolMs: Math.max(0, Date.now() - started - approval.waitMs) } : {}
    const reply = (approved: boolean, result: string, approval?: ToolApproval, toolError?: boolean, wrote?: boolean): Promise<void> =>
      this.deps.sidecar
        .respondHitl({ runId: run.runId, agentId: pause.agentId, approved, result, ...(toolError ? { toolError: true } : {}), ...(wrote ? { wrote: true } : {}), ...timing(approval) })
        .catch((err) => console.warn(`[MultiAgent] ${pause.agentId} moved on before its tool result arrived:`, err))
    const ctx: MultiAgentToolContext = {
      chatId: run.chatId,
      runId: run.runId,
      agentId: pause.agentId,
      role: pause.role,
      model: pause.model ?? '',
      requirePermissions: run.config.requirePermissions,
      hitlTimeoutMs: run.config.hitlTimeoutMs,
    }
    // R12 (specs/agent-harness-reliability.md 5.9): the planner reads before it plans; nothing else runs for it.
    if (pause.agentId === 'planner' && !(pause.serverName === 'builtin' && PLANNER_FS_TOOLS.has(pause.toolName))) {
      await reply(false, 'The planner may only list, search and read files.')
      return
    }
    try {
      if (this.deps.shell && isWorkerShellTool(pause.serverName, pause.toolName)) {
        const access = run.shellAccess?.get(pause.agentId) ?? 'read'
        if (access === 'none') { await reply(false, 'This step has no shell.'); return }
        const r = await this.deps.shell.call(pause.toolName, pause.args, { ...ctx, writes: access === 'write' ? run.writes.get(pause.agentId) ?? [] : [], ...(pause.callId ? { callId: pause.callId } : {}) })
        await reply(r.approved, sanitizeToolResult(r.text), undefined, r.isError, r.wrote)
        return
      }
      if (this.deps.fs && isWorkerFsTool(pause.serverName, pause.toolName)) {
        const r = await this.deps.fs.call(pause.toolName, pause.args, { ...ctx, writes: run.writes.get(pause.agentId) ?? [] })
        if (pause.callId && typeof pause.args.path === 'string') {
          run.fsCalls = run.fsCalls ?? new Map()
          run.fsCalls.set(pause.callId, { path: pause.args.path, ...(r.added !== undefined ? { added: r.added, removed: r.removed ?? 0 } : {}) })
        }
        await reply(true, sanitizeToolResult(r.text), r.approval, r.toolError)
        return
      }
      const result = pause.serverName === BUILTIN_SERVER
        ? await this.deps.mcp.callBuiltinForMultiAgent(pause.toolName, pause.args, ctx, () => this.deps.builtin.call(pause.toolName, pause.args, {
            runId: run.runId, chatId: run.chatId, agentId: pause.agentId,
            ...(pause.attempt !== undefined ? { attempt: pause.attempt } : {}),
            ...(pause.toolRound !== undefined ? { toolRound: pause.toolRound } : {}),
            ...(pause.callId !== undefined ? { callId: pause.callId } : {}),
            ...(run.search ? { searchSettings: run.search.pin } : {}),
            record: (record) => {
              const { kind, callId } = record as Partial<SearchRecord>
              if (kind === 'search_call' && callId) this.guard(() => run.searches.set(callId, workerSearchInfo(record as SearchRecord)))
              this.guard(() => this.deps.runLog?.record(run.runId, record))
            },
          }))
        : await this.deps.mcp.callToolForMultiAgent(pause.serverName, pause.toolName, pause.args, ctx)
      await reply(true, sanitizeToolResult(buildApprovedToolResult(result.text, result.userNote)), result.approval)
    } catch (err) {
      const reason =
        err instanceof McpDeniedError
          ? err.userNote || 'denied by user'
          : err instanceof Error ? err.message : 'MCP tool execution failed'
      await reply(false, reason, err instanceof McpDeniedError ? err.approval : undefined)
    }
  }

  private finish(run: RunContext, terminal: Extract<AgentEvent, { type: 'task_complete' | 'task_failed' }>): void {
    this.flush(run)
    this.runs.delete(run.runId)
    this.deps.mcp.cancelRunPermissions(run.runId)
    this.deps.fs?.cancelRun(run.runId)
    this.deps.fs?.forgetRun(run.chatId, run.runId)
    this.guard(() => this.deps.builtin.forgetRun?.(run.runId))
    this.endShells(run.runId)
    this.deps.mcp.clearRunTrust(run.runId)
    try {
      const files = this.guard(() => this.deps.fs?.changedFilesBlock?.(run.chatId, run.runId)) ?? ''
      this.deps.db.saveAssistantMessage(run.chatId, randomUUID(), files ? `${this.finalMessage(run, terminal)}\n\n${files}` : this.finalMessage(run, terminal))
    } catch (err) {
      console.warn('[MultiAgent] could not save the final message:', err)
    }
  }

  private finalMessage(run: RunContext, terminal: Extract<AgentEvent, { type: 'task_complete' | 'task_failed' }>): string {
    if (terminal.type === 'task_complete') {
      if (!terminal.truncated) return terminal.finalOutput
      const why = terminal.truncated === 'budget' ? 'the run budget cap' : "the synthesizer model's context window"
      return `${terminal.finalOutput}\n\n_Cut off: the final answer reached ${why}._`
    }
    const outputs = new Map<string, string>()
    for (const e of run.trace) if (e.type === 'agent_complete') outputs.set(e.agentId, e.output)
    const partial = [...outputs].map(([id, text]) => `**[${id}]** ${text}`).join('\n\n')
    return `**Multi-agent run failed:** ${terminal.reason}` + (partial ? `\n\nPartial results:\n\n${partial}` : '')
  }
}
