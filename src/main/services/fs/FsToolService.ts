// FsToolService — owns the sandboxed fs worker (spec 2.5) and applies the
// main-process layer of the path policy per chat before every call.
//
// One worker, lazily started, one operation at a time, per-call timeout (grep
// longer). Calls wait in a fair queue: one FIFO per scope (a chat, or one agent
// of a multi-agent run), served least-served first, so one agent's burst cannot
// starve the others; single chat has one scope and gets a plain FIFO.
// A timeout or abort kills the worker; the next call starts a fresh one. The
// worker's policy is the union of every chat's grants; when that union (or the
// blocked-name list) changes, the next call restarts the worker with the new
// policy. Fail closed: no sandbox → no file access.

import { existsSync, mkdirSync } from 'fs'
import { dirname, join, resolve, sep } from 'path'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import { quote } from 'shell-quote'
import type { SandboxRunSpec } from '../sandbox/types'
import { memoryWatch, killProcessTree } from '../sandbox/ResourceGovernor'
import type { FsAccessAgent, FsAccessSettings } from '../../../shared/fsAccess'
import { resolveTarget, checkAccess, mergeGrants, isInside, type FsGrant, type FsPolicyDeps } from './pathPolicy'
import type { FsGrantStore } from './FsGrantStore'
import type { FsReadLedger } from './FsReadLedger'
import { moveDestination, type FsOpResult } from './fsOps'
import { FS_TOOLS, FS_REQUEST_TOOL } from './fsToolSchemas'
import type { LMStudioTool, ToolApproval } from '../McpServerManager'
import type { FsChangeJournal } from './FsChangeJournal'

const fmtBytes = (n: number): string => (n < 1024 * 1024 ? `${n} B` : `${Math.round(n / 1024 / 1024)} MB`)

export type FsOp = 'read' | 'list' | 'glob' | 'grep' | 'edit' | 'write' | 'move' | 'delete' | 'restore'
const WRITE_OPS: ReadonlySet<FsOp> = new Set(['edit', 'write', 'move', 'delete'])
/** The argument(s) naming the file(s) an op touches: a move checks and journals both ends (H10). */
const pathKeys = (op: FsOp): string[] => (op === 'move' ? ['from', 'to'] : ['path'])

export const FS_UNAVAILABLE = 'File access is unavailable: the tool sandbox is not running.'
const FS_DISABLED = 'File access is turned off in Settings → File System Access.'
const CANCELLED = 'The operation was cancelled.'
const CAP_REACHED = 'File tool limit reached for this step. Write your findings now.'
/** Per (runId, agentId) and per run, every file tool call counted (spec 3.3); attempts share them. */
export const MAX_FS_CALLS_PER_AGENT = 80
export const MAX_FS_CALLS_PER_RUN = 400
/** web_fetch caps for multi-agent workers (specs/agent-parity-part-2.md 3.3), beside the file caps. */
export const MAX_FETCH_CALLS_PER_AGENT = 30
export const MAX_FETCH_CALLS_PER_RUN = 120
export const FETCH_LIMIT_MESSAGE = 'Page fetch limit reached for this step. Write your findings now.'
const WORKER_RSS_MB = 512
const APPROVAL_DIFF_LINES = 200
const TOOL_OPS: Record<string, FsOp> = {
  fs_list: 'list',
  fs_glob: 'glob',
  fs_grep: 'grep',
  fs_read: 'read',
  fs_edit: 'edit',
  fs_write: 'write',
  fs_move: 'move',
  fs_delete: 'delete',
}

/** A failure whose message is plain and safe to show the model and the user. */
export class FsToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FsToolError'
  }
}

export interface FsToolServiceOptions {
  spawn: (spec: SandboxRunSpec) => Promise<ChildProcessWithoutNullStreams>
  sandboxReady: () => boolean
  getSettings: () => FsAccessSettings
  grants: FsGrantStore
  ledger: FsReadLedger
  /** Main-process policy deps (real home, DI's userData, BASELINE_DENY_READ). */
  policyDeps: FsPolicyDeps
  userDataDir: string
  /** Arguments after the binary, and the code folders the binary + entry need to read. */
  worker?: { args: string[]; codeDirs: string[] }
  execPath?: string
  timeouts?: { default: number; grep: number; ready: number }
  /** Test only: the worker skips its own check, so Seatbelt is the only layer left. */
  testDisableWorkerCheck?: boolean
  /** Edit approval (single chat: requestBuiltinPermission; a worker: requestFsEditPermission with its agent); throws
   *  McpDeniedError on denial; may say how it was approved (multi-agent run timing). */
  requestEditApproval?: (chatId: string, toolName: string, args: { path: string; summary: string; diff: string }, actor?: FsActor) => Promise<ToolApproval | void>
  /** The change journal (spec 3.9): a worker's (actor's) writes are journaled; single chat never. */
  journal?: FsChangeJournal
  /** A journaled change was committed (the renderer's Files changed panel refreshes; FS_RUN_CHANGED). */
  onJournal?: (runId: string) => void
  /** fs_request_access handling (FsAccessBroker). */
  broker?: {
    request: (chatId: string, args: Record<string, unknown>, opts?: { agent?: FsAccessAgent; timeoutMs?: number }) => Promise<string>
    cancelAll: () => void
    cancelChat?: (chatId: string) => void
    cancelRun?: (runId: string) => void
  }
}

/** A multi-agent worker making the call (spec 3.2). `writes`: the step's declared write set as resolved real paths;
 *  [] = a read-only step. */
export interface FsActor {
  runId: string
  agentId: string
  role: string
  model: string
  writes: string[]
  hitlTimeoutMs: number
}

export interface FsCallOptions {
  chatId: string
  maxChars?: number | null
  signal?: AbortSignal
  /** Internal: compute the change without writing (edit approval). */
  dryRun?: boolean
  actor?: FsActor
  /** Internal (journal): the dry run also returns the pre-image, up to this many bytes. */
  capturePre?: number
  /** Internal (journal): the real write must still find this pre-image hash (null: the file must not exist). */
  expectedPre?: string | null
}

/** The read-ledger and queue scope: the chat id, or chat, run and agent joined by NUL (which no id contains). */
export const scopeOf = (chatId: string, actor?: Pick<FsActor, 'runId' | 'agentId'>): string =>
  actor ? [chatId, actor.runId, actor.agentId].join('\x00') : chatId

interface Job {
  scope: string
  seq: number
  enqueued: number
  start: () => Promise<FsOpResult>
  resolve: (r: FsOpResult) => void
  reject: (e: unknown) => void
  signal?: AbortSignal
  onAbort: () => void
}

interface WorkerReply {
  id?: number
  ready?: boolean
  ok?: boolean
  result?: FsOpResult
  error?: string
  kind?: 'op' | 'system'
}

interface Worker {
  proc: ChildProcessWithoutNullStreams
  key: string
  ready: Promise<void>
  dead: boolean
  pending: Map<number, (reply: WorkerReply | Error) => void>
  stopMemoryWatch: () => void
}

/**
 * Read access the worker's binary and entry need under home (measured in
 * Phase 0): the .app bundle holding the binary (dyld loads its framework),
 * the entry's folder, and the nearest package.json above it (Node reads it for
 * the module type). Paths outside home are readable anyway and are dropped.
 */
export function computeAppCodeDirs(execPath: string, entry: string, home: string, exists: (p: string) => boolean = existsSync): string[] {
  const parts = execPath.split(sep)
  const app = parts.findIndex((p) => p.endsWith('.app'))
  const bin = app === -1 ? execPath : parts.slice(0, app + 1).join(sep)
  let pkg: string[] = []
  for (let d = dirname(entry); ; d = dirname(d)) {
    if (exists(join(d, 'package.json'))) {
      pkg = [join(d, 'package.json')]
      break
    }
    if (dirname(d) === d) break
  }
  return [...new Set([bin, dirname(entry), ...pkg])].filter((p) => isInside(home, p))
}

function defaultWorker(home: string): { args: string[]; codeDirs: string[] } {
  // Bundled (dev/packaged): electron-vite emits the worker beside index.js.
  const built = join(__dirname, 'fsWorker.js')
  if (existsSync(built)) return { args: [built], codeDirs: computeAppCodeDirs(process.execPath, built, home) }
  // Unbundled (vitest): run the TypeScript source through tsx from the repo.
  const repo = resolve(__dirname, '../../../..')
  return { args: ['--import', 'tsx', join(__dirname, 'fsWorker.ts')], codeDirs: [repo] }
}

export class FsToolService {
  private worker: Worker | null = null
  private active = new Map<AbortController, { chatId: string; runId?: string }>()
  private readonly written = new Map<string, Set<string>>()
  private queues = new Map<string, Job[]>()
  /** Calls started per scope while the queue is busy; reset when it drains (fairness, bounded memory). */
  private served = new Map<string, number>()
  private busy = false
  private seq = 0
  private calls = new Map<string, { total: number; agents: Map<string, number> }>()
  private nextId = 1
  private readonly workerCmd: { args: string[]; codeDirs: string[] }
  private readonly timeouts: { default: number; grep: number; ready: number }

  constructor(private readonly o: FsToolServiceOptions) {
    this.workerCmd = o.worker ?? defaultWorker(o.policyDeps.homedir)
    this.timeouts = o.timeouts ?? { default: 15_000, grep: 30_000, ready: 15_000 }
  }

  isAvailable(): boolean {
    return this.o.getSettings().enabled && this.o.sandboxReady()
  }

  /** Persistent roots ∪ this chat's grants. */
  effectiveGrants(chatId: string): FsGrant[] {
    const roots = this.o.getSettings().roots.map((r) => ({ path: r.path, access: r.access, askBeforeEdit: r.askBeforeEdit }))
    return mergeGrants(roots, this.o.grants.getGrants(chatId))
  }

  /**
   * Tools for this chat's next request: none when file access is off or the
   * sandbox is down; fs_request_access always; the six file tools once the
   * chat has at least one effective grant.
   */
  getToolSchemas(chatId: string): LMStudioTool[] {
    if (!this.isAvailable()) return []
    return this.effectiveGrants(chatId).length > 0 ? FS_TOOLS : [FS_REQUEST_TOOL]
  }

  /**
   * One model tool call. Edits under a root that asks first are computed
   * without writing, shown for approval (throws McpDeniedError on denial),
   * then written. Throws FsToolError with a plain message on failure.
   */
  async call(toolName: string, args: Record<string, unknown>, opts: FsCallOptions): Promise<FsOpResult> {
    this.assertAvailable()
    if (opts.actor) this.count(opts.actor)
    if (toolName === 'fs_request_access') {
      if (!this.o.broker) throw new FsToolError(FS_UNAVAILABLE)
      const a = opts.actor
      return { text: await this.o.broker.request(opts.chatId, args, a ? { agent: { runId: a.runId, agentId: a.agentId, role: a.role, model: a.model }, timeoutMs: a.hitlTimeoutMs } : {}) }
    }
    const op = TOOL_OPS[toolName]
    if (!op) throw new FsToolError(`Unknown file tool ${toolName}.`)
    const ac = new AbortController()
    this.active.set(ac, { chatId: opts.chatId, ...(opts.actor ? { runId: opts.actor.runId } : {}) })
    const run = { ...opts, signal: ac.signal, dryRun: false }
    let approval: ToolApproval | void = undefined
    const writes = WRITE_OPS.has(op)
    // A worker's writes are journaled (spec 3.9): dry run → approval (if asked) → intent → guarded write → commit.
    const journal = writes && opts.actor ? this.o.journal : undefined
    // H10: a single-chat delete always asks; otherwise the root's ask-before-edit setting decides (either end of a move).
    const asks = writes && !!this.o.requestEditApproval &&
      ((op === 'delete' && !opts.actor) || pathKeys(op).some((k) => this.asksBeforeEdit(opts.chatId, args[k])))
    try {
      let dry: FsOpResult | undefined
      if (asks || journal) dry = await this.run(op, args, { ...run, dryRun: true, ...(journal ? { capturePre: journal.maxFileBytes } : {}) })
      const reals = this.realPaths(op, args)
      const realPath = reals.join(' → ')
      if (asks && dry) {
        const lines = (dry.diff ?? '').split('\n')
        const diff =
          lines.length > APPROVAL_DIFF_LINES
            ? [...lines.slice(0, APPROVAL_DIFF_LINES), `… ${lines.length - APPROVAL_DIFF_LINES} more lines`].join('\n')
            : (dry.diff ?? '')
        approval = await abortable(this.o.requestEditApproval!(opts.chatId, toolName, { path: realPath, summary: dry.text, diff }, opts.actor), ac.signal)
      }
      let result: FsOpResult
      if (journal && dry?.pre && opts.actor) {
        const pre = dry.pre
        if (pre.sha256 !== null && pre.base64 === undefined) {
          throw new FsToolError(`${realPath} is too large to change in a multi-agent run (the undo journal keeps at most ${fmtBytes(journal.maxFileBytes)} per file). Nothing was changed.`)
        }
        const preBuf = pre.base64 === undefined ? null : Buffer.from(pre.base64, 'base64')
        const common = { chatId: opts.chatId, runId: opts.actor.runId, agentId: opts.actor.agentId, tool: toolName, diff: dry.diff ?? '', added: dry.added ?? 0, removed: dry.removed ?? 0 }
        // One entry per path, each revertible on its own (H10). A move: the destination (created) first, then the source
        // (deleted), so a revert removes the new name before putting the old one back; on a case-insensitive volume a
        // case-only rename is one file under two spellings, and the other order would find it "changed".
        const plan: Array<{ path: string; pre: Buffer | null; post: string | null }> =
          op === 'move' ? [{ path: reals[1], pre: null, post: dry.postSha256 ?? '' }, { path: reals[0], pre: preBuf, post: null }]
          : op === 'delete' ? [{ path: reals[0], pre: preBuf, post: null }]
          : [{ path: reals[0], pre: preBuf, post: dry.postSha256 ?? '' }]
        const seqs: number[] = []
        try {
          for (const e of plan) seqs.push(journal.intent({ ...common, path: e.path, pre: e.pre, postSha256: e.post }))
        } catch (err) {
          for (const seq of seqs) journal.abort(opts.chatId, opts.actor.runId, seq)
          throw new FsToolError((err as Error).message)
        }
        try {
          result = await this.run(op, args, { ...run, expectedPre: pre.sha256 })
        } catch (err) {
          for (const seq of seqs) journal.abort(opts.chatId, opts.actor.runId, seq)
          throw err
        }
        seqs.forEach((seq, i) => journal.commit(opts.chatId, opts.actor!.runId, seq, plan[i].post === null ? null : result.ledger?.sha256 ?? dry!.postSha256 ?? ''))
        this.o.onJournal?.(opts.actor.runId)
      } else {
        result = await this.run(op, args, run)
        // v3 W8: what a single chat wrote, by path (git_commit commits only these); no pre-image, no undo (V16).
        if (writes && !opts.actor) this.written.set(opts.chatId, new Set([...(this.written.get(opts.chatId) ?? []), ...reals]))
      }
      return approval ? { ...result, approval } : result
    } finally {
      this.active.delete(ac)
    }
  }

  /**
   * The change journal's revert (spec 3.9): put a file back through the worker's internal restore op, after the usual
   * main-process write check against the chat's grants. Not reachable from any tool name.
   */
  async restore(chatId: string, path: string, content: Buffer | null, expectedSha256: string | null, unchangedSha256?: string | null): Promise<'restored' | 'unchanged'> {
    this.assertAvailable()
    const r = resolveTarget(path, this.o.policyDeps)
    if (!r.ok) throw new FsToolError(r.reason)
    const c = checkAccess(r.real, 'write', this.effectiveGrants(chatId), this.o.getSettings().blockedNames, this.o.policyDeps, path)
    if (!c.ok) throw new FsToolError(c.reason)
    const out = await this.request('restore', {
      path: r.real, expectedSha256, ...(content ? { contentBase64: content.toString('base64') } : { remove: true }),
      ...(unchangedSha256 !== undefined ? { unchangedSha256 } : {}),
    }, undefined, chatId)
    return (out as FsOpResult & { outcome?: 'restored' | 'unchanged' }).outcome ?? 'restored'
  }

  /** The real path(s) a call names, for the dialog, the journal and git_commit; a move's destination as moveDestination spells it. */
  private realPaths(op: FsOp, args: Record<string, unknown>): string[] {
    const one = (v: unknown) => resolveTarget(v as string, this.o.policyDeps)
    if (op !== 'move') { const r = one(args.path); return [r.ok ? r.real : String(args.path)] }
    const from = one(args.from)
    const to = one(args.to)
    if (!from.ok || !to.ok) return [from.ok ? from.real : String(args.from), to.ok ? to.real : String(args.to)]
    return [from.real, moveDestination(from.real, args.to, to).real]
  }

  private asksBeforeEdit(chatId: string, path: unknown): boolean {
    const r = resolveTarget(path as string, this.o.policyDeps)
    if (!r.ok) return false // run() reports the error
    const c = checkAccess(r.real, 'write', this.effectiveGrants(chatId), this.o.getSettings().blockedNames, this.o.policyDeps)
    return c.ok && c.grant.askBeforeEdit
  }

  /** Chat aborted: cancel in-flight file work and pending access dialogs. */
  cancelAll(): void {
    for (const ac of this.active.keys()) ac.abort()
    this.o.broker?.cancelAll()
  }

  /** A multi-agent run ended: cancel only its calls (in flight, queued, awaiting approval) and its access requests. */
  cancelRun(runId: string): void {
    for (const [ac, who] of this.active) if (who.runId === runId) ac.abort()
    this.o.broker?.cancelRun?.(runId)
  }

  /** Cancel one chat's calls (its runs' included) and its access requests. */
  cancelChat(chatId: string): void {
    for (const [ac, who] of this.active) if (who.chatId === chatId) ac.abort()
    this.o.broker?.cancelChat?.(chatId)
  }

  /** A run is over: its call counters go and its agents' read ledgers are cleared (spec 3.2). */
  /** Paths fs_edit / fs_write changed in this single chat (v3 W8: what git_commit may commit). */
  writtenPaths(chatId: string): string[] {
    return [...(this.written.get(chatId) ?? [])]
  }

  forgetRun(chatId: string, runId: string): void {
    this.calls.delete(runId)
    this.o.ledger.clearScopePrefix(`${chatId}\x00${runId}\x00`)
  }

  /** One agent starts afresh (re-run, resume): its read ledger is cleared; the run's counters stay. */
  forgetAgent(chatId: string, runId: string, agentId: string): void {
    this.o.ledger.clearChat(scopeOf(chatId, { runId, agentId }))
  }

  private count(actor: FsActor): void {
    const run = this.calls.get(actor.runId) ?? { total: 0, agents: new Map<string, number>() }
    const mine = run.agents.get(actor.agentId) ?? 0
    if (run.total >= MAX_FS_CALLS_PER_RUN || mine >= MAX_FS_CALLS_PER_AGENT) throw new FsToolError(CAP_REACHED)
    run.total++
    run.agents.set(actor.agentId, mine + 1)
    this.calls.set(actor.runId, run)
  }

  private assertAvailable(): void {
    if (!this.o.getSettings().enabled) throw new FsToolError(FS_DISABLED)
    if (!this.o.sandboxReady()) throw new FsToolError(FS_UNAVAILABLE)
  }

  /**
   * Main-process policy check for `chatId`, then the worker. Records reads and
   * writes in the read ledger. Throws FsToolError with a plain message.
   */
  async run(op: FsOp, args: Record<string, unknown>, opts: FsCallOptions): Promise<FsOpResult> {
    this.assertAvailable()
    if (opts.signal?.aborted) throw new FsToolError(CANCELLED)
    const level = WRITE_OPS.has(op) ? 'write' : 'read'
    const deps = this.o.policyDeps
    const resolved: Record<string, string> = {}
    for (const key of pathKeys(op)) {
      const r = resolveTarget(args[key] as string, deps)
      if (!r.ok) throw new FsToolError(r.reason)
      // A worker step may modify only its declared write set (spec 3.5); checked first, so a read-only step is not
      // sent to ask for folder access it could never use. A move: both ends.
      if (level === 'write' && opts.actor && !opts.actor.writes.some((w) => isInside(w, r.real))) {
        const list = opts.actor.writes.length ? opts.actor.writes.join(', ') : 'nothing (read-only step)'
        throw new FsToolError(`This step may modify only: ${list}. Describe the change you need in your answer instead of making it.`)
      }
      const c = checkAccess(r.real, level, this.effectiveGrants(opts.chatId), this.o.getSettings().blockedNames, deps, String(args[key]))
      if (!c.ok) throw new FsToolError(c.reason)
      resolved[key] = r.real
    }
    const real = op === 'move' ? this.realPaths(op, args)[1] : resolved.path

    // Only known model arguments pass; ledger hash, dryRun, maxChars and the journal's fields are ours.
    const { expectedSha256: _h, dryRun: _d, maxChars: _m, capturePre: _c, expectedPreSha256: _p, ...clean } = args
    // A move keeps the destination as asked (its spelling is moveDestination's input); the source is resolved.
    const wargs: Record<string, unknown> = op === 'move' ? { ...clean, from: resolved.from } : { ...clean, path: resolved.path }
    const scope = scopeOf(opts.chatId, opts.actor)
    if (level === 'write' && op !== 'move') wargs.expectedSha256 = this.o.ledger.get(scope, real)?.sha256
    if (opts.dryRun) wargs.dryRun = true
    if (opts.dryRun && opts.capturePre !== undefined) wargs.capturePre = opts.capturePre
    if (!opts.dryRun && opts.expectedPre !== undefined) wargs.expectedPreSha256 = opts.expectedPre
    if (op === 'read' && opts.maxChars) wargs.maxChars = opts.maxChars

    const result = await this.request(op, wargs, opts.signal, scope)
    if (result.ledger && !opts.dryRun) this.o.ledger.record(scope, real, result.ledger)
    return result
  }

  /**
   * Send a request straight to the worker, skipping the main-process policy.
   * Used by the integration test to prove the worker's own check and Seatbelt.
   */
  rawRequest(op: FsOp, args: Record<string, unknown>): Promise<FsOpResult> {
    return this.request(op, args)
  }

  private request(op: FsOp, args: Record<string, unknown>, signal?: AbortSignal, scope = ''): Promise<FsOpResult> {
    const timeoutMs = op === 'grep' ? this.timeouts.grep : this.timeouts.default
    return new Promise<FsOpResult>((resolvePromise, reject) => {
      if (signal?.aborted) return reject(new FsToolError(CANCELLED))
      const job: Job = {
        scope, seq: this.seq++, enqueued: Date.now(), resolve: resolvePromise, reject, signal,
        start: () => this.exec(op, args, timeoutMs, signal),
        onAbort: () => {
          const q = this.queues.get(scope) ?? []
          const i = q.indexOf(job)
          if (i === -1) return // started: exec's own abort handling answers it
          q.splice(i, 1)
          if (!q.length) this.queues.delete(scope)
          reject(new FsToolError(CANCELLED))
        },
      }
      signal?.addEventListener('abort', job.onAbort, { once: true })
      this.queues.set(scope, [...(this.queues.get(scope) ?? []), job])
      this.pump()
    })
  }

  /** Start the next call: the head of the least-served scope, ties to the earliest enqueued. */
  private pump(): void {
    if (this.busy) return
    let pick: Job | undefined
    for (const [scope, [head]] of this.queues) {
      const mine = this.served.get(scope) ?? 0
      const best = pick ? (this.served.get(pick.scope) ?? 0) : Infinity
      if (mine < best || (mine === best && head.seq < pick!.seq)) pick = head
    }
    if (!pick) {
      this.served.clear()
      return
    }
    const job = pick
    const q = this.queues.get(job.scope)!
    q.shift()
    if (!q.length) this.queues.delete(job.scope)
    job.signal?.removeEventListener('abort', job.onAbort)
    this.served.set(job.scope, (this.served.get(job.scope) ?? 0) + 1)
    this.busy = true
    const queueWaitMs = Date.now() - job.enqueued
    job
      .start()
      .then((r) => job.resolve({ ...r, queueWaitMs }), job.reject)
      .finally(() => {
        this.busy = false
        this.pump()
      })
  }

  private async exec(op: FsOp, args: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<FsOpResult> {
    if (signal?.aborted) throw new FsToolError(CANCELLED)
    const w = await this.ensureWorker()
    if (signal?.aborted) {
      // Cancelled while the worker started: end it too, so a cancel always leaves a fresh worker (no timing race).
      this.kill(w)
      throw new FsToolError(CANCELLED)
    }
    return new Promise<FsOpResult>((resolvePromise, reject) => {
      const id = this.nextId++
      const finish = (fn: () => void): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        w.pending.delete(id)
        fn()
      }
      const timer = setTimeout(() => {
        finish(() => reject(new FsToolError('The operation timed out.')))
        this.kill(w)
      }, timeoutMs)
      const onAbort = (): void => {
        finish(() => reject(new FsToolError(CANCELLED)))
        this.kill(w)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      w.pending.set(id, (reply) =>
        finish(() => {
          if (reply instanceof Error) reject(reply)
          else if (reply.ok && reply.result) resolvePromise(reply.result)
          else if (reply.kind === 'op') reject(new FsToolError(reply.error ?? 'The file operation failed.'))
          else reject(new FsToolError(`The file operation failed: ${reply.error ?? 'unknown error'}`))
        })
      )
      w.proc.stdin.write(JSON.stringify({ id, op, args }) + '\n')
    })
  }

  private policy(): Record<string, unknown> {
    const s = this.o.getSettings()
    const roots = s.roots.map((r) => ({ path: r.path, access: r.access, askBeforeEdit: r.askBeforeEdit }))
    const d = this.o.policyDeps
    return {
      grants: mergeGrants(roots, this.o.grants.union()),
      blockedNames: s.blockedNames,
      homedir: d.homedir,
      userDataDir: d.userDataDir,
      credentialEntries: [...d.credentialEntries],
      ...(this.o.testDisableWorkerCheck ? { testDisableOwnCheck: true } : {}),
    }
  }

  private kill(w: Worker): void {
    if (this.worker === w) this.worker = null
    w.dead = true
    w.stopMemoryWatch()
    // The spawn is a shell wrapper; kill its whole tree (a worker stuck in a
    // runaway regex never sees stdin close).
    if (w.proc.pid) void killProcessTree(w.proc.pid)
    else w.proc.kill('SIGKILL')
  }

  private async ensureWorker(): Promise<Worker> {
    const policy = this.policy()
    const key = JSON.stringify(policy)
    if (this.worker && this.worker.key === key && !this.worker.dead) {
      await this.worker.ready
      return this.worker
    }
    if (this.worker) this.kill(this.worker)

    const grants = policy.grants as FsGrant[]
    const workspaceDir = join(this.o.userDataDir, 'sandboxes', 'fs-worker')
    mkdirSync(workspaceDir, { recursive: true })
    const spec: SandboxRunSpec = {
      workspaceDir,
      command: quote([this.o.execPath ?? process.execPath, ...this.workerCmd.args]),
      env: { ELECTRON_RUN_AS_NODE: '1', DI_FS_POLICY: key, TMPDIR: workspaceDir },
      executionProfile: 'lightweight',
      allowedDomains: [],
      denyRead: [this.o.policyDeps.homedir],
      allowRead: [...new Set([...grants.map((g) => g.path), ...this.workerCmd.codeDirs, workspaceDir])],
      allowWrite: grants.filter((g) => g.access === 'write').map((g) => g.path),
      timeoutMs: 0,
      maxRssMb: WORKER_RSS_MB,
      callerLabel: 'fs-worker',
    }
    let proc: ChildProcessWithoutNullStreams
    try {
      proc = await this.o.spawn(spec)
    } catch (err) {
      throw new FsToolError(`The file worker could not start: ${(err as Error).message}`)
    }

    let stderr = ''
    let buffer = ''
    let readyResolve!: () => void
    let readyReject!: (e: Error) => void
    const w: Worker = {
      proc,
      key,
      dead: false,
      pending: new Map(),
      ready: new Promise<void>((res, rej) => {
        readyResolve = res
        readyReject = rej
      }),
      stopMemoryWatch: proc.pid ? memoryWatch(proc.pid, WORKER_RSS_MB, () => this.kill(w)) : () => {},
    }
    w.ready.catch(() => {})
    this.worker = w

    const readyTimer = setTimeout(() => {
      readyReject(new FsToolError(`The file worker did not start${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : '.'}`))
      this.kill(w)
    }, this.timeouts.ready)

    proc.stdout.on('data', (d: Buffer) => {
      buffer += d.toString()
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        let msg: WorkerReply
        try {
          msg = JSON.parse(line) as WorkerReply
        } catch {
          continue
        }
        if (msg.ready) {
          clearTimeout(readyTimer)
          readyResolve()
        } else if (typeof msg.id === 'number') w.pending.get(msg.id)?.(msg)
      }
    })
    proc.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-2000)
    })
    proc.once('exit', () => {
      clearTimeout(readyTimer)
      const err = new FsToolError('The file worker stopped unexpectedly. Try again.')
      readyReject(new FsToolError(`The file worker did not start${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : '.'}`))
      for (const settle of [...w.pending.values()]) settle(err)
      if (this.worker === w) this.worker = null
      w.dead = true
      w.stopMemoryWatch()
    })
    proc.stdin.on('error', () => {}) // EPIPE after a kill is expected

    await w.ready
    return w
  }

  async shutdown(): Promise<void> {
    if (this.worker) this.kill(this.worker)
  }
}

/** Rejects with the cancelled message when the signal fires first (an approval that is never answered). */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new FsToolError(CANCELLED))
  return new Promise<T>((res, rej) => {
    const onAbort = (): void => rej(new FsToolError(CANCELLED))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(res, rej).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
