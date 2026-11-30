// The "Seatbelt" isolation profile (specs/agent-shell-and-parity.md 3.2B; D2: weaker than the VM and only ever chosen
// explicitly). Commands run in a persistent host bash inside srt's Seatbelt profile, built by buildShellSpec from the
// neutral policy; writes go straight to the granted folders (no staging), so the kernel profile and the denyWrite
// control-file rules are the boundary. The spawn command is the constant SHELL_COMMAND; model text only travels on
// the shell's stdin.

import { chmodSync, mkdirSync, writeFileSync } from 'fs'
import { execFile } from 'child_process'
import { join } from 'path'
import { killProcessTree, memoryWatch as realMemoryWatch } from '../sandbox/ResourceGovernor'
import type { SandboxRunSpec } from '../sandbox/types'
import { ShellSession, type ShellProcess } from './ShellSession'
import { buildShellSpec, shellInitScript, sq, SCRATCH_GITCONFIG, type ShellPolicy, type ShellPolicyInput } from './shellPolicy'
import type { ExecOptions, ExecResult, JobSink, PtyHandle, ShellBackend, ShellHandle, ShellMount } from './ShellBackend'

type SpawnedProcess = ShellProcess & { pid?: number; stdin: { write(s: string): unknown } }

export interface SeatbeltDeps {
  /** SandboxService (routes executionProfile 'lightweight' to SrtBackend). */
  sandbox: { spawnPersistent(spec: SandboxRunSpec): Promise<SpawnedProcess> }
  home: string
  /** Detected once at startup (3.2B "toolchain roots"). */
  toolchain: { pathDirs: string[]; readRoots: string[] }
  commandLineTools: string | null
  /** The user's process count now (macOS RLIMIT_NPROC is per user; F1). */
  userProcessCount: () => number
  kill?: (pid: number) => Promise<void>
  memoryWatch?: (pid: number, maxRssMb: number, onExceeded: () => void) => () => void
}

/** The v1 input of buildShellSpec, from the neutral policy (roots already carry D5/D6). */
function v1Input(p: ShellPolicy, d: SeatbeltDeps): ShellPolicyInput {
  const writeSets = p.roots.flatMap((r) => r.writeSet ?? [])
  return {
    scratch: p.scratch,
    home: d.home,
    grants: p.roots.map((r) => ({ path: r.realPath, access: r.access, askBeforeEdit: false })),
    ...(p.roots.some((r) => r.writeSet) ? { writeSet: writeSets } : {}),
    toolchain: d.toolchain,
    commandLineTools: d.commandLineTools,
    network: p.network.mode,
    customHosts: p.network.mode === 'custom' ? p.network.hosts : [],
    maxRssMb: p.limits.memoryMb,
    userProcessCount: d.userProcessCount(),
  }
}

export class SeatbeltShellBackend implements ShellBackend {
  readonly name = 'seatbelt' as const

  constructor(private readonly d: SeatbeltDeps) {}

  /** Mounts are ignored: this profile has no working copies (it writes the granted folders directly, 3.6B). */
  async start(policy: ShellPolicy, _mounts: ShellMount[] = []): Promise<ShellHandle> {
    if (policy.isolation !== 'seatbelt') throw new Error(`SeatbeltShellBackend got a ${policy.isolation} policy.`)
    mkdirSync(policy.scratch, { recursive: true, mode: 0o700 })
    chmodSync(policy.scratch, 0o700)
    writeFileSync(join(policy.scratch, 'gitconfig'), SCRATCH_GITCONFIG, { mode: 0o600 })
    const input = v1Input(policy, this.d)
    const spec = buildShellSpec(input)
    const h = new SeatbeltHandle(this.d, spec, policy.limits.memoryMb)
    await h.start(shellInitScript(input))
    return h
  }
}

class SeatbeltHandle implements ShellHandle {
  readonly backend = 'seatbelt' as const
  id = 'seatbelt'
  private session: ShellSession
  private memoryExceeded = false
  private stopWatch: () => void = () => {}
  private cwd = ''
  private readonly jobs = new Map<string, { pid?: number; sink: JobSink; killed: boolean; stopWatch: () => void }>()
  private readonly kill_: (pid: number) => Promise<void>
  private readonly watch: NonNullable<SeatbeltDeps['memoryWatch']>

  constructor(private readonly d: SeatbeltDeps, private readonly spec: SandboxRunSpec, private readonly maxRssMb: number) {
    this.kill_ = d.kill ?? killProcessTree
    this.watch = d.memoryWatch ?? realMemoryWatch
    this.session = new ShellSession({ spawn: () => d.sandbox.spawnPersistent(spec), init: '', kill: this.kill_ })
  }

  get alive(): boolean {
    return this.session.alive
  }

  async start(init: string): Promise<void> {
    this.session = new ShellSession({ spawn: () => this.d.sandbox.spawnPersistent(this.spec), init, kill: this.kill_ })
    await this.session.start()
    const pid = this.session.pid!
    this.id = `seatbelt-${pid}`
    this.stopWatch = this.watch(pid, this.maxRssMb, () => {
      this.memoryExceeded = true
      void this.kill_(pid)
    })
  }

  async exec(command: string, opts: ExecOptions): Promise<ExecResult> {
    const r = await this.session.run(command, opts)
    if (r.exitCode !== null) this.cwd = r.cwd
    if (this.memoryExceeded) return { exitCode: null, cwd: r.cwd, output: r.output, memoryExceeded: true }
    return r
  }

  async startJob(jobId: string, command: string, sink: JobSink): Promise<void> {
    const proc = await this.d.sandbox.spawnPersistent(this.spec)
    const job = { pid: proc.pid, sink, killed: false, stopWatch: () => {} }
    this.jobs.set(jobId, job)
    const decoder = new TextDecoder('utf-8')
    proc.stdout?.on('data', (b: Buffer) => sink.onOutput(decoder.decode(b, { stream: true })))
    proc.once('exit', (code) => {
      job.stopWatch()
      if (!this.jobs.delete(jobId)) return
      sink.onExit(job.killed ? { kind: 'killed' } : { kind: 'exited', code: code ?? -1 })
    })
    if (proc.pid !== undefined) job.stopWatch = this.watch(proc.pid, this.maxRssMb, () => void this.killJob(jobId))
    // Same framing rule as the session: the job's text is stdin to a sandboxed bash, never an argv.
    const cd = this.cwd ? `cd ${sq(this.cwd)} 2>/dev/null; ` : ''
    proc.stdin.write(`${cd}{ ${command}\n} </dev/null 2>&1\nexit $?\n`)
  }

  async killJob(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId)
    if (!job) return
    job.killed = true
    this.jobs.delete(jobId)
    job.stopWatch()
    if (job.pid !== undefined) await this.kill_(job.pid)
    job.sink.onExit({ kind: 'killed' })
  }

  async openPty(): Promise<PtyHandle> {
    throw new Error('Terminals are not available on the Seatbelt profile.')
  }

  async applyNetworkGrant(): Promise<void> {
    // ponytail: srt fixes a process's allowlist at spawn; a grant would need a respawn and lose shell state.
    throw new Error('Network requests are not available on the Seatbelt profile; change the network setting instead.')
  }

  async metrics(): Promise<{ memoryMb: number; cpuPercent: number }> {
    const pid = this.session.pid
    if (pid === undefined) return { memoryMb: 0, cpuPercent: 0 }
    const rss = await new Promise<number>((resolve) => execFile('ps', ['-o', 'rss=', '-p', String(pid)], (_e, out) => resolve(Number(String(out).trim()) || 0)))
    return { memoryMb: Math.round(rss / 1024), cpuPercent: 0 }
  }

  async stop(): Promise<void> {
    await this.kill()
  }

  async kill(): Promise<void> {
    for (const id of [...this.jobs.keys()]) await this.killJob(id)
    this.stopWatch()
    await this.session.dispose()
  }
}
