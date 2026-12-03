// The shell block (specs/agent-shell-v3.md 3.8, V10–V12; mockup screens 1, 2 and 4): one component for single chat and
// multi-agent. Collapsed by default in every state; one header line like the search block (title, command preview,
// isolation, status chip, chevron); expanding animates height and opacity together (useAccordion) into separate
// Command and Output sections, each capped and scrolling inside itself; the not-saved banner sits under the output;
// "Open in pane" opens the full view (ShellPane). Consecutive successful commands fold into "Ran N commands".
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Terminal, Undo2 } from 'lucide-react'
import type { MessageBlock } from '../../../../shared/types'
import { capLines, COMMAND_LINES, groupLabel, OUTPUT_LINES, shellBlockModel, shellEdge, type ShellBlockModel } from '../../lib/shellResult'
import { useAccordion } from '../../hooks/useAccordion'
import { ChatIdCtx } from '../layout/ChatArea'
import { IsolationChip } from './ShellPermissionDialog'
import { CHIP_IN_HEADER } from './ToolCallNotification'
import { describeActionError } from '../../lib/actionErrors'

type SearchBlock = Extract<MessageBlock, { type: 'search' }>

/** The pane opener (ShellPane host, W17): absent, the block shows no "Open in pane". */
export interface ShellPaneApi { open(model: ShellBlockModel, opener: HTMLElement | null): void; isOpen: boolean }
export const ShellPaneCtx = createContext<ShellPaneApi | null>(null)
/** True inside "Ran N commands": those blocks show no success edge. */
const ShellNestedCtx = createContext(false)

const EDGE = { red: '#e53935', amber: '#e2a93b', green: 'rgba(67,207,143,0.5)' } as const
const HAIR = '0.5px solid rgba(255,255,255,0.09)'
const TONE: Record<ShellBlockModel['chip']['tone'], string> = {
  ok: 'text-emerald-400 border-emerald-900/60', err: 'text-[#ff7571] border-red-900/60', amber: 'text-amber-400 border-amber-900/60',
  run: 'text-amber-400 border-amber-900/60', muted: 'text-white/50 border-white/[0.09]',
}
const SECTION = 'flex items-center gap-2 px-2.5 py-1 text-[10.5px] uppercase tracking-[0.08em] text-white/40 bg-[#141414]'
const COPY = 'normal-case tracking-normal font-mono text-[11px] text-white/45 hover:text-white/80 hover:bg-white/[0.06] rounded px-1.5'

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return <button type="button" className={COPY} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200) }) }}>{done ? 'copied' : 'copy'}</button>
}

/** Follows the bottom while streaming unless the user has scrolled up (V12: no per-line animation). */
function useFollowBottom(dep: string, on: boolean) {
  const ref = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (el && on && pinned.current) el.scrollTop = el.scrollHeight
  }, [dep, on])
  const onScroll = () => { const el = ref.current; if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8 }
  return { ref, onScroll }
}

export function ShellBlock({ model: m, footer, initialOpen = false, persistKey }: { model: ShellBlockModel; footer?: ReactNode; initialOpen?: boolean; persistKey?: string }) {
  const acc = useAccordion(initialOpen, persistKey)
  const pane = useContext(ShellPaneCtx)
  const headerRef = useRef<HTMLButtonElement>(null)
  const cmd = capLines(m.command, COMMAND_LINES)
  const out = capLines(m.output, OUTPUT_LINES)
  const follow = useFollowBottom(m.output, m.running)
  const edgeKind = shellEdge(m, useContext(ShellNestedCtx))
  const edge = edgeKind ? EDGE[edgeKind] : 'transparent'
  const onHeader = () => {
    // With a pane already open, a collapsed block's header shows that block in the pane (mockup screen 3).
    if (pane?.isOpen && !acc.open) { pane.open(m, headerRef.current); return }
    acc.toggle()
  }
  return (
    <div data-testid="shell-block" data-state={m.state} data-edge={edgeKind ?? ''} className="mb-0 pl-2" style={{ borderLeft: `2px solid ${edge}` }}>
      <button ref={headerRef} type="button" data-testid="shell-header" aria-expanded={acc.open} onClick={onHeader}
        className="flex items-center gap-1.5 py-0 h-[13px] w-full min-w-0 text-left select-none group/sh">
        <Terminal className="w-3 h-3 flex-none text-white/35" />
        <span data-testid="shell-title" className="font-mono text-[13px] leading-none text-white/55 font-medium truncate max-w-[46%] group-hover/sh:text-white/75">{m.title}</span>
        <span data-testid="shell-preview" className="font-mono text-[12px] leading-none text-white/25 truncate min-w-0 flex-1">{m.preview}</span>
        <span className="inline-flex items-center"><IsolationChip isolation={m.isolation ?? 'vm'} /></span>
        <span data-testid="shell-status" className={`shell-chip ${CHIP_IN_HEADER} font-mono text-[11px] leading-none rounded-[5px] px-[7px] py-[3px] whitespace-nowrap border-[0.5px] ${TONE[m.chip.tone]}`}>{m.chip.text}</span>
        <ChevronRight className={`${acc.chevronClass} w-3 h-3 flex-none text-white/25`} />
      </button>
      {acc.mounted && (
        <div ref={acc.bodyRef} className={acc.bodyClass}>
          <div>
            <div className="mt-1.5 rounded-lg overflow-hidden bg-[#0f0f0f]" style={{ border: HAIR }}>
              <section data-testid="shell-command">
                <div className={SECTION}>Command<span className="flex-1" /><CopyButton text={m.command} /></div>
                <pre data-testid="shell-command-text" className="m-0 px-2.5 py-2 font-mono text-[12px] leading-[1.55] text-[#f5f5f5] whitespace-pre-wrap break-words max-h-[132px] overflow-auto"><span className="text-[#ff7571]">$ </span>{cmd.shown}</pre>
                {cmd.more > 0 && <div data-testid="shell-command-more" className="px-2.5 pb-1.5 text-[11px] text-white/35">{cmd.more} more lines</div>}
              </section>
              <section data-testid="shell-output" style={{ borderTop: HAIR }}>
                <div className={SECTION}>Output{m.output ? ` · ${m.output.split('\n').length} lines` : ''}<span className="flex-1" /><CopyButton text={m.output} /></div>
                <pre ref={follow.ref} onScroll={follow.onScroll} data-testid="shell-output-text" className="m-0 px-2.5 py-2 font-mono text-[12px] leading-[1.55] text-[#cfcfcf] bg-[#0b0b0b] whitespace-pre-wrap break-words max-h-[210px] overflow-auto">{m.running ? m.output : out.shown}</pre>
                {!m.running && out.more > 0 && (
                  <button type="button" data-testid="shell-output-more" disabled={!pane} onClick={() => pane?.open(m, headerRef.current)}
                    className="px-2.5 pb-1.5 text-[11px] text-white/45 hover:text-white/80 disabled:hover:text-white/45">{out.more} more lines, open in pane</button>
                )}
              </section>
              {m.banner.length > 0 && <div data-testid="shell-note" className="mx-2.5 my-2 rounded-lg px-2.5 py-2 text-[12px] text-[#e2a93b] bg-[#1a150a] whitespace-pre-wrap" style={{ border: '0.5px solid #5a4616' }}>{m.banner.join('\n')}</div>}
              <div className="flex items-center gap-3 px-2.5 py-1.5 text-[11.5px] text-white/40 bg-[#141414]" style={{ borderTop: HAIR }}>
                {m.cwd && <span className="font-mono truncate">cwd {m.cwd}</span>}
                <span className="flex-1" />
                {footer}
                {pane && <button type="button" data-testid="shell-open-pane" className="hover:text-white/80" onClick={() => pane.open(m, headerRef.current)}>Open in pane ↗</button>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** "Ran N commands · T s total · show" (Y23): expanding animates like a block. */
export function ShellGroup({ count, totalMs, children, persistKey }: { count: number; totalMs: number; children: ReactNode; persistKey?: string }) {
  const acc = useAccordion(false, persistKey)
  return (
    <div data-testid="shell-group">
      <button type="button" data-testid="shell-group-toggle" aria-expanded={acc.open} onClick={acc.toggle} className="flex items-center gap-1.5 py-0 select-none group/sg">
        <Terminal className="w-3 h-3 text-white/35" />
        <span data-testid="shell-group-label" className="font-mono text-[13px] leading-none text-white/45 group-hover/sg:text-white/70">{groupLabel(count, totalMs)}</span>
        <span className="font-mono text-[12px] leading-none text-white/25">{acc.open ? 'hide' : 'show'}</span>
        <ChevronRight className={`${acc.chevronClass} w-3 h-3 text-white/25`} />
      </button>
      {acc.mounted && <div ref={acc.bodyRef} className={acc.bodyClass}><div className="space-y-2 pt-2"><ShellNestedCtx.Provider value={true}>{children}</ShellNestedCtx.Provider></div></div>}
    </div>
  )
}

/** Single chat: the model from the block, plus "Undo this command" for a command that changed files (as before). */
export function ChatShellBlock({ block }: { block: SearchBlock }) {
  // Memoised per block (it recomputed on every render; specs/chat-renderer-rebuild.md 5.6).
  const model = useMemo(() => shellBlockModel({
    toolName: block.toolName, args: block.toolArgs, phase: block.phase === 'searching' ? 'running' : block.phase === 'error' ? 'error' : 'done',
    text: block.formattedContent ?? '', error: block.error, isError: block.shellError, liveOutput: block.liveOutput, isolation: block.shellIsolation,
    startedAt: block.startedAt, endedAt: block.endedAt, reachedDisk: block.shellReachedDisk,
  }), [block])
  const chatId = useContext(ChatIdCtx)
  const [undo, setUndo] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null })
  const changed = model.bracket.applied.some((l) => !/: 0 created, 0 modified, 0 deleted$/.test(l))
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
  const footer = undo.text ? <span>{undo.text}</span>
    : changed && block.callId && chatId ? (
      <button data-testid="shell-undo" disabled={undo.busy} className="inline-flex items-center gap-1 hover:text-white/80 disabled:opacity-40" onClick={() => void doUndo()}>
        <Undo2 className="w-3 h-3" />Undo this command
      </button>
    ) : null
  return <ShellBlock model={model} footer={footer} persistKey={block.id} />
}
