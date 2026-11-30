// specs/agent-shell-and-parity.md 3.2 framing, timeout and output cap (X6, X7, X8, X10 at the protocol level). The
// process is a plain /bin/bash (no sandbox): the protocol is what is under test here; the real sandbox is in
// ShellService.integration.test.ts.
import { describe, it, expect, afterEach } from 'vitest'
import { spawn, execFileSync } from 'child_process'
import { mkdtempSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellSession, capOutput } from '../ShellSession'
import { killProcessTree } from '../../sandbox/ResourceGovernor'

const sessions: ShellSession[] = []
let dir = ''
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.dispose()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

function session(init = 'true', nonces?: string[]): ShellSession {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'di-shell-')))
  let n = 0
  const s = new ShellSession({
    spawn: async () => spawn('/bin/bash', ['--noprofile', '--norc'], { cwd: dir, env: { PATH: '/usr/bin:/bin' } }),
    init,
    kill: killProcessTree,
    ...(nonces ? { nonce: () => nonces[n++] } : {}),
  })
  sessions.push(s)
  return s
}

describe('ShellSession framing', () => {
  it('returns exit code, working folder and combined output; cd and variables persist', async () => {
    const s = session()
    await s.start()
    expect(await s.run('mkdir -p sub && cd sub && export FOO=bar; echo out; echo err >&2; (exit 3)', { timeoutMs: 5000 })).toMatchObject({
      exitCode: 3,
      cwd: join(dir, 'sub'),
      output: 'out\nerr\n',
    })
    expect(await s.run('echo "$FOO"; pwd', { timeoutMs: 5000 })).toMatchObject({ exitCode: 0, output: `bar\n${join(dir, 'sub')}\n` })
  })

  it('X7: fake sentinels, stale nonces and nonce-looking lines are output, not frames', async () => {
    const s = session('true', ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32)])
    await s.start()
    const fake = `printf '%s\\n' '${'a'.repeat(32)}:0:/stale' '${'0'.repeat(32)}:7:/fake' '${'c'.repeat(31)}:1:/near'; echo done`
    expect(await s.run(fake, { timeoutMs: 5000 })).toMatchObject({
      exitCode: 0,
      output: `${'a'.repeat(32)}:0:/stale\n${'0'.repeat(32)}:7:/fake\n${'c'.repeat(31)}:1:/near\ndone\n`,
    })
  })

  it('X7: no trailing newline, binary bytes and a very long single line', async () => {
    const s = session()
    await s.start()
    expect((await s.run("printf 'no-newline'", { timeoutMs: 5000 })).output).toBe('no-newline')
    expect((await s.run("printf '\\001\\377\\000x'", { timeoutMs: 5000 })).output).toBe('\u0001�\u0000x')
    const long = await s.run("head -c 200000 /dev/zero | tr '\\0' 'y'", { timeoutMs: 5000 })
    expect(long.output.length).toBeLessThanOrEqual(30_000)
    expect(long.output).toContain('[... 184000 characters omitted ...]')
  })

  it('X6: shell metacharacters run as typed (stdin, never argv)', async () => {
    const s = session()
    await s.start()
    const r = await s.run('echo a; echo "b;c" \'$(no)\' `echo bt`\necho "$(echo sub)"', { timeoutMs: 5000 })
    expect(r.output).toBe('a\nb;c $(no) bt\nsub\n')
  })

  it('a command that overrides printf cannot fake the frame of its own call', async () => {
    const s = session()
    await s.start()
    const r = await s.run("printf() { echo hijacked; }; echo x", { timeoutMs: 5000 })
    expect(r).toMatchObject({ exitCode: 0, output: 'x\n', cwd: dir })
  })

  it('streams output chunks without the frame line', async () => {
    const s = session()
    await s.start()
    const chunks: string[] = []
    await s.run('echo one; sleep 0.2; echo two', { timeoutMs: 5000, onOutput: (c) => chunks.push(c) })
    expect(chunks.join('')).toBe('one\ntwo\n')
  })

  it('reads stdin from /dev/null (a command waiting for input ends at once)', async () => {
    const s = session()
    await s.start()
    expect(await s.run('cat; echo after', { timeoutMs: 3000 })).toMatchObject({ exitCode: 0, output: 'after\n' })
  })
})

describe('ShellSession limits and failures', () => {
  it('X8: a timeout kills the whole tree (background jobs too) and marks the session dead', async () => {
    const s = session()
    await s.start()
    const pid = s.pid!
    const r = await s.run('sleep 777 & sleep 30', { timeoutMs: 300 })
    expect(r.timedOut).toBe(true)
    expect(s.alive).toBe(false)
    await new Promise((res) => setTimeout(res, 300))
    expect(execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l === 'sleep 777')).toEqual([])
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('a shell that exits mid-command reports it and is dead', async () => {
    const s = session()
    await s.start()
    const r = await s.run('exit 4', { timeoutMs: 5000 })
    expect(r).toMatchObject({ died: true, exitCode: 4 })
    expect(s.alive).toBe(false)
  })

  it('a failing init rejects start with the output', async () => {
    const s = session('echo bad-init; false')
    await expect(s.start()).rejects.toThrow('The shell could not start: bad-init')
  })

  it('an abort signal kills the command like a timeout', async () => {
    const s = session()
    await s.start()
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 100)
    expect(await s.run('sleep 30', { timeoutMs: 10_000, signal: ac.signal })).toMatchObject({ cancelled: true })
    expect(s.alive).toBe(false)
  })

  it('X10: 10 MB of output is capped while streaming and does not stall', async () => {
    const s = session()
    await s.start()
    const t0 = Date.now()
    const r = await s.run("head -c 10000000 /dev/zero | tr '\\0' 'z'", { timeoutMs: 20_000 })
    expect(r.output.length).toBeLessThanOrEqual(30_000)
    expect(r.output).toContain('[... 9984000 characters omitted ...]')
    expect(Date.now() - t0).toBeLessThan(10_000)
  })
})

describe('capOutput', () => {
  it('keeps the first and last 8,000 characters of 30,000-character output', () => {
    expect(capOutput('x'.repeat(30_000), 30_000)).toBe('x'.repeat(30_000))
    const big = 'h'.repeat(10_000) + 't'.repeat(25_000)
    expect(capOutput(big, 30_000)).toBe('h'.repeat(8000) + '\n[... 19000 characters omitted ...]\n' + 't'.repeat(8000))
  })

  it('scales to a lower provider limit (Ollama 12,000)', () => {
    const out = capOutput('a'.repeat(50_000), 12_000)
    expect(out.length).toBeLessThanOrEqual(12_000)
    expect(out).toBe('a'.repeat(5900) + '\n[... 38200 characters omitted ...]\n' + 'a'.repeat(5900))
  })
})

describe('ShellSession edges (v2, U4)', () => {
  it('one command at a time: a second run while one is pending is refused; a run on a dead shell is refused', async () => {
    const s = session()
    await s.start()
    const first = s.run('sleep 0.2; echo a', { timeoutMs: 5000 })
    await expect(s.run('echo b', { timeoutMs: 5000 })).rejects.toThrow('The shell is busy.')
    expect((await first).output).toBe('a\n')
    await s.dispose()
    expect(s.alive).toBe(false)
    await expect(s.run('true', { timeoutMs: 1000 })).rejects.toThrow('The shell is not running.')
  })

  it('an already-aborted signal cancels without running the command', async () => {
    const s = session()
    await s.start()
    const ac = new AbortController()
    ac.abort()
    expect(await s.run('touch should-not-exist', { timeoutMs: 5000, signal: ac.signal })).toMatchObject({ cancelled: true, exitCode: null })
    expect(s.alive).toBe(false)
    expect(execFileSync('ls', [dir], { encoding: 'utf8' })).toBe('')
  })

  it('an init the shell cannot parse fails start with the shell stderr (command stderr is merged, parser stderr is not)', async () => {
    const s = session('if')
    await expect(s.start()).rejects.toThrow(/^The shell could not start: .*syntax error/)
    expect(s.alive).toBe(false)
  })

  it('dispose before start is harmless', async () => {
    const s = new ShellSession({ spawn: async () => { throw new Error('never') }, init: 'true', kill: killProcessTree })
    await s.dispose()
    expect([s.alive, s.pid]).toEqual([false, undefined])
  })
})

describe('ShellSession over a non-Node process (the VM adapter shape)', () => {
  it('accepts string chunks, drops output that arrives between commands, and a timeout after exit does not kill twice', async () => {
    const { PassThrough } = await import('stream')
    const { EventEmitter } = await import('events')
    const stdout = new PassThrough()
    const ev = new EventEmitter()
    const kills: number[] = []
    const written: string[] = []
    const proc = {
      pid: 4242,
      stdout,
      stdin: {
        write: (t: string) => {
          written.push(t)
          const nonce = /\\n([0-9a-f]{32}):/.exec(t)![1]
          if (t.includes('{ hang')) return true
          setTimeout(() => stdout.emit('data', `out:${written.length}\n\n${nonce}:0:/work/app\n`), 5)
          return true
        },
      },
      once: (e: 'exit', l: (c: number | null, s: NodeJS.Signals | null) => void) => ev.once(e, l),
    }
    const s = new ShellSession({ spawn: async () => proc, init: 'true', kill: (pid) => { kills.push(pid); ev.emit('exit', null, 'SIGKILL') } })
    await s.start()
    stdout.emit('data', 'stray background output\n')
    expect(await s.run('echo x', { timeoutMs: 1000 })).toEqual({ exitCode: 0, cwd: '/work/app', output: 'out:2\n' })
    expect(await s.run('hang', { timeoutMs: 30 })).toMatchObject({ timedOut: true, exitCode: null, cwd: '/work/app' })
    expect(kills).toEqual([4242])
    await s.dispose()
    expect(kills).toEqual([4242])
  })

  it('a shell that exits on its own just before the timeout is not killed again', async () => {
    const { PassThrough } = await import('stream')
    const { EventEmitter } = await import('events')
    const stdout = new PassThrough()
    const ev = new EventEmitter()
    const kills: number[] = []
    let calls = 0
    const proc = {
      pid: 7,
      stdout,
      stdin: { write: (t: string) => { calls++; const n = /\\n([0-9a-f]{32}):/.exec(t)![1]; if (calls === 1) setTimeout(() => stdout.emit('data', `\n${n}:0:/w\n`), 1); else setTimeout(() => ev.emit('exit', 9, null), 1); return true } },
      once: (e: 'exit', l: (c: number | null, s: NodeJS.Signals | null) => void) => ev.once(e, l),
    }
    const s = new ShellSession({ spawn: async () => proc, init: 'true', kill: (pid) => { kills.push(pid) } })
    await s.start()
    expect(await s.run('exit 9', { timeoutMs: 20 })).toMatchObject({ timedOut: true, exitCode: null })
    expect(kills).toEqual([])
  })
})
