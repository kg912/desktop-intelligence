// The agent shell's backend seam (specs/agent-shell-and-parity.md 3.2.2). Separate from SandboxExecutionBackend,
// which stays as is for the chart renderer, MCP servers and the file worker. Implementations: VmShellBackend (3.2.3),
// SeatbeltShellBackend (3.2B) and FakeShellBackend (tests, and the rest of the goal while a real backend is blocked).
// ShellService picks the backend from policy.isolation and never substitutes one for another (D2).

import type { ShellPolicy } from './shellPolicy'

export interface ShellMount {
  /** Host folder (a working copy or the scratch folder), app-built; never model text. */
  hostPath: string
  /** Where it appears in the guest (policy.roots[].guestPath or the scratch path). */
  guestPath: string
  readOnly: boolean
}

export interface ExecOptions {
  timeoutMs: number
  signal?: AbortSignal
  /** Output as it arrives (frame lines removed). */
  onOutput?: (chunk: string) => void
  /** Cap for the returned output (3.1); default 30,000. */
  outputLimit?: number
}

export interface ExecResult {
  /** null when the command did not finish (timeout, cancel, a shell that died before its frame). */
  exitCode: number | null
  /** Working folder after the command (unchanged when it did not finish). */
  cwd: string
  /** Combined stdout and stderr, capped. */
  output: string
  timedOut?: boolean
  cancelled?: boolean
  /** The shell itself exited; the next exec starts a fresh one. */
  died?: boolean
  /** The scope's memory cap was exceeded and the shell was killed (Seatbelt: the RSS watch; VM: the guest OOM). */
  memoryExceeded?: boolean
}

export type JobEnd = { kind: 'exited'; code: number } | { kind: 'killed' } | { kind: 'timed out' }

export interface JobSink {
  onOutput(chunk: string): void
  onExit(end: JobEnd): void
}

export interface PtySink {
  onOutput(chunk: string): void
  onExit(code: number | null): void
}

export interface PtyHandle {
  write(input: string): Promise<void>
  resize(cols: number, rows: number): Promise<void>
  close(): Promise<void>
}

export interface ShellHandle {
  readonly backend: 'vm' | 'seatbelt' | 'fake'
  /** VM name or host process label; carried in traces (X37). */
  readonly id: string
  readonly alive: boolean
  /** One command in the persistent session (3.2.5). */
  exec(command: string, opts: ExecOptions): Promise<ExecResult>
  /** A background job in the same guest (D14); output and exit go to the sink, JobTable keeps the ring. */
  startJob(jobId: string, command: string, sink: JobSink): Promise<void>
  killJob(jobId: string): Promise<void>
  /** A pseudo-terminal in the guest (D15). */
  openPty(command: string, size: { cols: number; rows: number }, sink: PtySink): Promise<PtyHandle>
  /** Allow more hosts for this scope (bash_request_network, approved). */
  applyNetworkGrant(hosts: string[]): Promise<void>
  metrics(): Promise<{ memoryMb: number; cpuPercent: number }>
  /** Graceful stop; jobs and terminals end with it. */
  stop(): Promise<void>
  /** Immediate kill. */
  kill(): Promise<void>
}

export interface ShellBackend {
  readonly name: 'vm' | 'seatbelt' | 'fake'
  /** `hosts`: hosts approved for this scope by bash_request_network (3.3), applied from the start. */
  start(policy: ShellPolicy, mounts: ShellMount[], hosts?: string[]): Promise<ShellHandle>
  /** The guest's own st_mode of a file in a working copy, when the backend stores it apart from the host's (VM). */
  guestMode?(copyFile: string): Promise<number | null>
  /** Kill shells labelled for another app instance or left by a crash (D17, X38); returns how many. */
  sweepOrphans?(instanceId: string): Promise<number>
}
