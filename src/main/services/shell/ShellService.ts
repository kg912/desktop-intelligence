// The agent shell's service (specs/agent-shell-and-parity.md 3.2.4, 3.2.8, 3.2B; D4, D17, D18). One shell per scope
// (`chat:<id>` or `run:<id>:agent:<id>`), started lazily on the first call, on the backend named by
// policy.isolation (never substituted: D2). On the VM each root is staged into a private copy; before each command the
// real side is pulled in, after it the guest's changes are applied through the filters and the gate. A global cap
// with a fair FIFO queue bounds live shells; idle shells stop; scopes end with their chat, step or run; a launch sweep
// removes what a crash left. Approval is not decided here: the tool bridge decides and asks, then calls run().

import { createHash } from 'crypto'
import { rawFs } from './rawFs'
import { basename, join } from 'path'
import type { ShellIsolation } from '../../../shared/agentTools'
import type { ShellPolicy } from './shellPolicy'
import { sq } from './shellPolicy'
import type { ShellBackend, ShellHandle, ShellMount } from './ShellBackend'
import { pullRoot, stageRoot, type StagedRoot, type StageOptions } from './workspaceStage'
import { applyBanner, driftPaths, planApply, type ApplyLimits, type PathOutcome, type ReachedDisk } from './workspaceApply'
import { gatedApply, type ApplyJournal, type GateSummary } from './applyGate'
import { JobTable, stripAnsi } from './JobTable'
import type { PtyHandle } from './ShellBackend'
import { NeedsRestart } from './VmShellBackend'
import { describeWorkspace, realStageFacts, type StageFacts } from './workspaceMap'
const fsp = rawFs.promises

export const MAX_EXEC_CALLS_PER_AGENT = 60
export const MAX_EXEC_CALLS_PER_RUN = 240
const CAP_TEXT = 'Command limit reached for this step. Write your findings now.'
const SCRATCH_GUEST = '/scratch'
const TEMP_LOG = 'temp-files.log'
/** The worker view store (v3 V13; shellViewStore.ts): kept across launches, unlike scope folders. */
const VIEWS = 'views'
const REFUSED_LINES = 20
const DRIFT_LIST = 10

export interface ShellServiceDeps {
  backends: Partial<Record<ShellIsolation, ShellBackend>>
  /** The app's shell folder (in its data folder): scope folders, copies, scratch, the temp-file log. */
  shellRoot: string
  /** Labels this app instance's shells (orphan sweeps leave other instances alone). */
  instanceId: string
  maxLive: number
  queueTimeoutMs: number
  idleMs: { chat: number; run: number }
  stageLimits?: { maxFiles?: number; maxByteCopy?: number }
  applyLimits?: ApplyLimits
  trace?: (e: Record<string, unknown>) => void
  /** Background job lifetime (3.2.6): 30 minutes by default. */
  jobLifetimeMs?: number
  /** Terminal idle timeout (3.2.7): 15 minutes by default, counted from the last input. */
  ptyIdleMs?: number
}

export interface RunOptions {
  /** The model's timeout_ms; clamped to 1–600 s; default the policy's. */
  timeoutMs?: number
  signal?: AbortSignal
  onOutput?: (chunk: string) => void
  outputLimit?: number
  /** The apply gate's dialog (HITL, with its auto-deny). Absent: a gated command applies nothing. */
  askGate?: (s: GateSummary) => Promise<boolean>
  /** The change journal (3.6): pre-images before apply writes anything, commit or abort after. */
  journal?: ApplyJournal
  /** D14: start the command as a background job in this scope's shell instead of waiting for it. */
  background?: boolean
  description?: string
  /** D15: open the command in a terminal of this scope's shell instead of running it. */
  pty?: { cols: number; rows: number }
  /** The model's tool call id: carried in the apply report (v3 W12). */
  callId?: string
  /** v3 V6: put the workspace map at the top of a new scope's first result (jobs: background jobs are on). */
  workspace?: { jobs: boolean }
}

export interface AppliedRoot { root: string; created: string[]; modified: string[]; deleted: string[] }
export interface ShellRunResult {
  text: string
  exitCode: number | null
  cwd: string
  timedOut?: boolean
  applied: AppliedRoot[]
  refused: { root: string; path: string; reason: string }[]
  gate?: 'approved' | 'denied'
  /** v3 3.1: per root, what reached the user's folder; every changed path exactly once. */
  reachedDisk: ReachedDisk
  /** v3 V2: something the command changed was refused, failed or declined (the result is a tool error). */
  isError?: true
  /** The banner lines that start `text` (a caller inserting text keeps them first). */
  banner?: string[]
}

interface Scope {
  key: string
  policy: ShellPolicy
  dir: string
  staged: Map<string, StagedRoot>
  handle: ShellHandle | null
  cwd: string
  note: string | null
  idle: ReturnType<typeof setTimeout> | null
  chain: Promise<unknown>
  hasSlot: boolean
  /** Hosts approved by bash_request_network for this scope only; re-applied when its shell restarts. */
  hosts: string[]
}

const runOf = (key: string): string | null => /^run:([^:]+):agent:/.exec(key)?.[1] ?? null
/** The agent of a worker scope (null for a chat): every trace event carries it (X37). */
export const agentOf = (key: string): string | null => /^run:[^:]+:agent:(.+)$/.exec(key)?.[1] ?? null

export class ShellService {
  private readonly scopes = new Map<string, Scope>()
  private readonly calls = new Map<string, number>()
  private readonly waiters: { resolve: () => void }[] = []
  private live = 0
  private readonly pendingHosts = new Map<string, string[]>()
  private tempLogChain: Promise<void> = Promise.resolve()

  private readonly jobs: JobTable
  private readonly ptys: JobTable
  private readonly ptyHandles = new Map<string, PtyHandle>()

  constructor(private readonly d: ShellServiceDeps) {
    this.jobs = new JobTable({ maxJobs: 4, lifetimeMs: d.jobLifetimeMs ?? 30 * 60_000, ringChars: 1024 * 1024, readChars: 30_000 })
    this.ptys = new JobTable({
      maxJobs: 2, lifetimeMs: d.ptyIdleMs ?? 15 * 60_000, ringChars: 1024 * 1024, readChars: 30_000, prefix: 't',
      capReason: (n) => `At most ${n} terminals can be open at once; close one with pty_close first.`,
    })
  }

  /** Jobs of a scope for the chat's jobs strip (never read by the model). */
  listJobs(key: string): { id: string; command: string; state: string; startedAt: number }[] {
    return this.jobs.list(key)
  }

  ptyCount(key: string): number {
    return this.ptys.count(key)
  }

  /** Live background jobs of a scope (offering of bash_output / bash_kill; idle stop). */
  jobCount(key: string): number {
    return this.jobs.count(key)
  }

  /** Scope folder: a hash of the key (keys hold chat and run ids); 0700 like its parent. */
  private dirFor(key: string): string {
    return join(this.d.shellRoot, createHash('sha256').update(key).digest('hex').slice(0, 16))
  }

  scratchFor(key: string): string {
    return join(this.dirFor(key), 'scratch')
  }

  liveCount(): number {
    return this.live
  }

  waitingCount(): number {
    return this.waiters.length
  }

  /** Launch sweep (X38): working copies with no scope, temp files a crash left mid-apply, each backend's orphans. */
  async init(): Promise<{ copies: number; tempFiles: number; orphans: number }> {
    let orphans = 0
    for (const b of Object.values(this.d.backends)) orphans += (await b?.sweepOrphans?.(this.d.instanceId)) ?? 0
    // With the shell never used, nothing is created (section 6): no folder, no log.
    if (!(await fsp.stat(this.d.shellRoot).then(() => true, () => false))) return { copies: 0, tempFiles: 0, orphans }
    await this.ensureRoot()
    let copies = 0
    for (const n of await fsp.readdir(this.d.shellRoot)) {
      if (n === TEMP_LOG || n === VIEWS || [...this.scopes.values()].some((s) => basename(s.dir) === n)) continue
      await fsp.rm(join(this.d.shellRoot, n), { recursive: true, force: true })
      copies++
    }
    let tempFiles = 0
    const log = await fsp.readFile(join(this.d.shellRoot, TEMP_LOG), 'utf8').catch(() => '')
    const pending = new Set<string>()
    for (const line of log.split('\n')) {
      if (line.startsWith('+')) pending.add(line.slice(1))
      else if (line.startsWith('-')) pending.delete(line.slice(1))
    }
    for (const p of pending) {
      if (!/^\.di-apply-[0-9a-f]+\.tmp$/.test(basename(p))) continue
      if (await fsp.rm(p, { force: false }).then(() => true, () => false)) tempFiles++
    }
    await fsp.writeFile(join(this.d.shellRoot, TEMP_LOG), '', { mode: 0o600 })
    return { copies, tempFiles, orphans }
  }

  private async ensureRoot(): Promise<void> {
    await fsp.mkdir(this.d.shellRoot, { recursive: true, mode: 0o700 })
    await fsp.chmod(this.d.shellRoot, 0o700)
  }

  private readonly tempLog = {
    add: (p: string) => this.appendTemp(`+${p}\n`),
    remove: (p: string) => this.appendTemp(`-${p}\n`),
  }

  private appendTemp(line: string): Promise<void> {
    this.tempLogChain = this.tempLogChain.then(() => fsp.appendFile(join(this.d.shellRoot, TEMP_LOG), line, { mode: 0o600 }))
    return this.tempLogChain
  }

  /** One command in the scope's shell; commands of one scope run one at a time. */
  run(policy: ShellPolicy, command: string, o: RunOptions): Promise<ShellRunResult> {
    const prev = this.scopes.get(policy.scope)?.chain ?? Promise.resolve()
    const next = prev.catch(() => {}).then(() => this.runNow(policy, command, o))
    const s = this.scopes.get(policy.scope)
    if (s) s.chain = next
    return next
  }

  private capped(key: string): boolean {
    const run = runOf(key)
    if (!run) return false
    const agent = this.calls.get(key) ?? 0
    const total = this.calls.get(`run:${run}`) ?? 0
    if (agent >= MAX_EXEC_CALLS_PER_AGENT || total >= MAX_EXEC_CALLS_PER_RUN) return true
    this.calls.set(key, agent + 1)
    this.calls.set(`run:${run}`, total + 1)
    return false
  }

  private async runNow(policy: ShellPolicy, command: string, o: RunOptions): Promise<ShellRunResult> {
    const empty = { applied: [], refused: [], reachedDisk: [] }
    if (this.capped(policy.scope)) return { text: `${CAP_TEXT}\n`, exitCode: null, cwd: '', ...empty }
    if (!this.d.backends[policy.isolation]) {
      throw new Error(policy.isolation === 'vm' ? 'The virtual machine is not available, so the shell cannot run.' : 'The Seatbelt profile is not available, so the shell cannot run.')
    }
    let scope = this.scopes.get(policy.scope)
    // Ask for a slot before the first await, so the fair queue keeps call order (staging time must not reorder it).
    const restart = !!scope && scope.policy.hash !== policy.hash
    const slot = !scope || restart || (!scope.hasSlot && !scope.handle?.alive) ? this.acquire() : null
    const pre: string[] = []
    if (scope && restart) {
      await this.endScope(policy.scope)
      scope = undefined
      pre.push('[shell restarted; the folders it can use changed]')
    }
    if (slot && !(await slot)) {
      return { text: `All ${this.d.maxLive} shells are busy and none came free within ${Math.round(this.d.queueTimeoutMs / 1000)} s. Try again shortly.\n`, exitCode: null, cwd: scope?.cwd ?? '', ...empty }
    }
    if (!scope) {
      scope = { key: policy.scope, policy, dir: this.dirFor(policy.scope), staged: new Map(), handle: null, cwd: '', note: null, idle: null, chain: Promise.resolve(), hasSlot: false, hosts: this.pendingHosts.get(policy.scope) ?? [] }
      this.pendingHosts.delete(policy.scope)
      this.scopes.set(policy.scope, scope)
      try { await this.stage(scope) } catch (e) {
        this.scopes.delete(policy.scope)
        if (slot) this.release()
        await fsp.rm(scope.dir, { recursive: true, force: true })
        throw e
      }
      if (o.workspace) pre.push(...describeWorkspace(policy, this.stageFacts(scope), o.workspace).map((l) => `[${l}]`))
    }
    if (slot) scope.hasSlot = true
    if (scope.idle) { clearTimeout(scope.idle); scope.idle = null }
    if (!scope.handle?.alive) {
      if (scope.handle) scope.note = '[shell restarted; variables were reset]'
      scope.handle = await this.d.backends[policy.isolation]!.start(policy, this.mounts(scope), scope.hosts)
      this.d.trace?.({ type: 'shell_start', scope: scope.key, agentId: agentOf(scope.key), backend: scope.handle.backend, vmId: scope.handle.id, policyHash: policy.hash })
      if (scope.cwd) await scope.handle.exec(`cd ${sq(scope.cwd)}`, { timeoutMs: 10_000 })
    }
    if (scope.note) { pre.push(scope.note); scope.note = null }
    pre.push(...this.jobs.exitLines(scope.key))
    for (const [real, staged] of scope.staged) {
      const guest = policy.roots.find((r) => r.realPath === real)!.guestPath
      const pulled = await pullRoot(staged, this.stageOptions(policy))
      pre.push(...pulled.notes.map((n) => n.replace(/^\[/, `[${guest}/`)))
    }
    const timeoutMs = Math.min(600_000, Math.max(1000, o.timeoutMs ?? policy.limits.commandTimeoutMs))
    const started = Date.now()
    if (o.pty) {
      const handle = scope.handle
      const size = o.pty
      const t = await this.ptys.start(scope.key, {
        startJob: async (id, cmd, sink) => {
          const ph = await handle.openPty(cmd, size, { onOutput: (c) => sink.onOutput(stripAnsi(c)), onExit: (code) => sink.onExit(code === null ? { kind: 'killed' } : { kind: 'exited', code }) })
          this.ptyHandles.set(`${scope!.key}\0${id}`, ph)
        },
        killJob: async (id) => { await this.ptyHandles.get(`${scope!.key}\0${id}`)?.close(); this.ptyHandles.delete(`${scope!.key}\0${id}`) },
      }, command, 2).catch((e: Error) => ({ ok: false as const, reason: e.message }))
      const line = t.ok ? `Started terminal ${t.jobId}${o.description ? ` (${o.description})` : ''}. Type with pty_write { "pty_id": "${t.jobId}", "input": "..." } and read with pty_read.` : t.reason
      this.d.trace?.({ type: 'shell_terminal', scope: scope.key, agentId: agentOf(scope.key), backend: scope.handle.backend, vmId: scope.handle.id, policyHash: policy.hash, ...(t.ok ? { ptyId: t.jobId, state: 'open' } : { refused: t.reason }) })
      this.armIdle(scope)
      return { text: [...pre, line].join('\n') + '\n', exitCode: t.ok ? 0 : null, cwd: scope.cwd, applied: [], refused: [], reachedDisk: [] }
    }
    if (o.background) {
      const j = await this.jobs.start(scope.key, scope.handle, command, policy.limits.maxJobs)
      const after = await this.apply(scope, o)
      const line = j.ok
        ? `Started job ${j.jobId}${o.description ? ` (${o.description})` : ''}. Read its output with bash_output { "job_id": "${j.jobId}" }; stop it with bash_kill.`
        : j.reason
      this.d.trace?.({ type: 'shell_job', scope: scope.key, agentId: agentOf(scope.key), backend: scope.handle.backend, vmId: scope.handle.id, policyHash: policy.hash, ...(j.ok ? { jobId: j.jobId, state: 'running' } : { refused: j.reason }) })
      this.armIdle(scope)
      return this.withBanner(policy, o, { text: [...pre, line, ...after.lines].join('\n') + '\n', exitCode: j.ok ? 0 : null, cwd: scope.cwd, applied: after.applied, refused: after.refused, reachedDisk: after.reachedDisk, ...(after.gate ? { gate: after.gate } : {}) })
    }
    const r = await scope.handle.exec(command, { timeoutMs, ...(o.signal ? { signal: o.signal } : {}), ...(o.onOutput ? { onOutput: o.onOutput } : {}), ...(o.outputLimit ? { outputLimit: o.outputLimit } : {}) })
    if (r.exitCode !== null) scope.cwd = r.cwd
    const lines = [...pre]
    if (r.timedOut) lines.push(`Timed out after ${Math.round(timeoutMs / 1000)} s; the shell was reset (working folder and variables are lost). Run shorter commands or raise timeout_ms.`)
    else if (r.memoryExceeded) lines.push(`The command used more than ${policy.limits.memoryMb} MB of memory; the shell was reset.`)
    else if (r.cancelled) lines.push('Cancelled.')
    else if (r.died) lines.push(`exit ${r.exitCode ?? 'signal'}; the shell itself exited, so the next command starts a fresh one`)
    else lines.push(`exit ${r.exitCode} in ${r.cwd}`)
    let text = lines.join('\n') + '\n' + r.output
    if (r.output && !r.output.endsWith('\n')) text += '\n'
    if (r.timedOut || r.memoryExceeded || r.cancelled) scope.cwd = ''
    const after = await this.apply(scope, o)
    text += after.lines.map((l) => `${l}\n`).join('')
    this.d.trace?.({
      type: 'shell_exec', scope: scope.key, agentId: agentOf(scope.key), backend: scope.handle.backend, vmId: scope.handle.id, policyHash: policy.hash,
      exitCode: r.exitCode, timedOut: !!r.timedOut, durationMs: Date.now() - started,
      applied: after.applied.map((a) => ({ root: a.root, created: a.created.length, modified: a.modified.length, deleted: a.deleted.length })),
      refused: after.refused.map((x) => ({ path: x.path, reason: x.reason })), notApplied: after.notApplied, ...(after.gate ? { gate: after.gate } : {}),
    })
    this.armIdle(scope)
    return this.withBanner(policy, o, { text, exitCode: r.exitCode, cwd: r.cwd, ...(r.timedOut ? { timedOut: true } : {}), applied: after.applied, refused: after.refused, reachedDisk: after.reachedDisk, ...(after.gate ? { gate: after.gate } : {}) })
  }

  /**
   * H9 (specs/agent-harness-reliability.md 5.7): while any copy differs from its real folder (apply did not take a
   * change; guest-only paths and git internals never count), every result says so after the banner, naming up to 10 paths.
   */
  private driftLine(policy: ShellPolicy): string | null {
    const scope = this.scopes.get(policy.scope)
    if (!scope) return null
    const paths = [...scope.staged].flatMap(([real, st]) => driftPaths(st).map((p) => join(real, p)))
    if (!paths.length) return null
    const more = paths.length > DRIFT_LIST ? `, and ${paths.length - DRIFT_LIST} more` : ''
    return `[The sandbox copy differs from your folder at: ${paths.slice(0, DRIFT_LIST).join(', ')}${more}. Those changes exist only in the copy; commands see the copy.]`
  }

  /** v3 V1: the banner is the first line of the text whenever something did not reach the folder. */
  private withBanner(policy: ShellPolicy, o: RunOptions, r: ShellRunResult): ShellRunResult {
    const b0 = applyBanner(r.reachedDisk, policy.roots, runOf(policy.scope) ? 'worker' : 'chat')
    const drift = this.driftLine(policy)
    const b = drift ? { ...b0, lines: [...b0.lines, drift] } : b0
    // v3 W12: what reached the folder, per path (paths and reasons only, never contents), when anything changed.
    const all = r.reachedDisk.flatMap((x) => x.paths)
    if (all.length) {
      const count = (ps: PathOutcome[], k: PathOutcome['outcome']) => ps.filter((p) => p.outcome === k).length
      const kinds = [...(all.some((p) => p.outcome === 'policy' && p.why === 'git') ? ['git'] : []), ...(b.isError ? ['error'] : []), ...(all.some((p) => p.outcome === 'policy' && p.why !== 'git') ? ['policy'] : [])]
      this.d.trace?.({
        type: 'shell_apply_report', scope: policy.scope, agentId: agentOf(policy.scope), ...(o.callId ? { callId: o.callId } : {}), isError: b.isError, banner: kinds,
        roots: r.reachedDisk.filter((x) => x.paths.length).map((x) => ({ root: x.root, mode: x.mode, saved: count(x.paths, 'saved'), policy: count(x.paths, 'policy'), refused: count(x.paths, 'refused'), failed: count(x.paths, 'failed'), declined: count(x.paths, 'declined') })),
        paths: all.slice(0, 200).map((p) => ({ path: p.path, outcome: p.outcome, why: p.outcome === 'saved' ? p.kind : p.why })),
      })
    }
    if (!b.lines.length) return r
    return { ...r, text: `${b.lines.join('\n')}\n${r.text}`, banner: b.lines, ...(b.isError ? { isError: true as const } : {}) }
  }

  /** VM: from each copy's manifest; Seatbelt (no copy): the real folders. */
  private stageFacts(scope: Scope): StageFacts {
    if (scope.policy.isolation !== 'vm') return realStageFacts(scope.policy)
    const out: StageFacts = {}
    for (const [real, st] of scope.staged) out[real] = { packageJson: st.copy.has('package.json'), nodeModules: [...st.copy.keys()].some((k) => k.startsWith('node_modules/')) }
    return out
  }

  private stageOptions(p: ShellPolicy): StageOptions {
    return { blockedNames: p.blockedNames, guestOnlyPaths: p.guestOnlyPaths, ...(this.d.stageLimits ?? {}) }
  }

  /** VM only: a private copy of every root (Seatbelt writes the real folders directly, 3.6B). */
  private async stage(scope: Scope): Promise<void> {
    await this.ensureRoot()
    await fsp.mkdir(scope.dir, { recursive: true, mode: 0o700 })
    await fsp.mkdir(this.scratchFor(scope.key), { recursive: true, mode: 0o700 })
    if (scope.policy.isolation !== 'vm') return
    for (const r of scope.policy.roots) {
      const res = await stageRoot(r.realPath, join(scope.dir, 'copies', r.guestPath.slice('/work/'.length)), this.stageOptions(scope.policy))
      if (!res.ok) throw new Error(res.reason)
      scope.staged.set(r.realPath, res.root)
    }
  }

  private mounts(scope: Scope): ShellMount[] {
    if (scope.policy.isolation !== 'vm') return []
    const copies = scope.policy.roots.map((r) => ({ hostPath: scope.staged.get(r.realPath)!.copyPath, guestPath: r.guestPath, readOnly: false }))
    // v3 V4b (spike S1): each copy's .git is mounted again, read-only, over itself, so a guest commit fails by itself.
    const gits = scope.policy.roots.flatMap((r) => {
      const st = scope.staged.get(r.realPath)!
      return st.copy.has('.git/HEAD') ? [{ hostPath: join(st.copyPath, '.git'), guestPath: `${r.guestPath}/.git`, readOnly: true }] : []
    })
    return [...copies, ...gits, { hostPath: scope.policy.scratch, guestPath: SCRATCH_GUEST, readOnly: false }]
  }

  private async apply(scope: Scope, o: RunOptions): Promise<{ lines: string[]; applied: AppliedRoot[]; refused: ShellRunResult['refused']; notApplied: number; gate?: 'approved' | 'denied'; reachedDisk: ReachedDisk }> {
    const out: { lines: string[]; applied: AppliedRoot[]; refused: ShellRunResult['refused']; notApplied: number; gate?: 'approved' | 'denied'; reachedDisk: ReachedDisk } = { lines: [], applied: [], refused: [], notApplied: 0, reachedDisk: [] }
    for (const root of scope.policy.roots) {
      const staged = scope.staged.get(root.realPath)
      // Seatbelt (no copy): writable roots are written directly, the kernel denies the rest (v3 V15).
      if (!staged) { out.reachedDisk.push({ root: root.realPath, mode: scope.policy.isolation === 'vm' || root.access !== 'write' ? 'none' : 'direct', paths: [] }); continue }
      const paths: PathOutcome[] = []
      out.reachedDisk.push({ root: root.realPath, mode: root.access === 'write' || root.askFirst ? 'saved' : 'none', paths })
      const backend = this.d.backends[scope.policy.isolation]
      const plan = await planApply(staged, root, {
        ...this.stageOptions(scope.policy),
        ...(this.d.applyLimits ? { limits: this.d.applyLimits } : {}),
        ...(backend?.guestMode ? { guestMode: (f: string) => backend.guestMode!(f) } : {}),
      })
      const asked = { value: false }
      const ask = o.askGate ?? (async () => false)
      const r = await gatedApply(staged, plan, {
        thresholds: scope.policy.applyGate,
        ask: async (s) => { asked.value = true; return ask(s) },
        ...(o.journal ? { journal: o.journal } : {}),
        tempLog: this.tempLog,
      })
      paths.push(...plan.refused.map((x) => ({ path: x.path, outcome: 'refused' as const, why: x.reason })))
      paths.push(...plan.policy.map((x) => ({ path: x.path, outcome: 'policy' as const, why: x.why })))
      paths.push(...plan.conflicts.map((p) => ({ path: p, outcome: 'refused' as const, why: 'changed outside the shell during the command' })))
      if (r.gate === 'denied') {
        paths.push(...plan.changes.map((c) => ({ path: c.path, outcome: 'declined' as const, why: o.askGate ? 'gate-denied' as const : 'gate-declined' as const })))
        out.gate = 'denied'
        out.lines.push(o.askGate ? `[not applied to ${root.realPath}: you declined the changes of this command; the copy was reset]` : `[not applied to ${root.realPath}: these changes need your approval; the copy was reset]`)
        continue
      }
      if (r.gate === 'approved') out.gate = out.gate ?? 'approved'
      for (const k of ['created', 'modified', 'deleted'] as const) paths.push(...r[k].map((p) => ({ path: p, outcome: 'saved' as const, kind: k })))
      const all = r.failed.find((f) => f.path === '*')
      paths.push(...(all ? plan.changes.map((c) => ({ path: c.path, outcome: 'failed' as const, why: all.reason })) : r.failed.map((f) => ({ path: f.path, outcome: 'failed' as const, why: f.reason }))))
      if (r.created.length + r.modified.length + r.deleted.length) {
        out.applied.push({ root: root.realPath, created: r.created, modified: r.modified, deleted: r.deleted })
        out.lines.push(`[applied to ${root.realPath}: ${r.created.length} created, ${r.modified.length} modified, ${r.deleted.length} deleted]`)
      }
      for (const f of r.failed) out.lines.push(`[not applied: ${f.path} (${f.reason})]`)
      plan.refused.slice(0, REFUSED_LINES).forEach((x) => out.lines.push(`[refused: ${x.path} (${x.reason})]`))
      if (plan.refused.length > REFUSED_LINES) out.lines.push(`[refused: ${plan.refused.length - REFUSED_LINES} more]`)
      out.refused.push(...plan.refused.map((x) => ({ root: root.realPath, ...x })))
      out.lines.push(...plan.notApplied, ...plan.notes)
      out.notApplied += plan.notApplied.reduce((n, l) => n + Number(/not applied: (\d+)/.exec(l)?.[1] ?? 0), 0)
    }
    return out
  }

  private acquire(): Promise<boolean> {
    if (this.live < this.d.maxLive) { this.live++; return Promise.resolve(true) }
    return new Promise((resolve) => {
      const w = { resolve: () => { clearTimeout(t); resolve(true) } }
      const t = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); resolve(false) }, this.d.queueTimeoutMs)
      this.waiters.push(w)
    })
  }

  private release(): void {
    const next = this.waiters.shift()
    if (next) next.resolve()
    else this.live--
  }

  private armIdle(scope: Scope): void {
    const ms = runOf(scope.key) ? this.d.idleMs.run : this.d.idleMs.chat
    // A running background job keeps its shell (a dev server between commands is not idle).
    scope.idle = setTimeout(() => (this.jobs.count(scope.key) + this.ptys.count(scope.key) > 0 ? this.armIdle(scope) : void this.stopIdle(scope)), ms)
  }

  /** bash_output (3.2.6): never prompts; exit lines of other jobs first. */
  async readJob(key: string, jobId: string, cursor?: number, waitMs?: number): Promise<{ ok: boolean; text: string }> {
    const r = await this.jobs.read(key, jobId, cursor, waitMs)
    if (!r.ok) return { ok: false, text: r.reason }
    const lines = [...this.jobs.exitLines(key), `job ${jobId}: ${r.state}; next cursor ${r.cursor}`, ...(r.dropped ? ['[... older output was dropped ...]'] : [])]
    const body = r.output ? (r.output.endsWith('\n') ? r.output : `${r.output}\n`) : '(no new output)\n'
    return { ok: true, text: `${lines.join('\n')}\n${body}` }
  }

  /** pty_write (3.2.7): the caller has already applied the input approval. */
  async writePty(key: string, ptyId: string, input: string): Promise<{ ok: boolean; text: string }> {
    const ph = this.ptyHandles.get(`${key}\0${ptyId}`)
    if (!ph || this.ptys.count(key) === 0) return { ok: false, text: `No terminal ${ptyId} in this shell.` }
    await ph.write(input)
    this.ptys.touch(key, ptyId)
    return { ok: true, text: `typed ${input.length} characters into ${ptyId}\n` }
  }

  async readPty(key: string, ptyId: string, cursor?: number, waitMs?: number): Promise<{ ok: boolean; text: string }> {
    const r = await this.ptys.read(key, ptyId, cursor, waitMs)
    if (!r.ok) return { ok: false, text: r.reason.replace('No job', 'No terminal') }
    const body = r.output ? (r.output.endsWith('\n') ? r.output : `${r.output}\n`) : '(no new output)\n'
    return { ok: true, text: `terminal ${ptyId}: ${r.state === 'running' ? 'running' : 'closed'}; next cursor ${r.cursor}\n${r.dropped ? '[... older output was dropped ...]\n' : ''}${body}` }
  }

  async closePty(key: string, ptyId: string): Promise<{ ok: boolean; text: string }> {
    const r = await this.ptys.kill(key, ptyId)
    if (!r.ok) return { ok: false, text: r.reason.replace('No job', 'No terminal') }
    return { ok: true, text: `terminal ${ptyId}: closed\n` }
  }

  /** bash_kill (3.2.6): never prompts. */
  async killJob(key: string, jobId: string): Promise<{ ok: boolean; text: string }> {
    const r = await this.jobs.kill(key, jobId)
    if (!r.ok) return { ok: false, text: r.reason }
    this.d.trace?.({ type: 'shell_job', scope: key, agentId: agentOf(key), jobId, state: r.state })
    return { ok: true, text: [...this.jobs.exitLines(key), `job ${jobId}: ${r.state}`].join('\n') + '\n' }
  }

  private async stopIdle(scope: Scope): Promise<void> {
    scope.idle = null
    await scope.handle?.stop()
    if (scope.hasSlot) { scope.hasSlot = false; this.release() }
    if (scope.handle) scope.note = '[shell restarted; variables were reset]'
  }

  /** Scope end (agent finished, failed or stopped; step end; chat cancel, switch or delete): stop and delete. */
  async endScope(key: string): Promise<void> {
    const s = this.scopes.get(key)
    if (!s) return
    this.scopes.delete(key)
    this.pendingHosts.delete(key)
    if (s.idle) clearTimeout(s.idle)
    await this.jobs.endScope(key)
    await this.ptys.endScope(key)
    for (const k of [...this.ptyHandles.keys()]) if (k.startsWith(`${key}\0`)) this.ptyHandles.delete(k)
    await s.handle?.kill()
    if (s.hasSlot) this.release()
    await fsp.rm(s.dir, { recursive: true, force: true })
    this.d.trace?.({ type: 'shell_end', scope: key, agentId: agentOf(key) })
  }

  cancelChat(chatId: string): Promise<void> {
    return this.endScope(`chat:${chatId}`)
  }

  async endRun(runId: string): Promise<void> {
    for (const k of [...this.scopes.keys()]) if (runOf(k) === runId) await this.endScope(k)
    this.calls.delete(`run:${runId}`)
  }

  async shutdown(): Promise<void> {
    for (const k of [...this.scopes.keys()]) await this.endScope(k)
  }

  /** An approved network request (3.3): this scope only, ended with it; applied now if the shell is live. */
  async grantNetwork(key: string, hosts: string[]): Promise<void> {
    const s = this.scopes.get(key)
    if (!s) { this.pendingHosts.set(key, [...new Set([...(this.pendingHosts.get(key) ?? []), ...hosts])]); return }
    s.hosts = [...new Set([...s.hosts, ...hosts])]
    if (!s.handle?.alive) return
    try {
      await s.handle.applyNetworkGrant(hosts)
    } catch (e) {
      if (!(e instanceof NeedsRestart)) throw e
      // The VM cannot change a live policy: the next command starts a shell with the hosts (3.3).
      await s.handle.kill()
      s.note = '[shell restarted to apply the network change; variables were reset]'
    }
  }

  /** The scope's live handle, for jobs and terminals in the same guest (U18, U19). */
  handleFor(key: string): ShellHandle | null {
    return this.scopes.get(key)?.handle ?? null
  }
}
