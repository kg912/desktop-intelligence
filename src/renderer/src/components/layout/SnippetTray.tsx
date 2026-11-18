import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { contextUsageSignal } from '../../store/runtimeSignals'
import { estimateTokens, type SnippetAttachment } from '../../../../shared/snippets'

const PREVIEW_LINES = 6
const PREVIEW_COLS = 34
/** The preview modal shows at most this much; the full text is still sent. */
export const MODAL_PREVIEW_MAX = 20_000

export const fmtTokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/**
 * One pasted-text card (spec §6, mockup "snip"): fixed size, faded monospace preview of the first lines,
 * PASTED label, line count and approximate tokens. Rendered once per snippet (memo) and never measured.
 * The remove control is always visible (no hover-only controls) and at least 24 px.
 */
export const SnippetCard = memo(function SnippetCard({
  snippet, label, warn = false, onOpen, onRemove,
}: {
  snippet: SnippetAttachment
  label: string
  warn?: boolean
  onOpen: (id: string) => void
  onRemove?: (id: string) => void
}) {
  const preview = snippet.text.split('\n', PREVIEW_LINES).map((l) => l.slice(0, PREVIEW_COLS)).join('\n')
  return (
    <div
      data-snippet-card=""
      role="button"
      tabIndex={0}
      title={`${label} — click to preview`}
      aria-label={`${label}, ${snippet.lines.toLocaleString()} lines`}
      onClick={() => onOpen(snippet.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(snippet.id) } }}
      className={`ib-snip relative flex-none h-[100px] rounded-[10px] bg-[#101010] border overflow-hidden cursor-pointer text-left
                  focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-700/60
                  ${warn ? 'border-amber-500/45' : 'border-white/10 hover:border-white/20'}`}
    >
      <pre className="ib-snip-pv m-0 h-[70px] overflow-hidden whitespace-pre px-[9px] py-2 font-mono text-[8.5px] leading-[1.45] text-white/40">{preview}</pre>
      {warn && (
        <span className="absolute top-1.5 left-[7px] rounded-[3px] border border-amber-500/35 bg-[#1c1408] px-[5px] font-mono text-[9px] text-amber-500 whitespace-nowrap">
          exceeds context
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          title="Remove"
          onClick={(e) => { e.stopPropagation(); onRemove(snippet.id) }}
          className="absolute top-0.5 right-0.5 w-6 h-6 flex items-center justify-center rounded-full
                     text-white/50 hover:text-white/90 focus:outline-none focus-visible:text-white"
        >
          <span className="w-4 h-4 flex items-center justify-center rounded-full bg-black/65 border border-white/15">
            <X className="w-2.5 h-2.5" />
          </span>
        </button>
      )}
      <div className="ib-snip-ft absolute inset-x-0 bottom-0 flex items-center justify-between gap-1.5 px-2 pt-1.5 pb-[5px] font-mono text-[9px] text-white/40 whitespace-nowrap">
        <span className="rounded-[3px] bg-white/[0.07] px-[5px] tracking-[0.04em] text-white/55">PASTED</span>
        <span className="truncate">{snippet.lines.toLocaleString()} ln · ~{fmtTokens(estimateTokens(snippet.chars))} tok</span>
      </div>
    </div>
  )
})

/**
 * Snippet cards of the draft, in the composer's top tray (left of attachment badges). Reads only the
 * context-usage signal, for the amber "exceeds context" warning; never the text signal.
 */
export function DraftSnippetCards({ snippets, onOpen, onRemove }: {
  snippets: SnippetAttachment[]
  onOpen: (id: string) => void
  onRemove: (id: string) => void
}) {
  const { used, total } = contextUsageSignal.value
  const remaining = total > 0 ? total - used : Infinity
  return (
    <>
      {snippets.map((s, i) => (
        <SnippetCard key={s.id} snippet={s} label={`Pasted text #${i + 1}`} warn={estimateTokens(s.chars) > remaining} onOpen={onOpen} onRemove={onRemove} />
      ))}
    </>
  )
}

/** Full preview of one snippet: rendered only while open, capped at 20,000 chars, scrolls inside. */
export function SnippetPreviewModal({ snippet, title, onClose, onInsert }: {
  snippet: SnippetAttachment
  title: string
  onClose: () => void
  onInsert?: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const shown = snippet.text.length > MODAL_PREVIEW_MAX
    ? snippet.text.slice(0, MODAL_PREVIEW_MAX) + '\n\n… preview truncated, the full text is sent …'
    : snippet.text
  const btn = (children: ReactNode, onClick: () => void, primary = false, ref?: React.Ref<HTMLButtonElement>) => (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      className={primary
        ? 'px-3 py-1 rounded-md text-[11px] font-medium bg-accent-700 hover:bg-accent-600 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60'
        : 'px-3 py-1 rounded-md text-[11px] font-medium border border-white/10 bg-white/[0.03] text-content-secondary hover:text-content-primary hover:border-accent-800/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-700/60'}
    >{children}</button>
  )
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-snippet-modal=""
        className="flex flex-col overflow-hidden rounded-[14px] border border-white/10 bg-[#121212] shadow-[0_24px_70px_rgba(0,0,0,0.7)]"
        style={{ width: 'min(720px, calc(100vw - 32px))', maxHeight: '80vh' }}
      >
        <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-4 py-3">
          <b className="text-[13px] font-semibold text-content-primary">{title}</b>
          <span className="font-mono text-[10px] text-content-muted truncate">
            {snippet.lines.toLocaleString()} lines · {snippet.chars.toLocaleString()} chars · ~{fmtTokens(estimateTokens(snippet.chars))} tokens (approx.)
          </span>
        </div>
        <pre className="selectable m-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-4 py-3.5 font-mono text-[11.5px] leading-[1.6] text-white/60">{shown}</pre>
        <div className="flex justify-end gap-2 border-t border-white/[0.07] px-4 py-2.5">
          {onInsert && btn('Insert inline', onInsert)}
          {btn(copied ? 'Copied' : 'Copy', () => { navigator.clipboard?.writeText(snippet.text).then(() => setCopied(true), () => {}) })}
          {btn('Close', onClose, true, closeRef)}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Snippets on a sent user message: collapsed cards, click to expand in the preview modal. */
export function MessageSnippets({ snippets }: { snippets: SnippetAttachment[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const idx = snippets.findIndex((s) => s.id === open)
  return (
    <div className="flex flex-wrap justify-end gap-1.5 mb-2">
      {snippets.map((s, i) => <SnippetCard key={s.id} snippet={s} label={`Pasted text #${i + 1}`} onOpen={setOpen} />)}
      {idx >= 0 && <SnippetPreviewModal snippet={snippets[idx]} title={`Pasted text #${idx + 1}`} onClose={() => setOpen(null)} />}
    </div>
  )
}
