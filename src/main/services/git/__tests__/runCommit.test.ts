// specs/agent-shell-v3.md 3.8 (V5), Y13 second half and Y25 data: the run's changes panel. Saved rows come from the
// run's journal (with their agents), not-saved rows from the workers' shell views; Commit… goes through the same
// GitCommitService with only the run's journal paths, so the same canaries hold. Real git in temporary repositories.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { GitCommitService } from '../GitCommitService'
import { runCommitPlan, runCommit } from '../runCommit'
import { resolveTarget, realFsDeps } from '../../fs/pathPolicy'

let base = '', repo = '', home = ''
let git: GitCommitService
const g = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }).trim()
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-runcommit-')))
  repo = join(base, 'repo'); home = join(base, 'home')
  mkdirSync(repo); mkdirSync(home)
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = The User\n\temail = user@example.com\n')
  g('init', '-q', '-b', 'main')
  for (const f of ['CLAUDE.md', 'package.json', 'other.txt']) writeFileSync(join(repo, f), `${f}\n`)
  g('add', '-A'); g('commit', '-qm', 'one')
  const deps = realFsDeps({ homedir: realpathSync(tmpdir()), userDataDir: join(base, 'ud'), credentialEntries: [] })
  git = new GitCommitService({ resolve: (p) => resolveTarget(p, deps), hooksDir: join(base, 'hooks'), env: { PATH: process.env.PATH!, HOME: home } })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const deps = () => ({
  journal: () => [
    { path: join(repo, 'CLAUDE.md'), agents: ['1.1'], reverted: false },
    { path: join(repo, 'package.json'), agents: ['1.1'], reverted: false },
    { path: join(repo, 'old.txt'), agents: ['1.2'], reverted: true },
  ],
  views: async () => [{ agentId: '2.1', view: { reachedDisk: [{ root: repo, mode: 'saved' as const, paths: [{ path: 'CHANGELOG.md', outcome: 'policy' as const, why: 'outside-write-set' as const }, { path: 'x.ts', outcome: 'saved' as const, kind: 'modified' as const }] }] } }],
  git,
})

describe('the run commit plan (Y25 data)', () => {
  it('saved rows from the journal (not reverted) with agents; not-saved rows from the views with agent and reason; branch', async () => {
    const plan = await runCommitPlan(deps())
    expect(plan).toEqual({
      saved: [{ path: join(repo, 'CLAUDE.md'), agents: ['1.1'] }, { path: join(repo, 'package.json'), agents: ['1.1'] }],
      notSaved: [{ path: join(repo, 'CHANGELOG.md'), agentId: '2.1', why: 'outside-write-set' }],
      commit: { ok: true, branch: 'main', repo },
    })
  })

  it('nothing reached disk: Commit is unavailable with the reason', async () => {
    const plan = await runCommitPlan({ ...deps(), journal: () => [] })
    expect(plan.commit).toEqual({ ok: false, text: 'Nothing reached your folder, so there is nothing to commit.' })
  })
})

describe('Y13 second half: Commit… commits only the run\'s journal paths, through the same service and canaries', () => {
  it('only those files; another file changed by hand stays uncommitted; a planted hook writes nothing', async () => {
    writeFileSync(join(repo, 'CLAUDE.md'), 'rewritten\n'); writeFileSync(join(repo, 'package.json'), '{}\n'); writeFileSync(join(repo, 'other.txt'), 'by hand\n')
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${join(base, 'MARKER')}\n`); chmodSync(join(repo, '.git', 'hooks', 'pre-commit'), 0o755)
    const r = await runCommit(deps(), 'docs: rewrite CLAUDE.md')
    expect(r.ok).toBe(true)
    expect(g('show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['CLAUDE.md', 'package.json'])
    expect(g('diff', '--name-only')).toBe('other.txt')
    expect(existsSync(join(base, 'MARKER'))).toBe(false)
  })
})
