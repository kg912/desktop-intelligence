// specs/agent-shell-v3.md 3.2 (V6), Y14: the workspace map's exact line format and capability notes, and the map at
// the top of a scope's first result only. Pure function plus ShellService with FakeShellBackend.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildShellPolicy } from '../shellPolicy'
import { describeWorkspace, realStageFacts, workspaceFacts } from '../workspaceMap'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'

const H = '/Users/you'
const policy = (o: { isolation?: 'vm' | 'seatbelt'; writeSet?: string[]; network?: 'none' | 'public' } = {}) => buildShellPolicy({
  scope: o.writeSet ? 'run:r:agent:a' : 'chat:c', isolation: o.isolation ?? 'vm', scratch: `${H}/scratch`,
  grants: [
    { path: `${H}/app`, access: 'write', askBeforeEdit: false },
    { path: `${H}/docs`, access: 'read', askBeforeEdit: true },
    { path: `${H}/repo`, access: 'write', askBeforeEdit: true },
  ],
  ...(o.writeSet ? { writeSet: o.writeSet } : {}),
  blockedNames: [], network: o.network ?? 'none', customHosts: [], approval: 'ask',
})
const facts = { [`${H}/app`]: { packageJson: true, nodeModules: false } }

describe('describeWorkspace (3.2, exact)', () => {
  it('chat on the VM: saved, read-only, ask-first roots; node_modules absent; network off; jobs off', () => {
    expect(describeWorkspace(policy(), facts, { jobs: false })).toEqual([
      '/work/app: files read and edit | shell changes are saved here',
      '/work/docs: files read only | shell sandbox copy only, nothing is written back',
      '/work/repo: files read, edits ask you first | shell changes are saved after you approve them', // H8
      'node_modules is not in the sandbox: npm test, vitest and tsc from node_modules cannot run here; ask the user to use "Run directly on the Mac" or run them yourself',
      'network is off',
      'background jobs are off',
    ])
  })

  it("a worker step's write set: limited to its paths; a writable root with none is sandbox copy only", () => {
    const lines = describeWorkspace(policy({ writeSet: [`${H}/app/src`, `${H}/app/test`] }), {}, { jobs: true })
    expect(lines.slice(0, 3)).toEqual([
      '/work/app: files read and edit | shell limited to: /work/app/src, /work/app/test',
      '/work/docs: files read only | shell sandbox copy only, nothing is written back',
      '/work/repo: files read, edits ask you first | shell sandbox copy only, nothing is written back',
    ])
    expect(lines.slice(3)).toEqual(['network is off'])
  })

  it('Seatbelt: real paths, direct writes; node_modules present is not a note; public network has no note', () => {
    expect(describeWorkspace(policy({ isolation: 'seatbelt', network: 'public' }), { [`${H}/app`]: { packageJson: true, nodeModules: true } }, { jobs: true })).toEqual([
      `${H}/app: files read and edit | shell changes are saved here`,
      `${H}/docs: files read only | shell read only`,
      `${H}/repo: files read, edits ask you first | shell read only`,
    ])
  })

  it('realStageFacts: package.json from the real folder; node_modules counts only when the profile copies it', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'di-map-')))
    try {
      mkdirSync(join(base, 'node_modules'))
      writeFileSync(join(base, 'package.json'), '{}')
      const p = { ...policy(), roots: [{ realPath: base, access: 'write' as const, guestPath: '/work/x' }] }
      expect(realStageFacts(p)).toEqual({ [base]: { packageJson: true, nodeModules: false } })
      expect(realStageFacts({ ...p, isolation: 'seatbelt' })).toEqual({ [base]: { packageJson: true, nodeModules: true } })
    } finally { rmSync(base, { recursive: true, force: true }) }
  })
})

describe('workspaceFacts (W10: what the sidecar gets)', () => {
  it('per root its guest path and files label; the notes; the shell column is left to the step', () => {
    expect(workspaceFacts(policy(), facts, { jobs: false })).toEqual({
      roots: [
        { path: `${H}/app`, guestPath: '/work/app', files: 'read and edit' },
        { path: `${H}/docs`, guestPath: '/work/docs', files: 'read only' },
        { path: `${H}/repo`, guestPath: '/work/repo', files: 'read, edits ask you first' },
      ],
      notes: [
        'node_modules is not in the sandbox: npm test, vitest and tsc from node_modules cannot run here; ask the user to use "Run directly on the Mac" or run them yourself',
        'network is off', 'background jobs are off',
      ],
    })
    expect(workspaceFacts(policy({ isolation: 'seatbelt' }), {}, { jobs: true }).roots[0]).toEqual({ path: `${H}/app`, guestPath: `${H}/app`, files: 'read and edit' })
  })
})

describe('the map at the top of a scope\'s first result (V6)', () => {
  let base = ''
  const svcs: ShellService[] = []
  afterEach(async () => { for (const s of svcs.splice(0)) await s.shutdown(); rmSync(base, { recursive: true, force: true }) })

  it('first command only, as bracket notes after any banner; later commands have none', async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'di-map-svc-')))
    const app = join(base, 'app')
    mkdirSync(app)
    writeFileSync(join(app, 'package.json'), '{}')
    const svc = new ShellService({ backends: { vm: new FakeShellBackend() }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
    svcs.push(svc)
    const p = buildShellPolicy({ scope: 'chat:c', isolation: 'vm', scratch: svc.scratchFor('chat:c'), grants: [{ path: app, access: 'write', askBeforeEdit: false }], blockedNames: [], network: 'none', customHosts: [], approval: 'ask' })
    const first = await svc.run(p, 'pwd', { workspace: { jobs: false } })
    expect(first.text).toBe([
      '[/work/app: files read and edit | shell changes are saved here]',
      '[node_modules is not in the sandbox: npm test, vitest and tsc from node_modules cannot run here; ask the user to use "Run directly on the Mac" or run them yourself]',
      '[network is off]', '[background jobs are off]', 'exit 0 in /work/app', '/work/app', '',
    ].join('\n'))
    expect((await svc.run(p, 'pwd', { workspace: { jobs: false } })).text).toBe('exit 0 in /work/app\n/work/app\n')
  })
})

describe.skipIf(!process.env.DI_BUDGETS)('budget (DI_BUDGETS=1)', () => {
  it('the workspace map: median at most 2 ms', () => {
    const p = policy({ writeSet: [`${H}/app/src`] })
    const t: number[] = []
    for (let i = 0; i < 51; i++) { const t0 = performance.now(); describeWorkspace(p, facts, { jobs: false }); t.push(performance.now() - t0) }
    const median = t.sort((a, b) => a - b)[25]
    console.log(`[budget] workspace map ms: median ${median.toFixed(3)}`)
    expect(median).toBeLessThanOrEqual(2)
  })
})
