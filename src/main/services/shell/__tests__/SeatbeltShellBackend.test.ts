// specs/agent-shell-and-parity.md 3.2B: the Seatbelt profile translates the neutral policy with buildShellSpec and
// runs ShellSession over SandboxService.spawnPersistent. Here spawnPersistent is a spy that starts a plain bash, so
// the translation and the protocol are exact; the real Seatbelt boundary is SeatbeltShellBackend.integration.test.ts.
import { describe, it, expect, afterEach } from 'vitest'
import { spawn } from 'child_process'
import { mkdtempSync, rmSync, realpathSync, statSync, readFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { SeatbeltShellBackend } from '../SeatbeltShellBackend'
import { buildShellPolicy, buildShellSpec, shellInitScript, SCRATCH_GITCONFIG } from '../shellPolicy'
import type { SandboxRunSpec } from '../../sandbox/types'
import type { ShellHandle, JobEnd } from '../ShellBackend'

let base = ''
const handles: ShellHandle[] = []
afterEach(async () => {
  for (const h of handles.splice(0)) await h.kill()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

function setup(over: { memoryWatch?: (pid: number, mb: number, onExceeded: () => void) => () => void } = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-sb-')))
  const app = join(base, 'app')
  mkdirSync(app)
  const specs: SandboxRunSpec[] = []
  const backend = new SeatbeltShellBackend({
    sandbox: {
      spawnPersistent: async (spec) => {
        specs.push(spec)
        return spawn('/bin/bash', ['--noprofile', '--norc'], { cwd: spec.workspaceDir, env: spec.env, stdio: 'pipe' })
      },
    },
    home: '/Users/you',
    toolchain: { pathDirs: [], readRoots: [] },
    commandLineTools: null,
    userProcessCount: () => 5000,
    ...(over.memoryWatch ? { memoryWatch: over.memoryWatch } : {}),
  })
  const policy = buildShellPolicy({
    scope: 'run:r1:agent:a1',
    isolation: 'seatbelt',
    scratch: join(base, 'scratch'),
    grants: [
      { path: app, access: 'write', askBeforeEdit: false },
      { path: join(base, 'docs'), access: 'read', askBeforeEdit: true },
    ],
    writeSet: [join(app, 'src')],
    blockedNames: [],
    network: 'custom',
    customHosts: ['example.com'],
    approval: 'ask',
  })
  return { backend, policy, specs, app }
}

describe('SeatbeltShellBackend', () => {
  it('translates the policy with buildShellSpec exactly, creates scratch 0700 with the git identity, and starts in the write root', async () => {
    const { backend, policy, specs, app } = setup()
    mkdirSync(join(app, 'src'))
    const h = await backend.start(policy, [])
    handles.push(h)
    const input = {
      scratch: policy.scratch,
      home: '/Users/you',
      grants: [
        { path: app, access: 'write' as const, askBeforeEdit: false },
        { path: join(base, 'docs'), access: 'read' as const, askBeforeEdit: false },
      ],
      writeSet: [join(app, 'src')],
      toolchain: { pathDirs: [], readRoots: [] },
      commandLineTools: null,
      network: 'custom' as const,
      customHosts: ['example.com'],
      maxRssMb: 1536,
      userProcessCount: 5000,
    }
    expect(specs).toEqual([buildShellSpec(input)])
    expect(shellInitScript(input)).toBe(`cd '${join(app, 'src')}' && ulimit -u 5256 && set +o history && export TMPDIR="$HOME"`)
    expect((statSync(policy.scratch).mode & 0o777).toString(8)).toBe('700')
    expect(readFileSync(join(policy.scratch, 'gitconfig'), 'utf8')).toBe(SCRATCH_GITCONFIG)
    expect([h.backend, h.alive]).toEqual(['seatbelt', true])
    expect(await h.exec('pwd', { timeoutMs: 5000 })).toEqual({ exitCode: 0, cwd: join(app, 'src'), output: `${join(app, 'src')}\n` })
  })

  it('X6: the spawn command is the constant for every start and job; model text never reaches the spec', async () => {
    const { backend, policy, specs, app } = setup()
    mkdirSync(join(app, 'src'))
    const h = await backend.start(policy, [])
    handles.push(h)
    const nasty = 'echo "a;b" \'$(x)\' `echo bt`; echo $((6*7))'
    expect((await h.exec(nasty, { timeoutMs: 5000 })).output).toBe('a;b $(x) bt\n42\n')
    let out = ''
    let end: JobEnd | undefined
    await h.startJob('j1', 'echo job-$((1+1)); exit 3', { onOutput: (c) => { out += c }, onExit: (e) => { end = e } })
    await new Promise((r) => setTimeout(r, 500))
    expect([out, end]).toEqual(['job-2\n', { kind: 'exited', code: 3 }])
    expect(specs.map((s) => s.command)).toEqual(['/bin/bash --noprofile --norc', '/bin/bash --noprofile --norc'])
    expect(specs.some((s) => JSON.stringify(s).includes('job-'))).toBe(false)
  })

  it('a job can be killed and dies with the shell', async () => {
    const { backend, policy, app } = setup()
    mkdirSync(join(app, 'src'))
    const h = await backend.start(policy, [])
    handles.push(h)
    const ends: Record<string, JobEnd> = {}
    await h.startJob('j1', 'sleep 30', { onOutput: () => {}, onExit: (e) => { ends.j1 = e } })
    await h.startJob('j2', 'sleep 30', { onOutput: () => {}, onExit: (e) => { ends.j2 = e } })
    await h.killJob('j1')
    expect(ends.j1).toEqual({ kind: 'killed' })
    await h.kill()
    expect([ends.j2, h.alive]).toEqual([{ kind: 'killed' }, false])
  })

  it('a memory breach kills the session and the result says so', async () => {
    let breach: () => void = () => {}
    const { backend, policy, app } = setup({ memoryWatch: (_pid, mb, onExceeded) => { expect(mb).toBe(1536); breach = onExceeded; return () => {} } })
    mkdirSync(join(app, 'src'))
    const h = await backend.start(policy, [])
    handles.push(h)
    const run = h.exec('sleep 30', { timeoutMs: 20_000 })
    setTimeout(() => breach(), 100)
    expect(await run).toMatchObject({ exitCode: null, memoryExceeded: true })
    expect(h.alive).toBe(false)
  })

  it('terminals and network escalation are not offered on this profile yet (plain refusals)', async () => {
    const { backend, policy, app } = setup()
    mkdirSync(join(app, 'src'))
    const h = await backend.start(policy, [])
    handles.push(h)
    await expect(h.openPty('python3', { cols: 80, rows: 24 }, { onOutput: () => {}, onExit: () => {} })).rejects.toThrow('Terminals are not available on the Seatbelt profile.')
    await expect(h.applyNetworkGrant(['example.org'])).rejects.toThrow('Network requests are not available on the Seatbelt profile; change the network setting instead.')
  })

  it('refuses a VM policy (never substitutes one backend for another)', async () => {
    const { backend, policy } = setup()
    await expect(backend.start({ ...policy, isolation: 'vm' }, [])).rejects.toThrow('SeatbeltShellBackend got a vm policy.')
  })
})
