// The chat's bash block (spec 3.9 v2, mockup screen 6) shows what the model got; this reads its fixed lines
// (ShellService.run): notes, a status line, the output, then the applied / refused / not-applied lines.

const SHELL_TOOLS = new Set(['bash', 'bash_request_network', 'bash_output', 'bash_kill', 'pty_start', 'pty_write', 'pty_read', 'pty_close'])
export const isShellTool = (name: string | undefined): boolean => !!name && SHELL_TOOLS.has(name)

export type ShellStatus =
  | { kind: 'exit'; code: number | null; cwd: string }
  | { kind: 'timeout' } | { kind: 'cancelled' } | { kind: 'memory' } | { kind: 'died' }
  | { kind: 'job'; id: string } | { kind: 'terminal'; id: string }
  | { kind: 'refused'; reason: string } | { kind: 'other' }

export interface ShellResultView {
  status: ShellStatus
  notes: string[]
  output: string
  applied: string[]
  refused: string[]
  notApplied: string[]
}

function statusOf(line: string): ShellStatus | null {
  let m = /^exit (\d+|signal) in (.*)$/.exec(line)
  if (m) return { kind: 'exit', code: m[1] === 'signal' ? null : Number(m[1]), cwd: m[2] }
  if (/^exit (\d+|signal); the shell itself exited/.test(line)) return { kind: 'died' }
  if (line.startsWith('Timed out after ')) return { kind: 'timeout' }
  if (line === 'Cancelled.') return { kind: 'cancelled' }
  if (/^The command used more than \d+ MB of memory/.test(line)) return { kind: 'memory' }
  if ((m = /^Started job (j\d+)/.exec(line))) return { kind: 'job', id: m[1] }
  if ((m = /^Started terminal (t\d+)/.exec(line))) return { kind: 'terminal', id: m[1] }
  return null
}

export function parseShellResult(text: string): ShellResultView {
  const lines = text.replace(/\n$/, '').split('\n')
  const notes: string[] = []
  let i = 0
  while (i < lines.length && /^\[.*\]$/.test(lines[i]) && !statusOf(lines[i])) notes.push(lines[i++])
  const status = i < lines.length ? statusOf(lines[i]) : null
  if (!status) return { status: text.trim() ? { kind: 'refused', reason: text.trim() } : { kind: 'other' }, notes: [], output: '', applied: [], refused: [], notApplied: [] }
  const rest = lines.slice(i + 1)
  let end = rest.length
  while (end > 0 && /^\[(applied|refused|not applied)[ :].*\]$/.test(rest[end - 1])) end--
  const tail = rest.slice(end).map((l) => l.slice(1, -1))
  return {
    status, notes, output: rest.slice(0, end).join('\n'),
    applied: tail.filter((l) => l.startsWith('applied')), refused: tail.filter((l) => l.startsWith('refused')), notApplied: tail.filter((l) => l.startsWith('not applied')),
  }
}

/** Collapsed after it finished: the first and last lines, and how many are hidden. */
export function collapseOutput(output: string, head = 3, tail = 4): { head: string; hidden: number; tail: string } {
  const l = output.split('\n')
  if (l.length <= head + tail + 1) return { head: output, hidden: 0, tail: '' }
  return { head: l.slice(0, head).join('\n'), hidden: l.length - head - tail, tail: l.slice(-tail).join('\n') }
}

// ---- v3 (specs/agent-shell-v3.md 3.8, V10): one view model for the shell block, single chat and multi-agent ----
import type { ReachedDisk } from '../../../shared/shellView'

export const COMMAND_LINES = 6
export const OUTPUT_LINES = 12

export type ShellBlockState = 'running' | 'job' | 'terminal' | 'done' | 'failed' | 'not-saved' | 'not-run' | 'cancelled'
export interface ShellBlockModel {
  title: string
  /** One line: the command with newlines folded, never output. */
  preview: string
  command: string
  isolation: 'vm' | 'seatbelt' | null
  state: ShellBlockState
  chip: { text: string; tone: 'ok' | 'err' | 'amber' | 'run' | 'muted' }
  edge: 'red' | 'amber' | null
  /** The not-saved / git banner lines, shown as the amber note. */
  banner: string[]
  /** Other notes (workspace map, restarts, pulls). */
  notes: string[]
  /** stdout and stderr together: commands run with 2>&1 (v2 framing), so they cannot be told apart. */
  output: string
  cwd: string | null
  exitCode: number | null
  durationMs: number | null
  bracket: { applied: string[]; refused: string[]; notApplied: string[] }
  reachedDisk: ReachedDisk | null
  running: boolean
}

export interface ShellBlockInput {
  toolName?: string
  args?: Record<string, unknown>
  phase: 'running' | 'done' | 'error'
  text: string
  error?: string
  isError?: boolean
  liveOutput?: string
  isolation?: 'vm' | 'seatbelt'
  startedAt?: number
  endedAt?: number
  durationMs?: number
  exitCode?: number | null
  reachedDisk?: ReachedDisk
}

const BANNER = /^\[(Nothing was written to your folder:|\d+ changes? (was|were) NOT saved to your folder:|git ran on the sandbox copy;)/
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`

export function shellBlockModel(i: ShellBlockInput): ShellBlockModel {
  const a = i.args ?? {}
  const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '')
  const command = str('command') || str('input')
  const title = str('description') || i.toolName || 'bash'
  const running = i.phase === 'running'
  const v = parseShellResult(i.text)
  const banner = v.notes.filter((n) => BANNER.test(n))
  const notes = v.notes.filter((n) => !BANNER.test(n))
  const durationMs = i.durationMs ?? (i.startedAt && i.endedAt ? i.endedAt - i.startedAt : null)
  const exitCode = v.status.kind === 'exit' ? v.status.code : (i.exitCode ?? null)
  const time = durationMs !== null ? ` · ${secs(durationMs)}` : ''
  let state: ShellBlockState
  let chip: ShellBlockModel['chip']
  if (running) { state = 'running'; chip = { text: 'running', tone: 'run' } }
  else if (i.phase === 'error' || ['timeout', 'died', 'memory'].includes(v.status.kind)) { state = 'failed'; chip = { text: 'failed', tone: 'err' } }
  else if (v.status.kind === 'cancelled') { state = 'cancelled'; chip = { text: 'cancelled', tone: 'muted' } }
  else if (i.isError || banner.some((b) => !b.startsWith('[git ran'))) { state = 'not-saved'; chip = { text: 'changes not applied', tone: 'amber' } }
  else if (v.status.kind === 'job') { state = 'job'; chip = { text: `running · job ${v.status.id.slice(1)}`, tone: 'run' } }
  else if (v.status.kind === 'terminal') { state = 'terminal'; chip = { text: `terminal ${v.status.id} open`, tone: 'run' } }
  else if (v.status.kind === 'refused' || v.status.kind === 'other') { state = 'not-run'; chip = { text: 'not run', tone: 'amber' } }
  else if (exitCode !== 0) { state = 'failed'; chip = { text: `exit ${exitCode ?? 'signal'}${time}`, tone: 'err' } }
  else { state = 'done'; chip = { text: `exit 0${time}`, tone: 'ok' } }
  const edge = state === 'failed' ? 'red' : state === 'not-saved' || state === 'not-run' ? 'amber' : null
  const output = i.phase === 'error' ? (i.error ?? '') : running ? (i.liveOutput ?? '') : v.status.kind === 'refused' ? v.status.reason : v.output
  return {
    title, preview: command.replace(/\s+/g, ' ').trim(), command, isolation: i.isolation ?? null, state, chip, edge, banner, notes, output,
    cwd: v.status.kind === 'exit' ? v.status.cwd : null, exitCode, durationMs, bracket: { applied: v.applied, refused: v.refused, notApplied: v.notApplied },
    reachedDisk: i.reachedDisk ?? null, running,
  }
}

/** The block's left edge (specs/designs/shell-edge-colours.html, option B): red and amber always; softened green for a
 *  success, but not inside "Ran N commands" (nested), whose children keep no edge. */
export function shellEdge(m: ShellBlockModel, nested: boolean): 'red' | 'amber' | 'green' | null {
  return m.edge ?? (m.state === 'done' && !nested ? 'green' : null)
}

/** The first `n` lines and how many more there are (Y20 caps). */
export function capLines(text: string, n: number): { shown: string; more: number } {
  const l = text.split('\n')
  return l.length <= n ? { shown: text, more: 0 } : { shown: l.slice(0, n).join('\n'), more: l.length - n }
}

export type ShellSegment<T> = { kind: 'item'; item: T } | { kind: 'group'; items: T[]; totalMs: number }

/** "Ran N commands": 2 or more consecutive successful, finished shell blocks; anything else stays on its own (Y23). */
export function groupShellBlocks<T>(items: T[], modelOf: (t: T) => ShellBlockModel | null): ShellSegment<T>[] {
  const out: ShellSegment<T>[] = []
  let run: { item: T; ms: number }[] = []
  const flush = () => {
    if (run.length >= 2) out.push({ kind: 'group', items: run.map((r) => r.item), totalMs: run.reduce((n, r) => n + r.ms, 0) })
    else out.push(...run.map((r) => ({ kind: 'item' as const, item: r.item })))
    run = []
  }
  for (const item of items) {
    const m = modelOf(item)
    if (m && m.state === 'done') { run.push({ item, ms: m.durationMs ?? 0 }); continue }
    flush()
    out.push({ kind: 'item', item })
  }
  flush()
  return out
}

export const groupLabel = (n: number, totalMs: number): string => `Ran ${n} commands · ${secs(totalMs)} total`
