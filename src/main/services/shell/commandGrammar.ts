// The strict command grammar behind approval rules (specs/agent-shell-and-parity.md 3.3; D16). A grammar acceptance
// test, not a guess about what a command means: a sequence of simple commands joined by && || ; | or newlines; each
// is optional NAME=literal assignments, a literal program word, then literal arguments (bare words, single-quoted
// strings, double-quoted strings without $ or backticks) and redirections to literal targets. Everything else is
// `unparsed`; allow rules and the safe list never apply to it (shellRules.ts).
// Stricter than the spec on purpose (an unparsed command only ever asks): every `$` outside single quotes, any
// backslash escape outside `\"` and `\\` in double quotes, `#`, `!`, braces other than a literal `{}`, a single `&`,
// non-ASCII bytes, and shells that run a string (`bash -c`) are unparsed.

export interface Redirect { op: string; target: string }
export interface SimpleCommand {
  assignments: string[]
  /** Program and arguments, unquoted. */
  words: string[]
  redirects: Redirect[]
  /** What rules are matched against: the command itself, then each command a wrapper runs. */
  forms: string[][]
}
export type ParseResult = { kind: 'parsed'; commands: SimpleCommand[] } | { kind: 'unparsed'; reason: string }

const R = {
  expansion: 'expansion or substitution',
  group: 'subshell, group or brace',
  heredoc: 'here-document',
  keyword: 'eval, source, exec or a shell keyword',
  amp: 'a trailing & (use background: true)',
  backslash: 'a backslash escape',
  quote: 'an unterminated quote',
  char: 'a character the parser does not accept',
  empty: 'an empty command',
  redirect: 'a redirection without a target',
  shellString: 'a shell that runs a string',
  wrapper: 'a wrapper whose command cannot be determined',
  pattern: 'a program name that is a pattern',
}

class Unparsed extends Error {}
const fail = (reason: string): never => { throw new Unparsed(reason) }

type Tok = { t: 'word'; v: string; assignable: boolean } | { t: 'op'; v: string } | { t: 'redir'; v: string }

/** Bare-word characters: printable ASCII minus shell syntax. */
const BARE = /^[A-Za-z0-9_./:@%+,=~^*?[\]-]$/

function lex(text: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === ' ' || c === '\t') { i++; continue }
    if (c === '\n' || c === ';') { out.push({ t: 'op', v: c === '\n' ? '\n' : ';' }); i++; continue }
    if (c === '&') {
      if (text[i + 1] === '&') { out.push({ t: 'op', v: '&&' }); i += 2; continue }
      fail(R.amp)
    }
    if (c === '|') {
      if (text[i + 1] === '|') { out.push({ t: 'op', v: '||' }); i += 2; continue }
      out.push({ t: 'op', v: '|' }); i++; continue
    }
    if (c === '<' || c === '>') { i = redirect(text, i, '', out); continue }
    // A word: bare runs and quoted pieces glued together.
    let v = ''
    let quoted = false
    const start = i
    while (i < text.length) {
      const d = text[i]
      if (d === "'") {
        const end = text.indexOf("'", i + 1)
        if (end < 0) fail(R.quote)
        v += text.slice(i + 1, end); i = end + 1; quoted = true
      } else if (d === '"') {
        i++
        for (;;) {
          if (i >= text.length) fail(R.quote)
          const e = text[i]
          if (e === '"') { i++; break }
          if (e === '$' || e === '`') fail(R.expansion)
          if (e === '\\') {
            if (text[i + 1] === '"' || text[i + 1] === '\\') { v += text[i + 1]; i += 2; continue }
            fail(R.backslash)
          }
          if (e.charCodeAt(0) > 0x7e || (e.charCodeAt(0) < 0x20 && e !== '\t')) fail(R.char)
          v += e; i++
        }
        quoted = true
      } else if (d === '{' && text[i + 1] === '}') { v += '{}'; i += 2
      } else if (BARE.test(d)) { v += d; i++
      } else if (d === ' ' || d === '\t' || d === '\n' || d === ';' || d === '&' || d === '|') break
      else if ((d === '<' || d === '>') && /^\d+$/.test(text.slice(start, i)) && !quoted) {
        i = redirect(text, i, v, out); v = ''; break
      } else if (d === '<' || d === '>') break
      else if (d === '$' || d === '`') fail(R.expansion)
      else if (d === '(' || d === ')' || d === '{' || d === '}') fail(R.group)
      else if (d === '\\') fail(R.backslash)
      else fail(R.char)
    }
    if (i > start && (v !== '' || quoted)) out.push({ t: 'word', v, assignable: !quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(text.slice(start, i)) })
  }
  return out
}

/** `>`, `>>`, `<`, `N>`, `N>>`, `N>&M`, `>&M`; here-documents, `&>` and process substitution are refused. */
function redirect(text: string, i: number, fd: string, out: Tok[]): number {
  const c = text[i]
  if (c === '<' && text[i + 1] === '<') fail(R.heredoc)
  if (c === '<' && text[i + 1] === '(') fail(R.group)
  if (c === '>' && text[i + 1] === '(') fail(R.group)
  let op = fd + c
  let j = i + 1
  if (c === '>' && text[j] === '>') { op += '>'; j++ }
  if (text[j] === '&') {
    const m = /^&(\d+)/.exec(text.slice(j))
    if (!m) fail(R.amp)
    out.push({ t: 'redir', v: `${op}&${m![1]}` })
    return j + m![0].length
  }
  out.push({ t: 'redir', v: op })
  return j
}

const KEYWORDS = new Set(['eval', 'source', '.', 'exec', 'function', 'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', 'coproc', '[[', ']]', '!', '{', '}', 'declare', 'typeset', 'local', 'export', 'readonly', 'alias', 'trap', 'builtin', 'enable'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh'])

interface WrapSpec { withArg: string[]; noArg: string[]; longWithArg?: string[]; positional?: number; skipAssignments?: boolean; refuse?: string[] }
const WRAPPERS: Record<string, WrapSpec> = {
  env: { withArg: ['-u', '-C'], noArg: ['-i', '-0', '-v', '--ignore-environment', '--null'], longWithArg: ['--unset', '--chdir'], skipAssignments: true, refuse: ['-S', '--split-string'] },
  sudo: { withArg: ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T'], noArg: ['-E', '-H', '-n', '-k', '-K', '-b', '-P', '-A', '-S'], longWithArg: ['--user', '--group', '--host', '--prompt', '--chdir'], refuse: ['-s', '-i', '-l', '-v', '-e', '--shell', '--login', '--edit'] },
  nice: { withArg: ['-n'], noArg: [], longWithArg: ['--adjustment'] },
  nohup: { withArg: [], noArg: [] },
  time: { withArg: [], noArg: ['-p'] },
  timeout: { withArg: ['-s', '-k'], noArg: ['-v', '--preserve-status', '--foreground', '--verbose'], longWithArg: ['--signal', '--kill-after'], positional: 1 },
  command: { withArg: [], noArg: ['-p'], refuse: ['-v', '-V'] },
  xargs: { withArg: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a'], noArg: ['-0', '-r', '-t', '-p', '-x', '-o', '--null', '--no-run-if-empty', '--verbose'], longWithArg: ['--max-args', '--max-procs', '--delimiter', '--arg-file'] },
  setsid: { withArg: [], noArg: ['-f', '-w', '-c', '--fork', '--wait', '--ctty'] },
  stdbuf: { withArg: ['-i', '-o', '-e'], noArg: [], longWithArg: ['--input', '--output', '--error'] },
}

/** The command a wrapper runs, or null when it runs none (`xargs` alone); throws when it cannot be determined. */
function unwrap(words: string[]): string[] | null {
  const spec = WRAPPERS[words[0]]
  let i = 1
  let positional = spec.positional ?? 0
  while (i < words.length) {
    const w = words[i]
    if (w === '--') { i++; break }
    if (spec.refuse?.includes(w) || spec.refuse?.some((r) => r.startsWith('--') && w.startsWith(`${r}=`))) fail(R.wrapper)
    if (spec.noArg.includes(w)) { i++; continue }
    if (spec.withArg.includes(w)) { if (i + 1 >= words.length) fail(R.wrapper); i += 2; continue }
    if (spec.longWithArg?.some((l) => w.startsWith(`${l}=`))) { i++; continue }
    if (/^-[A-Za-z]./.test(w) && spec.withArg.includes(w.slice(0, 2))) { i++; continue } // attached: -n1, -I{}, -oL
    if (words[0] === 'nice' && /^-\d+$/.test(w)) { i++; continue }
    if (w.startsWith('-')) fail(R.wrapper)
    if (spec.skipAssignments && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue }
    if (positional > 0) { positional--; i++; continue }
    break
  }
  if (positional > 0) fail(R.wrapper)
  if (i >= words.length) return words[0] === 'xargs' ? null : fail(R.wrapper)
  return words.slice(i)
}

function formsOf(words: string[]): string[][] {
  checkForm(words)
  const forms = [words]
  let cur = words
  while (WRAPPERS[cur[0]]) {
    const inner = unwrap(cur)
    if (!inner) break
    checkForm(inner)
    forms.push(inner)
    cur = inner
  }
  return forms
}

/** Every form, the wrapped ones included: a keyword, a pattern or a shell running a string is unparsed. */
function checkForm(words: string[]): void {
  const p = words[0]
  if (p === '') fail(R.empty)
  if (KEYWORDS.has(p)) fail(R.keyword)
  if (/[*?[\]]/.test(p)) fail(R.pattern)
  if (SHELLS.has(p) && words.slice(1).some((w) => /^-[A-Za-z]*c/.test(w))) fail(R.shellString)
}

export function parseCommand(text: string): ParseResult {
  try {
    const toks = lex(text)
    const commands: SimpleCommand[] = []
    let cur: Tok[] = []
    const flush = (end: boolean) => {
      if (cur.length === 0) { if (end) return; fail(R.empty) }
      commands.push(simple(cur))
      cur = []
    }
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k]
      if (t.t === 'op') {
        const last = k === toks.length - 1 || toks.slice(k + 1).every((x) => x.t === 'op' && x.v === '\n')
        if (cur.length === 0 && t.v === '\n' && commands.length > 0) continue
        flush(last && (t.v === ';' || t.v === '\n'))
        if (last && (t.v === ';' || t.v === '\n')) break
        if (last) fail(R.empty)
      } else cur.push(t)
    }
    if (cur.length) flush(true)
    if (commands.length === 0) fail(R.empty)
    return { kind: 'parsed', commands }
  } catch (e) {
    if (e instanceof Unparsed) return { kind: 'unparsed', reason: e.message }
    throw e
  }
}

function simple(toks: Tok[]): SimpleCommand {
  const assignments: string[] = []
  const words: string[] = []
  const redirects: Redirect[] = []
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]
    if (t.t === 'redir') {
      if (/&\d+$/.test(t.v)) { redirects.push({ op: t.v, target: '' }); continue }
      const target = toks[k + 1]
      if (!target || target.t !== 'word') fail(R.redirect)
      redirects.push({ op: t.v, target: (target as { v: string }).v })
      k++
    } else if (t.t === 'word') {
      if (words.length === 0 && t.assignable) assignments.push(t.v)
      else words.push(t.v)
    }
  }
  if (words.length === 0) fail(R.empty)
  return { assignments, words, redirects, forms: formsOf(words) }
}

/**
 * Words the tokenizer can still see in any text (quotes and backslashes dropped, split on shell syntax): what deny
 * and ask rules are matched against for an unparsed command, conservatively (a possible match is a match).
 */
export function visibleWords(text: string): string[] {
  return text.split(/[\s;&|()<>{}$`]+/).map((w) => w.replace(/['"\\]/g, '')).filter(Boolean)
}
