/**
 * inputHighlight — pure (text, tier) → HTML for the composer's highlight mirror (specs/INPUT_BOX_SPEC.html §3, §5).
 * The output is escaped HTML built from the user's own text; nothing is evaluated. It is syntax colouring
 * only: classes map to colour/background/underline/box-shadow styles (inputEditor.css), never to anything
 * that changes glyph widths, so the textarea's caret stays on the mirror's text.
 */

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

const FENCE = /^\s*```/
// One pass per line, leftmost match wins: inline code, link, bold (an unclosed ** runs to the end of the
// line while typing), *italic*, _italic_.
const INLINE = /(`[^`]+`)|(\[[^\]]+\]\([^)]+\))|(\*\*[^*]+(?:\*\*|$))|((?<![*\w])\*[^*\s][^*]*?\*(?![*\w]))|((?<![_\w])_[^_\s][^_]*?_(?![_\w]))/g

function inline(s: string): string {
  let out = ''
  let last = 0
  for (const m of s.matchAll(INLINE)) {
    const i = m.index ?? 0
    out += escapeHtml(s.slice(last, i))
    const t = m[0]
    if (m[1]) out += mk('`') + span('ie-ic', escapeHtml(t.slice(1, -1))) + mk('`')
    else if (m[2]) {
      const mid = t.indexOf('](')
      out += mk('[') + span('ie-lk', escapeHtml(t.slice(1, mid))) + mk('](') + span('ie-lk', escapeHtml(t.slice(mid + 2, -1))) + mk(')')
    } else if (m[3]) {
      const closed = t.length >= 5 && t.endsWith('**')
      out += mk('**') + span('ie-b', escapeHtml(t.slice(2, closed ? -2 : undefined))) + (closed ? mk('**') : '')
    } else out += mk(t[0]) + span('ie-i', escapeHtml(t.slice(1, -1))) + mk(t[0])
    last = i + t.length
  }
  return out + escapeHtml(s.slice(last))
}

type LineKind = 'fence-marker' | 'in-fence' | 'text'

function lineHtml(ln: string, kind: LineKind, tier: 'full' | 'lite'): string {
  if (kind === 'fence-marker') return span('ie-fence ie-fm', escapeHtml(ln))
  if (kind === 'in-fence') return span('ie-fence', escapeHtml(ln))
  if (tier === 'lite') return escapeHtml(ln)
  let m: RegExpMatchArray | null
  if ((m = ln.match(/^(#{1,6})(?:(\s+)(.*))?$/))) return mk(m[1]) + (m[2] ? m[2] + (m[3] ? span('ie-h', inline(m[3])) : '') : '')
  if ((m = ln.match(/^(\s*)([-*+]|\d+\.)(\s+)(.*)$/))) return escapeHtml(m[1]) + span('ie-li', escapeHtml(m[2])) + m[3] + inline(m[4])
  if ((m = ln.match(/^(>\s?)(.*)$/))) return mk(m[1]) + span('ie-bq', inline(m[2]))
  return inline(ln)
}

// P4: per-line cache keyed by (tier, line kind, text); a keystroke recomputes only the changed line.
const CACHE_MAX = 3_000
const cache = new Map<string, string>()

/**
 * Highlight HTML for the mirror. Lines are joined with '\n' (the mirror is pre-wrap, like the textarea);
 * a trailing newline gets a zero-width space so the last, empty line has height. 'off' returns ''.
 */
export function highlight(text: string, tier: HighlightTier = tierFor(text.length)): string {
  if (tier === 'off') return ''
  const lines = text.split('\n')
  const out = new Array<string>(lines.length)
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    const marker = FENCE.test(ln)
    const kind: LineKind = marker ? 'fence-marker' : inFence ? 'in-fence' : 'text'
    if (marker) inFence = !inFence
    const key = tier[0] + kind[0] + ln
    let h = cache.get(key)
    if (h === undefined) {
      h = lineHtml(ln, kind, tier)
      if (cache.size >= CACHE_MAX) cache.clear()
      cache.set(key, h)
    }
    out[i] = h
  }
  const html = out.join('\n')
  return text.endsWith('\n') ? html + '​' : html
}
