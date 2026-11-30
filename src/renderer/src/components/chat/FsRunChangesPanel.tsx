// Multi-agent file access (specs/multi-agent-file-system-access.md 3.11 item 5): the files a run changed, from the
// change journal (FS_RUN_CHANGES), with each change's diff and a user-initiated revert (FS_REVERT_RUN) that asks first.
// Shown only when the run changed a file. Refreshes on FS_RUN_CHANGED.
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, FilePen, Undo2 } from 'lucide-react'
import { displayPath, REVERT_CHANGED_AFTER, type FsFileChange } from '../../../../shared/fsAccess'
import { describeActionError } from '../../lib/actionErrors'
import { cn } from '../../lib/utils'
import { Chip } from './ClaimsDrawer'
import { DiffView } from './DiffView'

const BUTTON = 'inline-flex items-center gap-1.5 rounded-lg border-[0.5px] border-white/[0.16] bg-[#141414] px-3 py-[7px] text-[12px] font-medium text-[#d8d8d8] hover:border-[#e53935]/60 disabled:cursor-not-allowed disabled:opacity-40'
const WHY: Record<string, string> = { [REVERT_CHANGED_AFTER]: 'changed after this run edited it' }

function resultLine(reverted: number, skipped: Array<{ reason: string }>): string {
  if (!skipped.length) return `Reverted ${reverted}.`
  const reasons = [...new Set(skipped.map((s) => WHY[s.reason] ?? s.reason.replace(/\.$/, '')))]
  return `Reverted ${reverted}, left ${skipped.length}: ${reasons.join('; ')}.`
}

/** Single chat (agent shell, U22): the chat's "Changes made by commands", from its own journal entries. */
const COMMANDS_JOURNAL = 'commands'

export function FsRunChangesPanel({ runId, live, chatId }: { runId: string; live: boolean; chatId?: string }) {
  const [rows, setRows] = useState<FsFileChange[]>([])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState<FsFileChange[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Without the journal IPC (galleries, demos), there is nothing to show.
  const api = typeof window === 'undefined' ? undefined : (window.api as Partial<typeof window.api> | undefined)
  const load = useCallback(() => {
    const p = chatId ? api?.shellChatChanges?.(chatId) : api?.fsRunChanges?.(runId)
    p?.then((r) => setRows(Array.isArray(r) ? r : []), () => setRows([]))
  }, [api, runId, chatId])
  useEffect(() => {
    load()
    return api?.onFsRunChanged?.((e) => {
      if (e.runId === (chatId ? COMMANDS_JOURNAL : runId)) load()
    })
  }, [api, runId, chatId, load])

  if (!rows.length) return null
  const revertable = rows.filter((r) => !r.reverted)
  const toggle = (path: string): void => setOpen((o) => { const n = new Set(o); if (n.has(path)) n.delete(path); else n.add(path); return n })
  const doRevert = async (targets: FsFileChange[]): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const all = targets.length === revertable.length && targets.length > 1
      const paths = all ? undefined : targets.map((t) => t.path)
      const r = chatId ? await window.api.shellRevertChat(chatId, paths) : await window.api.fsRevertRun(runId, paths)
      setResult(resultLine(r.reverted.length, r.skipped))
      setConfirm(null)
      load()
    } catch (err) {
      setError(describeActionError(err))
    } finally {
      setBusy(false)
    }
  }
  const waitTitle = live ? 'Available when the run has ended.' : undefined

  return (
    <section className="mt-3 rounded-xl border-[0.5px] border-white/[0.08] bg-[#0a0a0a]" data-testid="fs-run-changes" aria-label="Files changed">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-[0.5px] border-white/[0.08] px-[14px] py-2.5">
        <span className="flex items-center gap-2 text-[13px] font-semibold" data-testid="fs-run-changes-title">
          <FilePen className="h-3.5 w-3.5 text-[#e53935]" aria-hidden />
          {chatId ? 'Changes made by commands' : 'Files changed'} · {rows.length}
        </span>
        {revertable.length > 0 && (
          <button className={BUTTON} disabled={live || busy} title={waitTitle} onClick={() => setConfirm(revertable)}>
            <Undo2 className="h-3.5 w-3.5" aria-hidden />{chatId ? 'Undo all' : 'Revert all'}
          </button>
        )}
      </div>

      {confirm && (
        <div className="border-b-[0.5px] border-white/[0.08] bg-[#e53935]/[0.05] px-[14px] py-2.5 text-[12.5px] text-[#d8d8d8]" data-testid="fs-revert-confirm" role="alertdialog" aria-label="Confirm revert">
          <ul className="space-y-0.5 font-mono text-[12px]">
            {confirm.map((r) => (
              <li key={r.path}>{r.created ? `Remove ${r.path} (${chatId ? 'a command' : 'this run'} created it).` : `Restore ${r.path} to what it was before ${chatId ? 'the commands changed it' : 'this run'}.`}</li>
            ))}
          </ul>
          <p className="mt-1.5 text-[12px] text-[#8a8a8a]">A file changed since {chatId ? 'a command wrote' : 'this run edited'} it is left as it is.</p>
          <div className="mt-2 flex gap-2">
            <button className={BUTTON} onClick={() => setConfirm(null)} disabled={busy}>Cancel</button>
            <button className={cn(BUTTON, 'border-[#e53935] bg-[#e53935] text-white hover:bg-[#d8322e]')} onClick={() => void doRevert(confirm)} disabled={busy}>Revert</button>
          </div>
        </div>
      )}

      <ol>
        {rows.map((r) => (
          <li key={r.path} data-testid="fs-change-row" className="border-b-[0.5px] border-white/[0.06] px-[14px] py-2 last:border-b-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <button aria-label={`Show the changes to ${r.path}`} aria-expanded={open.has(r.path)} onClick={() => toggle(r.path)} className="text-[#8a8a8a] hover:text-white">
                <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open.has(r.path) && 'rotate-180')} />
              </button>
              <span data-testid="fs-change-path" title={r.path} className="min-w-[180px] flex-1 truncate font-mono text-[12.5px] text-[#e8e8e8]">{displayPath(r.path, '', 64)}</span>
              {r.created && <Chip>created</Chip>}
              {r.reverted && <Chip tone="warn">reverted</Chip>}
              <span data-testid="fs-change-counts" className="font-mono text-[12px]"><span className="text-green-300">+{r.added}</span> <span className="text-red-300">−{r.removed}</span></span>
              <span className="flex gap-1">{r.agents.map((a) => <Chip key={a} testId="fs-change-agent">{a}</Chip>)}</span>
              {!r.reverted && (
                <button className={BUTTON} disabled={live || busy} title={waitTitle} onClick={() => setConfirm([r])}>Revert file</button>
              )}
            </div>
            {open.has(r.path) && (
              <div className="ml-6 mt-2 flex flex-col gap-2">
                {r.changes.map((c) => (
                  <div key={c.seq}>
                    <p className="mb-1 font-mono text-[11px] text-[#8a8a8a]">change {c.seq} · {c.agentId}{c.state === 'reverted' ? ' · reverted' : ''}</p>
                    <DiffView diff={c.diff} />
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      {(result || error) && (
        <p data-testid="fs-revert-result" role="status" className={cn('px-[14px] py-2 text-[12.5px]', error ? 'text-[#ff8c88]' : 'text-[#d8d8d8]')}>{error ?? result}</p>
      )}
    </section>
  )
}
