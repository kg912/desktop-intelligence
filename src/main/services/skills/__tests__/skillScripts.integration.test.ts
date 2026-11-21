// SKILLS_SPEC_V2 §11 Phase 5 against the REAL sandbox (macOS Seatbelt through srt and the real policy host): the
// launcher passes arguments exactly, a fake secret never reaches the script, reads outside the skill folder fail,
// writes outside the temp folder fail, the network is refused, and a timeout kills the whole process group.
// Skipped where sandbox-exec is unavailable.
import { describe, it, expect, vi, afterAll } from 'vitest'
import { execSync } from 'child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? '/tmp/di-skill-scripts-it-userdata' : '/tmp') },
}))

import { SrtBackend } from '../../sandbox/SrtBackend'
import { buildSkillScriptSpec, interpreterReadRoots } from '../skillScriptPolicy'
import { findInterpreterOnPath, SkillScriptRunner } from '../SkillScriptRunner'
import { makeService, builtinsOff } from './helpers'

const ENABLED = (() => {
  if (process.platform !== 'darwin') return false
  try { execSync('which sandbox-exec', { stdio: 'ignore' }); return true } catch { return false }
})()

describe.skipIf(!ENABLED)('skill scripts — real sandbox', () => {
  const backend = new SrtBackend()
  const home = homedir()
  // Under home, so the read confinement (deny /Users, re-allow the skill folder) is what is tested.
  const base = ENABLED ? realpathSync(mkdtempSync(join(home, '.di-skill-it-'))) : ''
  const skillDir = join(base, 'skill')
  const outside = join(base, 'outside.txt')
  const temps: string[] = []
  if (ENABLED) {
    mkdirSync(join(skillDir, 'scripts'), { recursive: true })
    writeFileSync(join(skillDir, 'data.txt'), 'inside-ok')
    writeFileSync(outside, 'outside-secret')
  }

  const script = (name: string, body: string): string => {
    const p = join(skillDir, 'scripts', name)
    writeFileSync(p, body)
    chmodSync(p, 0o644)
    return p
  }
  const runScript = async (path: string, args: string[] = [], over: { timeoutMs?: number } = {}, interpreter = '/bin/bash') => {
    const temp = realpathSync(mkdtempSync(join(tmpdir(), 'di-skill-')))
    temps.push(temp)
    const spec = buildSkillScriptSpec({ slug: 'it', skillDir, script: path, interpreter, interpreterReadRoots: interpreterReadRoots(realpathSync(interpreter), home), temp, home, args, userProcessCount: Number(execSync('ps -U $(id -u) -o pid= | wc -l').toString().trim()) })
    return { temp, ...(await backend.run({ ...spec, ...over })) }
  }

  afterAll(async () => {
    await backend.shutdown()
    rmSync(base, { recursive: true, force: true })
    for (const t of temps) rmSync(t, { recursive: true, force: true })
  })

  it('the constant launcher passes every argument exactly, with no shell interpretation', async () => {
    const p = script('args.sh', 'printf "[%s]\\n" "$@"\n')
    const args = ['$(touch /tmp/di-pwned)', "it's \"quoted\"", 'two words', 'line1\nline2', '`id`', '']
    const r = await runScript(p, args)
    expect(r.exitCode).toBe(0)
    expect(r.stdout).toBe(args.map((a) => `[${a}]`).join('\n') + '\n')
    expect(existsSync('/tmp/di-pwned')).toBe(false)
  }, 60_000)

  it('a fake secret in the app environment never reaches the script', async () => {
    process.env.DI_FAKE_SECRET = 'sk-fake-secret'
    try {
      const r = await runScript(script('env.sh', 'env\n'))
      expect(r.exitCode).toBe(0)
      expect(r.stdout).not.toContain('sk-fake-secret')
      expect(r.stdout).toContain(`HOME=${r.temp}`)
      expect(r.stdout).toContain(`TMPDIR=${r.temp}`)
    } finally { delete process.env.DI_FAKE_SECRET }
  }, 60_000)

  it('reads its own folder; a read outside the skill folder fails', async () => {
    const r = await runScript(script('read.sh', `cat "${join(skillDir, 'data.txt')}"; echo; cat "${outside}"\n`))
    expect(r.stdout).toContain('inside-ok')
    expect(r.stdout).not.toContain('outside-secret')
    expect(r.exitCode).not.toBe(0)
  }, 60_000)

  it('writes to the temp folder; writes to the skill folder or the home folder fail', async () => {
    const r = await runScript(script('write.sh', `echo ok > "$TMPDIR/out.txt" && echo temp-ok\necho x > "${join(skillDir, 'evil.txt')}" || echo skill-denied\necho x > "${join(base, 'evil.txt')}" || echo home-denied\n`))
    expect(r.stdout).toContain('temp-ok')
    expect(r.stdout).toContain('skill-denied')
    expect(r.stdout).toContain('home-denied')
    expect(readFileSync(join(r.temp, 'out.txt'), 'utf8')).toBe('ok\n')
    expect(existsSync(join(skillDir, 'evil.txt'))).toBe(false)
    expect(existsSync(join(base, 'evil.txt'))).toBe(false)
  }, 60_000)

  it('the network is refused', async () => {
    const r = await runScript(script('net.sh', 'curl -sS -o /dev/null --max-time 10 https://example.com && echo reached || echo refused\n'))
    expect(r.stdout.trim()).toBe('refused')
  }, 60_000)

  it.each([
    ['python3', 'args.py', 'import sys\nprint(open(sys.argv[0].rsplit("/", 2)[0] + "/data.txt").read(), sys.argv[1:])\n', "inside-ok ['a b', '$x']"],
    ['node', 'args.mjs', 'import { readFileSync } from "fs"\nconsole.log(readFileSync(new URL("../data.txt", import.meta.url), "utf8"), JSON.stringify(process.argv.slice(2)))\n', 'inside-ok ["a b","$x"]'],
  ])('a real %s found on this machine runs, reads its folder and gets argv', async (name, file, body, want) => {
    const interp = findInterpreterOnPath(name)
    if (!interp) return // not installed here: nothing to run
    const r = await runScript(script(file, body), ['a b', '$x'], {}, interp)
    expect(r.stderr).toBe('')
    expect(r.stdout.trim()).toBe(want)
  }, 60_000)

  it('a timeout kills the whole process group', async () => {
    const r = await runScript(script('hang.sh', `sleep 300 & echo $! > "$TMPDIR/child.pid"; wait\n`), [], { timeoutMs: 2_000 })
    expect(r.exitCode).toBe(-1)
    expect(r.stderr).toContain('killed: wall-clock timeout')
    const child = Number(readFileSync(join(r.temp, 'child.pid'), 'utf8'))
    expect(child).toBeGreaterThan(0)
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow(), { timeout: 5_000 })
  }, 60_000)

  it('Stop during a run kills the script and its children through the sandbox at once, not at the 60 s limit', async () => {
    const t = makeService({ scriptsEnabled: true })
    builtinsOff(t.svc)
    const sk = t.add('sleeper', 'Run scripts/hang.sh.', { files: { 'scripts/hang.sh': 'sleep 300 & echo "child=$!"; wait\n' } })
    t.svc.setTier(sk.id, sk.contentHash, 'low', 'rules')
    t.svc.loadForModel('sleeper', 'chat-1', { provider: 'lmstudio' })
    const runner = new SkillScriptRunner({ db: t.db, svc: t.svc, settings: () => t.settings, sandbox: backend, ask: async () => ({ decision: 'once' }) })
    const ac = new AbortController()
    const started = Date.now()
    const pending = runner.run('chat-1', { skill: 'sleeper', script: 'scripts/hang.sh' }, { provider: 'lmstudio' }, new Set(), ac.signal)
    setTimeout(() => ac.abort(), 1_500)
    const r = await pending
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(r.ok).toBe(false)
    expect(r.content).toContain('exit code: killed (stopped by the user)')
    const child = Number(/child=(\d+)/.exec(r.content)?.[1])
    expect(child).toBeGreaterThan(0)
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow(), { timeout: 5_000 })
  }, 30_000)
})
