/**
 * Output capture shared by the LM Studio and MTPLX daemon managers: keeps the last lines a spawned server printed so
 * the offline / connecting screen can show what actually happened, instead of "exited with code 1. Check logs."
 */

export const MAX_LOG_LINES = 200

// CSI sequences (colours, cursor moves) and OSC sequences (titles, links).
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** Appends a stdout/stderr chunk as clean lines; returns a new array capped at MAX_LOG_LINES. */
export function appendOutput(log: readonly string[], chunk: string): string[] {
  const lines = chunk
    .replace(ANSI, '')
    .split(/\r\n|\r|\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '')
  return [...log, ...lines].slice(-MAX_LOG_LINES)
}

/** The model `mtplx serve` says it is loading (banner "Loading  <ref>") or failed on ("model: <ref>"). */
export function mtplxModelFromOutput(log: readonly string[]): string | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const m = /^\s*model:\s*(\S+)/.exec(log[i]) ?? /\bLoading\s+(\S+\/\S+)/.exec(log[i])
    if (m) return m[1]
  }
  return null
}

/** "model is not available locally. Try: mtplx pull …" from a CLI's `error:` / `try:` lines; null when there are none. */
export function errorFromOutput(log: readonly string[]): string | null {
  const error = log.map((l) => /^\s*error:\s*(.+)/i.exec(l)?.[1]).find(Boolean)
  if (!error) return null
  const tries = log.map((l) => /^\s*try:\s*(.+)/i.exec(l)?.[1]).filter(Boolean)
  return tries.length ? `${error}. Try: ${tries.join(' or ')}` : error
}

/** Runs fn now, then at most once per `ms` while calls keep coming (the last call always lands). */
export function throttle(fn: () => void, ms: number): () => void {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  return () => {
    const wait = last + ms - Date.now()
    if (wait <= 0) {
      last = Date.now()
      fn()
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null
        last = Date.now()
        fn()
      }, wait)
    }
  }
}
