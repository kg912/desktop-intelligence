// The apply gate (specs/agent-shell-and-parity.md 3.2.4 step 6, 3.6; X27): a command that would delete more than
// `deleteFiles` files or `deletePercent` of the root's files, or change more than `changedFiles`, or whose pre-images
// the journal cannot hold, applies nothing until the user approves. Discard leaves the real folder untouched and
// resets the copy to the real state. `ask` has no bypass parameter: bypass-all cannot skip this (the caller's
// dialog has the usual 5-minute auto-deny, which returns a denial).

import { join } from 'path'
import { rawFs } from './rawFs'
import type { ApplyGateThresholds } from './shellPolicy'
import { executeApply, journalItems, type ApplyPlan, type ApplyResult, type ExecuteOptions, type JournalItem } from './workspaceApply'
import { copyEntry, statEntry, type StagedRoot } from './workspaceStage'
const fsp = rawFs.promises

/** H8: one row of the ask-first dialog. A rename is a delete and a create with identical bytes (compared, not guessed). */
export interface GateRow { op: 'rename' | 'edit' | 'create' | 'delete'; path: string; to?: string }

export interface GateSummary {
  root: string
  why: 'deletes' | 'changes' | 'undo' | 'ask-first'
  /** ask-first: every change, renames paired. */
  rows?: GateRow[]
  created: number
  modified: number
  deleted: number
  /** The first 20 paths, in order. */
  paths: string[]
  undoBytes?: number
}

const summary = (plan: ApplyPlan, why: GateSummary['why'], undoBytes?: number): GateSummary => ({
  root: plan.root.realPath,
  why,
  created: plan.changes.filter((c) => c.kind === 'created').length,
  modified: plan.changes.filter((c) => c.kind === 'modified').length,
  deleted: plan.changes.filter((c) => c.kind === 'deleted').length,
  paths: plan.changes.slice(0, 20).map((c) => c.path),
  ...(undoBytes !== undefined ? { undoBytes } : {}),
})

export function gateCheck(plan: ApplyPlan, staged: StagedRoot, t: ApplyGateThresholds): GateSummary | null {
  const s = summary(plan, 'deletes')
  if (s.deleted > t.deleteFiles || s.deleted > (staged.real.size * t.deletePercent) / 100) return s
  if (plan.changes.length > t.changedFiles) return { ...s, why: 'changes' }
  return null
}

const plural = (n: number) => `${n} file${n === 1 ? '' : 's'}`

async function sameBytes(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([fsp.readFile(a).catch(() => null), fsp.readFile(b).catch(() => null)])
  return !!x && !!y && x.equals(y)
}

/** H8: the dialog's rows, in path order; a deleted file whose bytes a created file holds is shown as a rename. */
export async function gateRows(plan: ApplyPlan, staged: StagedRoot): Promise<GateRow[]> {
  const created = plan.changes.filter((c) => c.kind === 'created' && c.entry?.kind === 'file')
  const paired = new Set<string>()
  const rows: GateRow[] = []
  for (const c of plan.changes) {
    if (c.kind !== 'deleted') continue
    const real = staged.real.get(c.path)
    let to: string | undefined
    if (real?.kind === 'file') {
      for (const n of created) {
        if (!paired.has(n.path) && n.entry!.size === real.size && await sameBytes(join(staged.realPath, c.path), join(staged.copyPath, n.path))) { to = n.path; break }
      }
    }
    if (to) { paired.add(to); rows.push({ op: 'rename', path: c.path, to }) } else rows.push({ op: 'delete', path: c.path })
  }
  for (const c of plan.changes) if (c.kind !== 'deleted' && !paired.has(c.path)) rows.push({ op: c.kind === 'created' ? 'create' : 'edit', path: c.path })
  return rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export function gateMessage(s: GateSummary): string {
  const tail = 'Nothing is applied until you approve.'
  if (s.why === 'ask-first') return `This command changed ${plural(s.created + s.modified + s.deleted)} in ${s.root}, a folder where edits ask you first. ${tail}`
  if (s.why === 'undo') return `${Math.round(s.undoBytes! / 1024 / 1024)} MB of changes in ${s.root} cannot be undone. ${tail}`
  if (s.why === 'deletes') return `This command would delete ${plural(s.deleted)} in ${s.root}. ${tail}`
  return `This command would change ${plural(s.created + s.modified + s.deleted)} in ${s.root}. ${tail}`
}

/** Every path the command touched goes back to the real state (only what the stage filters let into a copy). */
export async function discardCopy(staged: StagedRoot, plan: ApplyPlan): Promise<void> {
  for (const p of plan.seen.keys()) {
    const real = staged.real.get(p)
    if (real) await copyEntry(staged.realPath, staged.copyPath, p, real)
    else await fsp.rm(join(staged.copyPath, p), { force: true, recursive: true })
    const now = await statEntry(join(staged.copyPath, p))
    now ? staged.copy.set(p, now) : staged.copy.delete(p)
    staged.kept?.delete(p)
  }
}

/** The change journal around one root's apply (3.6): pre-images before, commit or abort after. */
export interface ApplyJournal {
  before(items: JournalItem[]): Promise<{ ok: true } | { ok: false; reason: string; undoBytes?: number }>
  after(r: ApplyResult, root: string): void
}

export interface GatedOptions {
  thresholds: ApplyGateThresholds
  ask: (s: GateSummary) => Promise<boolean>
  journal?: ApplyJournal
  tempLog?: ExecuteOptions['tempLog']
}

export async function gatedApply(staged: StagedRoot, plan: ApplyPlan, o: GatedOptions): Promise<ApplyResult & { gate?: 'approved' | 'denied' }> {
  const none: ApplyResult = { created: [], modified: [], deleted: [], failed: [] }
  let gate: 'approved' | undefined
  const deny = async () => { await discardCopy(staged, plan); return { ...none, gate: 'denied' as const } }
  const s = gateCheck(plan, staged, o.thresholds)
  if (s) {
    // A mass change in an ask-first folder: this one dialog, which cannot be bypassed, also lists every change (H8).
    if (!(await o.ask(plan.askFirst ? { ...s, rows: await gateRows(plan, staged) } : s))) return deny()
    gate = 'approved'
  } else if (plan.askFirst && plan.changes.length) {
    // H8: an "edits ask first" folder: one dialog listing every change (the threshold dialog above already covers it).
    if (!(await o.ask({ ...summary(plan, 'ask-first'), rows: await gateRows(plan, staged) }))) return deny()
    gate = 'approved'
  }
  let journaled = false
  if (plan.changes.length && o.journal) {
    const j = await o.journal.before(journalItems(plan, staged))
    if (!j.ok) {
      if (j.undoBytes === undefined) return { ...none, failed: [{ path: '*', reason: j.reason }] }
      if (!(await o.ask(summary(plan, 'undo', j.undoBytes)))) return deny()
      gate = 'approved'
    } else journaled = true
  }
  const r = await executeApply(staged, plan, o.tempLog ? { tempLog: o.tempLog } : {})
  if (journaled) o.journal!.after(r, plan.root.realPath)
  return gate ? { ...r, gate } : r
}
