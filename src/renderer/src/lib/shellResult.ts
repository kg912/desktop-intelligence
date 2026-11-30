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
