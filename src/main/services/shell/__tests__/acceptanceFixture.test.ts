// specs/agent-harness-reliability.md section 7, the file and shell rows (A6, A7, A8) and the A12 golden, on the fixture
// repository written to a real temporary folder. FakeShellBackend is the guest: `mv` renames the misspelled PNG in the
// sandbox copy, as the real command would. The chat rows are in faultHarness/acceptance.test.ts; the run rows in
// resources/python/test_acceptance_runs.py.
import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { ShellService } from '../ShellService'
import { ShellTools } from '../shellTools'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { buildShellPolicy } from '../shellPolicy'
import { fsMove } from '../../fs/fsOps'
import { realFsDeps } from '../../fs/pathPolicy'
import { DEFAULT_BLOCKED_NAMES } from '../../../../shared/fsAccess'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'
import { writeFixture } from '../../__tests__/acceptance/fixtureRepo'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})
const OLD = 'app_images/sanbox.png', NEW = 'app_images/sandbox.png'

/** The guest: `mv …sanbox.png …sandbox.png` renames in the copy; everything else succeeds and changes nothing. */
const guest: FakeResponder = (cmd, ctx) => {
  if (!cmd.startsWith('mv ')) return { output: '' }
  const copy = ctx.mounts.find((m) => m.guestPath === '/work/project')!.hostPath
  renameSync(join(copy, OLD), join(copy, NEW))
  const later = new Date(Date.now() + 5000)
  utimesSync(join(copy, NEW), later, later)
  return { output: '' }
}

function world(grant: { access: 'write' | 'read'; askBeforeEdit: boolean }) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-accept-')))
  const project = join(base, 'project')
  writeFixture(project)
  const vm = new FakeShellBackend({ responder: guest })
  const svc = new ShellService({ backends: { vm, seatbelt: new FakeShellBackend() }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 4, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
  svcs.push(svc)
  const grants = [{ path: project, ...grant }]
  const policy = () => buildShellPolicy({ scope: 'chat:c1', isolation: 'vm', scratch: svc.scratchFor('chat:c1'), grants, blockedNames: ['.env'], network: 'none', customHosts: [], approval: 'ask' })
  const tools = new ShellTools({
    shell: svc, settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox' }), ready: () => ({ ok: true }),
    grants: () => grants, blockedNames: () => ['.env'], layers: () => ({ blocked: false, trusted: false, bypassAll: false }),
    dialog: async () => ({ approved: false, userNote: '', alwaysAllow: false }),
  })
  return { project, svc, vm, policy, tools }
}
const mv = 'mv app_images/sanbox.png app_images/sandbox.png'

describe('section 7 acceptance, files and the shell, on the fixture repository', () => {
  it('A6: fs_move renames the misspelled PNG in the real folder', async () => {
    const { project } = world({ access: 'write', askBeforeEdit: false })
    const ctx = { grants: [{ path: project, access: 'write' as const, askBeforeEdit: false }], blockedNames: [...DEFAULT_BLOCKED_NAMES],
      deps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: [] }) }
    await fsMove(ctx, { from: join(project, OLD), to: join(project, NEW) })
    expect([existsSync(join(project, OLD)), existsSync(join(project, NEW))]).toEqual([false, true])
  })

  it('A6: mv in an ask-first folder reaches the real folder after approval; declined, the copy is reset', async () => {
    const w = world({ access: 'write', askBeforeEdit: true })
    const declined = await w.svc.run(w.policy(), mv, { askGate: async () => false })
    expect(declined.isError).toBe(true)
    expect(existsSync(join(w.project, OLD))).toBe(true)
    const next = await w.svc.run(w.policy(), 'true', { askGate: async () => false })
    expect(next.text.includes('The sandbox copy differs')).toBe(false) // reset: no drift
    const approved = await w.svc.run(w.policy(), mv, { askGate: async (s) => s.why === 'ask-first' })
    expect(approved.isError).toBeUndefined()
    expect([existsSync(join(w.project, OLD)), existsSync(join(w.project, NEW))]).toEqual([false, true])
  })

  it('A7: in a read-only folder, after a shell mv, the next result starts with the drift line', async () => {
    const w = world({ access: 'read', askBeforeEdit: true })
    await w.svc.run(w.policy(), mv, {})
    const next = await w.svc.run(w.policy(), 'true', {})
    expect(next.text.split('\n')[0]).toBe(`[The sandbox copy differs from your folder at: ${join(w.project, OLD)}, ${join(w.project, NEW)}. Those changes exist only in the copy; commands see the copy.]`)
    expect(existsSync(join(w.project, OLD))).toBe(true)
  })

  it('A8: git status && git branch --show-current runs; git branch -D x is refused and never runs', async () => {
    const w = world({ access: 'write', askBeforeEdit: false })
    const ok = await w.tools.call('bash', { command: 'git status && git branch --show-current', description: 'Where am I' }, { chatId: 'c1' })
    expect(ok.isError).toBeFalsy()
    expect(w.vm.commands.some((c) => c.includes('git branch --show-current'))).toBe(true)
    const before = w.vm.commands.length
    const refused = await w.tools.call('bash', { command: 'git branch -D x', description: 'Delete a branch' }, { chatId: 'c1' })
    expect(refused.text).toMatch(/^git branch is not run in the sandbox/)
    expect(w.vm.commands.length).toBe(before)
  })

  // Rewritten once on purpose since R0: 3.4.165 (specs/lms-load-controls.md 7, progress.md row 646) puts the thinking
  // prefix on every user message for KV-cache prefix stability. Any other rewrite still fails here.
  it('A12: the tools-off golden has been written only at R0 and by the deliberate 3.4.165 prefix change', () => {
    const golden = resolve(__dirname, '../../__tests__/fixtures/tools-off-golden/requests.json')
    expect(readFileSync(golden, 'utf8').length).toBeGreaterThan(0)
    let log = ''
    try { log = execFileSync('git', ['-C', dirname(golden), 'log', '--format=%s', '--', golden], { encoding: 'utf8' }).trim() } catch { return } // not a git checkout
    expect(log.split('\n')).toEqual([
      expect.stringMatching(/^feat\(lms\): LM Studio load controls.*\(3\.4\.165\)$/),
      expect.stringMatching(/^chore\(reliability\): R0 /),
    ])
  })
})
