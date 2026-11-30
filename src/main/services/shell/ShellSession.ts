// One persistent shell process and its protocol (specs/agent-shell-and-parity.md 3.2B, 3.2.5). The process comes
// from an injected `spawn` (a sandboxed host process for Seatbelt, an adapter over the VM's streaming exec, or a
// plain bash in protocol tests); this module only frames commands on its stdin and parses its stdout. The command
// that started the process is the backend's constant; model text only ever reaches the shell here, on stdin.
// The sandbox around that process is the boundary, not this quoting.

import { frameCommand, FrameParser, newNonce, OutputCap } from './framing'
import type { ExecResult } from './ShellBackend'

export { capOutput } from './framing'

/** The process shape a session needs: Node's ChildProcess fits, and so does a VM exec adapter. */
export interface ShellProcess {
  readonly pid?: number
  readonly stdin: { write(chunk: string): unknown } | null
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr?: NodeJS.ReadableStream | null
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

export interface ShellSessionOptions {
  spawn: () => Promise<ShellProcess>
  /** Constant first command (app values only); a non-zero exit fails start(). */
  init: string
  /** Kills the process and everything it started (killProcessTree for host processes). */
  kill: (pid: number) => unknown
  nonce?: () => string
  /** Cap for one result (3.1). */
  outputLimit?: number
}

export interface RunOptions {
  timeoutMs: number
  signal?: AbortSignal
  onOutput?: (chunk: string) => void
}

/** The shell's own stderr (not a command's: commands run with 2>&1) is kept to this many characters. */
const SHELL_STDERR_KEEP = 4096

interface Pending {
  parser: FrameParser
  cap: OutputCap
  onOutput?: (chunk: string) => void
  settle: (r: ExecResult) => void
}

export class ShellSession {
  private proc: ShellProcess | null = null
  private exited = false
  private exitCode: number | null = null
  private pending: Pending | null = null
  private cwd = ''
  private shellStderr = ''
  private readonly nonce: () => string

  constructor(private readonly o: ShellSessionOptions) {
    this.nonce = o.nonce ?? (() => newNonce())
  }

  get pid(): number | undefined {
    return this.proc?.pid
  }

  get alive(): boolean {
    return this.proc !== null && !this.exited
  }

  async start(): Promise<void> {
    const proc = await this.o.spawn()
    this.proc = proc
    const decoder = new TextDecoder('utf-8')
    proc.stdout?.on('data', (b: Buffer | string) => this.onData(typeof b === 'string' ? b : decoder.decode(b, { stream: true })))
    proc.stderr?.on('data', (b: Buffer | string) => {
      this.shellStderr = (this.shellStderr + String(b)).slice(-SHELL_STDERR_KEEP)
    })
    proc.once('exit', (code) => {
      this.exited = true
      this.exitCode = code
      // Let the last stdout bytes arrive before reporting a shell that died mid-command.
      setTimeout(() => this.finishDied(), 50)
    })
    const r = await this.run(this.o.init, { timeoutMs: 15_000 })
    if (r.exitCode !== 0) {
      await this.dispose()
      throw new Error(`The shell could not start: ${(r.output || this.shellStderr).trim()}`)
    }
  }

  /** One command. Sessions run one command at a time; the caller (ShellService) queues. */
  run(command: string, opts: RunOptions): Promise<ExecResult> {
    if (!this.alive || !this.proc?.stdin) return Promise.reject(new Error('The shell is not running.'))
    if (this.pending) return Promise.reject(new Error('The shell is busy.'))
    const nonce = this.nonce()
    return new Promise<ExecResult>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = () => void this.stopRun({ cancelled: true })
      const settle = (r: ExecResult) => {
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
        this.pending = null
        resolve(r)
      }
      this.pending = { parser: new FrameParser(nonce), cap: new OutputCap(this.o.outputLimit ?? 30_000), onOutput: opts.onOutput, settle }
      timer = setTimeout(() => void this.stopRun({ timedOut: true }), opts.timeoutMs)
      if (opts.signal?.aborted) return void this.stopRun({ cancelled: true })
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      this.proc!.stdin!.write(frameCommand(command, nonce))
    })
  }

  /** Kills the process tree; the session cannot be reused. */
  async dispose(): Promise<void> {
    if (this.proc?.pid !== undefined && !this.exited) await this.o.kill(this.proc.pid)
    this.exited = true
    this.finishDied()
  }

  private onData(text: string): void {
    const p = this.pending
    if (!p) return
    const { output, frame } = p.parser.push(text)
    if (output) {
      p.cap.add(output)
      p.onOutput?.(output)
    }
    if (frame) {
      this.cwd = frame.cwd
      p.settle({ exitCode: frame.exitCode, cwd: frame.cwd, output: p.cap.result() })
    }
  }

  /** Timeout or cancel: kill the whole tree; the next call needs a fresh session. */
  private async stopRun(how: { timedOut: true } | { cancelled: true }): Promise<void> {
    const p = this.pending
    if (!p) return
    this.pending = null
    if (this.proc?.pid !== undefined && !this.exited) await this.o.kill(this.proc.pid)
    this.exited = true
    p.settle({ exitCode: null, cwd: this.cwd, output: p.cap.result(), ...how })
  }

  private finishDied(): void {
    const p = this.pending
    if (!p) return
    p.cap.add(p.parser.pending())
    p.settle({ exitCode: this.exitCode, cwd: this.cwd, output: p.cap.result(), died: true })
  }
}
