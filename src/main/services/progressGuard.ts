// H7 (specs/agent-harness-reliability.md 5.5): agent turns' repeat guard and no-progress detector. Exact comparison
// only, no heuristics. Twin: the sidecar's RepeatMemory / round_is_new / next_idle (same constants and line).

export const MAX_IDENTICAL = 2
export const NO_PROGRESS_NOTE_AFTER = 3
export const NO_PROGRESS_STOP_AFTER = 6
export const NO_PROGRESS_LINE =
  '[no progress: the last 3 rounds returned only results already shown above and changed nothing; try a different approach, or write your answer]'
/** Shell commands and job tools are never refused for being identical (a re-run may see a changed world). */
export const REPEAT_EXEMPT: ReadonlySet<string> = new Set(['bash', 'bash_output', 'bash_kill', 'pty_start', 'pty_write', 'pty_read', 'pty_close'])

/** Identical-call memory: a call runs at most MAX_IDENTICAL times until a successful write clears the memory. */
export class RepeatMemory {
  private counts = new Map<string, number>()
  refuse(tool: string, args: string): boolean {
    if (REPEAT_EXEMPT.has(tool)) return false
    const key = `${tool}:${args}`
    const n = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, n)
    return n > MAX_IDENTICAL
  }
  clear(): void { this.counts.clear() }
}

/** stale: a refused repeat (or the sidecar's re-read of text still shown), never new whatever its text. */
export function roundIsNew(shown: Iterable<string>, results: Array<{ text: string; stale?: boolean }>, wrote: boolean): boolean {
  if (wrote) return true
  const seen = new Set(shown)
  return results.some((r) => !r.stale && !seen.has(r.text))
}

export function nextIdle(idle: number, isNew: boolean): { idle: number; action: 'none' | 'note' | 'pause' } {
  if (isNew) return { idle: 0, action: 'none' }
  const n = idle + 1
  return { idle: n, action: n === NO_PROGRESS_NOTE_AFTER ? 'note' : n >= NO_PROGRESS_STOP_AFTER ? 'pause' : 'none' }
}
