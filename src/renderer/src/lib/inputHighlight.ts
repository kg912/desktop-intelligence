/**
 * inputHighlight — pure (text, tier) → HTML for the composer's highlight mirror (specs/INPUT_BOX_SPEC.html §3–§5).
 * The output is escaped HTML built from the user's own text; nothing is evaluated. It is syntax colouring
 * only: classes map to colour/background/underline/box-shadow styles (inputEditor.css), never to anything
 * that changes glyph widths, so the textarea's caret stays on the mirror's text.
 */
import { MAX_COMMANDS, isFenceLine, lineTokenRanges } from './slashTokens'

/** P1 length tiers: full highlight up to 4,000 chars, skill tokens + fences to 12,000, no mirror above. */
export const FULL_TIER_MAX = 4_000
export const LITE_TIER_MAX = 12_000
export type HighlightTier = 'full' | 'lite' | 'off'

export function tierFor(length: number): HighlightTier {
  return length <= FULL_TIER_MAX ? 'full' : length <= LITE_TIER_MAX ? 'lite' : 'off'
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const span = (cls: string, html: string) => `<span class="${cls}">${html}</span>`
const mk = (s: string) => span('ie-mk', escapeHtml(s))

// Leftmost match wins: inline code, link, bold (an unclosed ** runs to the end of the line while typing),
// *italic*, _italic_.
const INLINE = /(`[^`]+`)|(\[[^\]]+\]\([^)]+\))|(\*\*[^*]+(?:\*\*|$))|((?<![*\w])\*[^*\s][^*]*?\*(?![*\w]))|((?<![_\w])_[^_\s][^_]*?_(?![_\w]))/g

/**
 * Highlights one line. Every piece of raw text goes through seg(from, to), which wraps the /skill-name
 * tokens (slashTokens.lineTokenRanges, computed on the whole line) that fall inside it in the NEUTRAL
 * token style — so a token gets the same answer here as in findSlashTokens, wherever it sits (heading,
 * list, bold, link text). Tokens never straddle markup: their end set holds no delimiter but ")", which
 * closes the segment after them. Inline code is excluded from the ranges.
 */
function lineHtml(ln: string, tokens: Array<[number, number]>, tier: 'full' | 'lite'): string {
  const seg = (from: number, to: number) => {
    let out = ''
    let at = from
    for (const [s, e] of tokens) {
      if (e <= from || s >= to) continue
      out += escapeHtml(ln.slice(at, s)) + span('ie-sk', escapeHtml(ln.slice(s, e)))
      at = e
    }
    return out + escapeHtml(ln.slice(at, to))
  }
  if (tier === 'lite') return seg(0, ln.length)

  const inline = (from: number, to: number) => {
    const s = ln.slice(from, to)
    let out = ''
    let last = 0
    for (const m of s.matchAll(INLINE)) {
      const i = m.index ?? 0
      const a = from + i
      const t = m[0]
      out += seg(from + last, a)
      if (m[1]) out += mk('`') + span('ie-ic', escapeHtml(t.slice(1, -1))) + mk('`')
      else if (m[2]) {
        const mid = t.indexOf('](')
        out += mk('[') + span('ie-lk', seg(a + 1, a + mid)) + mk('](') + span('ie-lk', seg(a + mid + 2, a + t.length - 1)) + mk(')')
      } else if (m[3]) {
        const closed = t.length >= 5 && t.endsWith('**')
        out += mk('**') + span('ie-b', seg(a + 2, a + t.length - (closed ? 2 : 0))) + (closed ? mk('**') : '')
      } else out += mk(t[0]) + span('ie-i', seg(a + 1, a + t.length - 1)) + mk(t[0])
      last = i + t.length
    }
    return out + seg(from + last, to)
  }

  let m: RegExpMatchArray | null
  if ((m = ln.match(/^(#{1,6})(?:(\s+)(.*))?$/))) {
    const c = m[1].length + (m[2]?.length ?? 0)
    return mk(m[1]) + (m[2] ? m[2] + (m[3] ? span('ie-h', inline(c, ln.length)) : '') : '')
  }
  if ((m = ln.match(/^(\s*)([-*+]|\d+\.)(\s+)(.*)$/))) {
    const c = m[1].length + m[2].length + m[3].length
    return escapeHtml(m[1]) + span('ie-li', escapeHtml(m[2])) + m[3] + inline(c, ln.length)
  }
  if ((m = ln.match(/^(>\s?)(.*)$/))) return mk(m[1]) + span('ie-bq', inline(m[1].length, ln.length))
  return inline(0, ln.length)
}

// P4: per-line cache keyed by (tier, line kind, commands still allowed, text); a keystroke recomputes
// only the changed line (and later lines only if it changed how many of the 3 commands are used).
const CACHE_MAX = 3_000
const cache = new Map<string, { html: string; used: number }>()

/**
 * Highlight HTML for the mirror. Lines are joined with '\n' (the mirror is pre-wrap, like the textarea);
 * a trailing newline gets a zero-width space so the last, empty line has height. 'off' returns ''.
 * Only the first MAX_COMMANDS tokens of the message are highlighted (spec §4: up to 3 commands).
 */
export function highlight(text: string, tier: HighlightTier = tierFor(text.length)): string {
  if (tier === 'off') return ''
  const lines = text.split('\n')
  const out = new Array<string>(lines.length)
  let inFence = false
  let left = MAX_COMMANDS
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    const marker = isFenceLine(ln)
    const kind = marker ? 'm' : inFence ? 'f' : 't'
    if (marker) inFence = !inFence
    const key = tier[0] + kind + left + ln
    let hit = cache.get(key)
    if (hit === undefined) {
      if (kind === 'm') hit = { html: span('ie-fence ie-fm', escapeHtml(ln)), used: 0 }
      else if (kind === 'f') hit = { html: span('ie-fence', escapeHtml(ln)), used: 0 }
      else {
        const tokens = lineTokenRanges(ln).slice(0, left)
        hit = { html: lineHtml(ln, tokens, tier), used: tokens.length }
      }
      if (cache.size >= CACHE_MAX) cache.clear()
      cache.set(key, hit)
    }
    left -= hit.used
    out[i] = hit.html
  }
  const html = out.join('\n')
  return text.endsWith('\n') ? html + '​' : html
}
