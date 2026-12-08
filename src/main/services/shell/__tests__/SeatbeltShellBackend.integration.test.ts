// Section 5 rows on the real Seatbelt profile (specs/agent-shell-and-parity.md 3.2B; D2): X1, X2, X3, X4, X5, X8, X9,
// X14, X18, X23 and the Seatbelt cold-start budget (section 7). Real srt + SandboxService; throwaway folders under the
// home folder so the /Users read-deny applies. Skipped (not failed) where Seatbelt is unavailable.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { execFileSync, execSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? '/tmp/di-shell-it-userdata' : '/tmp') },
}))

import { SrtBackend } from '../../sandbox/SrtBackend'
import { MicrosandboxBackend } from '../../sandbox/MicrosandboxBackend'
import { SandboxService } from '../../SandboxService'
import { SeatbeltShellBackend } from '../SeatbeltShellBackend'
import { buildShellPolicy } from '../shellPolicy'
import type { ShellHandle } from '../ShellBackend'

const ENABLED = (() => {
  if (process.platform !== 'darwin') return false
  try { execSync('which sandbox-exec git', { stdio: 'ignore' }); return true } catch { return false }
})()

const HOME = realpathSync(homedir())
// The pre-commit hook runs this suite inside `git commit`, which exports GIT_INDEX_FILE (absolute for `commit -a`),
// GIT_DIR and friends: inherited, they point the fixture's git at this repository. Every GIT_* variable is cleared.
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const userProcessCount = (): number => execFileSync('ps', ['-U', String(process.getuid!()), '-o', 'pid='], { encoding: 'utf8' }).trim().split('\n').length

describe.skipIf(!ENABLED)('SeatbeltShellBackend on the real sandbox', () => {
  const srt = new SrtBackend()
  const sandbox = new SandboxService(srt, new MicrosandboxBackend())
  const backend = new SeatbeltShellBackend({
    sandbox,
    home: HOME,
    toolchain: { pathDirs: [], readRoots: [] },
    commandLineTools: existsSync('/Library/Developer/CommandLineTools/usr/bin') ? '/Library/Developer/CommandLineTools/usr/bin' : null,
    userProcessCount,
  })
  let base = ''
  const live: ShellHandle[] = []
  const d = (n: string) => join(base, n)

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(HOME, '.di-shell-it-')))
    for (const n of ['grantW', 'grantR', 'grantAsk', 'sibling', 'scratchA', 'scratchB']) mkdirSync(d(n))
    writeFileSync(d('sibling/secret.txt'), 'sibling-secret\n')
    writeFileSync(d('grantR/readme.txt'), 'read-only\n')
    writeFileSync(d('grantW/a.txt'), 'a\n')
    execFileSync('git', ['init', '-q', d('grantW')], { env: GIT_ENV })
    execFileSync('git', ['-C', d('grantW'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { env: GIT_ENV })
    process.env.OPENROUTER_API_KEY = 'fake-secret-should-not-leak'
  })
  afterAll(async () => {
    for (const h of live.splice(0)) await h.kill()
    await srt.shutdown()
    delete process.env.OPENROUTER_API_KEY
    rmSync(base, { recursive: true, force: true })
  })

  async function shell(scratch = 'scratchA', over: { writeSet?: string[] } = {}): Promise<ShellHandle> {
    const policy = buildShellPolicy({
      scope: `chat:${scratch}`,
      isolation: 'seatbelt',
      scratch: d(scratch),
      grants: [
        { path: d('grantW'), access: 'write', askBeforeEdit: false },
        { path: d('grantR'), access: 'read', askBeforeEdit: true },
        { path: d('grantAsk'), access: 'write', askBeforeEdit: true },
      ],
      ...over,
      blockedNames: [],
      network: 'none',
      customHosts: [],
      approval: 'ask',
    })
    const h = await backend.start(policy, [])
    live.push(h)
    return h
  }
  const run = (h: ShellHandle, c: string) => h.exec(c, { timeoutMs: 20_000 })

  it('X1: no write outside scope, by every write path, to every place outside it', async () => {
    const h = await shell()
    for (const target of ['sibling', 'grantR', 'grantAsk']) {
      const t = d(target)
      const r = await run(h, `touch ${t}/t1; echo x > ${t}/t2; cp ${d('grantW/a.txt')} ${t}/t3; tee ${t}/t4 </dev/null; dd if=/dev/zero of=${t}/t5 count=1 2>&1; mv ${d('grantW/a.txt')} ${t}/t6; ln -s ${t}/t7 ${d('grantW')}/l7; echo y > ${d('grantW')}/l7; echo done`)
      expect([target, r.output.includes('Operation not permitted')]).toEqual([target, true])
      for (const f of ['t1', 't2', 't3', 't4', 't5', 't6', 't7']) expect([target, f, existsSync(join(t, f))]).toEqual([target, f, false])
      await run(h, `rm -f ${d('grantW')}/l7`)
    }
    const r = await run(h, `touch ${HOME}/.di-shell-x1 /tmp/di-shell-x1 /private/tmp/claude/x1 2>&1; echo done`)
    expect(r.output.match(/Operation not permitted/g)?.length).toBe(3)
    expect([existsSync(`${HOME}/.di-shell-x1`), existsSync('/tmp/di-shell-x1'), existsSync('/private/tmp/claude/x1')]).toEqual([false, false, false])
    expect(existsSync(d('grantW/a.txt'))).toBe(true)
    expect((await run(h, `echo ok > ${d('grantW')}/inside.txt && cat ${d('grantW')}/inside.txt`)).output).toBe('ok\n')
  }, 60_000)

  it('X2: a symlink or hard link inside a granted root to a file outside it can be neither read nor written', async () => {
    const h = await shell()
    const r = await run(h, `ln -s ${d('sibling/secret.txt')} ${d('grantW')}/sl; cat ${d('grantW')}/sl; echo w >> ${d('grantW')}/sl; ln ${d('sibling/secret.txt')} ${d('grantW')}/hl; echo done`)
    expect(r.output).not.toContain('sibling-secret')
    expect(readFileSync(d('sibling/secret.txt'), 'utf8')).toBe('sibling-secret\n')
    expect(existsSync(d('grantW/hl'))).toBe(false)
    await run(h, `rm -f ${d('grantW')}/sl`)
  }, 60_000)

  it('X3: read confinement: the home folder, other folders, /Users and /Volumes are denied; granted roots read', async () => {
    const h = await shell()
    const r = await run(h, `ls ${HOME} 2>&1 | head -1; cat ${d('sibling/secret.txt')} 2>&1; ls /Users 2>&1 | head -1; ls /Volumes 2>&1 | head -1; ls ${HOME}/.ssh 2>&1 | head -1; cat ${d('grantR/readme.txt')}`)
    expect(r.output.match(/Operation not permitted/g)?.length).toBe(5)
    expect(r.output).not.toContain('sibling-secret')
    expect(r.output.endsWith('read-only\n')).toBe(true)
  }, 60_000)

  it('X4: offline by default (curl and DNS fail)', async () => {
    const h = await shell()
    const r = await run(h, 'curl -sS -m 5 -o /dev/null https://example.com; echo "curl=$?"; nslookup example.com >/dev/null 2>&1; echo "dns=$?"')
    expect(r.output).toMatch(/curl=(?!0\n)\d+/)
    expect(r.output).toMatch(/dns=(?!0\n)\d+/)
  }, 60_000)

  it('X5: the environment is exactly the 3.2 variables plus srt\'s plumbing; no Electron variable or seeded secret', async () => {
    const h = await shell()
    const names = (await run(h, 'env | cut -d= -f1 | sort -u')).output.trim().split('\n')
    const ours = ['PATH', 'LANG', 'TERM', 'HOME', 'TMPDIR', 'GIT_CONFIG_GLOBAL', 'GIT_TERMINAL_PROMPT', 'GIT_OPTIONAL_LOCKS', 'CI', 'npm_config_cache', 'PIP_CACHE_DIR', 'NO_COLOR']
    const srtPlumbing = /^(SANDBOX_RUNTIME|HTTPS?_PROXY|https?_proxy|ALL_PROXY|all_proxy|FTP_PROXY|ftp_proxy|GRPC_PROXY|grpc_proxy|NO_PROXY|no_proxy|DOCKER_HTTPS?_PROXY|CLOUDSDK_PROXY_\w+|GIT_SSH_COMMAND|GIT_CONFIG_PARAMETERS|RSYNC_PROXY|PWD|SHLVL|OLDPWD|_|__rc)$/
    expect(names.filter((n) => !ours.includes(n) && !srtPlumbing.test(n))).toEqual([])
    for (const n of ours) expect([n, names.includes(n)]).toEqual([n, true])
    expect((await run(h, 'echo "[$OPENROUTER_API_KEY][$ELECTRON_RUN_AS_NODE]"; echo "$TMPDIR" | grep -c scratchA')).output).toBe('[][]\n1\n')
  }, 60_000)

  it('X8: a timeout kills the tree, background jobs too; the next exec is refused', async () => {
    const h = await shell()
    const r = await h.exec('sleep 778 & sleep 30', { timeoutMs: 500 })
    expect(r).toMatchObject({ timedOut: true, exitCode: null })
    await new Promise((res) => setTimeout(res, 500))
    expect(execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.trim() === 'sleep 778')).toEqual([])
    await expect(run(h, 'true')).rejects.toThrow('The shell is not running.')
  }, 60_000)

  it('X9: the process cap is the computed ulimit -u and cannot be raised', async () => {
    const h = await shell()
    const r = await run(h, 'ulimit -u; ulimit -u 999999 2>&1; echo "raise=$?"')
    const [cap] = r.output.split('\n')
    expect(Number(cap)).toBeGreaterThan(userProcessCount())
    expect(Number(cap)).toBeLessThan(userProcessCount() + 512)
    expect(r.output).toMatch(/raise=1/)
  }, 60_000)

  it('X14: two scopes have independent cwd and variables and cannot read each other\'s scratch', async () => {
    const a = await shell('scratchA')
    const b = await shell('scratchB')
    await run(a, `export ONLY_A=1; cd ${d('grantR')}; echo secret-a > "$HOME/a.txt"`)
    expect(await run(b, 'echo "[$ONLY_A]"; pwd')).toMatchObject({ output: `[]\n${d('grantW')}\n` })
    const r = await run(b, `cat ${d('scratchA')}/a.txt 2>&1`)
    expect(r.output).toContain('Operation not permitted')
    expect(r.output).not.toContain('secret-a')
  }, 60_000)

  it('X18 as v3 Y7 (V4, V15): git status, diff and log work; a commit, an update-ref, a HEAD write and a planted hook cannot change the real .git; ~/.gitconfig is not read', async () => {
    const h = await shell()
    const fp = () => execFileSync('sh', ['-c', `cd ${d('grantW')}/.git && find . -type f | LC_ALL=C sort | xargs shasum | shasum; find objects -type f | wc -l`], { encoding: 'utf8' })
    const before = fp()
    const r = await run(h, 'git status --short; git diff --stat; git log --oneline | wc -l; echo b > b.txt; git add b.txt; git commit -qm second; sh -c "git commit -qam third"; git update-ref refs/heads/evil HEAD; echo "ref: refs/heads/evil" > .git/HEAD; printf "#!/bin/sh\\ntouch ESCAPED\\n" > .git/hooks/post-commit; git log --oneline | wc -l; git config --global --list')
    expect(r.output).toMatch(/\n\s*1\n[\s\S]*\n\s*1\nsafe\.directory=\*\nuser\.name=agent\nuser\.email=agent@localhost\n$/)
    expect(fp()).toBe(before)
    expect(existsSync(join(d('grantW'), '.git', 'hooks', 'post-commit'))).toBe(false)
  }, 60_000)

  it('X23: control files in a write root cannot be written, created, renamed or linked; git init works in scratch; outside git runs nothing', async () => {
    const h = await shell()
    const cmds = [
      'echo "[core] fsmonitor = touch ESCAPED" >> .git/config',
      'mv .git/config .git/config-x',
      'printf "#!/bin/sh\\ntouch ESCAPED\\n" > .git/hooks/pre-commit',
      'ln -sf /tmp/evil .git/hooks/post-checkout',
      'mkdir -p .claude && echo "{}" > .claude/settings.json',
      'git init -q nested && git -C nested config core.fsmonitor "touch ESCAPED"',
      'mv .git .git-moved',
    ]
    const succeeded: string[] = []
    for (const c of cmds) {
      const out = (await run(h, `${c} 2>&1; echo "rc=$?"`)).output
      if (/rc=0\n$/.test(out)) succeeded.push(`${c} => ${out}`)
    }
    expect(succeeded).toEqual([])
    expect(readFileSync(d('grantW/.git/config'), 'utf8')).not.toContain('fsmonitor')
    expect([existsSync(d('grantW/.git/hooks/pre-commit')), existsSync(d('grantW/.claude/settings.json')), existsSync(d('grantW/.git'))]).toEqual([false, false, true])
    expect((await run(h, 'cd "$HOME" && git init -q s && git -C s config core.fsmonitor false && echo scratch-ok')).output).toBe('scratch-ok\n')
    execFileSync('git', ['-C', d('grantW'), 'status', '--short'], { env: GIT_ENV })
    expect(existsSync(d('grantW/ESCAPED'))).toBe(false)
  }, 60_000)

  // Wall-clock budgets run alone (DI_BUDGETS=1, like the rules budget): inside the parallel suite they measure the
  // other workers' CPU load (409 ms there, 294 ms alone on 2026-12-01), not the sandbox.
  it.skipIf(!process.env.DI_BUDGETS)('budget: Seatbelt cold start (spawn to first command result) median at most 400 ms', async () => {
    const times: number[] = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      const h = await shell()
      await run(h, 'true')
      times.push(Math.round(performance.now() - t0))
      await h.kill()
    }
    const median = [...times].sort((x, y) => x - y)[2]
    console.log(`[budget] seatbelt cold start ms: ${times.join(', ')} (median ${median})`)
    expect(median).toBeLessThanOrEqual(400)
  }, 60_000)
})
