// The run's "Commit…" (specs/agent-shell-v3.md 3.8, V5; mockup screen 4): workers never commit; after a run the user
// commits what reached the folder, through the same GitCommitService as the single chat's git_commit (hooks, fsmonitor
// and filters off; exact paths). Saved paths are the run's change journal (fs_* and shell applies), not-saved ones the
// workers' shell views. Clicking Commit in the panel's dialog is the approval.

import { join } from 'path'
import type { PolicyWhy } from '../../../shared/shellView'
import type { GitCommitService } from './GitCommitService'

export interface RunCommitDeps {
  /** The run's journal rows (FsChangeJournal.changes). */
  journal(): { path: string; agents: string[]; reverted: boolean }[]
  /** The run's worker shell views (ShellViewStore.list). */
  views(): Promise<{ agentId: string; view: { reachedDisk: { root: string; paths: ({ path: string; outcome: string; why?: string })[] }[] } }[]>
  git: Pick<GitCommitService, 'preview' | 'commit'>
}

export interface RunCommitPlan {
  saved: { path: string; agents: string[] }[]
  notSaved: { path: string; agentId: string; why: PolicyWhy | string }[]
  commit: { ok: true; branch: string; repo: string } | { ok: false; text: string }
}

const NOTHING = 'Nothing reached your folder, so there is nothing to commit.'

export async function runCommitPlan(d: RunCommitDeps): Promise<RunCommitPlan> {
  const saved = d.journal().filter((r) => !r.reverted).map((r) => ({ path: r.path, agents: r.agents }))
  const notSaved = (await d.views()).flatMap((v) => v.view.reachedDisk.flatMap((r) => r.paths.filter((p) => p.outcome !== 'saved').map((p) => ({ path: join(r.root, p.path), agentId: v.agentId, why: p.why ?? p.outcome }))))
  const paths = saved.map((s) => s.path)
  const commit = paths.length ? await d.git.preview({ paths, message: 'preview', allowed: paths }) : { ok: false as const, text: NOTHING }
  return { saved, notSaved, commit }
}

/** Commits exactly the run's saved journal paths. */
export async function runCommit(d: RunCommitDeps, message: string): Promise<{ ok: boolean; text: string }> {
  const paths = d.journal().filter((r) => !r.reverted).map((r) => r.path)
  if (!paths.length) return { ok: false, text: NOTHING }
  const r = await d.git.commit({ paths, message, allowed: paths })
  return { ok: r.ok, text: r.text }
}
