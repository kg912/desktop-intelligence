/**
 * slashTokens — the /skill-name command grammar (specs/INPUT_BOX_SPEC.html §4). Pure; no skills data needed.
 *
 * A token is "/" + [a-z0-9][a-z0-9-]{0,63} (at most 64 name characters), where the "/" is at the start of
 * the text or after whitespace, and the token ends at whitespace, the end of the text, or . , ; : ! ? )
 * So "/usr/local/bin" is not a token ("/usr" is followed by "/"), nor is the "/b" in "a/b".
 * Tokens inside fenced code or inline code are ignored. Only the first 3 in a message count.
 * Highlighting is advisory: the message is always sent exactly as typed.
 */

export const MAX_COMMANDS = 3
export const MAX_COMMAND_NAME = 64

export const SLASH_TOKEN_SOURCE = String.raw`(?<=^|\s)\/[a-z0-9][a-z0-9-]{0,63}(?=$|[\s.,;:!?)])`

export interface SlashToken {
  /** Without the slash. */
  name:  string
  /** Offsets into the text; text.slice(start, end) === '/' + name. */
  start: number
  end:   number
}

const FENCE = /^\s*```/
// Inline code spans are blanked with a character that is neither whitespace nor a name character,
// so masking never creates a new token boundary ("`x`/a" must not turn into " /a").
const CODE_SPAN = /`[^`]+`/g

/**
 * Token ranges [start, end) within ONE line outside a fence (inline code skipped), in order, uncapped.
 * The highlighter uses this per line, so highlighting and findSlashTokens agree by construction.
 */
export function lineTokenRanges(line: string): Array<[number, number]> {
  if (!line.includes('/')) return []
  const masked = line.replace(CODE_SPAN, (m) => '\u0001'.repeat(m.length))
  const out: Array<[number, number]> = []
  for (const m of masked.matchAll(new RegExp(SLASH_TOKEN_SOURCE, 'g'))) out.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
  return out
}

/**
 * Bare "/" (phase 2b): with the caret at `col` of a line outside a fence, whether the character just before
 * the caret is a lone "/" — at the start of the line or after whitespace, followed by whitespace or the end
 * of the line, not inside inline code. That "/" is a command being started; it is shown in the neutral style.
 */
export function bareSlashAt(line: string, col: number): boolean {
  if (col < 1 || line[col - 1] !== '/') return false
  if (col > 1 && !/\s/.test(line[col - 2])) return false
  if (col < line.length && !/\s/.test(line[col])) return false
  return line.replace(CODE_SPAN, (m) => '\u0001'.repeat(m.length))[col - 1] === '/'
}

/** Whether a line opens or closes a fenced code block. */
export const isFenceLine = (line: string) => FENCE.test(line)

export function findSlashTokens(text: string): SlashToken[] {
  const out: SlashToken[] = []
  let inFence = false
  let offset = 0
  for (const line of text.split('\n')) {
    const lineStart = offset
    offset += line.length + 1
    if (isFenceLine(line)) { inFence = !inFence; continue }
    if (inFence) continue
    for (const [s, e] of lineTokenRanges(line)) {
      out.push({ name: line.slice(s + 1, e), start: lineStart + s, end: lineStart + e })
      if (out.length === MAX_COMMANDS) return out
    }
  }
  return out
}

/**
 * The command under the caret, for the autocomplete popup (INPUT_BOX_SPEC §4 "Token range"): the token whose
 * name contains the caret (caret anywhere after its "/"), or a bare "/" just before the caret (query ''). Null
 * inside fences and inline code, and when the caret is in no token. Pure; no layout.
 */
export function tokenAtCaret(text: string, caret: number): { start: number; end: number; query: string } | null {
  if (caret < 1) return null
  let inFence = false
  let lineStart = 0
  for (const line of text.split('\n')) {
    const lineEnd = lineStart + line.length
    if (isFenceLine(line)) inFence = !inFence
    else if (caret >= lineStart && caret <= lineEnd) {
      if (inFence) return null
      const col = caret - lineStart
      for (const [s, e] of lineTokenRanges(line)) {
        if (col > s && col <= e) return { start: lineStart + s, end: lineStart + e, query: line.slice(s + 1, e) }
      }
      return bareSlashAt(line, col) ? { start: caret - 1, end: caret, query: '' } : null
    }
    if (caret <= lineEnd) return null
    lineStart = lineEnd + 1
  }
  return null
}
