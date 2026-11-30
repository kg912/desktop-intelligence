// specs/agent-shell-and-parity.md 3.3 "The parser": a small, strict grammar and nothing else. Accepted commands are
// split into simple commands (program + arguments, unquoted), each with the forms a rule is matched against (the
// command itself and, through wrappers, the command it runs). Anything else is `unparsed` with the words the tokenizer
// can still see, for conservative deny and ask matching.
import { describe, it, expect } from 'vitest'
import { parseCommand, visibleWords } from '../commandGrammar'

const words = (cmd: string) => {
  const r = parseCommand(cmd)
  return r.kind === 'parsed' ? r.commands.map((c) => c.words.join(' ')) : `unparsed: ${r.reason}`
}

describe('accepted (parsed into simple commands)', () => {
  const ok: [string, string[]][] = [
    ['git status', ['git status']],
    ['git status -sb', ['git status -sb']],
    ['git status && curl x', ['git status', 'curl x']],
    ['git status; rm -rf /', ['git status', 'rm -rf /']],
    ['a || b | c ; d', ['a', 'b', 'c', 'd']],
    ['ls\npwd\n', ['ls', 'pwd']],
    ["echo 'a b'  \"c d\"", ['echo a b c d']],
    ["'git' push", ['git push']],
    ['"git" push', ['git push']],
    ['git\tstatus', ['git status']],
    ['FOO=1 git push', ['git push']],
    ['FOO=1 BAR=x npm test', ['npm test']],
    ['npm run build > out.log 2>&1', ['npm run build']],
    ['grep -r foo src 2>/dev/null', ['grep -r foo src']],
    ['sort < in.txt >> out.txt', ['sort']],
    ['ls *.ts src/**/x?.js [ab].md', ['ls *.ts src/**/x?.js [ab].md']],
    ['cat ~/notes.txt', ['cat ~/notes.txt']],
    ['node -e "console.log(1+1)"', ['node -e console.log(1+1)']],
    ['echo "it\\"s"', ['echo it"s']],
    ['git commit -m "fix: a, b; c"', ['git commit -m fix: a, b; c']],
    ['npx vitest run --reporter=dot', ['npx vitest run --reporter=dot']],
    ['jq .a file.json | head -5', ['jq .a file.json', 'head -5']],
  ]
  for (const [cmd, expected] of ok) it(JSON.stringify(cmd), () => expect(words(cmd)).toEqual(expected))
})

describe('not accepted (unparsed), with the reason', () => {
  const bad: [string, string][] = [
    ['echo $(whoami)', 'expansion or substitution'],
    ['echo `whoami`', 'expansion or substitution'],
    ['echo $HOME', 'expansion or substitution'],
    ['echo "$HOME"', 'expansion or substitution'],
    ['$CMD arg', 'expansion or substitution'],
    ['diff <(ls a) <(ls b)', 'subshell, group or brace'],
    ['(cd x && ls)', 'subshell, group or brace'],
    ['{ ls; }', 'subshell, group or brace'],
    ['echo a{b,c}', 'subshell, group or brace'],
    ['cat <<EOF\nx\nEOF', 'here-document'],
    ['cat <<< x', 'here-document'],
    ['f() { ls; }', 'subshell, group or brace'],
    ['eval "rm -rf /"', 'eval, source, exec or a shell keyword'],
    ['source x.sh', 'eval, source, exec or a shell keyword'],
    ['. x.sh', 'eval, source, exec or a shell keyword'],
    ['exec rm -rf /', 'eval, source, exec or a shell keyword'],
    ['if true; then ls; fi', 'eval, source, exec or a shell keyword'],
    ['for f in *; do rm $f; done', 'expansion or substitution'],
    ['sleep 10 &', 'a trailing & (use background: true)'],
    ['a & b', 'a trailing & (use background: true)'],
    ['ls &> out', 'a trailing & (use background: true)'],
    ['\\git push', 'a backslash escape'],
    ["echo 'unterminated", 'an unterminated quote'],
    ['echo "a\\nb"', 'a backslash escape'],
    ['echo a{}b {} x{', 'subshell, group or brace'],
    ['git status # comment', 'a character the parser does not accept'],
    ['! ls', 'a character the parser does not accept'],
    ['ɡit push', 'a character the parser does not accept'],
    ['git push origin', 'a character the parser does not accept'],
    ['ls ;; ls', 'an empty command'],
    ['&& ls', 'an empty command'],
    ['ls >', 'a redirection without a target'],
    ['ls > $OUT', 'expansion or substitution'],
    ['bash -c "git push"', 'a shell that runs a string'],
    ["sh -c 'rm -rf /'", 'a shell that runs a string'],
    ['env -S "git push"', 'a wrapper whose command cannot be determined'],
    ['sudo', 'a wrapper whose command cannot be determined'],
    ['timeout', 'a wrapper whose command cannot be determined'],
    ['*.sh', 'a program name that is a pattern'],
    ['FOO=$(x) ls', 'expansion or substitution'],
    ['[[ -f x ]]', 'eval, source, exec or a shell keyword'],
  ]
  for (const [cmd, reason] of bad) it(JSON.stringify(cmd), () => expect(words(cmd)).toBe(`unparsed: ${reason}`))
})

describe('wrappers are also matched as the command they run', () => {
  const forms = (cmd: string) => {
    const r = parseCommand(cmd)
    if (r.kind !== 'parsed') throw new Error(r.reason)
    return r.commands.map((c) => c.forms.map((f) => f.join(' ')))
  }
  const cases: [string, string[][]][] = [
    ['env git push', [['env git push', 'git push']]],
    ['env -i FOO=1 git push', [['env -i FOO=1 git push', 'git push']]],
    ['env -u HOME git push', [['env -u HOME git push', 'git push']]],
    ['sudo -u root git push origin', [['sudo -u root git push origin', 'git push origin']]],
    ['nice -n 10 make', [['nice -n 10 make', 'make']]],
    ['nohup npm start', [['nohup npm start', 'npm start']]],
    ['time npm test', [['time npm test', 'npm test']]],
    ['timeout 5 curl x', [['timeout 5 curl x', 'curl x']]],
    ['timeout -s KILL 5s curl x', [['timeout -s KILL 5s curl x', 'curl x']]],
    ['command git push', [['command git push', 'git push']]],
    ['xargs -n 1 rm -f', [['xargs -n 1 rm -f', 'rm -f']]],
    ['find . -name x | xargs -I{} rm {}', [['find . -name x'], ['xargs -I{} rm {}', 'rm {}']]],
    ['setsid -f node server.js', [['setsid -f node server.js', 'node server.js']]],
    ['stdbuf -oL tail -f log', [['stdbuf -oL tail -f log', 'tail -f log']]],
    ['sudo env nice git push', [['sudo env nice git push', 'env nice git push', 'nice git push', 'git push']]],
  ]
  for (const [cmd, expected] of cases) it(cmd, () => expect(forms(cmd)).toEqual(expected))
})

describe('parsed details', () => {
  it('keeps assignments and redirections apart from the words', () => {
    const r = parseCommand('FOO=1 npm test > out.log 2>&1 < /dev/null')
    expect(r).toEqual({
      kind: 'parsed',
      commands: [{ assignments: ['FOO=1'], words: ['npm', 'test'], redirects: [{ op: '>', target: 'out.log' }, { op: '2>&1', target: '' }, { op: '<', target: '/dev/null' }], forms: [['npm', 'test']] }],
    })
  })
})

describe('visibleWords (conservative matching for unparsed text)', () => {
  it('splits on shell syntax and drops quotes and backslashes, so hidden program words are still seen', () => {
    expect(visibleWords('\\git push')).toEqual(['git', 'push'])
    expect(visibleWords(`bash -c 'git push origin'`)).toEqual(['bash', '-c', 'git', 'push', 'origin'])
    expect(visibleWords('echo $(git push)&&x')).toEqual(['echo', 'git', 'push', 'x'])
    expect(visibleWords('a\tb\nc')).toEqual(['a', 'b', 'c'])
  })
})

describe('edges', () => {
  const cases: [string, string[] | string][] = [
    ['echo x >&2', ['echo x']],
    ['echo x 1>&2 2>>err.log', ['echo x']],
    ['ls\n\nls\n\n', ['ls', 'ls']],
    ['ls >&', 'unparsed: a trailing & (use background: true)'],
    ['; ls', 'unparsed: an empty command'],
    ['ls |', 'unparsed: an empty command'],
    ['FOO=1', 'unparsed: an empty command'],
    ['echo "tab\there"', ['echo tab\there']],
    ['echo "bell\u0007"', 'unparsed: a character the parser does not accept'],
    ['echo ok\u0007', 'unparsed: a character the parser does not accept'],
    ['echo "a\\\\b"', ['echo a\\b']],
    ['"" x', 'unparsed: an empty command'],
  ]
  for (const [cmd, expected] of cases) it(JSON.stringify(cmd), () => expect(words(cmd)).toEqual(expected))

  const forms = (cmd: string) => {
    const r = parseCommand(cmd)
    return r.kind === 'parsed' ? r.commands[0].forms.map((f) => f.join(' ')) : `unparsed: ${r.reason}`
  }
  const wrap: [string, string[] | string][] = [
    ['sudo --user=root git push', ['sudo --user=root git push', 'git push']],
    ['nice -5 make', ['nice -5 make', 'make']],
    ['env -- git push', ['env -- git push', 'git push']],
    ['xargs', ['xargs']],
    ['xargs -0', ['xargs -0']],
    ['sudo --shell', 'unparsed: a wrapper whose command cannot be determined'],
    ['sudo --shell=bash x', 'unparsed: a wrapper whose command cannot be determined'],
    ['command -v git', 'unparsed: a wrapper whose command cannot be determined'],
    ['env -u', 'unparsed: a wrapper whose command cannot be determined'],
    ['env --frobnicate git', 'unparsed: a wrapper whose command cannot be determined'],
    ['timeout -s KILL', 'unparsed: a wrapper whose command cannot be determined'],
    ['sudo eval x', 'unparsed: eval, source, exec or a shell keyword'],
    ['env *.sh', 'unparsed: a program name that is a pattern'],
    ['sudo bash -c x', 'unparsed: a shell that runs a string'],
    ['env sh -ec x', 'unparsed: a shell that runs a string'],
    ['nohup bash script.sh', ['nohup bash script.sh', 'bash script.sh']],
  ]
  for (const [cmd, expected] of wrap) it(`forms ${cmd}`, () => expect(forms(cmd)).toEqual(expected))
})
