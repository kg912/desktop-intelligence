// Background jobs of the agent shell (specs/agent-shell-and-parity.md 3.2.6; D14). Each job runs in its scope's guest
// (or sandboxed host shell on the Seatbelt profile) through the scope's handle; output goes to a ring held here, with a
// monotonic character cursor. Bounded: at most `maxJobs` live per scope, a lifetime, a ring. Jobs end with their
// scope (ShellService.endScope), and the backend kills their process trees.

import type { JobEnd, JobSink } from './ShellBackend'

interface Job {
  id: string
  command: string
  chunks: string[]
  held: number
  /** Characters ever received (the cursor space). */
  total: number
  /** Where the next default read starts. */
  readAt: number
  state: string
  startedAt: number
  reported: boolean
  timer: ReturnType<typeof setTimeout>
  wake: (() => void)[]
}

export interface JobHandle {
  startJob(jobId: string, command: string, sink: JobSink): Promise<void>
  killJob(jobId: string): Promise<void>
}

export type JobRead = { ok: true; output: string; cursor: number; dropped: boolean; state: string } | { ok: false; reason: string }

/** Terminal output as a plain transcript (D15: no screen emulation): CSI and OSC sequences and carriage returns go. */
export const stripAnsi = (t: string): string => t.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007|\r/g, '')

const endText = (e: JobEnd): string => (e.kind === 'exited' ? `exited ${e.code}` : e.kind)

export class JobTable {
  private readonly scopes = new Map<string, { next: number; jobs: Map<string, Job>; handle: JobHandle }>()
  private readonly now: () => number

  constructor(private readonly o: { maxJobs: number; lifetimeMs: number; ringChars: number; readChars: number; now?: () => number; prefix?: string; capReason?: (n: number) => string }) {
    this.now = o.now ?? Date.now
  }

  /** Live jobs of a scope. */
  count(scope: string): number {
    return [...(this.scopes.get(scope)?.jobs.values() ?? [])].filter((j) => j.state === 'running').length
  }

  async start(scope: string, handle: JobHandle, command: string, maxJobs = this.o.maxJobs): Promise<{ ok: true; jobId: string } | { ok: false; reason: string }> {
    const s = this.scopes.get(scope) ?? { next: 1, jobs: new Map(), handle }
    s.handle = handle
    this.scopes.set(scope, s)
    if (this.count(scope) >= maxJobs) return { ok: false, reason: this.o.capReason?.(maxJobs) ?? `At most ${maxJobs} background jobs can run at once; stop one with bash_kill first.` }
    const id = `${this.o.prefix ?? 'j'}${s.next++}`
    const job: Job = { id, command, chunks: [], held: 0, total: 0, readAt: 0, state: 'running', startedAt: this.now(), reported: false, wake: [], timer: setTimeout(() => void this.expire(scope, id), this.o.lifetimeMs) }
    s.jobs.set(id, job)
    await handle.startJob(id, command, {
      onOutput: (c) => this.append(job, c),
      onExit: (e) => this.finish(job, endText(e)),
    })
    return { ok: true, jobId: id }
  }

  private append(job: Job, c: string): void {
    if (!c) return
    job.chunks.push(c)
    job.held += c.length
    job.total += c.length
    // Trim whole chunks from the front, then cut the first one: the ring keeps the last ringChars.
    while (job.held - job.chunks[0].length >= this.o.ringChars) job.held -= job.chunks.shift()!.length
    if (job.held > this.o.ringChars) {
      const cut = job.held - this.o.ringChars
      job.chunks[0] = job.chunks[0].slice(cut)
      job.held -= cut
    }
    this.notify(job)
  }

  private finish(job: Job, state: string): void {
    if (job.state !== 'running') return
    job.state = state
    clearTimeout(job.timer)
    this.notify(job)
  }

  private notify(job: Job): void {
    for (const w of job.wake.splice(0)) w()
  }

  private async expire(scope: string, id: string): Promise<void> {
    const s = this.scopes.get(scope)
    const job = s?.jobs.get(id)
    if (!s || !job || job.state !== 'running') return
    this.finish(job, 'timed out')
    await s.handle.killJob(id)
  }

  /** The chat's jobs strip: every job of a scope, in start order. */
  list(scope: string): { id: string; command: string; state: string; startedAt: number }[] {
    return [...(this.scopes.get(scope)?.jobs.values() ?? [])].map((j) => ({ id: j.id, command: j.command, state: j.state, startedAt: j.startedAt }))
  }

  /** Restart the lifetime clock (terminals: the idle timeout counts from the last input). */
  touch(scope: string, id: string): void {
    const job = this.scopes.get(scope)?.jobs.get(id)
    if (!job || job.state !== 'running') return
    clearTimeout(job.timer)
    job.timer = setTimeout(() => void this.expire(scope, id), this.o.lifetimeMs)
  }

  heldChars(scope: string, id: string): number {
    return this.scopes.get(scope)?.jobs.get(id)?.held ?? 0
  }

  /** Output after `cursor` (default: since the last read); `waitMs` (at most 30 s) waits for output or exit. */
  async read(scope: string, id: string, cursor?: number, waitMs = 0): Promise<JobRead> {
    const job = this.scopes.get(scope)?.jobs.get(id)
    if (!job) return { ok: false, reason: `No job ${id} in this shell.` }
    const from = Math.max(0, Math.min(cursor ?? job.readAt, job.total))
    if (from === job.total && job.state === 'running' && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(30_000, waitMs))
        job.wake.push(() => { clearTimeout(t); resolve() })
      })
    }
    const ringStart = job.total - job.held
    const start = Math.max(from, ringStart)
    const text = job.chunks.join('').slice(start - ringStart, start - ringStart + this.o.readChars)
    const next = start + text.length
    job.readAt = next
    return { ok: true, output: text, cursor: next, dropped: from < ringStart, state: job.state }
  }

  async kill(scope: string, id: string): Promise<{ ok: true; state: string } | { ok: false; reason: string }> {
    const s = this.scopes.get(scope)
    const job = s?.jobs.get(id)
    if (!s || !job) return { ok: false, reason: `No job ${id} in this shell.` }
    if (job.state === 'running') {
      await s.handle.killJob(id)
      this.finish(job, 'killed')
    }
    job.reported = true // the agent stopped it: no exit line for it
    return { ok: true, state: job.state }
  }

  /** One line per job that ended since the last result, for the next shell result in the scope. */
  exitLines(scope: string): string[] {
    const out: string[] = []
    for (const j of this.scopes.get(scope)?.jobs.values() ?? []) {
      if (j.state === 'running' || j.reported) continue
      j.reported = true
      out.push(`[job ${j.id} ${j.state} after ${Math.round((this.now() - j.startedAt) / 1000)} s]`)
    }
    return out
  }

  /** Scope end: every live job is killed with its tree; the scope's jobs are forgotten. */
  async endScope(scope: string): Promise<void> {
    const s = this.scopes.get(scope)
    if (!s) return
    this.scopes.delete(scope)
    for (const j of s.jobs.values()) {
      clearTimeout(j.timer)
      if (j.state === 'running') await s.handle.killJob(j.id)
    }
  }
}
