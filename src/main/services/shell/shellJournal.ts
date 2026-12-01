// The change journal for shell writes (specs/agent-shell-and-parity.md 3.6; X17): every change that reaches a real
// folder passes apply, so apply records it. Before anything is written: the pre-image of each modified or deleted file
// and the hash of what will be written (null for a delete), attributed to the agent (or the chat) and the call. If the
// pre-images do not fit the journal's caps, the command goes to the apply gate ("N MB of changes cannot be undone")
// and, when approved, is applied without undo. After the write: commit what was applied, abort what was not.
// "Undo this command" reverts only that call's entries, by the journal's existing rule.

import { createHash } from 'crypto'
import { rawFs } from './rawFs'
import { revertRun, type FsChangeJournal, type RestoreFn } from '../fs/FsChangeJournal'
import type { ApplyJournal } from './applyGate'
import type { ApplyResult } from './workspaceApply'
import { join } from 'path'
const fsp = rawFs.promises

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const toolOf = (callId: string): string => `bash ${callId}`

export function createApplyJournal(o: { journal: FsChangeJournal; chatId: string; runId: string; agentId: string; callId: string }): ApplyJournal {
  const seqs = new Map<string, number>()
  return {
    async before(items) {
      // Symlinks are applied but not journaled (the restore op handles regular files only): not revertible.
      const files = items.filter((i) => !i.symlink)
      const pres = await Promise.all(files.map((i) => (i.kind === 'created' ? Promise.resolve(null) : fsp.readFile(i.realPath).catch(() => null))))
      const posts = await Promise.all(files.map((i) => (i.kind === 'deleted' || !i.copyPath ? Promise.resolve(null) : fsp.readFile(i.copyPath).then(sha))))
      const cap = o.journal.capacity(o.chatId, o.runId)
      const bytes = pres.reduce((n, p) => n + (p?.length ?? 0), 0)
      if (pres.some((p) => (p?.length ?? 0) > cap.maxFileBytes) || bytes > cap.remainingBytes) {
        return { ok: false, reason: 'The changes are larger than the undo journal can hold.', undoBytes: bytes }
      }
      try {
        files.forEach((i, k) => {
          seqs.set(i.realPath, o.journal.intent({ chatId: o.chatId, runId: o.runId, agentId: o.agentId, tool: toolOf(o.callId), path: i.realPath, pre: pres[k], postSha256: posts[k], diff: '', added: 0, removed: 0 }))
        })
      } catch (e) {
        return { ok: false, reason: (e as Error).message }
      }
      return { ok: true }
    },
    after(r: ApplyResult, root: string) {
      const applied = new Set([...r.created, ...r.modified, ...r.deleted].map((p) => join(root, p)))
      for (const [real, seq] of seqs) {
        if (!real.startsWith(`${root}/`)) continue
        const e = o.journal.entries(o.chatId, o.runId).find((x) => x.seq === seq)
        if (applied.has(real)) o.journal.commit(o.chatId, o.runId, seq, e?.postSha256 ?? null)
        else o.journal.abort(o.chatId, o.runId, seq)
        seqs.delete(real)
      }
    },
  }
}

/** "Undo this command": only that call's changes, newest first per file, only where a file is still what it wrote. */
export const revertShellCall = (journal: FsChangeJournal, chatId: string, runId: string, callId: string, restore: RestoreFn) =>
  revertRun(journal, chatId, runId, restore, undefined, (e) => e.tool === toolOf(callId))
