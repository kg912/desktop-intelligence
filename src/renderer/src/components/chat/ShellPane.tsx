// The shell pane (specs/agent-shell-v3.md 3.8, V11, V12; mockup screen 3): one right-hand drawer for every shell block,
// built like ClaimsDrawer (fixed, overlay, nothing reflows), mounted once above the chat and the agent focus view.
// Title, meta, the full command, All / stdout / stderr (the two are one stream: commands run with 2>&1), line numbers,
// find, wrap, the not-saved note and the per-file "Written to your folder" list from reachedDisk. Esc closes and focus
// returns to the block that opened it. Output over 2,000 lines is windowed. Slides 16 px and fades (180 ms in,
// 140 ms out; 0 under reduced motion).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { PathOutcome } from '../../../../shared/shellView'
import type { ShellBlockModel } from '../../lib/shellResult'
import { motionDurations } from '../../hooks/useAccordion'
import { ShellPaneCtx } from './ShellBlock'
import { coveredAbove, layerProps } from './zLayers'

const HAIR = '0.5px solid rgba(255,255,255,0.08)'
const MERGED = 'Commands run with stderr merged into stdout (2>&1), so the two cannot be told apart.'
const ROW_PX = 19
const WINDOW_OVER = 2000

const WHY: Record<string, string> = {
  'read-only-root': 'read-only folder', 'ask-before-edit-root': 'edits ask first', 'outside-write-set': "outside this step's write set",
  'guest-only': 'stays in the sandbox', git: 'git internals', 'gate-denied': 'you declined', 'gate-declined': 'needs your approval',
}
const fileRow = (p: PathOutcome): { label: string; ok: boolean; detail: string } =>
  p.outcome === 'saved' ? { label: 'applied', ok: true, detail: p.kind } : { label: 'not applied', ok: false, detail: WHY[p.why] ?? p.why }

function Highlight({ text, find }: { text: string; find: string }) {
  if (!find) return <>{text}</>
  const parts = text.split(find)
  return <>{parts.map((p, i) => <span key={i}>{p}{i < parts.length - 1 && <mark className="bg-amber-500/40 text-inherit rounded-sm">{find}</mark>}</span>)}</>
}

export function ShellPane({ model: m, onClose, closing }: { model: ShellBlockModel; onClose: () => void; closing: boolean }) {
  const [find, setFind] = useState('')
  const [wrap, setWrap] = useState(true)
  const [scrollTop, setScrollTop] = useState(0)
  const root = useRef<HTMLElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const all = useMemo(() => m.output.split('\n'), [m.output])
  const windowed = all.length > WINDOW_OVER
  const matches = useMemo(() => (find ? m.output.split(find).length - 1 : 0), [find, m.output])
  const view = scroller.current?.clientHeight || 600
  const first = windowed ? Math.max(0, Math.floor(scrollTop / ROW_PX) - 20) : 0
  const last = windowed ? Math.min(all.length, first + Math.ceil(view / ROW_PX) + 40) : all.length

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || coveredAbove('shellPane')) return
      e.preventDefault(); e.stopPropagation(); onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  useEffect(() => { root.current?.focus() }, [m])

  const files = (m.reachedDisk ?? []).flatMap((r) => r.paths)
  return (
    <aside ref={root} tabIndex={-1} data-testid="shell-pane" role="dialog" aria-label={m.title} {...layerProps('shellPane')}
      className={`${closing ? 'shell-pane-out' : 'shell-pane-in'} fixed bottom-4 right-4 top-4 flex w-[520px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl bg-[#0f0f0f] text-[#f5f5f5] outline-none shadow-[0_20px_60px_rgba(0,0,0,0.6)]`}
      style={{ ...layerProps('shellPane').style, border: HAIR }}>
      <div className="flex items-center gap-2.5 px-3.5 py-3" style={{ borderBottom: HAIR }}>
        <b data-testid="shell-pane-title" className="flex-1 truncate font-medium text-[13px]">{m.title}</b>
        <button type="button" aria-label="Close" className="text-white/50 hover:text-white" onClick={onClose}><X className="w-4 h-4" /></button>
      </div>
      <div data-testid="shell-pane-meta" className="grid grid-cols-4 text-[11px] text-white/45" style={{ borderBottom: HAIR }}>
        {[['Isolation', m.isolation === 'seatbelt' ? 'This Mac' : 'microVM'], ['Exit', m.exitCode === null ? '—' : String(m.exitCode)], ['Time', m.durationMs === null ? '—' : `${(m.durationMs / 1000).toFixed(1)} s`], ['Status', m.chip.text]].map(([k, v]) => (
          <div key={k} className="px-3.5 py-2">{k}<b className="block mt-0.5 font-mono text-[12px] font-normal text-[#cfcfcf]">{v}</b></div>
        ))}
      </div>
      <div ref={scroller} className="flex-1 overflow-auto" onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}>
        <pre data-testid="shell-pane-command" className="m-0 px-3.5 py-2.5 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap break-words"><span className="text-[#ff7571]">$ </span>{m.command}</pre>
        <div className="flex items-center gap-1 px-2.5 py-1.5 bg-[#141414]" style={{ borderTop: HAIR, borderBottom: HAIR }} role="tablist">
          <button type="button" role="tab" aria-selected="true" className="font-mono text-[12px] px-2.5 py-0.5 rounded-md bg-white/[0.08]">All</button>
          {['stdout', 'stderr'].map((t) => <button key={t} type="button" role="tab" aria-selected="false" disabled title={MERGED} className="font-mono text-[12px] px-2.5 py-0.5 rounded-md text-white/25 cursor-not-allowed">{t}</button>)}
          <span className="flex-1" />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" className="w-28 bg-black/30 rounded px-2 py-0.5 text-[12px] font-mono outline-none" style={{ border: HAIR }} />
          {find && <span data-testid="shell-pane-find-count" className="text-[11px] text-white/45">{matches} match{matches === 1 ? '' : 'es'}</span>}
          <button type="button" aria-pressed={wrap} onClick={() => setWrap((w) => !w)} className={`font-mono text-[12px] px-2 py-0.5 rounded-md ${wrap ? 'bg-white/[0.08]' : 'text-white/45'}`}>Wrap</button>
        </div>
        <div data-testid="shell-pane-lines" data-total={all.length} className="font-mono text-[12px] leading-[19px] py-1" style={windowed ? { height: all.length * ROW_PX, position: 'relative' } : undefined}>
          <div style={windowed ? { position: 'absolute', top: first * ROW_PX, left: 0, right: 0 } : undefined}>
            {all.slice(first, last).map((line, k) => (
              <div key={first + k} data-testid="shell-pane-line" className="grid grid-cols-[44px_1fr]" style={windowed ? { height: ROW_PX } : undefined}>
                <i className="not-italic text-right pr-2.5 text-white/25 select-none">{first + k + 1}</i>
                <span className={`text-[#cfcfcf] ${wrap && !windowed ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}`}><Highlight text={line} find={find} /></span>
              </div>
            ))}
          </div>
        </div>
        {m.banner.length > 0 && <div data-testid="shell-pane-note" className="mx-3.5 my-2 rounded-lg px-2.5 py-2 text-[12px] text-[#e2a93b] bg-[#1a150a] whitespace-pre-wrap" style={{ border: '0.5px solid #5a4616' }}>{m.banner.join('\n')}</div>}
        {files.length > 0 && (
          <div className="px-3.5 pb-3 pt-1">
            <div className="text-[10.5px] uppercase tracking-[0.08em] text-white/40 py-1.5">Written to your folder</div>
            {files.map((p) => {
              const r = fileRow(p)
              return (
                <div key={p.path} data-testid="shell-pane-file" className="flex gap-2.5 font-mono text-[12px] py-0.5 text-[#cfcfcf]">
                  <em className={`not-italic w-[92px] flex-none ${r.ok ? 'text-emerald-400' : 'text-[#e2a93b]'}`}>{r.label}</em>
                  <span className="truncate">{p.path} · {r.detail}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  )
}

/** One pane for every shell block below it (the chat and the agent focus view). */
export function ShellPaneHost({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<{ model: ShellBlockModel; opener: HTMLElement | null } | null>(null)
  const [closing, setClosing] = useState(false)
  const open = useCallback((model: ShellBlockModel, opener: HTMLElement | null) => { setClosing(false); setShown({ model, opener }) }, [])
  const close = useCallback(() => {
    const opener = shown?.opener
    const done = () => { setShown(null); setClosing(false); if (opener?.isConnected) opener.focus() }
    const ms = motionDurations().paneOutMs
    if (ms === 0) { done(); return }
    setClosing(true)
    setTimeout(done, ms)
  }, [shown])
  const api = useMemo(() => ({ open, isOpen: !!shown && !closing }), [open, shown, closing])
  return (
    <ShellPaneCtx.Provider value={api}>
      {children}
      {shown && <ShellPane model={shown.model} onClose={close} closing={closing} />}
    </ShellPaneCtx.Provider>
  )
}
