/**
 * Streaming markdown split (specs/chat-renderer-rebuild.md 5.5, D6): the same result as
 * splitMarkdownIntoBlocks(escapeCurrencyDollars(text)), computed incrementally. Complete lines are escaped and split
 * once and their blocks committed; each update re-processes only the open block and the partial last line. A committed
 * block never changes (prefix-stable). A text that is not an extension of the last one resets the state.
 */
import { escapeCurrencyDollars } from './markdownUtils'

const FENCE = /^(\s*)(`{3,}|~{3,})/

interface SplitState { escFence: boolean; fenceMinLen: number | null; current: string[] }

/** escapeCurrencyDollars, one line at a time with its fence toggle carried in the state. */
function escapeLine(st: SplitState, line: string): string {
  if (/^\s*(`{3,}|~{3,})/.test(line)) { st.escFence = !st.escFence; return line }
  return st.escFence ? line : escapeCurrencyDollars(line)
}

/** One step of splitMarkdownIntoBlocks (CommonMark fence matching), pushing closed blocks to `out`. */
function splitLine(st: SplitState, line: string, out: string[]): void {
  const m = line.match(FENCE)
  if (m) {
    const run = m[2].length
    if (st.fenceMinLen === null) st.fenceMinLen = run
    else if (run >= st.fenceMinLen && line.trim().replace(/`+|~+/g, '').trim() === '') st.fenceMinLen = null
  }
  if (st.fenceMinLen === null && line.trim() === '') {
    if (st.current.length > 0) { out.push(st.current.join('\n')); st.current = [] }
  } else {
    st.current.push(line)
  }
}

function feed(st: SplitState, rawLine: string, out: string[]): void {
  for (const line of escapeLine(st, rawLine).split('\n')) splitLine(st, line, out)
}

export function createMarkdownSplitter() {
  let consumed = ''
  let st: SplitState = { escFence: false, fenceMinLen: null, current: [] }
  let closed: string[] = []
  const stats = { updates: 0, committedLines: 0, tailChars: 0 }
  return {
    stats,
    /** closed: committed blocks (same array, append-only); tail: the blocks still open to change. */
    update(text: string): { closed: readonly string[]; tail: string[] } {
      stats.updates++
      if (!text.startsWith(consumed)) {
        consumed = ''
        st = { escFence: false, fenceMinLen: null, current: [] }
        closed = []
      }
      const nl = text.lastIndexOf('\n')
      if (nl + 1 > consumed.length) {
        for (const line of text.slice(consumed.length, nl).split('\n')) { feed(st, line, closed); stats.committedLines++ }
        consumed = text.slice(0, nl + 1)
      }
      const t: SplitState = { ...st, current: [...st.current] }
      const tail: string[] = []
      const partial = text.slice(nl + 1)
      feed(t, partial, tail)
      if (t.current.length > 0) tail.push(t.current.join('\n'))
      stats.tailChars += partial.length + st.current.reduce((n, l) => n + l.length + 1, 0)
      return { closed, tail }
    },
  }
}
export type MarkdownSplitter = ReturnType<typeof createMarkdownSplitter>
