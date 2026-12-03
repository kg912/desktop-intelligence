// GitCommitService (specs/agent-shell-v3.md 3.5, V5): commits are made by the host, never by the guest. It runs git
// with execFile (no shell; the message after -m and paths after --), a scrubbed environment, repository code switched
// off (hooks, fsmonitor, every configured filter driver, signing), and only `git add -- <paths>` then
// `git commit --only -m <message> -- <paths>` (a case-only rename: the index, only when nothing else is staged): never -a, never amend, never push, never another staged file, never a
// branch change. Paths must be changes this chat or run made (the caller passes them as `allowed`). Loaded lazily:
// with the shell off nothing here runs (section 6).

import { execFile } from 'child_process'
import { mkdir } from 'fs/promises'
import { basename, dirname, join } from 'path'
import { rawFs } from '../shell/rawFs'
import { isInside, type Resolved } from '../fs/pathPolicy'

export interface GitCommitDeps {
  /** pathPolicy.resolveTarget bound to the app's policy deps. */
  resolve(p: string): Resolved
  /** An empty folder the app owns, used as core.hooksPath. */
  hooksDir: string
  /** PATH, HOME and LANG to run git with (nothing else from the app's environment). */
  env: { PATH: string; HOME: string; LANG?: string }
}

export type CommitResult =
  | { ok: true; hash: string; branch: string; files: number; text: string }
  | { ok: false; text: string }

const fail = (text: string): CommitResult => ({ ok: false, text })
const failc = (text: string): { ok: false; text: string } => ({ ok: false, text })
export interface CommitInput { paths: string[]; message: string; allowed: string[] }
const UNMERGED = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']

export class GitCommitService {
  constructor(private readonly d: GitCommitDeps) {}

  private run(cwd: string, args: string[], extra: string[] = []): Promise<{ code: number; out: string; err: string }> {
    const env = { PATH: this.d.env.PATH, HOME: this.d.env.HOME, LANG: this.d.env.LANG ?? 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
    const safety = ['-c', `core.hooksPath=${this.d.hooksDir}`, '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', '-c', 'core.untrackedCache=false', ...extra]
    return new Promise((resolve) => {
      execFile('git', ['-C', cwd, ...safety, ...args], { env, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) =>
        resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) }))
    })
  }

  /** Every check, nothing written: what the approval dialog shows (repository, branch). */
  async preview(i: CommitInput): Promise<{ ok: true; repo: string; branch: string } | { ok: false; text: string }> {
    const c = await this.check(i)
    return c.ok ? { ok: true, repo: c.repo, branch: c.branch } : c
  }

  private async check(i: CommitInput): Promise<{ ok: true; repo: string; rel: string[]; stale: string[]; branch: string; noFilters: string[]; message: string } | { ok: false; text: string }> {
    const message = i.message.trim()
    if (!message) return failc('A commit message is needed.')
    if (!i.paths.length) return failc('No files to commit.')
    const allowed = new Set(i.allowed.map((p) => { const r = this.d.resolve(p); return r.ok ? r.real : p }))
    const real: string[] = []
    // R14: a case-only rename on a case-insensitive disk: the old spelling resolves to the new file, so git would never
    // stage its removal. Its index entry is dropped (git rm --cached) and both spellings are committed.
    // ponytail: only the last component's case is compared, which is what fs_move and mv produce.
    const staleReal: string[] = []
    for (const p of i.paths) {
      const r = this.d.resolve(p)
      if (!r.ok) return failc(r.reason)
      if (!allowed.has(r.real)) return failc(`${p} was not changed in this chat or run, so it cannot be committed from here.`)
      real.push(r.real)
      const spelled = join(dirname(r.real), basename(p))
      if (spelled !== r.real && spelled.toLowerCase() === r.real.toLowerCase()) staleReal.push(spelled)
    }
    const top = await this.run(dirname(real[0]), ['--no-optional-locks', 'rev-parse', '--show-toplevel', '--absolute-git-dir'])
    if (top.code !== 0) return failc(`${real[0]} is not in a git repository.`)
    const [repoRaw, gitDir] = top.out.trim().split('\n')
    const repo = rawFs.realpathSync(repoRaw)
    const outside = real.find((p) => !isInside(repo, p) || p === repo)
    if (outside) return failc(`${outside} is not in the repository at ${repo}.`)
    if (UNMERGED.some((n) => rawFs.existsSync(join(gitDir, n)))) return failc('The repository is in the middle of a merge, rebase or cherry-pick. Finish or abort it first.')
    const rel = [...new Set(real.map((p) => p.slice(repo.length + 1)))]
    const stale = staleReal.map((p) => p.slice(repo.length + 1))
    // Every configured filter driver is switched off for these git calls (a refresh may re-clean other files); a path
    // that needs a filter is refused instead of being committed raw.
    const drivers = await this.run(repo, ['--no-optional-locks', 'config', '--name-only', '--get-regexp', '^filter\\.'])
    const names = [...new Set(drivers.out.split('\n').map((l) => /^filter\.(.+)\.[^.]+$/.exec(l.trim())?.[1]).filter((x): x is string => !!x))]
    const noFilters = names.flatMap((n) => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.smudge=`, '-c', `filter.${n}.process=`, '-c', `filter.${n}.required=false`])
    const attrs = await this.run(repo, ['--no-optional-locks', 'check-attr', 'filter', '--', ...rel])
    for (const line of attrs.out.split('\n')) {
      const m = /^(.*): filter: (.*)$/.exec(line)
      if (m && m[2] !== 'unspecified' && m[2] !== 'unset') return failc(`${join(repo, m[1])} uses the git filter "${m[2]}", which runs a program; commit it yourself.`)
    }
    const name = await this.run(repo, ['--no-optional-locks', 'config', 'user.name'])
    const email = await this.run(repo, ['--no-optional-locks', 'config', 'user.email'])
    if (!name.out.trim() || !email.out.trim()) return failc('Git has no user.name and user.email for this repository. Set them (git config --global user.name "…" and user.email "…") and try again.')
    const branch = (await this.run(repo, ['--no-optional-locks', 'symbolic-ref', '--short', '-q', 'HEAD'])).out.trim() || 'a detached HEAD'
    return { ok: true, repo, rel, stale, branch, noFilters, message }
  }

  async commit(i: CommitInput): Promise<CommitResult> {
    const checked = await this.check(i)
    if (!checked.ok) return checked
    const { repo, rel, stale, branch, noFilters, message } = checked
    await mkdir(this.d.hooksDir, { recursive: true, mode: 0o700 })
    if (stale.length) {
      // `commit --only` re-reads each path from the disk, where the old spelling still finds the new file; so the index
      // is staged exactly and committed whole, which is only allowed when nothing else is staged.
      const ours = new Set([...rel, ...stale])
      const staged = await this.run(repo, ['--no-optional-locks', 'diff', '--cached', '--name-only', '--no-renames', '-z'])
      const other = staged.out.split('\0').find((x) => x && !ours.has(x))
      if (other) return fail(`${join(repo, other)} is staged too. Commit or unstage it first, then try again.`)
      const rm = await this.run(repo, ['rm', '--cached', '-q', '--ignore-unmatch', '--', ...stale], noFilters)
      if (rm.code !== 0) return fail(`git rm --cached failed: ${rm.err.trim().split('\n')[0]}`)
    }
    const add = await this.run(repo, ['add', '--', ...rel], noFilters)
    if (add.code !== 0) return fail(`git add failed: ${add.err.trim().split('\n')[0]}`)
    const c = await this.run(repo, stale.length ? ['commit', '--no-verify', '-q', '-m', message] : ['commit', '--no-verify', '--only', '-q', '-m', message, '--', ...rel], noFilters)
    if (c.code !== 0) return fail(`git commit failed: ${(c.err.trim() || c.out.trim()).split('\n')[0]}`)
    const hash = (await this.run(repo, ['--no-optional-locks', 'rev-parse', 'HEAD'])).out.trim()
    return { ok: true, hash, branch, files: rel.length, text: `committed ${hash.slice(0, 7)} on ${branch}: ${rel.length} file${rel.length === 1 ? '' : 's'}; hooks not run; not pushed.` }
  }
}
