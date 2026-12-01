// Staged working copies (specs/agent-shell-and-parity.md 3.2.4 "Clone" and "Pull"; D18). The guest never mounts a
// user's real folder: each scope gets a private copy of each root it may use, minus blocked names (secrets never
// reach the guest), guest-only paths and symlinks that leave the root. `.git` is copied so git works; its control
// files are filtered when changes are applied back (workspaceApply.ts). Nothing here writes the real folder.
// All I/O is async (a 20,000-file clone must not block the main process).

import type { Stats } from 'fs'
import { rawFs } from './rawFs'
import { execFile } from 'child_process'
import { dirname, join, posix, relative, resolve, sep } from 'path'
import { blockedNameMatcher } from '../../../shared/fsAccess'
import { isInside } from '../fs/pathPolicy'
const { constants, promises: fsp } = rawFs

export interface Entry {
  kind: 'file' | 'symlink' | 'other'
  size: number
  mtimeMs: number
  /** Permission bits only (setuid, setgid and sticky are never carried). */
  mode: number
  link?: string
}
export type Manifest = Map<string, Entry>

export interface StagedRoot {
  realPath: string
  copyPath: string
  /** The real side as of the last sync. */
  real: Manifest
  /** The copy as of the last sync (what apply compares the guest's changes against). */
  copy: Manifest
  /** Guest changes apply did not take (refused, not consented, or kept by the ledger): the copy still differs here. */
  kept?: Set<string>
}

export interface StageOptions {
  blockedNames: string[]
  guestOnlyPaths: string[]
  /** Default 100,000. */
  maxFiles?: number
  /** Whether the copies' volume can clone; default: probed with `cp -c`. Without clone the copy is capped. */
  clone?: boolean
  /** Byte-copy cap without clone support; default 2 GiB. */
  maxByteCopy?: number
}

const MAX_FILES = 100_000
const MAX_BYTE_COPY = 2 * 1024 ** 3
const CONCURRENCY = 64

class TooMany extends Error {}

/** Filters shared by the walk of both sides: blocked names in any segment, guest-only paths at any depth. */
export function excluded(rel: string, o: StageOptions): boolean {
  const seg = rel.split('/')
  const blocked = blockedNameMatcher(o.blockedNames)
  if (seg.some((s) => blocked(s))) return true
  return o.guestOnlyPaths.some((g) => {
    const gs = g.split('/')
    for (let i = 0; i + gs.length <= seg.length; i++) if (gs.every((x, k) => seg[i + k] === x)) return true
    return false
  })
}

/** Runs `fn` over `items`, at most CONCURRENCY at once. On a failure nothing new starts, and it rejects with the first
 * error only after every running call has settled (a caller's cleanup must not race writes still in flight). */
async function pool<T>(items: T[], fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0
  let failed: { err: unknown } | null = null
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (!failed && next < items.length) {
      try { await fn(items[next++]) } catch (err) { failed ??= { err } }
    }
  }))
  if (failed) throw (failed as { err: unknown }).err
}

const entryOf = (st: Stats, link?: string): Entry =>
  link === undefined ? { kind: 'file', size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o777 } : { kind: 'symlink', size: 0, mtimeMs: st.mtimeMs, mode: 0o777, link }

/**
 * Regular files and symlinks below `root` (relative POSIX paths). A symlink is kept only when it is relative and
 * resolves inside `root`; others are left out with a note. Devices, sockets and FIFOs are left out.
 */
export async function walkTree(root: string, o: StageOptions, notes: string[] = [], dirs: string[] = []): Promise<Manifest> {
  const out: Manifest = new Map()
  const max = o.maxFiles ?? MAX_FILES
  const visit = async (dirRel: string): Promise<void> => {
    let names: import('fs').Dirent[]
    try { names = await fsp.readdir(join(root, dirRel), { withFileTypes: true }) } catch { return }
    const subdirs: string[] = []
    for (const d of names) {
      const rel = dirRel ? `${dirRel}/${d.name}` : d.name
      if (excluded(rel, o)) continue
      const abs = join(root, rel)
      if (d.isDirectory()) { subdirs.push(rel); dirs.push(rel); continue }
      if (d.isSymbolicLink()) {
        const link = await fsp.readlink(abs)
        if (link.startsWith('/') || !isInside(root, resolve(dirname(abs), link))) {
          notes.push(`${rel} (a symlink that points outside the folder) was left out of the copy.`)
          continue
        }
        out.set(rel, entryOf(await fsp.lstat(abs), link))
      } else if (d.isFile()) {
        out.set(rel, entryOf(await fsp.lstat(abs)))
      } else continue
      if (out.size > max) throw new TooMany()
    }
    await pool(subdirs, visit)
  }
  await visit('')
  return out
}

/** Copy one entry from `fromRoot` to `toRoot` (an APFS clone where the volume supports it), replacing what is there. */
export async function copyEntry(fromRoot: string, toRoot: string, rel: string, e: Entry): Promise<void> {
  const dst = join(toRoot, rel)
  await fsp.mkdir(dirname(dst), { recursive: true })
  await fsp.rm(dst, { force: true, recursive: true })
  if (e.kind === 'symlink') return fsp.symlink(e.link!, dst)
  await fsp.copyFile(join(fromRoot, rel), dst, constants.COPYFILE_FICLONE)
  await fsp.chmod(dst, e.mode)
}

/**
 * Can `dir`'s volume clone files? `cp -c` clones or fails (libuv's FICLONE_FORCE is ENOSYS on macOS, and plain
 * FICLONE falls back silently, so it cannot tell). One probe per stage.
 */
async function canClone(dir: string): Promise<boolean> {
  const src = join(dir, '.clone-probe')
  await fsp.writeFile(src, 'x')
  const ok = await new Promise<boolean>((res) => execFile('/bin/cp', ['-c', src, `${src}2`], (err) => res(!err)))
  await fsp.rm(src, { force: true })
  await fsp.rm(`${src}2`, { force: true })
  return ok
}

const tooLarge = (real: string, cap: number) =>
  `${real} is larger than ${cap} bytes and this volume cannot clone files, too large to copy for the shell. Grant a subfolder instead.`

export async function stageRoot(
  realPath: string,
  copyPath: string,
  o: StageOptions
): Promise<{ ok: true; root: StagedRoot; notes: string[] } | { ok: false; reason: string }> {
  const notes: string[] = []
  const max = o.maxFiles ?? MAX_FILES
  const cap = o.maxByteCopy ?? MAX_BYTE_COPY
  let real: Manifest
  const dirs: string[] = []
  try { real = await walkTree(realPath, o, notes, dirs) } catch (e) {
    if (e instanceof TooMany) return { ok: false, reason: `${realPath} has more than ${max} files, too many to copy for the shell. Grant a subfolder instead.` }
    throw e
  }
  await fsp.mkdir(dirname(copyPath), { recursive: true, mode: 0o700 })
  await fsp.chmod(dirname(copyPath), 0o700)
  const clone = o.clone ?? (await canClone(dirname(copyPath)))
  const bytes = [...real.values()].reduce((n, e) => n + e.size, 0)
  if (!clone && bytes > cap) return { ok: false, reason: tooLarge(realPath, cap) }
  await fsp.mkdir(copyPath, { mode: 0o700 })
  try {
    // Folders first, empty ones included (git needs .git/refs/heads and .git/objects even when empty).
    for (const d of dirs.sort()) await fsp.mkdir(join(copyPath, d), { recursive: true })
    await pool([...real], ([rel, e]) => copyEntry(realPath, copyPath, rel, e))
  } catch (err) {
    await fsp.rm(copyPath, { recursive: true, force: true })
    throw err
  }
  return { ok: true, root: { realPath, copyPath, real, copy: await walkTree(copyPath, o) }, notes }
}

/** The manifest entry for one path now, or undefined when nothing is there. */
export async function statEntry(abs: string): Promise<Entry | undefined> {
  const st = await fsp.lstat(abs).catch(() => null)
  if (!st) return undefined
  return st.isSymbolicLink() ? entryOf(st, await fsp.readlink(abs)) : st.isFile() ? entryOf(st) : { ...entryOf(st), kind: 'other' }
}

const same = (a: Entry | undefined, b: Entry | undefined): boolean =>
  a === b || (!!a && !!b && a.kind === b.kind && a.size === b.size && a.mtimeMs === b.mtimeMs && a.mode === b.mode && a.link === b.link)

export interface PullResult { created: string[]; modified: string[]; deleted: string[]; notes: string[] }

/**
 * Before every command: real-side changes since the last sync are brought into the copy. When the copy changed the
 * same path too, the real side wins (the user or another agent edited it) and the result says so. Copy-only changes
 * are left for apply.
 */
export async function pullRoot(root: StagedRoot, o: StageOptions): Promise<PullResult> {
  const r: PullResult = { created: [], modified: [], deleted: [], notes: [] }
  const realNow = await walkTree(root.realPath, o)
  const copyNow = await walkTree(root.copyPath, o)
  const changed = [...new Set([...root.real.keys(), ...realNow.keys()])].filter((p) => !same(root.real.get(p), realNow.get(p))).sort()
  await pool(changed, async (p) => {
    const now = realNow.get(p)
    const copyTouched = !same(root.copy.get(p), copyNow.get(p)) || !!root.kept?.has(p)
    if (copyTouched && (copyNow.has(p) || root.copy.has(p))) r.notes.push(`[${p} changed outside the shell; your copy was replaced]`)
    if (now) {
      await copyEntry(root.realPath, root.copyPath, p, now)
      ;(root.real.has(p) ? r.modified : r.created).push(p)
    } else {
      await fsp.rm(join(root.copyPath, p), { force: true })
      r.deleted.push(p)
    }
  })
  for (const list of [r.created, r.modified, r.deleted, r.notes]) list.sort()
  root.real = realNow
  for (const p of changed) root.kept?.delete(p)
  for (const p of changed) {
    const st = await fsp.lstat(join(root.copyPath, p)).catch(() => null)
    if (st) copyNow.set(p, entryOf(st, st.isSymbolicLink() ? await fsp.readlink(join(root.copyPath, p)) : undefined))
    else copyNow.delete(p)
  }
  // Paths apply saw and kept (refused, never applied) stay in the manifest even when the stage walk leaves them out
  // (an escaping link, a FIFO), so the next apply does not report them again as new changes (v3 Y5).
  for (const p of root.kept ?? []) if (!copyNow.has(p) && root.copy.has(p)) copyNow.set(p, root.copy.get(p)!)
  root.copy = copyNow
  return r
}

/** Relative POSIX path of `abs` below `root` (for callers that hold real paths). */
export const relPosix = (root: string, abs: string): string => relative(root, abs).split(sep).join(posix.sep)
