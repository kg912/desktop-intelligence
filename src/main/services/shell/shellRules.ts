// Approval rules and modes for shell commands (specs/agent-shell-and-parity.md 3.3; D16). Pure: rules come only
// from the arguments (the user's settings, chat-scoped allows, per-step narrowing); this module reads no files, so a
// repository can never supply rules (X32). Isolation is a separate axis: nothing here widens the sandbox.
//
// Order: hard denials (the caller's: not ready, cap, blocked) → deny rules → [bypass-all] → ask rules → allow rules
// (parsed commands only, every simple command) → [trust] → mode default. Matching: deny and ask rules see every form
// of every simple command (wrapped commands, words without assignments) or, for an unparsed command, any run of the
// words the tokenizer can see (a possible match is a match). Allow rules and the safe list see only the outermost
// form with its assignments, and never an unparsed command; the auto-in-sandbox default never runs one either
// (D16: "anything the parser does not accept is never auto-allowed"). Only the user's own trust or bypass-all skip
// the dialog for it.

import { parseCommand, visibleWords, type SimpleCommand } from './commandGrammar'
import type { ShellApprovalMode, ShellIsolation } from '../../../shared/agentTools'

export interface ShellRules { deny: string[]; ask: string[]; allow: string[] }
/** Per-step rules may only narrow (a planner can never grant itself approval). */
export interface AgentRules { deny?: string[]; ask?: string[] }

export interface DecideInput {
  command: string
  rules: ShellRules
  /** "Allow <pattern> for this chat" entries: chat-scoped, never persisted. */
  chatAllow?: string[]
  agentRules?: AgentRules
  mode: ShellApprovalMode
  isolation: ShellIsolation
  bypassAll: boolean
  trusted: boolean
  /** Who asks: the refusal text of a git write names git_commit (chat) or the run's changes panel (worker). */
  surface?: 'chat' | 'worker'
}

export interface Decision {
  action: 'deny' | 'ask' | 'allow'
  source: 'git-write' | 'deny-rule' | 'ask-rule' | 'allow-rule' | 'chat-allow' | 'bypass' | 'trust' | 'safe-list' | 'mode'
  reason: string
  rule?: string
  /** Why the parser did not accept the command, when it did not. */
  unparsed?: string
}

const norm = (s: string) => s.trim().split(/\s+/).join(' ')
const regexCache = new Map<string, RegExp>()

/** `*` matches any run of characters; a trailing ` *` also matches nothing after the prefix; otherwise exact. */
function toRegex(pattern: string): RegExp {
  const p = norm(pattern)
  let re = regexCache.get(p)
  if (!re) {
    const trailing = p.endsWith(' *')
    const body = (trailing ? p.slice(0, -2) : p).split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    re = new RegExp(`^${body}${trailing ? '(?: .*)?' : ''}$`, 's')
    regexCache.set(p, re)
  }
  return re
}

export const matchesRule = (pattern: string, text: string): boolean => toRegex(pattern).test(norm(text))

/** Deny / ask matching: any form of a parsed command, or any visible run of words of an unparsed one. */
function conservativeHit(patterns: string[], parsed: SimpleCommand[] | null, text: string): string | undefined {
  if (parsed) return patterns.find((p) => parsed.some((c) => c.forms.some((f) => matchesRule(p, f.join(' ')))))
  const w = visibleWords(text)
  return patterns.find((p) => {
    const first = norm(p).split(' ')[0]
    for (let i = 0; i < w.length; i++) {
      if (!first.includes('*') && w[i] !== first) continue
      for (let j = i + 1; j <= w.length; j++) if (matchesRule(p, w.slice(i, j).join(' '))) return true
    }
    return false
  })
}

const outer = (c: SimpleCommand) => [...c.assignments, ...c.words].join(' ')

// ---- v3 V4a: git subcommands that write a repository never run in the sandbox (it would not reach the user's). ----
const GIT_WRITE = new Set(['add', 'commit', 'checkout', 'switch', 'restore', 'reset', 'merge', 'rebase', 'stash', 'tag', 'cherry-pick', 'am', 'apply', 'clean', 'rm', 'mv', 'pull', 'push', 'fetch', 'remote', 'config', 'worktree', 'gc', 'prune', 'update-ref', 'init', 'clone'])
/** git's global options that take a value, so the subcommand is the first word after them. */
const GIT_OPT_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix'])

/** R11 (specs/agent-harness-reliability.md 5.7): `git branch` only lists when every argument is one of these flags. */
const GIT_BRANCH_READ: FlagSpec = { noArg: ['--show-current', '--list', '-a', '-r', '-v'] }
const branchReads = (args: string[]): boolean => args.every((a) => a.startsWith('-') && a !== '--') && flagsOk(args, GIT_BRANCH_READ)

/** The write subcommand `words` (a git invocation) runs, or null. `branch` writes unless every argument is a read flag. */
function gitWrite(words: string[]): string | null {
  if (words[0] !== 'git' && !words[0]?.endsWith('/git')) return null
  let k = 1
  while (k < words.length && words[k].startsWith('-')) k += GIT_OPT_ARG.has(words[k]) ? 2 : 1
  const sub = words[k]
  if (!sub) return null
  if (sub === 'branch') return branchReads(words.slice(k + 1)) ? null : sub
  return GIT_WRITE.has(sub) ? sub : null
}

function gitWriteHit(parsed: SimpleCommand[] | null, text: string): string | null {
  if (parsed) {
    for (const c of parsed) for (const f of c.forms) { const sub = gitWrite(f); if (sub) return sub }
    return null
  }
  const w = visibleWords(text)
  for (let i = 0; i < w.length; i++) { const sub = gitWrite(w.slice(i)); if (sub) return sub }
  return null
}

export function decide(i: DecideInput): Decision {
  const p = parseCommand(i.command)
  const parsed = p.kind === 'parsed' ? p.commands : null
  const unparsed = p.kind === 'unparsed' ? { unparsed: p.reason } : {}
  // First, before rules, bypass and trust: nothing can let a git write run in the sandbox (v3 3.3).
  const git = gitWriteHit(parsed, i.command)
  if (git) {
    const where = i.surface === 'worker' ? "The user commits from the run's changes panel." : 'Use the git_commit tool.'
    const why = `git ${git} is not run in the sandbox: it would not reach your repository. ${where}`
    // R11: a refused compound names what was refused and what may still run (nothing ran: the whole line is refused).
    if (parsed && parsed.length > 1) {
      const refused = parsed.filter((c) => c.forms.some((f) => gitWrite(f)))
      const rest = parsed.filter((c) => !refused.includes(c))
      const q = (cs: SimpleCommand[]) => cs.map((c) => `"${outer(c)}"`)
      const named = q(refused)
      const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)} are` : `${named[0]} is`
      const tail = rest.length ? ` The rest may be run without it: ${q(rest).join(', ')}.` : ''
      return { action: 'deny', source: 'git-write', reason: `Nothing ran: ${list} refused. ${why}${tail}`, ...unparsed }
    }
    return { action: 'deny', source: 'git-write', reason: why, ...unparsed }
  }
  const deny = conservativeHit([...i.rules.deny, ...(i.agentRules?.deny ?? [])], parsed, i.command)
  if (deny) return { action: 'deny', source: 'deny-rule', rule: deny, reason: `Denied by your rule "${deny}".`, ...unparsed }
  if (i.bypassAll) return { action: 'allow', source: 'bypass', reason: 'Bypass-all is on for this chat.', ...unparsed }
  const ask = conservativeHit([...i.rules.ask, ...(i.agentRules?.ask ?? [])], parsed, i.command)
  if (ask) return { action: 'ask', source: 'ask-rule', rule: ask, reason: `Your rule "${ask}" asks first.`, ...unparsed }
  if (parsed) {
    const via = parsed.map((c) => {
      const t = outer(c)
      const r = i.rules.allow.find((a) => matchesRule(a, t))
      if (r) return { rule: r, chat: false }
      const ch = i.chatAllow?.find((a) => matchesRule(a, t))
      return ch ? { rule: ch, chat: true } : null
    })
    if (via.every(Boolean)) {
      const chat = via.find((v) => v!.chat)
      const rule = (chat ?? via[0])!.rule
      return { action: 'allow', source: chat ? 'chat-allow' : 'allow-rule', rule, reason: `Allowed by ${chat ? 'the chat rule' : 'your rule'} "${rule}".` }
    }
  }
  if (i.trusted) return { action: 'allow', source: 'trust', reason: 'You trust this agent.', ...unparsed }
  if (parsed && i.mode === 'ask-unless-safe' && parsed.every(isSafe)) return { action: 'allow', source: 'safe-list', reason: 'Every command is on the safe list.' }
  if (parsed && i.mode === 'auto-in-sandbox' && i.isolation === 'vm') return { action: 'allow', source: 'mode', reason: 'Runs without asking in the virtual machine.' }
  return { action: 'ask', source: 'mode', reason: parsed ? 'Asks before every command.' : `Asks because the command uses ${p.kind === 'unparsed' ? p.reason : ''}.`, ...unparsed }
}

// ---- The built-in safe list (data). Each entry names the flags it permits; any other flag makes it not safe. ----

interface FlagSpec { noArg: string[]; withArg?: string[]; withTwoArgs?: string[]; numeric?: boolean }
const SAFE: Record<string, FlagSpec> = {
  ls: { noArg: ['-a', '-A', '-l', '-h', '-R', '-1', '-t', '-r', '-S', '-d', '-F', '-G', '-i', '-n', '-s', '-p', '-u', '-c', '-x', '-C', '-m', '--all', '--almost-all', '--human-readable', '--recursive', '--reverse', '--directory', '--classify'] },
  pwd: { noArg: ['-L', '-P'] },
  cat: { noArg: ['-n', '-b', '-s', '-e', '-t', '-v', '-A', '-E', '-T', '-u'] },
  head: { noArg: ['-q', '-v'], withArg: ['-n', '-c'], numeric: true },
  tail: { noArg: ['-q', '-v', '-r'], withArg: ['-n', '-c'], numeric: true },
  wc: { noArg: ['-l', '-w', '-c', '-m', '-L'] },
  sort: { noArg: ['-n', '-r', '-u', '-f', '-b', '-h', '-V', '-s', '-g', '-M', '-d', '-i', '-c'], withArg: ['-k', '-t'] },
  uniq: { noArg: ['-c', '-d', '-u', '-i'], withArg: ['-f', '-s', '-w'] },
  diff: { noArg: ['-u', '-r', '-q', '-N', '-w', '-b', '-B', '-i', '-s', '-y', '--brief'], withArg: ['-U'] },
  stat: { noArg: ['-L', '-f', '-t'], withArg: ['-c'] },
  file: { noArg: ['-b', '-i', '-L'] },
  which: { noArg: ['-a'] },
  date: { noArg: ['-u', '-R', '-I'] },
  true: { noArg: [] },
  grep: {
    noArg: ['-r', '-R', '-n', '-i', '-v', '-l', '-L', '-c', '-w', '-x', '-E', '-F', '-G', '-h', '-H', '-o', '-s', '-q', '-a', '-I', '--recursive', '--line-number', '--ignore-case', '--invert-match', '--files-with-matches', '--count', '--word-regexp', '--fixed-strings', '--extended-regexp', '--only-matching', '--no-messages', '--quiet', '--text'],
    withArg: ['-e', '-A', '-B', '-C', '-m', '--include', '--exclude', '--exclude-dir', '--max-count'],
  },
  rg: {
    noArg: ['-n', '-i', '-l', '-c', '-w', '-F', '-S', '-s', '-v', '-x', '-L', '-u', '-H', '-N', '-o', '--hidden', '--no-ignore', '--files', '--files-with-matches', '--count', '--fixed-strings', '--smart-case', '--case-sensitive', '--ignore-case', '--line-number', '--no-heading', '--vimgrep', '--json'],
    withArg: ['-g', '-t', '-T', '-A', '-B', '-C', '-m', '-e', '-d', '-M', '--glob', '--type', '--type-not', '--max-count', '--max-depth', '--max-columns'],
  },
  jq: {
    noArg: ['-r', '-c', '-n', '-s', '-e', '-S', '-j', '-a', '-M', '--tab', '--raw-output', '--compact-output', '--null-input', '--slurp', '--exit-status', '--sort-keys', '--join-output', '--ascii-output'],
    withArg: ['--indent'],
    withTwoArgs: ['--arg', '--argjson'],
  },
}
const FIND_FORBIDDEN = ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fls']
const GIT_SAFE = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'branch'])
const GIT_FORBIDDEN = ['-c', '--config-env', '--ext-diff', '--output', '--exec-path']

function flagsOk(args: string[], s: FlagSpec): boolean {
  for (let k = 0; k < args.length; k++) {
    const w = args[k]
    if (w === '--') return true
    if (!w.startsWith('-') || w === '-') continue
    if (s.numeric && /^-\d+$/.test(w)) continue
    if (w.startsWith('--')) {
      const name = w.split('=')[0]
      if (s.noArg.includes(name) && name === w) continue
      if (s.withArg?.includes(name)) { if (name === w) k++; continue }
      if (s.withTwoArgs?.includes(w)) { k += 2; continue }
      return false
    }
    if (s.withArg?.includes(w.slice(0, 2))) { if (w.length === 2) k++; continue }
    if (![...w.slice(1)].every((ch) => s.noArg.includes(`-${ch}`))) return false
  }
  return true
}

export function isSafe(c: SimpleCommand): boolean {
  if (c.assignments.length) return false
  if (!c.redirects.every((r) => r.target === '/dev/null' || (r.target === '' && /&\d+$/.test(r.op)))) return false
  const [prog, ...args] = c.words
  if (prog === 'find') return !args.some((a) => FIND_FORBIDDEN.includes(a) || a.startsWith('-fprint'))
  if (prog === 'git') {
    const [sub, ...rest] = args
    if (!sub || !GIT_SAFE.has(sub)) return false
    if (sub === 'branch') return branchReads(rest)
    return !rest.some((a) => GIT_FORBIDDEN.some((f) => a === f || a.startsWith(`${f}=`)))
  }
  const spec = SAFE[prog]
  return !!spec && flagsOk(args, spec)
}

/** The editable pattern offered by "Allow <pattern> for this chat"; null unless the command is one parsed command. */
export function suggestPattern(command: string): string | null {
  const p = parseCommand(command)
  if (p.kind !== 'parsed' || p.commands.length !== 1 || p.commands[0].assignments.length) return null
  const [w0, w1] = p.commands[0].words
  return w1 !== undefined && !w1.startsWith('-') ? `${w0} ${w1} *` : `${w0} *`
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [])

/** Per-step rules from a plan: deny and ask only; an allow entry is dropped. */
export const sanitizeAgentRules = (raw: unknown): Required<AgentRules> => {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return { deny: strings(r.deny), ask: strings(r.ask) }
}

/** Settings → "Test a command": what the saved rules and mode decide, never with bypass or trust; the parsed commands. */
export function testCommand(command: string, o: { rules: ShellRules; mode: ShellApprovalMode; isolation: ShellIsolation }): { action: Decision['action']; reason: string; commands: string[] | null; unparsed?: string } {
  const d = decide({ command, rules: o.rules, mode: o.mode, isolation: o.isolation, bypassAll: false, trusted: false })
  const p = parseCommand(command)
  return { action: d.action, reason: d.reason, commands: p.kind === 'parsed' ? p.commands.map((c) => [...c.assignments, ...c.words].join(' ')) : null, ...(d.unparsed ? { unparsed: d.unparsed } : {}) }
}
