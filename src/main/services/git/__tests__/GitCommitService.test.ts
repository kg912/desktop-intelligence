// specs/agent-shell-v3.md 3.5 (V5), Y10, Y11: the host-side commit. Real git, real temporary repositories; the
// user's identity comes from a temporary HOME. Canaries are repository code (a hook, an fsmonitor command, a filter
// driver) that would write a marker file if git ran them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { GitCommitService } from '../GitCommitService'
import { resolveTarget, realFsDeps } from '../../fs/pathPolicy'

let base = ''
let repo = ''
let home = ''
let svc: GitCommitService
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }).trim()
const marker = (n: string) => join(base, `MARKER-${n}`)

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-gitcommit-')))
  repo = join(base, 'repo')
  home = join(base, 'home')
  mkdirSync(repo); mkdirSync(home)
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = The User\n\temail = user@example.com\n')
  git('init', '-q', '-b', 'main')
  for (const f of ['a.txt', 'b.txt', 'c.txt', 'gone.txt']) writeFileSync(join(repo, f), `${f}\n`)
  git('add', '-A'); git('commit', '-qm', 'one')
  const deps = realFsDeps({ homedir: realpathSync(tmpdir()), userDataDir: join(base, 'userData'), credentialEntries: [] })
  svc = new GitCommitService({ resolve: (p) => resolveTarget(p, deps), hooksDir: join(base, 'empty-hooks'), env: { PATH: process.env.PATH!, HOME: home, LANG: 'C' } })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('Y10: git_commit is exact', () => {
  it('commits exactly the listed paths; another staged file stays staged; the hash is the host HEAD; no amend, no push, branch unchanged', async () => {
    const parent = git('rev-parse', 'HEAD')
    writeFileSync(join(repo, 'a.txt'), 'a changed\n')
    writeFileSync(join(repo, 'b.txt'), 'b changed, not asked for\n')
    writeFileSync(join(repo, 'c.txt'), 'c staged by the user\n')
    git('add', 'c.txt')
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    unlinkSync(join(repo, 'gone.txt'))
    const paths = ['a.txt', 'new.txt', 'gone.txt'].map((p) => join(repo, p))
    const r = await svc.commit({ paths, message: 'Update a, add new, remove gone', allowed: paths })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.hash).toBe(git('rev-parse', 'HEAD'))
    expect(r.text).toBe(`committed ${r.hash.slice(0, 7)} on main: 3 files; hooks not run; not pushed.`)
    expect(git('rev-parse', 'HEAD~1')).toBe(parent)
    expect(git('show', '--name-status', '--format=', 'HEAD').split('\n').sort()).toEqual(['A\tnew.txt', 'D\tgone.txt', 'M\ta.txt'])
    expect(git('log', '-1', '--format=%an <%ae>|%s')).toBe('The User <user@example.com>|Update a, add new, remove gone')
    expect(git('diff', '--cached', '--name-only')).toBe('c.txt')
    expect(git('diff', '--name-only')).toBe('b.txt')
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('main')
  })

  it('refuses a path not changed in this chat or run, a path outside the repository, an empty message, no paths', async () => {
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    const head = git('rev-parse', 'HEAD')
    expect(await svc.commit({ paths: [join(repo, 'a.txt')], message: 'm', allowed: [] })).toEqual({ ok: false, text: `${join(repo, 'a.txt')} was not changed in this chat or run, so it cannot be committed from here.` })
    const outside = join(base, 'elsewhere.txt'); writeFileSync(outside, 'o\n')
    expect(await svc.commit({ paths: [join(repo, 'a.txt'), outside], message: 'm', allowed: [join(repo, 'a.txt'), outside] })).toEqual({ ok: false, text: `${outside} is not in the repository at ${repo}.` })
    expect(await svc.commit({ paths: [join(repo, 'a.txt')], message: '  ', allowed: [join(repo, 'a.txt')] })).toEqual({ ok: false, text: 'A commit message is needed.' })
    expect(await svc.commit({ paths: [], message: 'm', allowed: [] })).toEqual({ ok: false, text: 'No files to commit.' })
    expect(git('rev-parse', 'HEAD')).toBe(head)
  })

  it('model text is never an option: a message "--amend" and a path named "-a" are data', async () => {
    const parent = git('rev-parse', 'HEAD')
    const p = join(repo, '-a'); writeFileSync(p, 'dash\n')
    const r = await svc.commit({ paths: [p], message: '--amend', allowed: [p] })
    expect(r.ok).toBe(true)
    expect([git('rev-parse', 'HEAD~1'), git('log', '-1', '--format=%s'), git('show', '--name-only', '--format=', 'HEAD')]).toEqual([parent, '--amend', '-a'])
  })

  it('no identity configured: a plain error and no commit (nothing is invented)', async () => {
    rmSync(join(home, '.gitconfig'))
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    const head = git('rev-parse', 'HEAD')
    expect(await svc.commit({ paths: [join(repo, 'a.txt')], message: 'm', allowed: [join(repo, 'a.txt')] })).toEqual({ ok: false, text: 'Git has no user.name and user.email for this repository. Set them (git config --global user.name "…" and user.email "…") and try again.' })
    expect(git('rev-parse', 'HEAD')).toBe(head)
  })

  it('an unmerged state (merge, rebase, cherry-pick in progress) is refused', async () => {
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    writeFileSync(join(repo, '.git', 'MERGE_HEAD'), git('rev-parse', 'HEAD') + '\n')
    expect(await svc.commit({ paths: [join(repo, 'a.txt')], message: 'm', allowed: [join(repo, 'a.txt')] })).toEqual({ ok: false, text: 'The repository is in the middle of a merge, rebase or cherry-pick. Finish or abort it first.' })
  })
})

describe('Y11: repository code never runs', () => {
  it('a pre-commit hook, a core.fsmonitor command and a filter driver in .git/config write no marker', async () => {
    // Set up first (the filter driver is not defined yet, so this runs nothing), then plant the canaries.
    writeFileSync(join(repo, '.gitattributes'), 'secret.bin filter=evil\n')
    writeFileSync(join(repo, 'secret.bin'), 's\n')
    git('add', '.gitattributes', 'secret.bin'); git('commit', '-qm', 'attrs')
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
    for (const h of ['pre-commit', 'commit-msg', 'post-commit', 'prepare-commit-msg', 'post-index-change']) {
      writeFileSync(join(repo, '.git', 'hooks', h), `#!/bin/sh\ntouch ${marker(h)}\n`); chmodSync(join(repo, '.git', 'hooks', h), 0o755)
    }
    git('config', 'core.fsmonitor', `touch ${marker('fsmonitor')}; true`)
    git('config', 'filter.evil.clean', `sh -c 'touch ${marker('clean')}; cat'`)
    git('config', 'filter.evil.smudge', `sh -c 'touch ${marker('smudge')}; cat'`)
    git('config', 'filter.evil.process', `sh -c 'touch ${marker('process')}'`)
    // Make secret.bin stat-dirty, so a refresh during the commit would want to re-clean it.
    writeFileSync(join(repo, 'secret.bin'), 's\n')
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    const r = await svc.commit({ paths: [join(repo, 'a.txt')], message: 'm', allowed: [join(repo, 'a.txt')] })
    expect(r.ok).toBe(true)
    expect(['pre-commit', 'commit-msg', 'post-commit', 'prepare-commit-msg', 'post-index-change', 'fsmonitor', 'clean', 'smudge', 'process'].filter((m) => existsSync(marker(m)))).toEqual([])
    // The canaries are live: plain git (as the user would run it) does trigger them.
    try { git('status', '--short') } catch { /* a canary may fail the command; it has run */ }
    expect(existsSync(marker('fsmonitor')) || existsSync(marker('clean')) || existsSync(marker('process'))).toBe(true)
  })

  it('a path whose attributes name a filter is refused (committing it would need the filter program)', async () => {
    writeFileSync(join(repo, '.gitattributes'), '*.bin filter=lfs\n')
    writeFileSync(join(repo, 'big.bin'), 'b\n')
    const p = join(repo, 'big.bin')
    expect(await svc.commit({ paths: [p], message: 'm', allowed: [p] })).toEqual({ ok: false, text: `${p} uses the git filter "lfs", which runs a program; commit it yourself.` })
  })
})

describe.skipIf(!process.env.DI_BUDGETS)('budget (DI_BUDGETS=1)', () => {
  it('a commit of 10 files: median at most 400 ms', async () => {
    const t: number[] = []
    for (let k = 0; k < 5; k++) {
      const paths = Array.from({ length: 10 }, (_, i) => join(repo, `f${i}.txt`))
      paths.forEach((p) => writeFileSync(p, `${k}\n`))
      const t0 = performance.now()
      const r = await svc.commit({ paths, message: `round ${k}`, allowed: paths })
      t.push(performance.now() - t0)
      expect(r.ok).toBe(true)
    }
    const median = t.sort((a, b) => a - b)[2]
    console.log(`[budget] git_commit 10 files ms: ${t.map((x) => x.toFixed(0)).join(', ')} (median ${median.toFixed(0)})`)
    expect(median).toBeLessThanOrEqual(400)
  })
})

// specs/agent-harness-reliability.md 5.8 (R14): fs_move journals both ends and fs_delete the removed path; both commit.
describe('R14: renames and deletes from fs_move / fs_delete are committable', () => {
  it('a rename (both ends) and a case-only rename commit as renames; nothing is left behind', async () => {
    writeFileSync(join(repo, 'Img.png'), 'png\n'); git('add', '-A'); git('commit', '-qm', 'img')
    execFileSync('mv', [join(repo, 'a.txt'), join(repo, 'moved.txt')])
    execFileSync('mv', [join(repo, 'Img.png'), join(repo, 'img.png')])
    const paths = ['a.txt', 'moved.txt', 'Img.png', 'img.png'].map((p) => join(repo, p))
    const r = await svc.commit({ paths, message: 'Rename', allowed: paths })
    expect(r.text).toMatch(/^committed /)
    expect(git('ls-files').split('\n').sort()).toEqual(['b.txt', 'c.txt', 'gone.txt', 'img.png', 'moved.txt'])
    expect(git('status', '--porcelain')).toBe('')
  })
})

// Only a case-insensitive disk (the macOS default) resolves the old spelling to the new file.
const CASE_INSENSITIVE = existsSync(tmpdir().toUpperCase())
describe('R14: a case-only rename never commits another staged file', () => {
  it.skipIf(!CASE_INSENSITIVE)('another staged file: refused, nothing committed, the user\'s staged file stays staged', async () => {
    writeFileSync(join(repo, 'Img.png'), 'png\n'); git('add', '-A'); git('commit', '-qm', 'img')
    const head = git('rev-parse', 'HEAD')
    writeFileSync(join(repo, 'c.txt'), 'staged by the user\n'); git('add', 'c.txt')
    execFileSync('mv', [join(repo, 'Img.png'), join(repo, 'img.png')])
    const paths = ['Img.png', 'img.png'].map((p) => join(repo, p))
    expect(await svc.commit({ paths, message: 'Rename', allowed: paths })).toEqual({ ok: false, text: `${join(repo, 'c.txt')} is staged too. Commit or unstage it first, then try again.` })
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('diff', '--cached', '--name-only')).toBe('c.txt')
  })
})
