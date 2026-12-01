// Apply: the only way a guest's changes reach a user's real folder (specs/agent-shell-and-parity.md 3.2.4 "Push =
// apply"; D18). After every command the copy is compared with its manifest; each created, modified or deleted path
// passes, in order: (1) the filters (refused with a plain reason, never applied), (2) the consent filters (root
// access, the worker's declared writes), (3) the ledger (a real file changed during the command is not overwritten),
// then (4) the journal hook and (5) a temp-file-and-rename write. The apply gate for mass changes sits between
// planApply and executeApply (applyGate.ts). Fail closed: anything this module cannot classify is refused.

import type { Stats } from 'fs'
import { rawFs } from './rawFs'
import { randomBytes } from 'crypto'
import { dirname, join, resolve } from 'path'
import { controlFileReason } from '../../../shared/controlFiles'
import { blockedNameMatcher } from '../../../shared/fsAccess'
import { isInside } from '../fs/pathPolicy'
import type { ShellRoot } from './shellPolicy'
import { excluded, type Entry, type Manifest, type StagedRoot, type StageOptions } from './workspaceStage'
const { constants, promises: fsp } = rawFs

export const APPLY_LIMITS = { maxFileBytes: 50 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024, maxFiles: 5000 }
export type ApplyLimits = typeof APPLY_LIMITS

const CONTROL = 'git configuration, hooks and Claude Code settings are never applied'

/** `guest`: the guest's own st_mode when the backend records one (VM); used for the filters and the written mode only. */
interface RawEntry extends Entry { nlink: number; rawMode: number; guest?: number }

/** v3 3.1: what happened to one changed path. Every path a command changed gets exactly one (Y1). */
export type PolicyWhy = 'read-only-root' | 'ask-before-edit-root' | 'outside-write-set' | 'guest-only' | 'git'
export type PathOutcome =
  | { path: string; outcome: 'saved'; kind: 'created' | 'modified' | 'deleted' }
  | { path: string; outcome: 'policy'; why: PolicyWhy }
  | { path: string; outcome: 'refused'; why: string }
  | { path: string; outcome: 'failed'; why: string }
  | { path: string; outcome: 'declined'; why: 'gate-denied' | 'gate-declined' }
/** Per root: saved (VM, applied back), none (never applied), direct (Seatbelt writes the real folder). */
export type ReachedDisk = { root: string; mode: 'saved' | 'none' | 'direct'; paths: PathOutcome[] }[]

/** A path inside a git folder that is not a control file (objects, refs, HEAD, index, logs): never applied (v3 V4). */
export const isGitInternal = (seg: string[]): boolean => seg.slice(0, -1).some((x) => x.toLowerCase() === '.git')

const DECLINED = { 'gate-denied': 'you declined these changes', 'gate-declined': 'these changes need your approval' } as const
const POLICY_TEXT = { 'read-only-root': 'is read-only', 'ask-before-edit-root': 'is one you edit with fs_edit, which asks you first', 'outside-write-set': "is outside this step's write set" } as const
const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`
const BANNER_LIST = 10

/**
 * v3 3.1: the lines that start a shell result when anything the command changed did not reach the user's folder.
 * Refused, failed or declined: one error line (the result is a tool error). Policy: one line per root (per path for a
 * write-set limit inside a writable root, V14); not an error. Git internals have their own banner (V4d).
 */
export function applyBanner(reached: ReachedDisk, roots: Pick<ShellRoot, 'realPath' | 'access'>[], surface: 'chat' | 'worker' = 'chat'): { lines: string[]; isError: boolean } {
  const lines: string[] = []
  if (reached.some((r) => r.paths.some((p) => p.outcome === 'policy' && p.why === 'git'))) {
    lines.push(surface === 'worker' ? "[git ran on the sandbox copy; your repository is unchanged; the user commits from the run's changes panel.]" : '[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]')
  }
  const bad = reached.flatMap((r) => r.paths.filter((p) => p.outcome === 'refused' || p.outcome === 'failed' || p.outcome === 'declined').map((p) => ({ at: join(r.root, p.path), why: p.outcome === 'declined' ? DECLINED[p.why] : (p as { why: string }).why })))
  if (bad.length) {
    const listed = bad.slice(0, BANNER_LIST).map((b) => `${b.at} (${b.why})`).join(', ') + (bad.length > BANNER_LIST ? `, and ${bad.length - BANNER_LIST} more` : '')
    lines.push(`[${bad.length} ${bad.length === 1 ? 'change was' : 'changes were'} NOT saved to your folder: ${listed}. Fix the cause or use fs_edit.]`)
  }
  for (const r of reached) {
    const whole = roots.find((x) => x.realPath === r.root)?.access !== 'write'
    for (const why of ['read-only-root', 'ask-before-edit-root', 'outside-write-set'] as const) {
      const ps = r.paths.filter((p) => p.outcome === 'policy' && p.why === why)
      if (!ps.length) continue
      const subject = whole ? `${r.root} ${POLICY_TEXT[why]}`
        : `${ps.slice(0, BANNER_LIST).map((p) => join(r.root, p.path)).join(', ')}${ps.length > BANNER_LIST ? `, and ${ps.length - BANNER_LIST} more,` : ''} ${ps.length === 1 ? 'is' : 'are'} outside this step's write set`
      lines.push(`[Nothing was written to your folder: ${subject}. ${files(ps.length)} changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]`)
    }
  }
  return { lines, isError: bad.length > 0 }
}

export interface Change { path: string; kind: 'created' | 'modified' | 'deleted'; entry?: RawEntry }

export interface ApplyPlan {
  root: ShellRoot
  /** What will be written, in path order. */
  changes: Change[]
  refused: { path: string; reason: string }[]
  /** Not applied by design (v3 V2 policy class), one entry per path. */
  policy: { path: string; why: PolicyWhy }[]
  /** Changed on the real side during the command: the guest's change is not applied (the note says so). */
  conflicts: string[]
  /** One line per (root, reason): `[not applied: N files in <root> (<reason>)]`. */
  notApplied: string[]
  notes: string[]
  /** The copy's state of every path considered, for the manifest after apply. */
  seen: Map<string, RawEntry | undefined>
  options: StageOptions
}

export interface ApplyResult { created: string[]; modified: string[]; deleted: string[]; failed: { path: string; reason: string }[] }

const rawOf = (st: Stats, link?: string): RawEntry => ({
  kind: link !== undefined ? 'symlink' : st.isFile() ? 'file' : 'other',
  size: link !== undefined ? 0 : st.size,
  mtimeMs: st.mtimeMs,
  mode: link !== undefined ? 0o777 : st.mode & 0o777,
  ...(link !== undefined ? { link } : {}),
  nlink: st.nlink,
  rawMode: st.mode,
})

/** Everything in the copy except guest-only paths, including what the stage walk leaves out, so it can be refused. */
async function rawWalk(root: string, o: StageOptions): Promise<Map<string, RawEntry>> {
  const out = new Map<string, RawEntry>()
  const onlyGuest: StageOptions = { ...o, blockedNames: [] }
  const visit = async (dirRel: string): Promise<void> => {
    let names: import('fs').Dirent[]
    try { names = await fsp.readdir(join(root, dirRel), { withFileTypes: true }) } catch { return }
    for (const d of names) {
      const rel = dirRel ? `${dirRel}/${d.name}` : d.name
      if (excluded(rel, onlyGuest)) continue
      const abs = join(root, rel)
      if (d.isDirectory()) await visit(rel)
      else out.set(rel, rawOf(await fsp.lstat(abs), d.isSymbolicLink() ? await fsp.readlink(abs) : undefined))
    }
  }
  await visit('')
  return out
}

const same = (a: Entry | undefined, b: Entry | undefined): boolean =>
  a === b || (!!a && !!b && a.kind === b.kind && a.size === b.size && a.mtimeMs === b.mtimeMs && a.mode === b.mode && a.link === b.link)

const lexists = (p: string) => fsp.lstat(p).then((s) => s, () => null)

/** Step 1: the filters of 3.2.4, as data order. Returns the refusal or null. */
async function filterReason(path: string, now: RawEntry | undefined, root: ShellRoot, blocked: (s: string) => string | null, limits: ApplyLimits): Promise<string | null> {
  const seg = path.split('/')
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'the name contains a control character'
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || seg.includes('..') || seg.includes('.') || seg.includes('')) return 'an absolute or relative-escape name'
  if (controlFileReason(seg)) return CONTROL
  for (const s of seg) {
    const pattern = blocked(s)
    if (pattern) return `matches a blocked file name (${pattern})`
  }
  // The real folder must hold no symlink on the way to the target (the copy drops escaping links, so a guest
  // can recreate the name as a plain folder; writing through the real link would leave the root).
  for (let i = 1; i < seg.length; i++) {
    const st = await lexists(join(root.realPath, ...seg.slice(0, i)))
    if (!st) break
    if (st.isSymbolicLink()) return 'a folder on its path is a symlink in the real folder'
    if (!st.isDirectory()) return 'a folder on its path is a file in the real folder'
  }
  if (now) {
    const name = seg[seg.length - 1]
    const siblings = await fsp.readdir(join(root.realPath, ...seg.slice(0, -1))).catch(() => [] as string[])
    const clash = siblings.find((s) => s !== name && s.toLowerCase() === name.toLowerCase())
    if (clash) return `differs only by letter case from ${[...seg.slice(0, -1), clash].join('/')}`
    if (now.kind === 'other' || (now.guest !== undefined && (now.guest & 0o170000) !== 0o100000)) return 'not a regular file or symlink'
    if (now.kind === 'symlink') {
      if (now.link!.startsWith('/') || !isInside(root.realPath, resolve(join(root.realPath, ...seg.slice(0, -1)), now.link!))) return 'a symlink that points outside the folder'
    } else {
      if (now.nlink > 1) return 'a hard link'
      if ((now.guest ?? now.rawMode) & 0o6000) return 'has setuid or setgid bits'
      if (now.size > limits.maxFileBytes) return `larger than ${Math.round(limits.maxFileBytes / 1024 / 1024)} MB`
    }
  }
  return null
}

const inWriteSet = (root: ShellRoot, real: string) => !root.writeSet || root.writeSet.some((w) => isInside(w, real))

export async function planApply(staged: StagedRoot, root: ShellRoot, o: StageOptions & { limits?: ApplyLimits; guestMode?: (copyFile: string) => Promise<number | null> }): Promise<ApplyPlan> {
  const limits = o.limits ?? APPLY_LIMITS
  const blocked = blockedNameMatcher(o.blockedNames)
  const now = await rawWalk(staged.copyPath, o)
  const paths = [...new Set([...staged.copy.keys(), ...now.keys()])].filter((p) => !same(staged.copy.get(p), now.get(p))).sort()
  // VM: the guest's own type and mode for changed files (the engine keeps host files 0600 and records st_mode).
  if (o.guestMode) {
    for (const p of paths) {
      const e = now.get(p)
      if (e?.kind !== 'file') continue
      const m = await o.guestMode(join(staged.copyPath, p))
      if (m !== null) now.set(p, { ...e, guest: m })
    }
  }
  const plan: ApplyPlan = { root, changes: [], refused: [], policy: [], conflicts: [], notApplied: [], notes: [], seen: new Map(), options: o }
  const skipped = { readOnly: 0, writeSet: 0, git: 0 }
  let bytes = 0
  let count = 0
  for (const path of paths) {
    const entry = now.get(path)
    plan.seen.set(path, entry)
    const kind: Change['kind'] = !entry ? 'deleted' : staged.copy.has(path) ? 'modified' : 'created'
    const seg = path.split('/')
    if (!controlFileReason(seg) && isGitInternal(seg)) { skipped.git++; plan.policy.push({ path, why: 'git' }); continue }
    const reason = await filterReason(path, entry, root, blocked, limits)
    if (reason) { plan.refused.push({ path, reason }); continue }
    const real = join(root.realPath, path)
    if (root.access !== 'write') { skipped.readOnly++; plan.policy.push({ path, why: root.readWhy ?? 'read-only-root' }); continue }
    if (!inWriteSet(root, real)) { skipped.writeSet++; plan.policy.push({ path, why: 'outside-write-set' }); continue }
    const st = await lexists(real)
    const realNow = st ? rawOf(st, st.isSymbolicLink() ? await fsp.readlink(real) : undefined) : undefined
    if (!same(staged.real.get(path), realNow)) {
      plan.notes.push(`[${path} changed outside the shell during the command; your change was not applied]`)
      plan.conflicts.push(path)
      continue
    }
    if (count >= limits.maxFiles) { plan.refused.push({ path, reason: `over the ${limits.maxFiles}-file limit for one command` }); continue }
    count++
    const size = entry?.kind === 'file' ? entry.size : 0
    if (bytes + size > limits.maxTotalBytes) { plan.refused.push({ path, reason: `over the ${limits.maxTotalBytes}-byte limit for one command` }); continue }
    bytes += size
    plan.changes.push({ path, kind, ...(entry ? { entry } : {}) })
  }
  const line = (n: number, why: string) => `[not applied: ${n} file${n === 1 ? '' : 's'} in ${root.realPath} (${why})]`
  if (skipped.readOnly) plan.notApplied.push(line(skipped.readOnly, root.readWhy === 'ask-before-edit-root' ? 'edits there ask first; use fs_edit' : root.readWhy === 'outside-write-set' ? "outside this step's declared writes" : 'read-only'))
  if (skipped.writeSet) plan.notApplied.push(line(skipped.writeSet, "outside this step's declared writes"))
  if (skipped.git) plan.notApplied.push(line(skipped.git, 'git internals; your repository is unchanged'))
  return plan
}

export interface JournalItem { path: string; realPath: string; kind: Change['kind']; /** The copy's file (what apply will write); absent for a delete. */ copyPath?: string; symlink?: boolean }

export const journalItems = (plan: ApplyPlan, staged?: StagedRoot): JournalItem[] =>
  plan.changes.map((c) => ({
    path: c.path,
    realPath: join(plan.root.realPath, c.path),
    kind: c.kind,
    ...(staged && c.kind !== 'deleted' ? { copyPath: join(staged.copyPath, c.path) } : {}),
    ...(c.entry?.kind === 'symlink' ? { symlink: true } : {}),
  }))

export interface ExecuteOptions {
  /** Step 4: the journal records pre-images before anything is written; a refusal applies nothing. */
  beforeWrite?: (items: JournalItem[]) => Promise<{ ok: true } | { ok: false; reason: string; undoBytes?: number }>
  /** Records each temp file before it is written and forgets it after the rename, so a crash can be swept at launch. */
  tempLog?: { add(path: string): Promise<void>; remove(path: string): Promise<void> }
}

const tmpName = (dir: string) => join(dir, `.di-apply-${randomBytes(6).toString('hex')}.tmp`)

/** Steps 4 and 5. The real folder is never left half-written within a file (temp file, then rename). */
export async function executeApply(staged: StagedRoot, plan: ApplyPlan, x: ExecuteOptions): Promise<ApplyResult> {
  const out: ApplyResult = { created: [], modified: [], deleted: [], failed: [] }
  const realOf = (p: string) => join(plan.root.realPath, p)
  if (plan.changes.length && x.beforeWrite) {
    const ok = await x.beforeWrite(journalItems(plan))
    if (!ok.ok) return { ...out, failed: [{ path: '*', reason: ok.reason }] }
  }
  for (const c of plan.changes) {
    const real = realOf(c.path)
    try {
      if (c.kind === 'deleted') {
        await fsp.rm(real, { force: true })
      } else {
        await fsp.mkdir(dirname(real), { recursive: true })
        const tmp = tmpName(dirname(real))
        await x.tempLog?.add(tmp)
        if (c.entry!.kind === 'symlink') await fsp.symlink(c.entry!.link!, tmp)
        else {
          await fsp.copyFile(join(staged.copyPath, c.path), tmp, constants.COPYFILE_FICLONE)
          await fsp.chmod(tmp, (c.entry!.guest ?? c.entry!.mode) & 0o111 ? 0o755 : 0o644)
        }
        await fsp.rename(tmp, real)
        await x.tempLog?.remove(tmp)
      }
      out[c.kind].push(c.path)
    } catch (e) {
      out.failed.push({ path: c.path, reason: (e as Error).message })
    }
  }
  // Manifests: every path considered is now "seen" in the copy (refused and kept items are not re-reported);
  // applied paths take the real side's new state.
  for (const [p, e] of plan.seen) e ? staged.copy.set(p, e) : staged.copy.delete(p)
  const applied = new Set([...out.created, ...out.modified, ...out.deleted])
  staged.kept ??= new Set()
  for (const p of plan.seen.keys()) applied.has(p) ? staged.kept.delete(p) : staged.kept.add(p)
  const real: Manifest = staged.real
  for (const p of [...out.created, ...out.modified, ...out.deleted]) {
    const st = await lexists(realOf(p))
    if (st) real.set(p, rawOf(st, st.isSymbolicLink() ? await fsp.readlink(realOf(p)) : undefined))
    else real.delete(p)
  }
  return out
}
