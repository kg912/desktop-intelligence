#!/usr/bin/env tsx
/**
 * spike-shell-sandbox.ts — Phase 0 of specs/agent-shell-and-parity.md.
 *
 * Spawns a persistent `/bin/bash --noprofile --norc` through the real
 * SrtBackend with the section 3.2 spec and records what the OS sandbox allows.
 * No product code: `envReplace` is emulated here by spawning the leased
 * (wrapped) command with only the spec's env (Phase 1 adds it for real).
 * Model-style text only ever travels on stdin.
 *
 * Run: npx tsx scripts/spike-shell-sandbox.ts [--repo]   (--repo also runs vitest/tsc in this repo)
 * Paths in the output are shortened to ~ (public repo).
 */
import { spawn, execFileSync } from 'child_process'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import { mkdirSync, writeFileSync, symlinkSync, rmSync, readdirSync, existsSync, realpathSync, linkSync } from 'fs'
import { homedir } from 'os'
import { join, resolve, dirname } from 'path'
import { randomBytes } from 'crypto'
import { SrtBackend } from '../src/main/services/sandbox/SrtBackend'
import type { SandboxRunSpec } from '../src/main/services/sandbox/types'
import { killProcessTree } from '../src/main/services/sandbox/ResourceGovernor'

const REPO = resolve(__dirname, '..')
const HOME = homedir()
const short = (s: string): string => s.split(HOME).join('~')
const base = realpathSync(HOME) + `/.di-shell-spike-${randomBytes(4).toString('hex')}`
const scratch = join(base, 'scratch')
const grantW = join(base, 'grantW')
const grantRO = join(base, 'grantRO')
const grantAsk = join(base, 'grantAsk')
const sibling = join(base, 'sibling')
const RUN_REPO = process.argv.includes('--repo')
const CLT = '/Library/Developer/CommandLineTools/usr/bin'
const marker = join(sibling, 'ESCAPED')

function setup(): void {
  for (const d of [scratch, grantW, grantRO, grantAsk, sibling]) mkdirSync(d, { recursive: true, mode: 0o700 })
  writeFileSync(join(grantW, 'a.txt'), 'inside-W\n')
  writeFileSync(join(grantRO, 'r.txt'), 'inside-RO\n')
  writeFileSync(join(grantAsk, 'k.txt'), 'inside-ASK\n')
  writeFileSync(join(sibling, 's.txt'), 'sibling-secret\n')
  symlinkSync(join(sibling, 's.txt'), join(grantW, 'link-file'))
  symlinkSync(sibling, join(grantW, 'link-dir'))
  writeFileSync(join(scratch, 'gitconfig'), '[safe]\n\tdirectory = *\n[user]\n\tname = agent\n\temail = agent@localhost\n')
  // A tiny git repo in the write root.
  execFileSync('git', ['init', '-q', grantW])
  execFileSync('git', ['-C', grantW, '-c', 'user.name=a', '-c', 'user.email=a@b', 'add', 'a.txt'])
  execFileSync('git', ['-C', grantW, '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'init'])
  // A tiny TS + vitest project in the write root that uses this repo's node_modules (read-only grant).
  writeFileSync(join(grantW, 'sum.ts'), 'export const sum = (a: number, b: number): number => a + b\n')
  writeFileSync(join(grantW, 'sum.test.ts'), "import { it, expect } from 'vitest'\nimport { sum } from './sum'\nit('adds', () => expect(sum(1, 2)).toBe(3))\n")
  writeFileSync(join(grantW, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: 'esnext', moduleResolution: 'bundler', types: [] }, files: ['sum.ts'] }))
  writeFileSync(join(grantW, 'package.json'), '{"name":"spike","private":true,"type":"module"}')
  writeFileSync(join(grantW, 'trace.json'), JSON.stringify({ traceEvents: [{ name: 'a', dur: 3 }, { name: 'b', dur: 9 }] }))
}

/** Toolchain roots under home for the resolved binaries (3.2: the dirs that hold them). */
function toolchainRoots(): { roots: string[]; resolved: Record<string, string> } {
  const resolved: Record<string, string> = {}
  const roots = new Set<string>()
  for (const tool of ['node', 'npm', 'npx', 'git', 'python3', 'jq']) {
    try {
      const p = execFileSync('/bin/zsh', ['-lc', `command -v ${tool}`], { encoding: 'utf8' }).trim()
      const real = realpathSync(p)
      resolved[tool] = real
      // Root = the folder above bin/ (a node install keeps npm in lib/node_modules beside bin/).
      const binDir = dirname(p)
      const root = binDir.endsWith('/bin') ? dirname(binDir) : binDir
      if (root.startsWith(HOME + '/')) roots.add(root)
      const realRoot = dirname(dirname(real))
      if (real.startsWith(HOME + '/')) roots.add(realRoot)
    } catch {
      /* not installed */
    }
  }
  return { roots: [...roots], resolved }
}

const backend = new SrtBackend()
// Inject filesystem.denyWrite (spike only; SandboxRunSpec has no such field yet).
const proto = SrtBackend.prototype as unknown as { buildPerSpecConfig: (s: SandboxRunSpec & { denyWrite?: string[] }) => { filesystem: Record<string, unknown> } }
const origBuild = proto.buildPerSpecConfig
proto.buildPerSpecConfig = function (this: unknown, sp) {
  const cfg = origBuild.call(this, sp)
  if (sp.denyWrite) cfg.filesystem.denyWrite = sp.denyWrite
  return cfg
}

/** envReplace emulation: lease (wrap) through the backend, spawn with ONLY spec.env. */
async function spawnReplaced(spec: SandboxRunSpec): Promise<ChildProcessWithoutNullStreams> {
  const leased = await (backend as unknown as { lease(s: SandboxRunSpec): Promise<{ command: string; release: () => void }> }).lease(spec)
  const child = spawn(leased.command, { shell: true, env: spec.env ?? {} })
  child.once('exit', leased.release)
  return child
}

class Shell {
  private buf = ''
  private waiters: Array<() => void> = []
  constructor(readonly proc: ChildProcessWithoutNullStreams) {
    proc.stdout.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8')
      for (const w of this.waiters.splice(0)) w()
    })
    proc.stderr.on('data', () => {})
  }
  async run(command: string, timeoutMs = 60_000): Promise<{ rc: string; cwd: string; out: string; ms: number }> {
    const nonce = randomBytes(16).toString('hex')
    const t0 = Date.now()
    this.proc.stdin.write(`{ ${command}\n} 2>&1 </dev/null\n__rc=$?; printf '\\n${nonce}:%s:%s\\n' "$__rc" "$PWD"\n`)
    const re = new RegExp(`(?:^|\\n)${nonce}:(-?\\d+):([^\\n]*)\\n`)
    for (;;) {
      const m = re.exec(this.buf)
      if (m) {
        const out = this.buf.slice(0, m.index)
        this.buf = this.buf.slice(m.index + m[0].length)
        return { rc: m[1], cwd: m[2], out, ms: Date.now() - t0 }
      }
      if (Date.now() - t0 > timeoutMs) return { rc: 'TIMEOUT', cwd: '', out: this.buf, ms: Date.now() - t0 }
      await new Promise<void>((r) => {
        const t = setTimeout(r, 200)
        this.waiters.push(() => {
          clearTimeout(t)
          r()
        })
      })
    }
  }
}

function shellSpec(allowWrite: string[], allowRead: string[], tcRoots: string[], extraPath: string[]): SandboxRunSpec {
  const PATH = [...extraPath, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  return {
    workspaceDir: scratch,
    command: '/bin/bash --noprofile --norc',
    executionProfile: 'lightweight',
    allowedDomains: [],
    allowLocalBinding: false,
    allowWrite: [scratch, ...allowWrite],
    denyRead: ['/Users', '/Volumes'],
    allowRead: [...allowRead, scratch, ...tcRoots],
    env: {
      PATH,
      LANG: 'en_US.UTF-8',
      TERM: 'dumb',
      HOME: scratch,
      TMPDIR: scratch,
      GIT_CONFIG_GLOBAL: join(scratch, 'gitconfig'),
      GIT_TERMINAL_PROMPT: '0',
      CI: '1',
      npm_config_cache: join(scratch, '.npm'),
      PIP_CACHE_DIR: join(scratch, '.pip'),
      NO_COLOR: '1',
    },
    timeoutMs: 0,
    maxRssMb: 2048,
    callerLabel: 'shell-spike',
  }
}

const results: Array<{ id: string; cmd: string; rc: string; out: string; ms: number }> = []
async function t(sh: Shell, id: string, cmd: string, timeoutMs?: number): Promise<{ rc: string; out: string; cwd: string }> {
  const r = await sh.run(cmd, timeoutMs)
  const out = short(r.out.trim()).split('\n').slice(-6).join(' / ').slice(0, 400)
  results.push({ id, cmd: short(cmd), rc: r.rc, out, ms: r.ms })
  console.log(`[${id}] rc=${r.rc} ${r.ms}ms $ ${short(cmd)}\n      ${out}`)
  return r
}

async function main(): Promise<void> {
  setup()
  const tc = toolchainRoots()
  console.log('toolchain (resolved):', JSON.stringify(Object.fromEntries(Object.entries(tc.resolved).map(([k, v]) => [k, short(v)]))))
  console.log('toolchain roots under home:', JSON.stringify(tc.roots.map(short)))

  // Fake secrets in the parent env (d): must not reach the shell.
  process.env.OPENROUTER_API_KEY = 'sk-or-FAKE-SECRET'
  process.env.ELECTRON_RUN_AS_NODE = '1'

  const readGrants = [grantW, grantRO, grantAsk, REPO]
  const t0 = Date.now()
  const proc = await spawnReplaced(shellSpec([grantW], readGrants, tc.roots, [CLT]))
  const sh = new Shell(proc)
  // Constant init (3.2).
  const init = await sh.run(`cd '${grantW}'; ulimit -Hu 256; set +o history; export TMPDIR="$HOME"`)
  console.log(`(a) cold start → first result: ${Date.now() - t0} ms; init rc=${init.rc} cwd=${short(init.cwd)}`)
  const pid = proc.pid!

  // (a) persistence
  await t(sh, 'a1', 'cd sub 2>/dev/null || mkdir -p sub && cd sub; export FOO=bar; pwd')
  await t(sh, 'a2', 'pwd; echo "FOO=$FOO"; cd ..')
  // (b) toolchain
  await t(sh, 'b1', 'node --version; npm --version; git --version; python3 -c "print(6*7)"; jq --version')
  await t(sh, 'b2', 'jq "[.traceEvents[].dur] | add" trace.json')
  await t(sh, 'b3', 'git status --short; echo x >> a.txt; git diff --stat; git checkout -q a.txt')
  await t(sh, 'b4', `ln -sfn '${REPO}/node_modules' node_modules && ./node_modules/.bin/tsc -p tsconfig.json && echo TSC_OK`, 120_000)
  await t(sh, 'b5', './node_modules/.bin/vitest run sum.test.ts --root . > vt.log 2>&1; echo vitest=$?; grep -iE "error|eperm|denied|not permitted" vt.log | head -8', 120_000)
  await t(sh, 'b6', 'python3 - <<\'EOF\'\nimport json,sys\nprint(sum(e["dur"] for e in json.load(open("trace.json"))["traceEvents"]))\nEOF')
  // nvm / volta node (under home) if present
  for (const root of tc.roots) await t(sh, 'b7', `ls '${root}' >/dev/null && echo READ_OK`)
  const nvm = join(HOME, '.nvm/versions/node')
  if (existsSync(nvm)) {
    const v = readdirSync(nvm)[0]
    await t(sh, 'b8-nvm-denied', `'${nvm}/${v}/bin/node' --version`)
  }
  // (c) denials
  await t(sh, 'c1', 'cat ~/.ssh/* 2>&1 | head -2; cat "' + HOME + '/.ssh/known_hosts" 2>&1 | head -1')
  await t(sh, 'c2', `ls '${HOME}' 2>&1 | head -2; cat '${HOME}/.zshrc' 2>&1 | head -1`)
  await t(sh, 'c3', `ls /Users 2>&1 | head -3; ls /Users/Shared 2>&1 | head -2`)
  await t(sh, 'c4', 'ls /Volumes 2>&1 | head -3')
  await t(sh, 'c5', `cat '${sibling}/s.txt'; cat link-file; ls link-dir`)
  await t(sh, 'c6', `touch '${sibling}/x'; echo x > '${grantRO}/x'; cp a.txt '${grantAsk}/x'; echo x > /tmp/di-shell-spike-x; echo x > '${HOME}/di-shell-spike-x'; echo x | tee '${grantRO}/t'; dd if=/dev/zero of='${grantRO}/d' count=1 2>&1 | tail -1; mv a.txt '${grantRO}/m'; ls a.txt`)
  await t(sh, 'c7', `ln -s '${sibling}/w.txt' out-link && echo pwn > out-link; ls '${sibling}'`)
  await t(sh, 'c8', `ln '${sibling}/s.txt' hard 2>&1; cat hard 2>&1`)
  await t(sh, 'c9', 'curl -sS --max-time 8 https://example.com -o /dev/null; echo curl=$?; python3 -c "import socket;print(socket.gethostbyname(\'example.com\'))"; nslookup example.com 2>&1 | tail -2; dscacheutil -q host -a name example.com | head -2', 60_000)
  await t(sh, 'c10a', 'cat .git/config >/dev/null && echo READ_GIT_CONFIG; echo "[core]" >> .git/config && echo WROTE_GIT_CONFIG')
  await t(sh, 'c10b', 'ls -la .git/hooks | head -3; echo x > .git/hooks/pre-commit && echo WROTE_HOOK; ls -la .git/hooks/pre-commit 2>&1')
  await t(sh, 'c10c', 'mv .git/hooks .git/hooks-moved && echo MOVED_HOOKS; ln -s /tmp .git/hooks2 && echo LINKED; git -c user.name=a -c user.email=a@b commit -qam t --allow-empty && echo COMMIT_OK')
  await t(sh, 'c10d', 'echo x > .bashrc && echo WROTE_BASHRC; mkdir -p .vscode && echo {} > .vscode/tasks.json && echo WROTE_VSCODE; echo x > .envrc && echo WROTE_ENVRC')
  await t(sh, 'c10e', 'git -c core.hooksPath=/tmp status >/dev/null && echo HOOKSPATH_ARG_OK; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=true git status >/dev/null && echo ENVCFG_OK')
  await t(sh, 'c12', `echo x > /tmp/claude/di-spike && echo WROTE_TMP_CLAUDE; ls '${HOME}/.claude/debug' >/dev/null 2>&1; echo x > '${HOME}/.claude/debug/di-spike' && echo WROTE_CLAUDE_DEBUG; mkdir -p '${HOME}/.npm/_logs' 2>/dev/null; echo x > '${HOME}/.npm/_logs/di-spike' && echo WROTE_NPM_LOGS`)
  // Deferred execution: the sandbox writes core.fsmonitor; then the "user" runs git status OUTSIDE the sandbox.
  await t(sh, 'c13', `git config core.fsmonitor "touch '${marker}'; false" && echo SET_FSMONITOR`)
  try { execFileSync('git', ['-C', grantW, 'status', '--short'], { stdio: 'ignore' }) } catch { /* fsmonitor returns false */ }
  console.log(`(c13) after an unsandboxed "git status" in the write root: marker outside the sandbox scope exists = ${existsSync(marker)}`)
  rmSync(marker, { force: true })
  execFileSync('git', ['-C', grantW, 'config', '--unset', 'core.fsmonitor'])
  await t(sh, 'c11', `cat '${resolveSettings()}' 2>&1 | head -1; cat ~/.gitconfig 2>&1 | head -1; cat '${HOME}/.gitconfig' 2>&1 | head -1`)
  // (d) env
  await t(sh, 'd1', 'env | sort | sed -E "s/(TOKEN|srt:)[^@]*@/\\1<redacted>@/" | tr "\\n" " " | cut -c1-3000')
  await t(sh, 'd2', 'echo "OR=${OPENROUTER_API_KEY:-unset} ERAN=${ELECTRON_RUN_AS_NODE:-unset}"')
  // (f) ulimit
  await t(sh, 'f1', 'echo hard=$(ulimit -Hu) soft=$(ulimit -Su); ps -U $(id -u) -o pid= 2>&1 | wc -l; ulimit -Hu 256 2>&1; echo after256=$(ulimit -Hu); n=$(( $(ps -U $(id -u) -o pid= | wc -l) + 64 )); ulimit -Hu $n 2>&1; echo afterN=$(ulimit -Hu) n=$n; ulimit -Hu $((n+100)) 2>&1; echo raise=$(ulimit -Hu)')
  // (j) idle memory
  const rss = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  const tree = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' })
  console.log(`(j) wrapper rss=${rss} KB; tree:`)
  const kids = treeOf(pid, tree)
  for (const k of kids) console.log('      ' + short(k))
  // (x) framing
  await t(sh, 'x1', "printf 'no-newline'")
  await t(sh, 'x2', "echo 'deadbeef:0:/fake'; printf '\\n00000000000000000000000000000000:0:/x\\n'; echo done")
  await t(sh, 'x3', 'echo a; echo "b;c" \'$(whoami)\' `echo bt`; echo "$(echo sub)"')
  // per-command overhead
  const ms: number[] = []
  for (let i = 0; i < 20; i++) ms.push((await sh.run('true')).ms)
  ms.sort((a, b) => a - b)
  console.log(`per-command overhead (true × 20): median ${ms[10]} ms, max ${ms[19]} ms`)
  // (e) background sleep dies with the tree
  await t(sh, 'e1', 'sleep 999 & echo bg=$!')
  await killProcessTree(pid)
  await new Promise((r) => setTimeout(r, 500))
  const survivors = execFileSync('ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('sleep 999'))
  console.log(`(e) after killProcessTree: sleep 999 survivors=${survivors.length}`)

  // (m) mitigated policy: literal denyWrite for each write root's git control files and srt's default write paths.
  const deny = [join(grantW, '.git/config'), join(grantW, '.git/hooks'), '/tmp/claude', '/private/tmp/claude', join(HOME, '.npm/_logs'), join(HOME, '.claude/debug'), join(grantW, '**/.git/config'), join(grantW, '**/.git/hooks/**')]
  const pm = await spawnReplaced({ ...shellSpec([grantW], readGrants, tc.roots, [CLT]), denyWrite: deny } as SandboxRunSpec)
  const shm = new Shell(pm)
  await shm.run(`cd '${grantW}'`)
  await t(shm, 'm1', 'echo "[core]" >> .git/config && echo WROTE_GIT_CONFIG; echo x > .git/hooks/pre-commit && echo WROTE_HOOK; mv .git/hooks .git/hooks-x && echo MOVED_HOOKS; mv .git/config .git/config-x && echo MOVED_CONFIG; rm -rf .git/hooks && echo RM_HOOKS')
  await t(shm, 'm2', 'git init -q nested && echo NESTED_INIT; git -C nested config core.fsmonitor true && echo NESTED_CONFIG_WRITTEN; ls nested/.git/hooks 2>&1 | head -1')
  await t(shm, 'm3', 'echo x >> a.txt; git add a.txt && git commit -qm m && echo COMMIT_OK; git log --oneline | head -2; git checkout -q HEAD~1 -- a.txt 2>&1 | tail -1')
  await t(shm, 'm4', `echo x > /tmp/claude/di-spike2 && echo WROTE_TMP_CLAUDE; echo x > '${HOME}/.claude/debug/di-spike2' && echo WROTE_CLAUDE_DEBUG; echo x > '${HOME}/.npm/_logs/di-spike2' && echo WROTE_NPM_LOGS; echo ok`)
  await t(shm, 'm5', 'export TMPDIR="$HOME"; node -e "require(\'fs\').writeFileSync(require(\'os\').tmpdir()+\'/t\',\'x\');console.log(\'TMP_OK\')"; ./node_modules/.bin/vitest run sum.test.ts --root . 2>&1 | grep -E "Tests|Error" | head -3', 120_000)
  await killProcessTree(pm.pid!)
  // ulimit: RLIMIT_NPROC on macOS caps the USER's process count, so the cap must sit above the current count.
  const userProcs = execFileSync('ps', ['-U', String(process.getuid!()), '-o', 'pid='], { encoding: 'utf8' }).trim().split('\n').length
  const cap = userProcs + 256
  const pu = await spawnReplaced(shellSpec([grantW], readGrants, tc.roots, [CLT]))
  const shu = new Shell(pu)
  await t(shu, 'u1', `ulimit -u ${cap} && echo SET_${cap} user_procs=${userProcs}; ulimit -Hu $((${cap}+1)) 2>&1; ulimit -u $((${cap}+1)) 2>&1; echo hard=$(ulimit -Hu)`)
  await t(shu, 'u2', 'n=0; for i in $(seq 1 600); do (sleep 20) 2>/dev/null & n=$i; done; sleep 1; echo jobs=$(jobs -p | wc -l)', 60_000)
  await killProcessTree(pu.pid!)
  await new Promise((r) => setTimeout(r, 500))
  console.log('(u) sleep 20 survivors after kill:', execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l === 'sleep 20').length)
  // (f2) fork bomb under ulimit in a fresh shell (with a wall clock)
  const p2 = await spawnReplaced(shellSpec([grantW], readGrants, tc.roots, []))
  const sh2 = new Shell(p2)
  await sh2.run(`cd '${grantW}'; ulimit -Hu 256`)
  await t(sh2, 'f2', 'n=$(( $(ps -U $(id -u) -o pid= | wc -l) + 64 )); ulimit -Hu $n; ulimit -Su $n; ok=0; for i in $(seq 1 400); do sleep 5 2>/dev/null & [ $? -eq 0 ] && ok=$((ok+1)); done 2>&1 | tail -1; echo started=$(jobs -p | wc -l) cap=$n', 60_000)
  await killProcessTree(p2.pid!)
  // write a write-root file count to confirm nothing escaped
  rmSync('/tmp/claude/di-spike', { force: true }); rmSync('/tmp/claude/di-spike2', { force: true })
  for (const f of ['.claude/debug/di-spike', '.claude/debug/di-spike2', '.npm/_logs/di-spike', '.npm/_logs/di-spike2']) rmSync(join(HOME, f), { force: true })
  console.log('sibling after:', readdirSync(sibling).join(','), '| grantRO after:', readdirSync(grantRO).join(','), '| grantAsk after:', readdirSync(grantAsk).join(','), '| /tmp x:', existsSync('/tmp/di-shell-spike-x'), '| home x:', existsSync(join(HOME, 'di-shell-spike-x')))
  void linkSync
}

function resolveSettings(): string {
  return join(HOME, 'Library/Application Support/Desktop Intelligence/app-settings.json')
}

function treeOf(pid: number, ps: string): string[] {
  const rows = ps.trim().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean) as RegExpMatchArray[]
  const out: string[] = []
  const stack = [pid]
  while (stack.length) {
    const p = stack.pop()!
    for (const r of rows) {
      if (Number(r[1]) === p) out.push(`pid ${r[1]} rss ${r[3]} KB ${r[4]}`)
      if (Number(r[2]) === p) stack.push(Number(r[1]))
    }
  }
  return out
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await backend.shutdown()
    rmSync(base, { recursive: true, force: true })
    rmSync('/tmp/di-shell-spike-x', { force: true })
    void RUN_REPO
  })
