// In-memory, deterministic ShellBackend (specs/agent-shell-and-parity.md 3.2.2). Used by every test that is not
// about a real boundary, and by the rest of the goal while a real backend is blocked (section 10). It never runs a
// process; a test scripts replies with `responder`. Never a substitute for a real boundary in a security test.

import { posix } from 'path'
import { OutputCap } from './framing'
import type { ShellPolicy } from './shellPolicy'
import type { ExecOptions, ExecResult, JobSink, PtyHandle, PtySink, ShellBackend, ShellHandle, ShellMount } from './ShellBackend'

export interface FakeReply {
  output?: string | string[]
  exitCode?: number
  cwd?: string
  delayMs?: number
  /** The shell exits with exitCode (exec) . */
  die?: boolean
  /** Never finishes (jobs: runs until killed). */
  hang?: boolean
}
export type FakeResponder = (command: string, ctx: { cwd: string; policy: ShellPolicy; mounts: ShellMount[] }) => FakeReply | undefined

function defaultReply(command: string, cwd: string): FakeReply {
  const [prog, ...rest] = command.trim().split(/\s+/)
  const arg = rest.join(' ')
  switch (prog) {
    case 'cd': return { cwd: posix.resolve(cwd, arg.replace(/^'(.*)'$/, '$1') || '/') }
    case 'pwd': return { output: `${cwd}\n` }
    case 'echo': return { output: `${arg}\n` }
    case 'true': return {}
    case 'false': return { exitCode: 1 }
    case 'exit': return { exitCode: Number(arg) || 0, die: true }
    case 'sleep': return { delayMs: Number(arg) * 1000 }
    default: return { output: `fake: command not found: ${prog}\n`, exitCode: 127 }
  }
}

const wait = (ms: number, signal?: AbortSignal): Promise<'done' | 'aborted'> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve('aborted')
    // Infinity would overflow setTimeout and fire at once: a hang waits only for the signal.
    const t = Number.isFinite(ms) ? setTimeout(() => resolve('done'), ms) : undefined
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve('aborted') }, { once: true })
  })

export class FakeShellBackend implements ShellBackend {
  readonly name = 'fake' as const
  readonly starts: { policy: ShellPolicy; mounts: ShellMount[] }[] = []
  readonly commands: string[] = []
  readonly networkGrants: { id: string; hosts: string[] }[] = []
  readonly ptySizes: { cols: number; rows: number }[] = []
  private readonly handles: FakeHandle[] = []

  constructor(readonly opts: { responder?: FakeResponder; failStart?: string } = {}) {}

  async start(policy: ShellPolicy, mounts: ShellMount[]): Promise<ShellHandle> {
    if (this.opts.failStart) throw new Error(this.opts.failStart)
    this.starts.push({ policy, mounts })
    const h = new FakeHandle(this, `fake-${this.starts.length}`, policy, mounts)
    this.handles.push(h)
    return h
  }

  live(): number {
    return this.handles.filter((h) => h.alive).length
  }

  reply(command: string, cwd: string, policy: ShellPolicy, mounts: ShellMount[]): FakeReply {
    return this.opts.responder?.(command, { cwd, policy, mounts }) ?? defaultReply(command, cwd)
  }
}

class FakeHandle implements ShellHandle {
  readonly backend = 'fake' as const
  alive = true
  private cwd: string
  private readonly jobs = new Map<string, { sink: JobSink; abort: AbortController }>()
  private readonly ptys: PtySink[] = []

  constructor(private readonly b: FakeShellBackend, readonly id: string, private readonly policy: ShellPolicy, private readonly mounts: ShellMount[]) {
    this.cwd = policy.roots.find((r) => r.access === 'write')?.guestPath ?? policy.roots[0]?.guestPath ?? '/tmp'
  }

  async exec(command: string, opts: ExecOptions): Promise<ExecResult> {
    if (!this.alive) throw new Error('The shell is not running.')
    this.b.commands.push(command)
    const r = this.b.reply(command, this.cwd, this.policy, this.mounts)
    const timeout = new AbortController()
    const t = setTimeout(() => timeout.abort(), opts.timeoutMs)
    const outcome = r.hang || (r.delayMs ?? 0) > 0 ? await wait(r.hang ? Infinity : r.delayMs!, AbortSignal.any([timeout.signal, ...(opts.signal ? [opts.signal] : [])])) : 'done'
    clearTimeout(t)
    if (outcome === 'aborted') {
      await this.kill()
      return { exitCode: null, cwd: this.cwd, output: '', ...(opts.signal?.aborted ? { cancelled: true } : { timedOut: true }) }
    }
    const cap = new OutputCap(opts.outputLimit ?? 30_000)
    for (const chunk of [r.output ?? []].flat()) {
      cap.add(chunk)
      opts.onOutput?.(chunk)
    }
    if (r.cwd) this.cwd = r.cwd
    if (r.die) {
      await this.kill()
      return { exitCode: r.exitCode ?? 0, cwd: this.cwd, output: cap.result(), died: true }
    }
    return { exitCode: r.exitCode ?? 0, cwd: this.cwd, output: cap.result() }
  }

  async startJob(jobId: string, command: string, sink: JobSink): Promise<void> {
    const r = this.b.reply(command, this.cwd, this.policy, this.mounts)
    const abort = new AbortController()
    this.jobs.set(jobId, { sink, abort })
    for (const chunk of [r.output ?? []].flat()) sink.onOutput(chunk)
    void wait(r.hang ? Infinity : r.delayMs ?? 0, abort.signal).then((o) => {
      if (o === 'done' && this.jobs.delete(jobId)) sink.onExit({ kind: 'exited', code: r.exitCode ?? 0 })
    })
  }

  async killJob(jobId: string): Promise<void> {
    const j = this.jobs.get(jobId)
    if (!j) return
    this.jobs.delete(jobId)
    j.abort.abort()
    j.sink.onExit({ kind: 'killed' })
  }

  async openPty(_command: string, size: { cols: number; rows: number }, sink: PtySink): Promise<PtyHandle> {
    this.b.ptySizes.push(size)
    this.ptys.push(sink)
    return {
      write: async (input) => sink.onOutput(input),
      resize: async (cols, rows) => { this.b.ptySizes.push({ cols, rows }) },
      close: async () => { this.ptys.splice(this.ptys.indexOf(sink), 1); sink.onExit(0) },
    }
  }

  async applyNetworkGrant(hosts: string[]): Promise<void> {
    this.b.networkGrants.push({ id: this.id, hosts: [...hosts] })
  }

  async metrics(): Promise<{ memoryMb: number; cpuPercent: number }> {
    return { memoryMb: 100, cpuPercent: 0 }
  }

  async stop(): Promise<void> {
    await this.kill()
  }

  async kill(): Promise<void> {
    this.alive = false
    for (const id of [...this.jobs.keys()]) await this.killJob(id)
    for (const p of this.ptys.splice(0)) p.onExit(null)
  }
}
