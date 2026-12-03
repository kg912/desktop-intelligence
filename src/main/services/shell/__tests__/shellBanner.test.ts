// specs/agent-shell-v3.md 3.1 (V1, V2), Y2, Y3, Y5: the banner comes first; policy is not an error; refused, failed
// and declined changes are tool errors naming path and reason. Real temporary folders, FakeShellBackend as the guest.
import { describe, it, expect, afterEach } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService, type ShellServiceDeps } from '../ShellService'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { ShellTools } from '../shellTools'
import { buildShellPolicy, type ShellRoot } from '../shellPolicy'
import { applyBanner, type ReachedDisk } from '../workspaceApply'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) { try { chmodSync(join(base, 'app', 'locked'), 0o755) } catch { /* not made */ } rmSync(base, { recursive: true, force: true }) }
  base = ''
})

const R = (realPath: string, access: 'write' | 'read', readWhy?: ShellRoot['readWhy']): ShellRoot => ({ realPath, access, guestPath: '/work/x', ...(readWhy ? { readWhy } : {}) })

describe('applyBanner (exact forms)', () => {
  it('policy only: one line per root, not an error', () => {
    const reached: ReachedDisk = [
      { root: '/Users/you/repo', mode: 'none', paths: [{ path: 'progress.md', outcome: 'policy', why: 'ask-before-edit-root' }] },
      { root: '/Users/you/docs', mode: 'none', paths: [{ path: 'a.md', outcome: 'policy', why: 'read-only-root' }, { path: 'b.md', outcome: 'policy', why: 'read-only-root' }] },
    ]
    expect(applyBanner(reached, [R('/Users/you/repo', 'read', 'ask-before-edit-root'), R('/Users/you/docs', 'read', 'read-only-root')])).toEqual({
      isError: false,
      lines: [
        '[Nothing was written to your folder: /Users/you/repo is one you edit with fs_edit, which asks you first. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]',
        '[Nothing was written to your folder: /Users/you/docs is read-only. 2 files changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]',
      ],
    })
  })

  it("outside the step's write set: a whole root by name, paths in a writable root by path (V14)", () => {
    const reached: ReachedDisk = [
      { root: '/Users/you/lib', mode: 'none', paths: [{ path: 'x.ts', outcome: 'policy', why: 'outside-write-set' }] },
      { root: '/Users/you/app', mode: 'saved', paths: [{ path: 'other/o.ts', outcome: 'policy', why: 'outside-write-set' }, { path: 'src/a.ts', outcome: 'saved', kind: 'modified' }] },
    ]
    expect(applyBanner(reached, [R('/Users/you/lib', 'read', 'outside-write-set'), R('/Users/you/app', 'write')]).lines).toEqual([
      "[Nothing was written to your folder: /Users/you/lib is outside this step's write set. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]",
      "[Nothing was written to your folder: /Users/you/app/other/o.ts is outside this step's write set. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]",
    ])
  })

  it('refused, failed and declined: one error line first, each path with its reason; denied and declined differ', () => {
    const reached: ReachedDisk = [{ root: '/Users/you/app', mode: 'saved', paths: [
      { path: '.env', outcome: 'refused', why: 'matches a blocked file name (.env)' },
      { path: 'big.bin', outcome: 'failed', why: 'EACCES' },
      { path: 'a.ts', outcome: 'declined', why: 'gate-denied' },
      { path: 'b.ts', outcome: 'declined', why: 'gate-declined' },
      { path: 'docs.md', outcome: 'policy', why: 'read-only-root' },
    ] }]
    const b = applyBanner(reached, [R('/Users/you/app', 'write')])
    expect(b.isError).toBe(true)
    expect(b.lines[0]).toBe('[4 changes were NOT saved to your folder: /Users/you/app/.env (matches a blocked file name (.env)), /Users/you/app/big.bin (EACCES), /Users/you/app/a.ts (you declined these changes), /Users/you/app/b.ts (these changes need your approval). Fix the cause or use fs_edit.]')
    expect(b.lines.length).toBe(2)
  })

  it('more than 10 not-saved paths are counted, not listed; everything saved, git-only or Seatbelt direct: no banner', () => {
    const many: ReachedDisk = [{ root: '/r', mode: 'saved', paths: Array.from({ length: 13 }, (_, i) => ({ path: `f${i}`, outcome: 'refused' as const, why: 'x' })) }]
    expect(applyBanner(many, [R('/r', 'write')]).lines[0]).toMatch(/^\[13 changes were NOT saved to your folder: \/r\/f0 \(x\), .*\/r\/f9 \(x\), and 3 more\. Fix the cause or use fs_edit\.\]$/)
    expect(applyBanner([{ root: '/r', mode: 'saved', paths: [{ path: 'a', outcome: 'saved', kind: 'created' }] }], [R('/r', 'write')])).toEqual({ isError: false, lines: [] })
    expect(applyBanner([{ root: '/r', mode: 'direct', paths: [] }], [R('/r', 'write')])).toEqual({ isError: false, lines: [] })
  })

  it('V4d: changes under a guest .git give the guest-git banner first (chat and worker wording); not an error', () => {
    const git: ReachedDisk = [{ root: '/r', mode: 'saved', paths: [{ path: 'sub/.git/HEAD', outcome: 'policy', why: 'git' }, { path: '.env', outcome: 'refused', why: 'x' }] }]
    expect(applyBanner(git, [R('/r', 'write')]).lines[0]).toBe('[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]')
    expect(applyBanner(git, [R('/r', 'write')], 'worker').lines[0]).toBe("[git ran on the sandbox copy; your repository is unchanged; the user commits from the run's changes panel.]")
    expect(applyBanner([{ root: '/r', mode: 'saved', paths: [{ path: '.git/HEAD', outcome: 'policy', why: 'git' }] }], [R('/r', 'write')])).toEqual({ isError: false, lines: ['[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]'] })
  })
})

function world(responder: FakeResponder, over: Partial<ShellServiceDeps> = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-banner-')))
  const app = join(base, 'app')
  mkdirSync(join(app, 'locked'), { recursive: true })
  writeFileSync(join(app, 'locked/f.txt'), 'old\n')
  const vm = new FakeShellBackend({ responder })
  const seatbelt = new FakeShellBackend({ responder })
  const shell = new ShellService({ backends: { vm, seatbelt }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 4, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 }, ...over })
  svcs.push(shell)
  const policy = (isolation: 'vm' | 'seatbelt' = 'vm', gateAll = false) => buildShellPolicy({ scope: 'chat:c1', isolation, scratch: shell.scratchFor('chat:c1'), grants: [{ path: app, access: 'write', askBeforeEdit: false }], blockedNames: ['.env'], network: 'none', customHosts: [], approval: 'ask', ...(gateAll ? { applyGate: { changedFiles: 1 } } : {}) })
  const tools = new ShellTools({
    shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox' }), ready: () => ({ ok: true }),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }], blockedNames: () => ['.env'],
    layers: () => ({ blocked: false, trusted: false, bypassAll: false }), dialog: async () => ({ approved: false, userNote: '', alwaysAllow: false }),
  })
  return { shell, tools, app, policy }
}
const writes = (files: Record<string, string>): FakeResponder => (cmd, ctx) => {
  if (cmd !== 'write') return undefined
  for (const [rel, text] of Object.entries(files)) {
    const host = join(ctx.mounts[0].hostPath, rel)
    mkdirSync(join(host, '..'), { recursive: true })
    writeFileSync(host, text)
    utimesSync(host, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
  }
  return { output: 'wrote\n' }
}

describe('Y3 and Y5 through the service and the tool', () => {
  it('Y5: everything saved has no banner (first line is the exit line); Seatbelt writable roots have none either', async () => {
    const w = world(writes({ 'ok.txt': 'x\n' }))
    const r = await w.tools.call('bash', { command: 'write', description: 'Write' }, { chatId: 'c1' })
    // The first result starts with the workspace map (notes), never a banner.
    expect(r.text.split('\n').slice(0, 3)).toEqual(['[/work/app: files read and edit | shell changes are saved here]', '[network is off]', 'exit 0 in /work/app'])
    expect([r.isError, r.run?.banner]).toEqual([undefined, undefined])
    const sb = await w.shell.run(w.policy('seatbelt'), 'true', {})
    expect([sb.banner, /NOT saved|Nothing was written/.test(sb.text), sb.reachedDisk[0].mode]).toEqual([undefined, false, 'direct'])
  })

  it('Y3: a blocked name is a tool error naming path and reason, banner first', async () => {
    const w = world(writes({ '.env': 'K=1\n', 'ok.txt': 'x\n' }))
    const r = await w.tools.call('bash', { command: 'write', description: 'Write' }, { chatId: 'c1' })
    expect(r.isError).toBe(true)
    expect(r.text.split('\n')[0]).toBe(`[1 change was NOT saved to your folder: ${w.app}/.env (matches a blocked file name (.env)). Fix the cause or use fs_edit.]`)
  })

  it('Y3: a size-limit drop is a tool error', async () => {
    const w = world(writes({ 'big.bin': 'x'.repeat(200) }), { applyLimits: { maxFileBytes: 64, maxTotalBytes: 1e9, maxFiles: 5000 } })
    const r = await w.shell.run(w.policy(), 'write', {})
    expect([r.isError, r.text.split('\n')[0]]).toEqual([true, `[1 change was NOT saved to your folder: ${w.app}/big.bin (larger than 0 MB). Fix the cause or use fs_edit.]`])
  })

  it('Y3: a failed apply (the real folder refuses the write) is a tool error', async () => {
    const w = world(writes({ 'locked/f.txt': 'new\n' }))
    chmodSync(join(w.app, 'locked'), 0o555)
    const r = await w.shell.run(w.policy(), 'write', {})
    expect(r.isError).toBe(true)
    expect(r.text.split('\n')[0]).toMatch(new RegExp(`^\\[1 change was NOT saved to your folder: ${w.app}/locked/f\\.txt \\(.*EACCES.*\\)\\. Fix the cause or use fs_edit\\.\\]$`))
  })

  it('Y3: a denied gate and a declined gate are both errors, and distinguishable', async () => {
    const w = world(writes({ 'a.txt': 'a\n', 'b.txt': 'b\n' }))
    const denied = await w.shell.run(w.policy('vm', true), 'write', { askGate: async () => false })
    expect([denied.isError, denied.text.split('\n')[0]]).toEqual([true, `[2 changes were NOT saved to your folder: ${w.app}/a.txt (you declined these changes), ${w.app}/b.txt (you declined these changes). Fix the cause or use fs_edit.]`])
    const declined = await w.shell.run(w.policy('vm', true), 'write', {})
    expect(declined.text.split('\n')[0]).toContain('(these changes need your approval)')
  })

  it('a user note goes after the banner, so the banner stays the first line', async () => {
    const w = world(writes({ '.env': 'K=1\n' }))
    const tools = new ShellTools({
      shell: w.shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true }), ready: () => ({ ok: true }),
      grants: () => [{ path: w.app, access: 'write', askBeforeEdit: false }], blockedNames: () => ['.env'],
      layers: () => ({ blocked: false, trusted: false, bypassAll: false }), dialog: async () => ({ approved: true, userNote: 'careful', alwaysAllow: false }),
    })
    const r = await tools.call('bash', { command: 'write', description: 'Write' }, { chatId: 'c1' })
    expect(r.text.split('\n').slice(0, 3)).toEqual([`[1 change was NOT saved to your folder: ${w.app}/.env (matches a blocked file name (.env)). Fix the cause or use fs_edit.]`, `[The sandbox copy differs from your folder at: ${w.app}/.env. Those changes exist only in the copy; commands see the copy.]`, '[User note: "careful"]'])
  })
})

describe.skipIf(!process.env.DI_BUDGETS)('budget (DI_BUDGETS=1)', () => {
  it('apply report and banner for 1,000 changed paths: median at most 5 ms', () => {
    const reached: ReachedDisk = [{ root: '/r', mode: 'saved', paths: Array.from({ length: 1000 }, (_, i) => (i % 3 === 0 ? { path: `f${i}`, outcome: 'refused' as const, why: 'x' } : i % 3 === 1 ? { path: `f${i}`, outcome: 'policy' as const, why: 'outside-write-set' as const } : { path: `f${i}`, outcome: 'saved' as const, kind: 'created' as const })) }]
    const t: number[] = []
    for (let i = 0; i < 51; i++) { const t0 = performance.now(); applyBanner(reached, [R('/r', 'write')]); t.push(performance.now() - t0) }
    const median = t.sort((a, b) => a - b)[25]
    console.log(`[budget] banner for 1,000 paths ms: median ${median.toFixed(3)}`)
    expect(median).toBeLessThanOrEqual(5)
  })
})
