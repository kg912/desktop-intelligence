// Multi-agent file access (specs/multi-agent-file-system-access.md 3.11 item 5): the files a run changed, from the
// change journal (FS_RUN_CHANGES), with each change's diff and a user-initiated revert (FS_REVERT_RUN) that asks first.
// Shown only when the run changed a file. Refreshes on FS_RUN_CHANGED.
import { useCallback, useEffect, useRef, useState } from 'react'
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

// ---- v3 3.8 (V5; mockup screen 4): what the run's changes did on disk, per agent, and Commit… ----
type RunPlan = NonNullable<Awaited<ReturnType<typeof window.api.runCommitPlan>>>
const NOT_SAVED_WHY: Record<string, string> = {
  'read-only-root': 'read-only folder', 'ask-before-edit-root': 'edits ask first', 'outside-write-set': "outside this step's write set",
  git: 'git internals', 'gate-denied': 'declined', 'gate-declined': 'needs approval',
}

/** Run changes · reached your folder: applied (journal) and not saved (worker views) rows; the host-side commit. */
export function RunCommitSection({ chatId, runId, goal, live, suggested, failed = [] }: {
  chatId: string; runId: string; goal: string; live: boolean
  /** R14 (H11): the planner's commit message when the task asked for a commit: the dialog opens by itself once the run ends. */
  suggested?: string
  /** Steps that failed, named in the dialog. */
  failed?: string[]
}) {
  const [plan, setPlan] = useState<RunPlan | null>(null)
  const offered = useRef(false)
  const [dialog, setDialog] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const api = typeof window === 'undefined' ? undefined : (window.api as Partial<typeof window.api> | undefined)
  const load = useCallback(() => { Promise.resolve(api?.runCommitPlan?.(chatId, runId)).then((p) => setPlan(p ?? null), () => setPlan(null)) }, [api, chatId, runId])
  useEffect(() => { load(); return api?.onFsRunChanged?.((e) => { if (e.runId === runId) load() }) }, [api, runId, load])
  const ready = !live && !!suggested && !!plan?.saved.length && !!plan.commit.ok
  useEffect(() => {
    if (!ready || offered.current) return
    offered.current = true
    setMessage(suggested!)
    setDialog(true)
  }, [ready, suggested])
  if (!plan || (!plan.saved.length && !plan.notSaved.length)) return null
  const n = plan.saved.length
  const why = live ? 'Available when the run has ended.' : plan.commit.ok ? undefined : plan.commit.text
  const doCommit = async (): Promise<void> => {
    setBusy(true)
    try { setResult(await window.api.runCommit(chatId, runId, message)); setDialog(false); load() }
    catch (err) { setResult({ ok: false, text: describeActionError(err) }) }
    finally { setBusy(false) }
  }
  return (
    <section className="mt-3 rounded-xl border-[0.5px] border-white/[0.08] bg-[#0a0a0a]" data-testid="run-commit" aria-label="Run changes">
      <div className="border-b-[0.5px] border-white/[0.08] px-[14px] py-2.5 text-[13px] font-semibold">Run changes · reached your folder</div>
      <ol className="px-[14px] py-1.5">
        {plan.saved.map((r) => (
          <li key={r.path} data-testid="run-reach-row" className="flex gap-2.5 py-0.5 font-mono text-[12px] text-[#cfcfcf]">
            <em className="not-italic w-[80px] flex-none text-emerald-400">applied</em><span className="truncate">{displayPath(r.path, '', 64).split('/').pop()} · {r.agents.join(', ')}</span>
          </li>
        ))}
        {plan.notSaved.map((r) => (
          <li key={`${r.agentId}:${r.path}`} data-testid="run-reach-row" className="flex gap-2.5 py-0.5 font-mono text-[12px] text-[#cfcfcf]">
            <em className="not-italic w-[80px] flex-none text-[#e2a93b]">not saved</em><span className="truncate">{r.path.split('/').pop()} · {r.agentId} · {NOT_SAVED_WHY[r.why] ?? r.why}</span>
          </li>
        ))}
      </ol>
      <div data-testid="run-commit-footer" className="flex items-center gap-3 border-t-[0.5px] border-white/[0.08] px-[14px] py-2 text-[12px] text-[#8a8a8a]">
        <span className="flex-1">{plan.commit.ok ? `Branch ${plan.commit.branch} · ` : ''}{n} changed file{n === 1 ? '' : 's'} · {result?.ok ? 'committed' : 'nothing committed'}</span>
        <button className={BUTTON} disabled={!!why || busy || n === 0} title={why ?? (n === 0 ? 'Nothing reached your folder, so there is nothing to commit.' : undefined)}
          onClick={() => { offered.current = true; setMessage(suggested ?? goal.split('\n')[0].trim()); setDialog(true) }}>Commit…</button>
      </div>
      {dialog && plan.commit.ok && (
        <div className="border-t-[0.5px] border-white/[0.08] px-[14px] py-2.5" role="dialog" aria-label="Commit the run's changes">
          {failed.length > 0 && <p data-testid="run-commit-failed" className="mb-1.5 text-[12px] text-[#e2a93b]">{failed.length === 1
            ? `Step ${failed[0]} failed, so its changes may be missing.`
            : `Steps ${failed.slice(0, -1).join(', ')} and ${failed.at(-1)} failed, so their changes may be missing.`}</p>}
          <p className="mb-1 text-[11px] text-[#8a8a8a]">Commit message</p>
          <textarea data-testid="run-commit-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={2}
            className="w-full resize-none rounded-lg border-[0.5px] border-white/[0.12] bg-black/30 px-2.5 py-1.5 font-mono text-[12px] text-[#e8e8e8] outline-none" />
          <p data-testid="run-commit-note" className="mt-1.5 text-[12px] text-[#cfcfcf]">Commits only the {n === 1 ? 'file' : `${n} files`} above, on <b>{plan.commit.branch}</b>. Git hooks are not run (the app does not run repository scripts on your Mac). Nothing is pushed.</p>
          <div className="mt-2 flex justify-end gap-2">
            <button className={BUTTON} onClick={() => setDialog(false)} disabled={busy}>Cancel</button>
            <button className={cn(BUTTON, 'border-[#e53935] bg-[#e53935] text-white hover:bg-[#d8322e]')} disabled={busy || !message.trim()} onClick={() => void doCommit()}>Commit {n} file{n === 1 ? '' : 's'}</button>
          </div>
        </div>
      )}
      {result && <p data-testid="run-commit-result" role="status" className={cn('px-[14px] py-2 text-[12.5px]', result.ok ? 'text-[#d8d8d8]' : 'text-[#ff8c88]')}>{result.text}</p>}
    </section>
  )
}
