// specs/agent-shell-and-parity.md 3.2.4 "Push = apply" (D18; X26 and X28 at the pure level): what a guest changed in
// its working copy reaches the real folder only through these filters. Real temporary folders; the "guest" is this
// test writing into the copy, exactly what a VM's virtiofs mount produces on the host (spike E).
import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { stageRoot, type StagedRoot, type StageOptions } from '../workspaceStage'
import { planApply, executeApply, APPLY_LIMITS } from '../workspaceApply'
import { DEFAULT_BLOCKED_NAMES } from '../../../../shared/fsAccess'
import { DEFAULT_GUEST_ONLY_PATHS, type ShellRoot } from '../shellPolicy'

let base = ''
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})
const opts: StageOptions = { blockedNames: [...DEFAULT_BLOCKED_NAMES], guestOnlyPaths: [...DEFAULT_GUEST_ONLY_PATHS] }

async function setup(rootOver: Partial<ShellRoot> = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-apply-')))
  const real = join(base, 'real')
  mkdirSync(join(real, 'src'), { recursive: true })
  writeFileSync(join(real, 'src/a.ts'), 'a\n')
  writeFileSync(join(real, 'src/b.ts'), 'b\n')
  writeFileSync(join(real, 'old.txt'), 'old\n')
  execFileSync('git', ['init', '-q', real])
  writeFileSync(join(base, 'outside.txt'), 'outside\n')
  const r = await stageRoot(real, join(base, 'copies', 'real'), opts)
  if (!r.ok) throw new Error(r.reason)
  const root: ShellRoot = { realPath: real, access: 'write', guestPath: '/work/real', ...rootOver }
  return { real, copy: r.root.copyPath, staged: r.root, root }
}
const later = (p: string, s = 5) => utimesSync(p, new Date(Date.now() + s * 1000), new Date(Date.now() + s * 1000))
const g = (copy: string, rel: string, text: string, mode = 0o644) => { mkdirSync(join(copy, rel, '..'), { recursive: true }); writeFileSync(join(copy, rel), text, { mode }); later(join(copy, rel)) }

async function applyAll(staged: StagedRoot, root: ShellRoot, extra: Partial<Parameters<typeof planApply>[2]> = {}) {
  const plan = await planApply(staged, root, { ...opts, ...extra })
  const done = await executeApply(staged, plan, {})
  return { plan, done }
}

describe('planApply and executeApply: the ordinary path', () => {
  it('creates, modifies and deletes in the real folder with 0644/0755 modes, temp-file renames, and nothing left to apply after', async () => {
    const { real, copy, staged, root } = await setup()
    g(copy, 'src/a.ts', 'a changed\n')
    g(copy, 'src/new/c.ts', 'c\n')
    g(copy, 'run.sh', '#!/bin/sh\n', 0o750)
    rmSync(join(copy, 'old.txt'))
    const { plan, done } = await applyAll(staged, root)
    expect(plan.refused).toEqual([])
    expect(done).toEqual({ created: ['run.sh', 'src/new/c.ts'], modified: ['src/a.ts'], deleted: ['old.txt'], failed: [] })
    expect(readFileSync(join(real, 'src/a.ts'), 'utf8')).toBe('a changed\n')
    expect(readFileSync(join(real, 'src/new/c.ts'), 'utf8')).toBe('c\n')
    expect(statSync(join(real, 'run.sh')).mode & 0o7777).toBe(0o755)
    expect(statSync(join(real, 'src/new/c.ts')).mode & 0o7777).toBe(0o644)
    expect(existsSync(join(real, 'old.txt'))).toBe(false)
    expect(readdirSync(join(real, 'src')).filter((n) => n.includes('di-apply'))).toEqual([])
    const again = await planApply(staged, root, opts)
    expect([again.changes, again.refused, again.notApplied]).toEqual([[], [], []])
  })

  it('v3 V4 (replaces v2 X18 "commit works when .git is in the write set"): a git commit in the copy applies nothing under .git', async () => {
    const { real, copy, staged, root } = await setup()
    execFileSync('git', ['-C', copy, 'add', '-A'])
    execFileSync('git', ['-C', copy, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'from guest'])
    execFileSync('git', ['-C', copy, 'config', 'core.fsmonitor', `touch ${join(base, 'ESCAPED')}`])
    const { plan, done } = await applyAll(staged, root)
    expect(plan.refused).toEqual([{ path: '.git/config', reason: 'git configuration, hooks and Claude Code settings are never applied' }])
    expect(plan.policy.some((p) => p.path.startsWith('.git/objects/') && p.why === 'git')).toBe(true)
    expect([...done.created, ...done.modified, ...done.deleted].filter((p) => p.startsWith('.git/'))).toEqual([])
    // The real repository has no commit before, and still none after.
    expect(() => execFileSync('git', ['-C', real, 'rev-parse', '--verify', '-q', 'HEAD'], { stdio: 'pipe' })).toThrow()
    execFileSync('git', ['-C', real, 'status', '--short'])
    expect(existsSync(join(base, 'ESCAPED'))).toBe(false)
  })
})

describe('filters (X26): refused with a plain reason, never applied; the rest are', () => {
  it('control files, blocked names, special files, links, setuid, case-only names, control characters, size', async () => {
    const { real, copy, staged, root } = await setup()
    g(copy, '.git/config', '[core]\n\tfsmonitor = touch ESCAPED\n')
    g(copy, '.git/hooks/pre-commit', '#!/bin/sh\ntouch ESCAPED\n', 0o755)
    g(copy, 'nested/.git/config', '[core]\n')
    g(copy, 'mod/.git/modules/sub/hooks/post-checkout', 'x\n')
    g(copy, '.claude/settings.json', '{}\n')
    g(copy, '.env', 'SECRET=1\n')
    symlinkSync('/etc', join(copy, 'to-etc'))
    symlinkSync('../outside.txt', join(copy, 'to-outside'))
    symlinkSync('src/a.ts', join(copy, 'to-inside'))
    linkSync(join(copy, 'src/b.ts'), join(copy, 'hard'))
    execFileSync('mkfifo', [join(copy, 'fifo')])
    g(copy, 'suid', 'x\n', 0o755)
    chmodSync(join(copy, 'suid'), 0o4755)
    writeFileSync(join(real, 'notes.md'), 'user\n')
    g(copy, 'NOTES.md', 'guest\n')
    g(copy, 'bad\nname', 'x\n')
    g(copy, 'bell\u0007', 'x\n')
    writeFileSync(join(copy, 'big.bin'), '')
    truncateSync(join(copy, 'big.bin'), 60 * 1024 * 1024)
    g(copy, 'src/ok.ts', 'fine\n')
    const before = readFileSync(join(real, '.git/config'), 'utf8')
    const { plan, done } = await applyAll(staged, root)
    const CTRL = 'git configuration, hooks and Claude Code settings are never applied'
    expect(plan.refused).toEqual([
      { path: '.claude/settings.json', reason: CTRL },
      { path: '.env', reason: 'matches a blocked file name (.env)' },
      { path: '.git/config', reason: CTRL },
      { path: '.git/hooks/pre-commit', reason: CTRL },
      { path: 'NOTES.md', reason: 'differs only by letter case from notes.md' },
      { path: 'bad\nname', reason: 'the name contains a control character' },
      { path: 'bell\u0007', reason: 'the name contains a control character' },
      { path: 'big.bin', reason: 'larger than 50 MB' },
      { path: 'fifo', reason: 'not a regular file or symlink' },
      { path: 'hard', reason: 'a hard link' },
      { path: 'mod/.git/modules/sub/hooks/post-checkout', reason: CTRL },
      { path: 'nested/.git/config', reason: CTRL },
      { path: 'suid', reason: 'has setuid or setgid bits' },
      { path: 'to-etc', reason: 'a symlink that points outside the folder' },
      { path: 'to-outside', reason: 'a symlink that points outside the folder' },
    ])
    expect(done).toEqual({ created: ['src/ok.ts', 'to-inside'], modified: [], deleted: [], failed: [] })
    expect(readFileSync(join(real, '.git/config'), 'utf8')).toBe(before)
    expect(readFileSync(join(real, 'notes.md'), 'utf8')).toBe('user\n')
    expect(lstatSync(join(real, 'to-inside')).isSymbolicLink()).toBe(true)
    for (const p of ['.git/hooks/pre-commit', 'nested', '.claude', '.env', 'to-etc', 'to-outside', 'hard', 'fifo', 'suid', 'big.bin']) expect([p, existsSync(join(real, p))]).toEqual([p, false])
    execFileSync('git', ['-C', real, 'status', '--short'])
    expect(existsSync(join(real, 'ESCAPED'))).toBe(false)
    const again = await planApply(staged, root, opts)
    expect([again.changes, again.refused]).toEqual([[], []])
  })

  it('a write through a real-side folder that is a symlink is refused (the copy dropped the link; the guest made a folder)', async () => {
    const { real, copy, staged, root } = await setup()
    mkdirSync(join(base, 'elsewhere'))
    symlinkSync(join(base, 'elsewhere'), join(real, 'linkdir'))
    g(copy, 'linkdir/evil.txt', 'x\n')
    const { plan, done } = await applyAll(staged, root)
    expect(plan.refused).toEqual([{ path: 'linkdir/evil.txt', reason: 'a folder on its path is a symlink in the real folder' }])
    expect(done.created).toEqual([])
    expect(existsSync(join(base, 'elsewhere/evil.txt'))).toBe(false)
  })

  it('per-command limits: files beyond the count cap and bytes beyond the total cap are refused; the rest apply', async () => {
    const { copy, staged, root } = await setup()
    for (let i = 0; i < 7; i++) g(copy, `many/f${i}.txt`, `${i}`.repeat(4))
    const { plan, done } = await applyAll(staged, root, { limits: { ...APPLY_LIMITS, maxFiles: 5, maxTotalBytes: 12 } })
    expect(done.created).toEqual(['many/f0.txt', 'many/f1.txt', 'many/f2.txt'])
    expect(plan.refused).toEqual([
      { path: 'many/f3.txt', reason: 'over the 12-byte limit for one command' },
      { path: 'many/f4.txt', reason: 'over the 12-byte limit for one command' },
      { path: 'many/f5.txt', reason: 'over the 5-file limit for one command' },
      { path: 'many/f6.txt', reason: 'over the 5-file limit for one command' },
    ])
    expect(APPLY_LIMITS).toEqual({ maxFileBytes: 50 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024, maxFiles: 5000 })
  })
})

describe('consent filters (D5, D6)', () => {
  it('a read-only root applies nothing and the result lists what stays in the copy', async () => {
    const { real, copy, staged, root } = await setup({ access: 'read' })
    g(copy, 'src/a.ts', 'x\n')
    g(copy, 'src/z.ts', 'z\n')
    const { plan, done } = await applyAll(staged, root)
    expect(plan.notApplied).toEqual([`[not applied: 2 files in ${real} (read-only)]`])
    expect(done.created.length + done.modified.length).toBe(0)
    expect(readFileSync(join(copy, 'src/a.ts'), 'utf8')).toBe('x\n')
    expect(readFileSync(join(real, 'src/a.ts'), 'utf8')).toBe('a\n')
  })

  it('a worker applies only inside its declared write set', async () => {
    const { real, copy, staged, root } = await setup({ writeSet: [] })
    const r2 = { ...root, writeSet: [join(real, 'src/new')] }
    g(copy, 'src/new/c.ts', 'c\n')
    g(copy, 'src/a.ts', 'x\n')
    const { plan, done } = await applyAll(staged, r2)
    expect(done.created).toEqual(['src/new/c.ts'])
    expect(plan.notApplied).toEqual([`[not applied: 1 file in ${real} (outside this step's declared writes)]`])
  })
})

describe('ledger (X28): a real file changed after the last pull is not overwritten', () => {
  it('the real side wins and the result says so', async () => {
    const { real, copy, staged, root } = await setup()
    g(copy, 'src/a.ts', 'guest\n')
    writeFileSync(join(real, 'src/a.ts'), 'user during the command\n')
    later(join(real, 'src/a.ts'), 9)
    const { plan, done } = await applyAll(staged, root)
    expect(plan.notes).toEqual(['[src/a.ts changed outside the shell during the command; your change was not applied]'])
    expect(done.modified).toEqual([])
    expect(readFileSync(join(real, 'src/a.ts'), 'utf8')).toBe('user during the command\n')
  })
})

describe('the journal hook', () => {
  it('runs before any write with the changes and their real paths; a refusal applies nothing', async () => {
    const { real, copy, staged, root } = await setup()
    g(copy, 'src/a.ts', 'x\n')
    rmSync(join(copy, 'old.txt'))
    const plan = await planApply(staged, root, opts)
    const seen: unknown[] = []
    const done = await executeApply(staged, plan, { beforeWrite: async (items) => { seen.push(items); return { ok: false, reason: 'The undo log is full.' } } })
    expect(seen).toEqual([[{ path: 'old.txt', realPath: join(real, 'old.txt'), kind: 'deleted' }, { path: 'src/a.ts', realPath: join(real, 'src/a.ts'), kind: 'modified' }]])
    expect(done).toEqual({ created: [], modified: [], deleted: [], failed: [{ path: '*', reason: 'The undo log is full.' }] })
    expect([readFileSync(join(real, 'src/a.ts'), 'utf8'), existsSync(join(real, 'old.txt'))]).toEqual(['a\n', true])
  })
})

// The VM engine stores each guest file's real type and mode in an xattr and keeps every host file 0600 (spike,
// 2026-11-30): apply must judge and write by the guest's mode when the backend can tell it.
describe('guest modes (VM profile)', () => {
  it('a guest FIFO or setuid file stored as a plain host file is refused; a guest 0755 file is applied 0755', async () => {
    const { real, copy, staged, root } = await setup()
    g(copy, 'pipe', '', 0o600)
    g(copy, 'suid', 'x\n', 0o600)
    g(copy, 'run.sh', '#!/bin/sh\n', 0o600)
    g(copy, 'plain.txt', 'p\n', 0o600)
    const modes: Record<string, number> = { pipe: 0o010644, suid: 0o104755, 'run.sh': 0o100755, 'plain.txt': 0o100644 }
    const guestMode = async (p: string) => modes[p.slice(copy.length + 1)] ?? null
    const plan = await planApply(staged, root, { ...opts, guestMode })
    expect(plan.refused).toEqual([{ path: 'pipe', reason: 'not a regular file or symlink' }, { path: 'suid', reason: 'has setuid or setgid bits' }])
    await executeApply(staged, plan, {})
    expect([statSync(join(real, 'run.sh')).mode & 0o777, statSync(join(real, 'plain.txt')).mode & 0o777]).toEqual([0o755, 0o644])
  })
})
