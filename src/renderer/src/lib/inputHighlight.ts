/**
 * inputHighlight — pure (text, tier) → HTML for the composer's highlight mirror (specs/INPUT_BOX_SPEC.html §3–§5).
 * The output is escaped HTML built from the user's own text; nothing is evaluated. It is syntax colouring
 * only: classes map to colour/background/underline/box-shadow styles (inputEditor.css), never to anything
 * that changes glyph widths, so the textarea's caret stays on the mirror's text.
 */
import { MAX_COMMANDS, bareSlashAt, isFenceLine, lineTokenRanges } from './slashTokens'
import { getSkillIndexProvider, type SkillCommandInfo } from './skillIndex'
import { langOf, tokenizeLine, type CodeLang } from './codeTokens'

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
// Skill-aware token colours (input-box phase 4b): with a ready provider, a known skill is a red pill, an
// unscanned or moderate one amber, a locked one struck through; anything else keeps the neutral style.
// The class map is rebuilt only when the provider's list changes (its array identity), and its version is part of
// the line cache key, so a skills:changed repaints every line once.
let skillList: SkillCommandInfo[] | null = null
let skillClasses = new Map<string, string>()
let skillVersion = 0
function refreshSkillClasses(): void {
  const p = getSkillIndexProvider()
  const list = p.state === 'ready' ? p.list() : null
  if (list === skillList) return
  skillList = list
  skillVersion++
  skillClasses = new Map((list ?? []).map((s) => [s.slug,
    s.locked ? 'ie-sk ie-sk-lock' : s.tier === 'unscanned' || s.tier === 'moderate' || s.tier === 'review' ? 'ie-sk ie-sk-warn' : 'ie-sk ie-sk-ok']))
}

function lineHtml(ln: string, tokens: Array<[number, number]>, tier: 'full' | 'lite'): string {
  const seg = (from: number, to: number) => {
    let out = ''
    let at = from
    for (const [s, e] of tokens) {
      if (e <= from || s >= to) continue
      out += escapeHtml(ln.slice(at, s)) + span(skillClasses.get(ln.slice(s + 1, e)) ?? 'ie-sk', escapeHtml(ln.slice(s, e)))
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

// P4: per-line caches. Text lines are keyed by (tier, commands still allowed, bare-slash column, text): a
// keystroke recomputes only the changed line (and later lines only if it changed how many of the 3 commands
// are used). Code lines are keyed by (language, inside-block-comment, text).
const CACHE_MAX = 3_000
const cache = new Map<string, { html: string; used: number }>()
const codeCache = new Map<string, { html: string; inBlock: boolean }>()

const ZWSP = '​'

function codeLine(ln: string, lang: CodeLang, inBlock: boolean): { html: string; inBlock: boolean } {
  const key = lang + (inBlock ? '1' : '0') + ln
  let hit = codeCache.get(key)
  if (hit === undefined) {
    hit = tokenizeLine(ln, lang, inBlock)
    if (codeCache.size >= CACHE_MAX) codeCache.clear()
    codeCache.set(key, hit)
  }
  return hit
}

/**
 * Highlight HTML for the mirror (pre-wrap, like the textarea). 'off' returns ''.
 * Text lines are joined with '\n'. Every fenced line (markers, body, and an unclosed fence to the end) is a
 * block-level <div class="ie-fence">, so the tint forms one surface across blank lines; a block ends its
 * line itself, so '\n' goes only between two consecutive text lines. A text run ending in an empty line,
 * and an empty fenced line, get a zero-width space so the line keeps its height.
 * Only the first MAX_COMMANDS tokens of the message are highlighted (spec §4: up to 3 commands).
 * `caret` (a collapsed selection's offset, or -1) lights a bare "/" just before it (phase 2b).
 * Fenced code gets syntax colours in the full tier for known languages (P12); lite keeps the surface only.
 */
export function highlight(text: string, tier: HighlightTier = tierFor(text.length), caret = -1): string {
  if (tier === 'off' || text === '') return ''
  refreshSkillClasses()
  const lines = text.split('\n')
  const parts: string[] = []
  let prevText = false
  let lastEmpty = false
  let lastCls = ''
  let lastInner = ''
  const block = (cls: string, inner: string) => {
    if (prevText && lastEmpty) parts.push(ZWSP)
    parts.push(`<div class="${cls}">${inner || ZWSP}</div>`)
    prevText = false
    lastCls = cls
    lastInner = inner
  }
  let inFence = false
  let lang: CodeLang | null = null
  let inBlock = false
  let left = MAX_COMMANDS
  let offset = 0
  for (const ln of lines) {
    const lineStart = offset
    offset += ln.length + 1
    if (isFenceLine(ln)) {
      if (!inFence) { lang = tier === 'full' ? langOf(ln) : null; inBlock = false }
      block(inFence ? 'ie-fence ie-fm ie-fb' : 'ie-fence ie-fm ie-ft', escapeHtml(ln))
      inFence = !inFence
      continue
    }
    if (inFence) {
      if (lang) { const r = codeLine(ln, lang, inBlock); inBlock = r.inBlock; block('ie-fence', r.html) }
      else block('ie-fence', escapeHtml(ln))
      continue
    }
    const bare = caret >= lineStart && caret <= lineStart + ln.length && bareSlashAt(ln, caret - lineStart) ? caret - lineStart : -1
    const key = tier[0] + left + bare + ':' + skillVersion + '|' + ln
    let hit = cache.get(key)
    if (hit === undefined) {
      const tokens = lineTokenRanges(ln).slice(0, left)
      const used = tokens.length
      if (bare > 0) { tokens.push([bare - 1, bare]); tokens.sort((a, b) => a[0] - b[0]) }
      hit = { html: lineHtml(ln, tokens, tier), used }
      if (cache.size >= CACHE_MAX) cache.clear()
      cache.set(key, hit)
    }
    left -= hit.used
    if (prevText) parts.push('\n')
    parts.push(hit.html)
    prevText = true
    lastEmpty = ln === ''
  }
  if (prevText && lastEmpty) parts.push(ZWSP)
  else if (inFence) parts[parts.length - 1] = `<div class="${lastCls} ie-fb">${lastInner || ZWSP}</div>`
  return parts.join('')
}
