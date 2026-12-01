// The chat's bash block (spec 3.9 v2, mockup screen 6): description, isolation, exit and duration; output streams
// while it runs, then collapses to its first and last lines with "Show all"; the applied, refused and not-applied
// lines; "Undo this command" for a command that changed files (user-initiated, through the change journal).
import { useContext, useState } from 'react'
import { Undo2 } from 'lucide-react'
import type { MessageBlock } from '../../../../shared/types'
import { collapseOutput, parseShellResult, type ShellStatus } from '../../lib/shellResult'
import { ChatIdCtx } from '../layout/ChatArea'
import { IsolationChip } from './ShellPermissionDialog'
import { describeActionError } from '../../lib/actionErrors'

type SearchBlock = Extract<MessageBlock, { type: 'search' }>
const TERM = 'font-mono text-[12.5px] leading-[1.55] text-[#d4d4d4] bg-[#080808] px-2.5 py-2 whitespace-pre-wrap break-words max-h-[420px] overflow-auto'

function statusChip(s: ShellStatus, running: boolean, ms: number | null): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  const dur = ms !== null ? ` · ${(ms / 1000).toFixed(1)} s` : ''
  if (running) return { text: 'running', tone: 'muted' }
  switch (s.kind) {
    case 'exit': return { text: `exit ${s.code ?? 'signal'}${dur}`, tone: s.code === 0 ? 'ok' : 'warn' }
    case 'timeout': return { text: `timed out${dur}`, tone: 'warn' }
    case 'cancelled': return { text: 'cancelled', tone: 'muted' }
    case 'memory': return { text: 'out of memory', tone: 'warn' }
    case 'died': return { text: 'shell exited', tone: 'warn' }
    case 'job': return { text: `job ${s.id} started`, tone: 'ok' }
    case 'terminal': return { text: `terminal ${s.id} open`, tone: 'ok' }
    case 'refused': return { text: 'not run', tone: 'warn' }
    default: return { text: 'done', tone: 'muted' }
  }
}

export function ShellToolBlock({ block }: { block: SearchBlock }) {
  const [all, setAll] = useState(false)
  const [undo, setUndo] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null })
  const running = block.phase === 'searching'
  const args = block.toolArgs ?? {}
  const command = typeof args.command === 'string' ? args.command : typeof args.input === 'string' ? args.input : ''
  const description = typeof args.description === 'string' ? args.description : block.query
  const view = parseShellResult(block.formattedContent ?? '')
  const ms = block.startedAt && block.endedAt ? block.endedAt - block.startedAt : null
  // A thrown tool error (phase "error") never produced a result: show it, not "done" over an empty body.
  const errored = block.phase === 'error'
  const chip = errored ? { text: 'failed', tone: 'warn' as const } : block.shellError && !running ? { text: 'changes not applied', tone: 'warn' as const } : statusChip(view.status, running, ms)
  const failed = !running && (chip.tone === 'warn')
  const output = errored ? (block.error ?? '') : running ? (block.liveOutput ?? '') : view.status.kind === 'refused' ? view.status.reason : view.output
  const c = collapseOutput(output)
  const changed = view.applied.some((l) => !/: 0 created, 0 modified, 0 deleted$/.test(l))
  const chatId = useContext(ChatIdCtx)
  const doUndo = async (): Promise<void> => {
    if (!block.callId || !chatId) return
    setUndo({ busy: true, text: null })
    try {
      const r = await window.api.shellRevertCommand(chatId, block.callId)
      setUndo({ busy: false, text: r.skipped.length ? `Undone ${r.reverted.length}; left ${r.skipped.length} (changed since the command wrote ${r.skipped.length === 1 ? 'it' : 'them'}).` : `Undone: ${r.reverted.length} file${r.reverted.length === 1 ? '' : 's'} restored.` })
    } catch (err) {
      setUndo({ busy: false, text: describeActionError(err) })
    }
  }
  return (
    <div data-testid="shell-block" data-tool={block.toolName} className="rounded-lg overflow-hidden bg-[#141414]" style={{ border: '0.5px solid rgba(255,255,255,0.09)', ...(failed ? { borderLeft: '2px solid #e53935' } : {}) }}>
      <div className="flex flex-wrap items-center gap-2 px-2.5 py-[7px] text-xs">
        <span className="font-mono text-content-secondary">{block.toolName}</span>
        <span className="mr-auto text-content-secondary truncate">{description}</span>
        <IsolationChip isolation={block.shellIsolation ?? 'vm'} />
        <span data-testid="shell-status" className={`font-mono text-[10.5px] rounded-[5px] px-[7px] py-px ${chip.tone === 'ok' ? 'text-emerald-400' : chip.tone === 'warn' ? 'text-amber-400' : 'text-content-muted'}`}
          style={{ border: `0.5px solid ${chip.tone === 'ok' ? 'rgba(16,185,129,.4)' : chip.tone === 'warn' ? 'rgba(245,158,11,.45)' : 'rgba(255,255,255,.09)'}` }}>{chip.text}</span>
      </div>
      <div data-testid="shell-output" className={TERM} style={{ borderTop: '0.5px solid rgba(255,255,255,0.05)' }}>
        {command && <span className="text-content-muted">{block.toolName === 'pty_write' ? '⌨ ' : '$ '}{command}{'\n'}</span>}
        {view.notes.map((n) => <span key={n} className="text-content-muted">{n}{'\n'}</span>)}
        {running || all || c.hidden === 0 ? output : (<>{c.head}{'\n'}<span className="text-white/25">[… {c.hidden} lines …]</span>{'\n'}{c.tail}</>)}
        {!running && view.applied.map((l) => <span key={l} className="block text-emerald-400">{l}</span>)}
        {!running && [...view.refused, ...view.notApplied].map((l) => <span key={l} className="block text-amber-400">{l}</span>)}
      </div>
      {!running && (c.hidden > 0 || (changed && block.callId)) && (
        <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-[11.5px] text-content-muted" style={{ borderTop: '0.5px solid rgba(255,255,255,0.05)' }}>
          <span className="mr-auto">{undo.text ?? (c.hidden > 0 && !all ? 'Collapsed after it finished: first and last lines shown.' : '')}</span>
          {c.hidden > 0 && <button className="underline underline-offset-2 hover:text-content-primary" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : 'Show all'}</button>}
          {changed && block.callId && chatId && !undo.text && (
            <button data-testid="shell-undo" disabled={undo.busy} className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-content-primary disabled:opacity-40" onClick={() => void doUndo()}>
              <Undo2 className="w-3 h-3" />Undo this command
            </button>
          )}
        </div>
      )}
    </div>
  )
}
