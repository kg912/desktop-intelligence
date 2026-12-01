// specs/agent-shell-and-parity.md 3.2.4 "Clone" and "Pull" (D18; X25 and X28 at the pure level): real temporary
// folders, no VM. The real folder is never written by staging or pull.
import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { stageRoot, pullRoot, walkTree, type StageOptions } from '../workspaceStage'
import { DEFAULT_BLOCKED_NAMES } from '../../../../shared/fsAccess'
import { DEFAULT_GUEST_ONLY_PATHS } from '../shellPolicy'

let base = ''
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})

const opts = (over: Partial<StageOptions> = {}): StageOptions => ({
  blockedNames: [...DEFAULT_BLOCKED_NAMES],
  guestOnlyPaths: [...DEFAULT_GUEST_ONLY_PATHS],
  ...over,
})

function tree() {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-stage-')))
  const real = join(base, 'real')
  const w = (p: string, c: string, mode = 0o644) => { mkdirSync(join(real, p, '..'), { recursive: true }); writeFileSync(join(real, p), c, { mode }) }
  w('src/a.ts', 'export const a = 1\n')
  w('run.sh', '#!/bin/sh\necho ok\n', 0o755)
  w('.env', 'SECRET=1\n')
  w('config/.env.production', 'SECRET=2\n')
  w('certs/server.pem', 'PEM\n')
  w('node_modules/x/index.js', 'mac build\n')
  w('pkg/node_modules/y/index.js', 'nested\n')
  w('.next/cache/c.bin', 'cache\n')
  w('.next/build.txt', 'kept\n')
  w('py/__pycache__/m.pyc', 'pyc\n')
  execFileSync('git', ['init', '-q', real])
  symlinkSync('src/a.ts', join(real, 'link-inside'))
  symlinkSync('/etc/hosts', join(real, 'link-abs'))
  symlinkSync('../outside.txt', join(real, 'link-up'))
  writeFileSync(join(base, 'outside.txt'), 'outside\n')
  execFileSync('mkfifo', [join(real, 'fifo')])
  return { real, copy: join(base, 'copies', 'real') }
}

describe('stageRoot (clone)', () => {
  it('copies the tree with .git, leaving out blocked names, guest-only paths, special files and escaping symlinks', async () => {
    const { real, copy } = tree()
    const before = execFileSync('/bin/ls', ['-lAR', real], { encoding: 'utf8' })
    const r = await stageRoot(real, copy, opts())
    if (!r.ok) throw new Error(r.reason)
    expect(r.notes).toEqual([
      'link-abs (a symlink that points outside the folder) was left out of the copy.',
      'link-up (a symlink that points outside the folder) was left out of the copy.',
    ])
    expect([...r.root.copy.keys()].filter((k) => !k.startsWith('.git/')).sort()).toEqual(['.next/build.txt', 'link-inside', 'run.sh', 'src/a.ts'])
    expect([...r.root.real.keys()].filter((k) => !k.startsWith('.git/')).sort()).toEqual(['.next/build.txt', 'link-inside', 'run.sh', 'src/a.ts'])
    expect(r.root.copy.has('.git/HEAD')).toBe(true)
    expect(existsSync(join(copy, '.git/refs/heads'))).toBe(true)
    expect(execFileSync('git', ['-C', copy, 'status', '--short'], { encoding: 'utf8' })).toContain('src/')
    expect(readFileSync(join(copy, 'src/a.ts'), 'utf8')).toBe('export const a = 1\n')
    expect(statSync(join(copy, 'run.sh')).mode & 0o777).toBe(0o755)
    expect(readlinkSync(join(copy, 'link-inside'))).toBe('src/a.ts')
    for (const absent of ['.env', 'config/.env.production', 'certs/server.pem', 'node_modules', 'pkg/node_modules', '.next/cache', 'py/__pycache__', 'fifo', 'link-abs', 'link-up']) {
      expect([absent, existsSync(join(copy, absent)) || lstatExists(join(copy, absent))]).toEqual([absent, false])
    }
    expect(statSync(join(base, 'copies')).mode & 0o777).toBe(0o700)
    expect(execFileSync('/bin/ls', ['-lAR', real], { encoding: 'utf8' })).toBe(before)
    expect(r.root.copy.get('src/a.ts')).toMatchObject({ kind: 'file', size: 19, mode: 0o644 })
  })

  it('refuses a folder over the file cap, names it, suggests a subfolder and leaves no partial copy', async () => {
    const { real, copy } = tree()
    const r = await stageRoot(real, copy, opts({ maxFiles: 3 }))
    expect(r).toEqual({ ok: false, reason: `${real} has more than 3 files, too many to copy for the shell. Grant a subfolder instead.` })
    expect(existsSync(copy)).toBe(false)
  })

  it('without clone support, a byte copy is capped and refused over the cap with no partial copy', async () => {
    const { real, copy } = tree()
    const r = await stageRoot(real, copy, opts({ clone: false, maxByteCopy: 10 }))
    expect(r).toEqual({ ok: false, reason: `${real} is larger than 10 bytes and this volume cannot clone files, too large to copy for the shell. Grant a subfolder instead.` })
    expect(existsSync(copy)).toBe(false)
    const ok = await stageRoot(real, copy, opts({ clone: false }))
    expect(ok.ok).toBe(true)
  })

  it('a custom guest-only list with a nested path, and blocked names matched in any folder', async () => {
    const { real, copy } = tree()
    const r = await stageRoot(real, copy, opts({ guestOnlyPaths: ['.next/cache'], blockedNames: ['*.ts'] }))
    if (!r.ok) throw new Error(r.reason)
    expect(r.root.copy.has('node_modules/x/index.js')).toBe(true)
    expect(r.root.copy.has('.next/cache/c.bin')).toBe(false)
    expect(r.root.copy.has('src/a.ts')).toBe(false)
  })
})

function lstatExists(p: string): boolean {
  try { lstatSync(p); return true } catch { return false }
}

const touchLater = (p: string, sec: number) => utimesSync(p, new Date(Date.now() + sec * 1000), new Date(Date.now() + sec * 1000))

describe('pullRoot (before every command)', () => {
  it('brings in real-side creates, changes and deletes the copy has not touched; the copy-only change waits for apply', async () => {
    const { real, copy } = tree()
    const r = await stageRoot(real, copy, opts())
    if (!r.ok) throw new Error(r.reason)
    writeFileSync(join(real, 'src/new.ts'), 'new\n')
    writeFileSync(join(real, 'src/a.ts'), 'export const a = 2\n')
    touchLater(join(real, 'src/a.ts'), 5)
    rmSync(join(real, 'run.sh'))
    writeFileSync(join(copy, '.next/build.txt'), 'guest edit\n')
    touchLater(join(copy, '.next/build.txt'), 5)
    writeFileSync(join(real, '.env.local'), 'SECRET=3\n')
    const p = await pullRoot(r.root, opts())
    expect(p).toEqual({ created: ['src/new.ts'], modified: ['src/a.ts'], deleted: ['run.sh'], notes: [] })
    expect(readFileSync(join(copy, 'src/a.ts'), 'utf8')).toBe('export const a = 2\n')
    expect(readFileSync(join(copy, 'src/new.ts'), 'utf8')).toBe('new\n')
    expect(existsSync(join(copy, 'run.sh'))).toBe(false)
    expect(readFileSync(join(copy, '.next/build.txt'), 'utf8')).toBe('guest edit\n')
    expect(existsSync(join(copy, '.env.local'))).toBe(false)
    expect(await pullRoot(r.root, opts())).toEqual({ created: [], modified: [], deleted: [], notes: [] })
  })

  it('changed on both sides: the real side wins and the result says so (X28)', async () => {
    const { real, copy } = tree()
    const r = await stageRoot(real, copy, opts())
    if (!r.ok) throw new Error(r.reason)
    writeFileSync(join(real, 'src/a.ts'), 'user edit\n')
    touchLater(join(real, 'src/a.ts'), 5)
    writeFileSync(join(copy, 'src/a.ts'), 'guest edit\n')
    touchLater(join(copy, 'src/a.ts'), 7)
    const p = await pullRoot(r.root, opts())
    expect(p).toEqual({ created: [], modified: ['src/a.ts'], deleted: [], notes: ['[src/a.ts changed outside the shell; your copy was replaced]'] })
    expect(readFileSync(join(copy, 'src/a.ts'), 'utf8')).toBe('user edit\n')
    expect(readFileSync(join(real, 'src/a.ts'), 'utf8')).toBe('user edit\n')
  })
})

describe('walkTree', () => {
  it('records files and symlinks with size, mtime and mode, skipping filtered entries', async () => {
    const { real } = tree()
    const m = await walkTree(real, opts())
    expect(m.get('link-inside')).toMatchObject({ kind: 'symlink', link: 'src/a.ts' })
    expect(m.get('run.sh')).toMatchObject({ kind: 'file', mode: 0o755, size: 18 })
    expect(m.has('fifo')).toBe(false)
    expect(lstatSync(join(real, 'fifo')).isFIFO()).toBe(true)
  })
})

// Section 7 budgets. Timing, so only with DI_BUDGETS=1 (a loaded full suite would make them flaky); the numbers go
// into the progress row.
describe.skipIf(!process.env.DI_BUDGETS)('budgets (DI_BUDGETS=1)', () => {
  it('clone of a 20,000-file tree at most 2 s; pull of a 1,000-file tree at most 120 ms median, 30 ms when nothing changed', async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'di-stage-budget-')))
    const big = join(base, 'big')
    for (let d = 0; d < 200; d++) { mkdirSync(join(big, `d${d}`), { recursive: true }); for (let f = 0; f < 100; f++) writeFileSync(join(big, `d${d}`, `f${f}.txt`), `${d}/${f}\n`) }
    let t0 = performance.now()
    const r = await stageRoot(big, join(base, 'copies', 'big'), opts())
    const cloneMs = Math.round(performance.now() - t0)
    expect(r.ok).toBe(true)
    const small = join(base, 'small')
    for (let d = 0; d < 10; d++) { mkdirSync(join(small, `d${d}`), { recursive: true }); for (let f = 0; f < 100; f++) writeFileSync(join(small, `d${d}`, `f${f}.txt`), `${d}/${f}\n`) }
    const s = await stageRoot(small, join(base, 'copies', 'small'), opts())
    if (!s.ok) throw new Error(s.reason)
    const quiet: number[] = []
    const busy: number[] = []
    for (let i = 0; i < 11; i++) {
      t0 = performance.now(); await pullRoot(s.root, opts()); quiet.push(performance.now() - t0)
      for (let k = 0; k < 10; k++) writeFileSync(join(small, `d${k}`, `f${i}.txt`), `changed ${i}\n`)
      t0 = performance.now(); await pullRoot(s.root, opts()); busy.push(performance.now() - t0)
    }
    const med = (a: number[]) => Math.round([...a].sort((x, y) => x - y)[5])
    console.log(`[budget] clone 20,000 files ${cloneMs} ms; pull 1,000 files: nothing changed median ${med(quiet)} ms, 10 changed median ${med(busy)} ms`)
    expect(cloneMs).toBeLessThanOrEqual(2000)
    expect(med(quiet)).toBeLessThanOrEqual(30)
    expect(med(busy)).toBeLessThanOrEqual(120)
  }, 120_000)
})

describe('a failed copy reports its own error, not the cleanup race', () => {
  it('one unreadable file among many: the error is EACCES, and no copy is left', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'stage-fail-')))
    try {
      const real = join(base, 'real')
      mkdirSync(real)
      writeFileSync(join(real, 'a-locked'), 'x')
      execFileSync('chmod', ['000', join(real, 'a-locked')])
      for (let d = 0; d < 40; d++) { mkdirSync(join(real, `d${d}`)); for (let i = 0; i < 100; i++) writeFileSync(join(real, `d${d}`, `f${i}`), 'x'.repeat(16384)) }
      const copy = join(base, 'copies', 'real')
      await expect(stageRoot(real, copy, { blockedNames: [], guestOnlyPaths: [], clone: false })).rejects.toMatchObject({ code: 'EACCES' })
      expect(existsSync(copy)).toBe(false)
    } finally {
      execFileSync('chmod', ['-R', 'u+rwx', base]); rmSync(base, { recursive: true, force: true })
    }
  })
})
