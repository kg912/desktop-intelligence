/**
 * codeTokens — syntax colours for fenced code in the composer mirror (input box phase 2b, rule P12).
 * A small hand-written, line-local tokenizer: the only state carried from one line to the next is
 * "inside a block comment (slash-star … star-slash)". It colours what the user typed and makes no decision about it.
 * Output is escaped HTML; classes map to colour-only styles in inputEditor.css.
 *
 * Known limits (line-local by design): JS regex literals and template-literal interpolation are not
 * parsed, Python triple-quoted strings do not span lines, SQL "quoted identifiers" stay plain.
 */
import { escapeHtml } from './inputHighlight'

export type CodeLang = 'js' | 'json' | 'py' | 'sh' | 'sql'

const LANGS: Record<string, CodeLang> = {
  ts: 'js', tsx: 'js', js: 'js', jsx: 'js', typescript: 'js', javascript: 'js',
  json: 'json', py: 'py', python: 'py', bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', sql: 'sql',
}

/** Language from an opening fence's info string ("```ts title=x" → 'js'); null when unknown or absent. */
export function langOf(markerLine: string): CodeLang | null {
  const info = markerLine.trim().replace(/^`{3,}/, '').trim().split(/\s/)[0].toLowerCase()
  return LANGS[info] ?? null
}

/** Lines longer than this stay plain (P12). */
export const CODE_LINE_MAX = 2_000
/**
 * A line with a whitespace-free run longer than this (minified code, base64, long URLs) also stays plain.
 * Such a run wraps mid-word, and every colour span adds a sub-pixel rounding to the mirror's line width that
 * the textarea's single text run does not have; ~100 spans on one visual line were measured to move a
 * mid-word wrap by one glyph. Plain text has no spans, so it wraps exactly like the textarea.
 * ponytail: span-free colouring (the CSS Custom Highlight API) would lift this limit, at a per-keystroke Range cost.
 */
export const CODE_RUN_MAX = 40
const LONG_RUN = new RegExp(`\\S{${CODE_RUN_MAX + 1},}`)

const words = (s: string) => new Set(s.split(' '))
const KEYWORDS: Record<CodeLang, Set<string>> = {
  js: words('as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function if implements import in instanceof interface keyof let namespace new of private protected public readonly return satisfies static super switch this throw try type typeof var void while with yield'),
  json: new Set(),
  py: words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield'),
  sh: words('case do done elif else esac export fi for function if in local readonly return select then unset until while'),
  sql: words('add all alter and as asc between by case create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not offset on or order outer primary references returning right select set table then union unique update values view when where with'),
}
const LITERALS: Record<CodeLang, Set<string>> = {
  js: words('true false null undefined NaN Infinity'),
  json: words('true false null'),
  py: words('True False None'),
  sh: words('true false'),
  sql: words('null true false'),
}

// Alternatives, leftmost match wins: 1 line comment · 2 block-comment start · 3 string (an unterminated one
// runs to the end of the line) · 4 number · 5 identifier followed by "(" · 6 identifier.
const NUM = String.raw`\b(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)n?\b`
const str = (q: string) => `${q}(?:[^${q}\\\\]|\\\\.?)*${q}?`
const ID = String.raw`[A-Za-z_$][\w$]*`
const SCAN: Record<CodeLang, RegExp> = {
  js:   new RegExp(`(\\/\\/.*)|(\\/\\*)|(${str('"')}|${str("'")}|${str('`')})|(${NUM})|(${ID})(?=\\s*\\()|(${ID})`, 'g'),
  json: new RegExp(`((?!))|((?!))|(${str('"')})|(-?${NUM})|((?!))|(${ID})`, 'g'),
  py:   new RegExp(`(#.*)|((?!))|(${str('"')}|${str("'")})|(${NUM})|(${ID})(?=\\s*\\()|(${ID})`, 'g'),
  sh:   new RegExp(`((?<!\\S)#.*)|((?!))|(${str('"')}|'[^']*'?)|(${NUM})|(${ID})(?=\\s*\\()|(${ID})`, 'g'),
  sql:  new RegExp(`(--.*)|(\\/\\*)|(${str("'")})|(${NUM})|(${ID})(?=\\s*\\()|(${ID})`, 'g'),
}

const span = (cls: string, raw: string) => `<span class="${cls}">${escapeHtml(raw)}</span>`

/**
 * Highlights one line of code. `inBlock` says whether the line starts inside a block comment; the result
 * says whether the next line does. Never throws on unterminated strings or comments.
 */
export function tokenizeLine(line: string, lang: CodeLang, inBlock: boolean): { html: string; inBlock: boolean } {
  if (line.length > CODE_LINE_MAX || LONG_RUN.test(line)) return { html: escapeHtml(line), inBlock }
  let out = ''
  let at = 0
  if (inBlock) {
    const e = line.indexOf('*/')
    if (e < 0) return { html: line ? span('ie-cm', line) : '', inBlock: true }
    out += span('ie-cm', line.slice(0, e + 2))
    at = e + 2
  }
  const re = SCAN[lang]
  const sql = lang === 'sql'
  re.lastIndex = at
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) {
    const i = m.index
    out += escapeHtml(line.slice(at, i))
    if (m[2]) {
      const e = line.indexOf('*/', i + 2)
      if (e < 0) return { html: out + span('ie-cm', line.slice(i)), inBlock: true }
      out += span('ie-cm', line.slice(i, e + 2))
      at = re.lastIndex = e + 2
      continue
    }
    const t = m[0]
    if (m[1]) out += span('ie-cm', t)
    else if (m[3]) out += span('ie-str', t)
    else if (m[4]) out += span('ie-num', t)
    else {
      const w = sql ? t.toLowerCase() : t
      if (KEYWORDS[lang].has(w)) out += span('ie-kw', t)
      else if (LITERALS[lang].has(w)) out += span('ie-lit', t)
      else if (m[5]) out += span('ie-fn', t)
      else out += escapeHtml(t)
    }
    at = i + t.length
  }
  return { html: out + escapeHtml(line.slice(at)), inBlock: false }
}
