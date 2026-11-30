// Change journal and per-run revert for multi-agent file edits (specs/multi-agent-file-system-access.md 3.9, D6).
// Lives in DI's own data folder (<userData>/fs-journal/<chatId>/<runId>/journal.jsonl + blobs/<seq>.pre), so plain
// Node fs is right here; user files are only ever touched through the sandboxed worker (the injected `restore`).
// Fail closed: if the journal cannot be written, the edit is refused before the file is touched.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import type { FsFileChange } from '../../../shared/fsAccess'

export const JOURNAL_MAX_FILE_BYTES = 5 * 1024 * 1024
export const JOURNAL_MAX_RUN_BYTES = 200 * 1024 * 1024
export const JOURNAL_RETENTION_MS = 14 * 24 * 3600 * 1000
const DIFF_MAX_LINES = 2000

/** intent: about to write; commit: written; abort: the write failed (nothing changed); reverted: undone by the person. */
export type JournalState = 'intent' | 'commit' | 'abort' | 'reverted'

export interface JournalEntry {
  seq: number
  ts: number
  chatId: string
  runId: string
  /** The step (= agent) that made the change. */
  agentId: string
  tool: string
  path: string
  created: boolean
  /** Hash of the file before the change; null when the run created it. */
  preSha256: string | null
  /** Hash of the file after the change; null when the change deleted it (agent shell apply, 3.6). */
  postSha256: string | null
  preSize: number
  added: number
  removed: number
  diff: string
  state: JournalState
}

export type FileChange = FsFileChange

const fmtBytes = (n: number): string => (n < 1024 * 1024 ? `${n} B` : `${Math.round(n / 1024 / 1024)} MB`)
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

/** Append one line. Written (not fsync'd) before the write it announces: that survives an app crash, the case the
 *  journal is for; a power loss can drop the newest lines, while the edit itself stays atomic. fsync cost ~3 ms a call
 *  (measured), ten times the edit, against the 5% budget (spec section 7). */
function appendLine(file: string, line: string): void {
  appendFileSync(file, line + '\n')
}

export class FsChangeJournal {
  readonly maxFileBytes: number
  private readonly maxRunBytes: number
  private readonly now: () => number

  constructor(private readonly root: string, o: { maxFileBytes?: number; maxRunBytes?: number; now?: () => number } = {}) {
    this.maxFileBytes = o.maxFileBytes ?? JOURNAL_MAX_FILE_BYTES
    this.maxRunBytes = o.maxRunBytes ?? JOURNAL_MAX_RUN_BYTES
    this.now = o.now ?? Date.now
  }

  /** chat\0run → next seq and pre-image bytes so far (read from disk once per run, then kept here). */
  private runs = new Map<string, { seq: number; bytes: number }>()

  private totals(chatId: string, runId: string): { seq: number; bytes: number } {
    const key = `${chatId}\0${runId}`
    let t = this.runs.get(key)
    if (!t) {
      const all = this.entries(chatId, runId)
      t = { seq: all.at(-1)?.seq ?? 0, bytes: all.reduce((n, x) => n + x.preSize, 0) }
      this.runs.set(key, t)
    }
    return t
  }

  private dir(chatId: string, runId: string): string {
    return join(this.root, chatId, runId)
  }

  private lines(chatId: string, runId: string): JournalEntry[] {
    const file = join(this.dir(chatId, runId), 'journal.jsonl')
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
      try {
        return [JSON.parse(l) as JournalEntry]
      } catch {
        return [] // a torn last line (crash mid-append) is ignored
      }
    })
  }

  /** Each change once, in seq order, with its latest state. */
  entries(chatId: string, runId: string): JournalEntry[] {
    const bySeq = new Map<number, JournalEntry>()
    for (const l of this.lines(chatId, runId)) bySeq.set(l.seq, { ...(bySeq.get(l.seq) ?? l), ...l })
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  }

  /** Before the real write: the pre-image blob, then the intent line. Throws a plain Error when it cannot (the edit is refused). */
  intent(e: { chatId: string; runId: string; agentId: string; tool: string; path: string; pre: Buffer | null; postSha256: string | null; diff: string; added: number; removed: number }): number {
    const preSize = e.pre?.length ?? 0
    if (preSize > this.maxFileBytes) {
      throw new Error(`${e.path} is too large to change in a multi-agent run (the undo journal keeps at most ${fmtBytes(this.maxFileBytes)} per file). Nothing was changed.`)
    }
    const totals = this.totals(e.chatId, e.runId)
    if (totals.bytes + preSize > this.maxRunBytes) {
      throw new Error(`The undo journal for this run is full (${fmtBytes(this.maxRunBytes)}). Nothing was changed.`)
    }
    const dir = this.dir(e.chatId, e.runId)
    const seq = totals.seq + 1
    try {
      mkdirSync(join(dir, 'blobs'), { recursive: true })
      if (e.pre) writeFileSync(join(dir, 'blobs', `${seq}.pre`), e.pre, { flag: 'wx' })
      const lines = e.diff.split('\n')
      const diff = lines.length > DIFF_MAX_LINES ? [...lines.slice(0, DIFF_MAX_LINES), `… ${lines.length - DIFF_MAX_LINES} more lines`].join('\n') : e.diff
      const entry: JournalEntry = {
        seq, ts: this.now(), chatId: e.chatId, runId: e.runId, agentId: e.agentId, tool: e.tool, path: e.path, created: e.pre === null,
        preSha256: e.pre ? sha(e.pre) : null, postSha256: e.postSha256, preSize, added: e.added, removed: e.removed, diff, state: 'intent',
      }
      appendLine(join(dir, 'journal.jsonl'), JSON.stringify(entry))
      totals.seq = seq
      totals.bytes += preSize
    } catch (err) {
      throw new Error(`The undo journal could not be written (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). Nothing was changed.`)
    }
    return seq
  }

  private mark(chatId: string, runId: string, seq: number, state: JournalState, extra: Partial<JournalEntry> = {}): void {
    appendLine(join(this.dir(chatId, runId), 'journal.jsonl'), JSON.stringify({ seq, ts: this.now(), state, ...extra }))
  }

  /** What one more change may hold: the per-file cap and the run's remaining pre-image bytes (3.6 apply gate). */
  capacity(chatId: string, runId: string): { maxFileBytes: number; remainingBytes: number } {
    return { maxFileBytes: this.maxFileBytes, remainingBytes: Math.max(0, this.maxRunBytes - this.totals(chatId, runId).bytes) }
  }

  commit(chatId: string, runId: string, seq: number, postSha256: string | null): void {
    this.mark(chatId, runId, seq, 'commit', { postSha256 })
  }

  abort(chatId: string, runId: string, seq: number): void {
    this.mark(chatId, runId, seq, 'abort')
  }

  markReverted(chatId: string, runId: string, seq: number): void {
    this.mark(chatId, runId, seq, 'reverted')
  }

  blob(chatId: string, runId: string, seq: number): Buffer {
    return readFileSync(join(this.dir(chatId, runId), 'blobs', `${seq}.pre`))
  }

  /** One row per file (first change first): counts summed over its changes, aborted writes left out. */
  changes(chatId: string, runId: string): FileChange[] {
    const rows = new Map<string, FileChange>()
    for (const e of this.entries(chatId, runId)) {
      if (e.state === 'abort') continue
      const row = rows.get(e.path) ?? { path: e.path, created: e.created, added: 0, removed: 0, agents: [], reverted: true, changes: [] }
      row.added += e.added
      row.removed += e.removed
      if (!row.agents.includes(e.agentId)) row.agents.push(e.agentId)
      row.reverted &&= e.state === 'reverted'
      row.changes.push({ seq: e.seq, agentId: e.agentId, diff: e.diff, state: e.state })
      rows.set(e.path, row)
    }
    return [...rows.values()]
  }

  /** The chat a run belongs to (IPC passes only the run id). */
  findChat(runId: string): string | null {
    if (!existsSync(this.root)) return null
    return readdirSync(this.root).find((chatId) => existsSync(this.dir(chatId, runId))) ?? null
  }

  /** Drop runs whose journal was last written more than 14 days ago (app start). Returns how many went. */
  purge(): number {
    if (!existsSync(this.root)) return 0
    let n = 0
    for (const chatId of readdirSync(this.root)) {
      for (const runId of readdirSync(join(this.root, chatId))) {
        const file = join(this.dir(chatId, runId), 'journal.jsonl')
        const at = existsSync(file) ? statSync(file).mtimeMs : 0
        if (this.now() - at > JOURNAL_RETENTION_MS) {
          rmSync(this.dir(chatId, runId), { recursive: true, force: true })
          this.runs.delete(`${chatId}\0${runId}`)
          n++
        }
      }
      if (readdirSync(join(this.root, chatId)).length === 0) rmSync(join(this.root, chatId), { recursive: true, force: true })
    }
    return n
  }

  forgetChat(chatId: string): void {
    for (const key of this.runs.keys()) if (key.startsWith(`${chatId}\0`)) this.runs.delete(key)
    rmSync(join(this.root, chatId), { recursive: true, force: true })
  }
}

/** Restores one file through the sandboxed worker when it still hashes to `expected`; 'unchanged' when it hashes to
 *  `unchanged` (an intent whose write never happened); throws with a plain reason otherwise. */
export type RestoreFn = (path: string, content: Buffer | null, expected: string | null, unchanged?: string | null) => Promise<'restored' | 'unchanged'>

/**
 * User-initiated revert of a run (never a model tool). Per file, newest change first: restore the pre-image (or remove
 * a created file) only while the file is exactly what that change wrote; otherwise leave it and say why. A crash
 * between intent and commit is resolved here by the file's hash. The restores are not journaled as changes.
 */
export async function revertRun(journal: FsChangeJournal, chatId: string, runId: string, restore: RestoreFn, paths?: string[], only?: (e: JournalEntry) => boolean): Promise<{ reverted: string[]; skipped: Array<{ path: string; reason: string }> }> {
  const live = journal.entries(chatId, runId).filter((e) => (e.state === 'commit' || e.state === 'intent') && (!only || only(e)))
  const files = [...new Set(live.map((e) => e.path))].filter((p) => !paths || paths.includes(p))
  const reverted: string[] = []
  const skipped: Array<{ path: string; reason: string }> = []
  for (const path of files) {
    let ok = true
    for (const e of live.filter((x) => x.path === path).reverse()) {
      try {
        await restore(path, e.created ? null : journal.blob(chatId, runId, e.seq), e.postSha256, e.state === 'intent' ? e.preSha256 : undefined)
        journal.markReverted(chatId, runId, e.seq)
      } catch (err) {
        skipped.push({ path, reason: (err as Error).message })
        ok = false
        break
      }
    }
    if (ok) reverted.push(path)
  }
  return { reverted, skipped }
}

/** The deterministic block appended to the run's saved answer: built from the journal, never from model text. */
export function filesChangedBlock(rows: FileChange[]): string {
  const lines = rows
    .filter((r) => r.changes.some((c) => c.state === 'commit'))
    .map((r) => `- ${r.path} (${r.created ? 'created, ' : ''}+${r.added} −${r.removed}, ${r.agents.join(', ')})`)
  return lines.length ? ['Files changed in this run:', ...lines].join('\n') : ''
}
