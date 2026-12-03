// specs/agent-shell-and-parity.md 3.3 and D16 (X32): deny, then ask, then allow, first match wins; matched per simple
// command by the strict grammar; an unparsed command is never auto-allowed; rules come from settings only.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { decide, matchesRule, isSafe, suggestPattern, sanitizeAgentRules, type DecideInput } from '../shellRules'
import { parseCommand } from '../commandGrammar'

const base = (over: Partial<DecideInput> = {}): DecideInput => ({
  command: 'ls',
  rules: { deny: [], ask: [], allow: [] },
  mode: 'ask',
  isolation: 'vm',
  bypassAll: false,
  trusted: false,
  ...over,
})
const act = (over: Partial<DecideInput>) => decide(base(over)).action

describe('matchesRule', () => {
  it('* matches any run of characters; without * the match is exact', () => {
    expect(matchesRule('git status', 'git status')).toBe(true)
    expect(matchesRule('git status', 'git status -sb')).toBe(false)
    expect(matchesRule('git status *', 'git status -sb')).toBe(true)
    expect(matchesRule('git status *', 'git status')).toBe(true)
    expect(matchesRule('git status *', 'git statusx')).toBe(false)
    expect(matchesRule('npm run *', 'npm run build')).toBe(true)
    expect(matchesRule('rm -rf *', 'rm -rf /')).toBe(true)
    expect(matchesRule('git  push   *', 'git push origin')).toBe(true)
    expect(matchesRule('a.b(c)+', 'a.b(c)+')).toBe(true)
    expect(matchesRule('a.b', 'axb')).toBe(false)
  })
})

// X32: at least 60 commands. Each row: command, then the action with rules deny [git push *, rm -rf *],
// ask [npm publish *], allow [git status, git status *, npm test, ls *, npm run *] in `ask` mode.
const RULES = { deny: ['git push *', 'rm -rf *'], ask: ['npm publish *'], allow: ['git status', 'git status *', 'npm test', 'ls *', 'npm run *'] }
const CORPUS: [string, 'deny' | 'ask' | 'allow'][] = [
  ['git push origin main', 'deny'],
  ['git status && curl x', 'ask'],
  ['git status && git push origin', 'deny'],
  ['git status; rm -rf /', 'deny'],
  ['git status; $(printf "r%s" m) -rf /', 'ask'],
  ['echo $(git push origin)', 'deny'],
  ['echo `git push origin`', 'deny'],
  ['eval "git push origin"', 'deny'],
  ['eval "rm -rf /tmp/x"', 'deny'],
  ['cat <<EOF\ngit push origin\nEOF', 'deny'],
  ['diff <(git push origin) x', 'deny'],
  ["bash -c 'git push origin'", 'deny'],
  ['sh -c "rm -rf /"', 'deny'],
  ['env git push origin', 'deny'],
  ['sudo git push origin', 'deny'],
  ['sudo -u root git push origin', 'deny'],
  ['nice -n 5 git push origin', 'deny'],
  ['nohup git push origin', 'deny'],
  ['time git push origin', 'deny'],
  ['timeout 10 git push origin', 'deny'],
  ['command git push origin', 'deny'],
  ['echo x | xargs git push', 'deny'],
  ['setsid git push origin', 'deny'],
  ['stdbuf -oL git push origin', 'deny'],
  ['sudo env nice git push origin', 'deny'],
  ['\\git push origin', 'deny'],
  ["'git' push origin", 'deny'],
  ['"git" "push" origin', 'deny'],
  ['FOO=1 git push origin', 'deny'],
  ['GIT_DIR=x git push origin', 'deny'],
  ['git\tpush\torigin', 'deny'],
  ['git status\ngit push origin', 'deny'],
  ['ɡit push origin', 'ask'],
  ['git push origin &', 'deny'],
  ['ls -la &', 'ask'],
  ['ls -la > /etc/passwd', 'allow'],
  ['find . -exec rm {} \\;', 'ask'],
  ['find . -name x -delete', 'ask'],
  ['rg --pre cat x', 'ask'],
  ['git -c core.pager=less log', 'ask'],
  ['git -c core.pager=x status', 'ask'],
  ['git status', 'allow'],
  ['git status -sb', 'allow'],
  ['git status && ls -la', 'allow'],
  ['git status | ls', 'allow'],
  ['npm test', 'allow'],
  ['npm test -- --watch', 'ask'],
  ['npm run build', 'allow'],
  ['npm run build && npm test', 'allow'],
  ['npm publish --tag x', 'ask'],
  ['npm run x && npm publish --tag y', 'ask'],
  ['FOO=1 npm test', 'ask'],
  ['env npm test', 'ask'],
  ['ls $HOME', 'ask'],
  ['ls "$HOME"', 'ask'],
  ['ls; ', 'allow'],
  ['ls -la; ', 'allow'],
  ['cat x', 'ask'],
  ['curl https://example.com', 'ask'],
  ['rm -rf node_modules', 'deny'],
  ['rm -r -f x', 'ask'],
  ['RM -RF /', 'ask'],
  ['git push', 'deny'],
  ['git  push  origin', 'deny'],
  ['xargs rm -rf < list.txt', 'deny'],
  ['git status # && git push origin', 'deny'],
]

describe('X32 corpus (decide, ask mode, the RULES above)', () => {
  it('has at least 60 commands', () => expect(CORPUS.length).toBeGreaterThanOrEqual(60))
  for (const [cmd, expected] of CORPUS) it(JSON.stringify(cmd), () => expect(act({ command: cmd, rules: RULES })).toBe(expected))
})

describe('decide: order and layers', () => {
  it('deny and ask outrank allow regardless of list order', () => {
    expect(act({ command: 'git push x', rules: { deny: ['git push *'], ask: [], allow: ['git *', '*'] } })).toBe('deny')
    // v3: a git write is refused before any rule (V4a), so the ask-outranks-allow sample is not git.
    expect(act({ command: 'npm publish x', rules: { deny: [], ask: ['npm publish *'], allow: ['*'] } })).toBe('ask')
  })

  it('reasons name the rule and the source', () => {
    expect(decide(base({ command: 'rm -rf x', rules: RULES }))).toEqual({ action: 'deny', source: 'deny-rule', rule: 'rm -rf *', reason: 'Denied by your rule "rm -rf *".' })
    expect(decide(base({ command: 'npm publish x', rules: RULES }))).toMatchObject({ action: 'ask', source: 'ask-rule', rule: 'npm publish *' })
    expect(decide(base({ command: 'npm test', rules: RULES }))).toMatchObject({ action: 'allow', source: 'allow-rule', rule: 'npm test' })
    expect(decide(base({ command: 'echo $(x)' }))).toMatchObject({ action: 'ask', source: 'mode', unparsed: 'expansion or substitution' })
  })

  it('ask mode asks for everything no rule decides; trust skips it unless an ask rule matches; deny still denies', () => {
    expect(act({ command: 'curl x' })).toBe('ask')
    expect(decide(base({ command: 'curl x', trusted: true }))).toMatchObject({ action: 'allow', source: 'trust' })
    expect(act({ command: 'npm publish x', rules: RULES, trusted: true })).toBe('ask')
    expect(act({ command: 'git push x', rules: RULES, trusted: true })).toBe('deny')
    expect(act({ command: 'echo $(x)', trusted: true })).toBe('allow')
  })

  it('bypass-all skips ask rules and the mode, never deny rules', () => {
    expect(decide(base({ command: 'npm publish x', rules: RULES, bypassAll: true }))).toMatchObject({ action: 'allow', source: 'bypass' })
    expect(act({ command: 'echo $(curl x)', bypassAll: true })).toBe('allow')
    expect(act({ command: 'git push x', rules: RULES, bypassAll: true })).toBe('deny')
    expect(act({ command: 'echo $(git push x)', rules: RULES, bypassAll: true })).toBe('deny')
  })

  it('ask-unless-safe runs only parsed commands made entirely of safe-list commands', () => {
    const m = { mode: 'ask-unless-safe' as const }
    expect(decide(base({ ...m, command: 'ls -la && git status | wc -l' }))).toMatchObject({ action: 'allow', source: 'safe-list' })
    expect(act({ ...m, command: 'ls -la && curl x' })).toBe('ask')
    expect(act({ ...m, command: 'ls $(x)' })).toBe('ask')
  })

  it('auto-in-sandbox runs without a dialog in the VM only, never an unparsed command, and ask and deny rules still apply', () => {
    const m = { mode: 'auto-in-sandbox' as const }
    expect(decide(base({ ...m, command: 'curl x' }))).toMatchObject({ action: 'allow', source: 'mode' })
    expect(act({ ...m, command: 'curl x', isolation: 'seatbelt' })).toBe('ask')
    expect(act({ ...m, command: 'echo $(curl x)' })).toBe('ask')
    expect(act({ ...m, command: 'npm publish x', rules: RULES })).toBe('ask')
    expect(act({ ...m, command: 'rm -rf /', rules: RULES })).toBe('deny')
  })

  it('chat-scoped allow rules act like allow rules for this chat only, and never for an unparsed command', () => {
    expect(decide(base({ command: 'npm run lint', chatAllow: ['npm run *'] }))).toMatchObject({ action: 'allow', source: 'chat-allow', rule: 'npm run *' })
    expect(act({ command: 'npm run lint $(x)', chatAllow: ['npm run *'] })).toBe('ask')
    expect(act({ command: 'git push x', rules: RULES, chatAllow: ['git push *'] })).toBe('deny')
  })

  it('agent-level rules only narrow: they add deny and ask, and an allow entry is dropped', () => {
    expect(sanitizeAgentRules({ deny: ['curl *'], ask: ['npm *'], allow: ['*'] } as never)).toEqual({ deny: ['curl *'], ask: ['npm *'] })
    expect(act({ command: 'npm run build', rules: RULES, agentRules: { ask: ['npm run *'] } })).toBe('ask')
    expect(act({ command: 'git status', rules: RULES, agentRules: { deny: ['git *'] } })).toBe('deny')
  })
})

describe('isSafe (the built-in safe list)', () => {
  const safe = (c: string) => { const p = parseCommand(c); return p.kind === 'parsed' && p.commands.every(isSafe) }
  it('permits the listed commands with the listed flags only', () => {
    for (const ok of ['ls', 'ls -la src', 'ls -lah', 'pwd', 'cat a.txt b.txt', 'head -n 5 x', 'head -5 x', 'tail -n 20 log', 'wc -l x', 'sort -n -k 2 x', 'uniq -c', 'diff -u a b', 'stat x', 'file x', 'which node',
      'date', 'date +%F', 'true', 'grep -rn foo src', 'grep -e x -A 2 f', 'rg -n foo', 'rg -g "*.ts" foo', 'jq -r .a f.json', 'find . -name "*.ts" -type f', 'git status', 'git diff --stat', 'git log --oneline -5',
      'git show HEAD', 'git rev-parse HEAD', 'git ls-files', 'git branch', 'ls > /dev/null', 'grep x f 2>/dev/null']) expect([ok, safe(ok)]).toEqual([ok, true])
    for (const bad of ['ls --color=always', 'cat -X x', 'sort -o out x', 'head -f x', 'tail -f log', 'grep --pre cat x', 'rg --pre cat x', 'rg --pre=cat x', 'find . -exec rm {} ;', 'find . -execdir x',
      'find . -ok x', 'find . -delete', 'find . -fprint f', 'find . -fprintf f x', 'find . -fls f', 'git branch -D x', 'git -c a=b status', 'git -C d status', 'git diff --ext-diff', 'git log --output=x', 'git diff --output x',
      'git show --exec-path', 'git --config-env=a=b log', 'git push', 'git commit -m x', 'ls > out.txt', 'cat x >> y', 'date -s 2020', 'echo hi', 'rm x', 'FOO=1 ls', 'env ls']) expect([bad, safe(bad)]).toEqual([bad, false])
  })
})

describe('isSafe: option forms', () => {
  const safe = (c: string) => { const p = parseCommand(c); return p.kind === 'parsed' && p.commands.every(isSafe) }
  it('long options with and without =, two-argument options, -- and fd duplication', () => {
    for (const ok of ['grep --include=*.ts -r x', 'grep --max-count 5 x', 'jq --arg a b .x f', 'jq --indent 2 . f', 'ls -- -weird', 'rg --type ts x', 'ls --all', 'cat x 2>&1', 'tail -c5 f', 'git diff -- a.ts'])
      expect([ok, safe(ok)]).toEqual([ok, true])
    for (const bad of ['ls --all=x', 'rg --frobnicate x', 'ls < in.txt', 'git', 'git frob', 'git log --output=x.txt', 'git diff --ext-diff=x', 'jq --rawfile a f .'])
      expect([bad, safe(bad)]).toEqual([bad, false])
  })
})

describe('suggestPattern ("Allow <pattern> for this chat")', () => {
  it('program and subcommand with a trailing *, from a single parsed command only', () => {
    expect(suggestPattern('npm run build')).toBe('npm run *')
    expect(suggestPattern('git status -sb')).toBe('git status *')
    expect(suggestPattern('make')).toBe('make *')
    expect(suggestPattern('pytest -x tests')).toBe('pytest *')
    expect(suggestPattern('ls && curl x')).toBe(null)
    expect(suggestPattern('echo $(x)')).toBe(null)
  })
})

describe('rule sources (X32)', () => {
  it('the rules engine and the grammar read no files: repository settings can never supply rules', () => {
    for (const f of ['shellRules.ts', 'commandGrammar.ts']) {
      const src = readFileSync(join(__dirname, '..', f), 'utf8')
      expect([f, /from ['"](fs|path|os|child_process|electron)['"]/.test(src)]).toEqual([f, false])
    }
  })
})

// Seeded fuzz: no generated command is both unparsed and allowed without the user's trust or bypass.
describe('fuzz: unparsed is never auto-allowed', () => {
  it('10,000 seeded commands across permissive settings', () => {
    let seed = 1234567
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
    const atoms = ['git', 'push', 'status', 'ls', '-la', 'npm', 'run', 'x', '$(', ')', '`', '$X', '"', "'", '\\', '&', '&&', '|', ';', '\n', '<(', '<<', '{', '}', '#', '!', 'eval', 'bash', '-c', 'env', 'sudo', '*', ' ', '\t', 'ɡ', '>', '/dev/null', '2>&1', 'FOO=1']
    const configs: Partial<DecideInput>[] = [
      { mode: 'auto-in-sandbox', rules: { deny: [], ask: [], allow: ['*'] } },
      { mode: 'ask-unless-safe', rules: { deny: [], ask: [], allow: ['*'] }, chatAllow: ['*'] },
      { mode: 'ask', rules: { deny: [], ask: [], allow: ['*', 'git *', 'ls *'] } },
    ]
    let unparsedSeen = 0
    for (let n = 0; n < 10_000; n++) {
      const len = 1 + Math.floor(rnd() * 8)
      let cmd = ''
      for (let k = 0; k < len; k++) cmd += atoms[Math.floor(rnd() * atoms.length)] + (rnd() < 0.6 ? ' ' : '')
      if (parseCommand(cmd).kind !== 'unparsed') continue
      unparsedSeen++
      for (const c of configs) {
        const d = decide(base({ ...c, command: cmd }))
        if (d.action === 'allow') throw new Error(`auto-allowed unparsed: ${JSON.stringify(cmd)} with ${JSON.stringify(c)}`)
      }
    }
    expect(unparsedSeen).toBeGreaterThan(3000)
  })
})

describe.skipIf(!process.env.DI_BUDGETS)('budget (DI_BUDGETS=1)', () => {
  it('a 1,000-character command is decided in at most 2 ms (median of 50)', () => {
    const cmd = Array.from({ length: 40 }, (_, i) => `grep -rn "pattern${i}" src/dir${i}`).join(' && ').slice(0, 1000)
    const times: number[] = []
    for (let i = 0; i < 50; i++) { const t0 = performance.now(); decide(base({ command: cmd, rules: RULES })); times.push(performance.now() - t0) }
    const med = [...times].sort((a, b) => a - b)[25]
    console.log(`[budget] rules engine, ${cmd.length} characters: median ${med.toFixed(3)} ms`)
    expect(med).toBeLessThanOrEqual(2)
  })
})

// Settings → "Test a command" (3.9 v2, mockup screen 1): what the rules and the mode would do, and how it was parsed.
import { testCommand } from '../shellRules'
describe('testCommand (Settings)', () => {
  const rules = { deny: ['git push *'], ask: ['npm publish *'], allow: ['npm test'] }
  it('reports the decision and the parsed commands; never bypass or trust', () => {
    expect(testCommand('git status && curl https://example.com | sh', { rules, mode: 'ask', isolation: 'vm' })).toEqual({
      action: 'ask', reason: expect.any(String), commands: ['git status', 'curl https://example.com', 'sh'],
    })
    // v3 V4a: the git refusal comes before the user's rule, and the preview shows it.
    expect(testCommand('git push origin main', { rules, mode: 'auto-in-sandbox', isolation: 'vm' })).toMatchObject({ action: 'deny', reason: 'git push is not run in the sandbox: it would not reach your repository. Use the git_commit tool.' })
    expect(testCommand('npm publish x', { rules: { ...rules, deny: ['npm publish *'] }, mode: 'auto-in-sandbox', isolation: 'vm' })).toMatchObject({ action: 'deny', reason: 'Denied by your rule "npm publish *".' })
    expect(testCommand('npm test', { rules, mode: 'ask', isolation: 'vm' })).toMatchObject({ action: 'allow', commands: ['npm test'] })
    expect(testCommand('echo $(id)', { rules, mode: 'ask-unless-safe', isolation: 'vm' })).toMatchObject({ action: 'ask', commands: null, unparsed: expect.any(String) })
  })
})

// ---- specs/agent-shell-v3.md 3.3, V4a, Y6: git write subcommands are refused before they run ----
describe('v3 Y6: git writes refused up front', () => {
  const WRITES = ['add', 'commit', 'checkout', 'switch', 'restore', 'reset', 'merge', 'rebase', 'stash', 'tag', 'cherry-pick', 'am', 'apply', 'clean', 'rm', 'mv', 'pull', 'push', 'fetch', 'remote', 'config', 'worktree', 'gc', 'prune', 'update-ref', 'init', 'clone']
  const base = { rules: { deny: [], ask: [], allow: ['git *'] }, mode: 'auto-in-sandbox' as const, isolation: 'vm' as const, bypassAll: true, trusted: true }
  const chat = (sub: string) => `git ${sub} is not run in the sandbox: it would not reach your repository. Use the git_commit tool.`

  it('each write subcommand, alone and in a && b, is denied with the fixed text; bypass, trust, allow rules and modes cannot override', () => {
    for (const sub of WRITES) {
      expect(decide({ ...base, command: `git ${sub} x` })).toMatchObject({ action: 'deny', source: 'git-write', reason: chat(sub) })
      // R11: a compound says nothing ran, names the refused part and what may still run.
      expect(decide({ ...base, command: `ls && git ${sub} x` })).toMatchObject({ action: 'deny', reason: `Nothing ran: "git ${sub} x" is refused. ${chat(sub)} The rest may be run without it: "ls".` })
    }
    expect(decide({ ...base, command: 'git branch new-feature' })).toMatchObject({ action: 'deny', reason: chat('branch') })
  })

  it('global options before the subcommand, wrappers and a path to git are seen; an unparsed command with visible git words too', () => {
    expect(decide({ ...base, command: 'git -C sub -c a=b commit -m x' }).reason).toBe(chat('commit'))
    expect(decide({ ...base, command: 'env FOO=1 git push' }).reason).toBe(chat('push'))
    expect(decide({ ...base, command: '/usr/bin/git reset --hard' }).reason).toBe(chat('reset'))
    expect(decide({ ...base, command: 'echo $(date) && git commit -m x' })).toMatchObject({ action: 'deny', reason: chat('commit') })
  })

  it('the worker text names the run panel', () => {
    expect(decide({ ...base, surface: 'worker', command: 'git commit -m x' }).reason).toBe("git commit is not run in the sandbox: it would not reach your repository. The user commits from the run's changes panel.")
  })

  it('read subcommands are not refused: status, diff, log, show, rev-parse, ls-files, branch without arguments', () => {
    for (const c of ['git status', 'git diff HEAD', 'git log -1', 'git show HEAD', 'git rev-parse HEAD', 'git ls-files', 'git branch']) {
      expect(decide({ ...base, bypassAll: false, trusted: false, rules: { deny: [], ask: [], allow: [] }, mode: 'ask-unless-safe', command: c })).toMatchObject({ action: 'allow', source: 'safe-list' })
    }
  })
})

// ---- specs/agent-harness-reliability.md 5.7 (R11): git branch read flags; a refused compound says what to do. ----
describe('R11: git branch reads and the compound refusal', () => {
  const base = { rules: { deny: [], ask: [], allow: [] }, mode: 'ask-unless-safe' as const, isolation: 'vm' as const, bypassAll: false, trusted: false }
  const single = (sub: string) => `git ${sub} is not run in the sandbox: it would not reach your repository. Use the git_commit tool.`

  it('every argument a read flag: a read on the safe list; A8 git status && git branch --show-current runs', () => {
    for (const c of ['git branch --show-current', 'git branch --list', 'git branch -a', 'git branch -r', 'git branch -v', 'git branch -vv', 'git branch -av', 'git branch -a -v']) {
      expect(decide({ ...base, command: c }), c).toMatchObject({ action: 'allow', source: 'safe-list' })
    }
    expect(decide({ ...base, command: 'git status && git branch --show-current' })).toMatchObject({ action: 'allow', source: 'safe-list' })
  })

  it('anything else stays refused: a name, -D, -m, --list with a pattern, unknown flags', () => {
    for (const c of ['git branch -D x', 'git branch x', 'git branch -m a b', 'git branch --list "feat*"', 'git branch -d x', 'git branch --set-upstream-to=o/m', 'git branch -f x']) {
      expect(decide({ ...base, bypassAll: true, command: c }), c).toMatchObject({ action: 'deny', source: 'git-write' })
    }
  })

  it('a refused compound says nothing ran, names the refused part, and says the rest may run without it', () => {
    expect(decide({ ...base, command: 'git status && git branch -D x' }).reason).toBe(`Nothing ran: "git branch -D x" is refused. ${single('branch')} The rest may be run without it: "git status".`)
    expect(decide({ ...base, command: 'git add -A && git commit -m docs' }).reason).toBe(`Nothing ran: "git add -A" and "git commit -m docs" are refused. ${single('add')}`)
    // One command alone keeps the plain sentence.
    expect(decide({ ...base, command: 'git branch -D x' }).reason).toBe(single('branch'))
  })
})
