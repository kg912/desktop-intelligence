/**
 * MessageBubble
 *
 * User  → right-aligned, subtle dark red/burgundy tint
 * AI    → left-aligned, transparent bg, full markdown + LaTeX + stats bar
 */

import { isRunAnswer } from '../../lib/claimsView'
import { useState, useEffect, useLayoutEffect, useRef, useMemo, memo } from 'react'
import { prefersReducedMotion, useMotionBody } from '../../hooks/useAccordion'
import { Paperclip } from 'lucide-react'
import { SkillPills } from './SkillPills'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ClaimLinkedMarkdown } from './ClaimLinks'
import { StatsBar } from './StatsBar'
import { CopyMessageButton } from './CopyMessageButton'
import { messageCopyText } from '../../lib/markdownUtils'
import { ToolCallNotification, ResultRows, ProviderChip, SearchSynthesis, SearchDetailToggle, CHIP_IN_HEADER } from './ToolCallNotification'
import { MessageRows } from './ChatRows'
import { ChevronIcon } from './ChevronIcon'
import { cn } from '../../lib/utils'
import type { GenerationStats, MessageBlock, WireMessage } from '../../../../shared/types'
import { isSnippet, type SnippetAttachment } from '../../../../shared/snippets'
import { MessageSnippets } from '../layout/SnippetTray'

// ── Attachment display metadata (subset of ProcessedAttachment) ──
export type MessageAttachment =
  | { name: string; type: 'image' | 'document' }
  /** A large paste, stored whole on the message (shared/snippets.ts); its text is not in content. */
  | SnippetAttachment

// ── Message shape used by useChat ────────────────────────────────
export interface Message {
  id:          string
  /**
   * 'user' | 'assistant' — normal chat turns.
   * 'divider' — not a real message; renders a mode-switch label bar.
   *             Filtered out before building the LM Studio wire payload.
   */
  role:        'user' | 'assistant' | 'divider'
  content:     string
  stats:       GenerationStats | null
  isThinking:  boolean   // true before first token
  isStreaming:  boolean   // true while tokens are flowing
  isSearching:  boolean  // true while web search is in-flight
  error:       string | null
  /** Files attached to this message — shown as pills above the bubble */
  attachments?: MessageAttachment[]
  toolCall?: { query: string; results: Array<{ title: string; url: string }>; formattedContent?: string } | null
  liveToolCall?: { phase: 'searching' | 'done' | 'error'; query: string; results?: Array<{ title: string; url: string }>; formattedContent?: string; error?: string } | null
  /** v2.1 append-only block list — when present, blocks drive rendering instead of flat fields */
  blocks?: MessageBlock[]
  /** Agent turns (specs/agent-harness-reliability.md H2): the turn's calls and results as sent, replayed next turn */
  transcript?: WireMessage[]
}

// ── User bubble ──────────────────────────────────────────────────
function UserBubble({ content, attachments }: { content: string; attachments?: MessageAttachment[] }) {
  const files = attachments?.filter((a): a is Exclude<MessageAttachment, SnippetAttachment> => !isSnippet(a)) ?? []
  const snippets = attachments?.filter(isSnippet) ?? []
  return (
    <div className="flex justify-end">
      <div className="max-w-[72%]">
        {/* Pasted-text cards — collapsed, click to expand (the text is not in content) */}
        {snippets.length > 0 && <MessageSnippets snippets={snippets} />}
        {/* /skill-name commands, pilled like attachments (SKILLS spec §05 "Slash commands") */}
        <SkillPills content={content} />
        {/* Attachment pills — rendered above the text bubble */}
        {files.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2 justify-end">
            {files.map((a) => (
              <div
                key={a.name}
                className="bg-red-950/40 text-red-400 text-xs px-2 py-1 rounded-md flex items-center gap-1.5"
              >
                <Paperclip className="w-3 h-3 flex-shrink-0" />
                <span className="truncate max-w-[160px]">{a.name}</span>
              </div>
            ))}
          </div>
        )}
        {content.trim() && (
          <div
            className="px-4 py-3 rounded-2xl rounded-tr-sm selectable
                       text-[0.9375rem] leading-relaxed text-content-primary"
            style={{
              background: 'rgb(71 71 71 / 22%)',
            }}
          >
            <MarkdownRenderer content={content} variant="user" />
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * WorkingIndicator
 *
 * Shown when the model is active but hasn't emitted the first visible
 * token yet — covers: initial thinking wait, post-tool-call processing.
 *
 * Uses a CSS text shimmer (background-clip: text on a moving gradient).
 * No Framer Motion — pure CSS animation, zero rAF overhead.
 * No cursor or trailing element — just the word "Working" with the shimmer.
 */
export function WorkingIndicator() {
  return (
    <div className="py-0.5">
      <span
        className="shimmer-text font-mono text-[13px] tracking-wide"
        style={{ fontFamily: "'SF Mono', 'Fira Code', ui-monospace, monospace" }}
      >
        Working
      </span>
    </div>
  )
}

/**
 * ThinkingAccordion (specs/chat-renderer-rebuild.md 5.5)
 *
 * isStreaming=true  → inline shimmer "Reasoning" header + the thought in a 96 px viewport pinned to its bottom
 * isStreaming=false → "Thought for Xs" (from the block's startedAt/endedAt; "Thought Process" without them), toggleable
 *
 * No ResizeObserver and no measurement state: collapsed content is not in the DOM, the open body is capped by CSS
 * (max-height 330, scrolls inside), and the only layout reads are one per streaming update (pin, viewport height)
 * and one when the body opens or closes (the 200 ms height animation and whether it scrolls).
 */
const THINK_MAX = 330
export function ThinkingAccordion({
  content,
  isStreaming,
  className,
  expanded,
  onToggle,
  scrollable,
  onScrollableChange,
  startedAt,
  endedAt,
}: {
  content: string
  isStreaming?: boolean
  className?: string
  expanded?: boolean
  onToggle?: () => void
  /** Whether the open body scrolls (taller than its cap); controlled by the list's store so a remount keeps it. */
  scrollable?: boolean
  onScrollableChange?: (scrollable: boolean) => void
  /** When the block opened and closed (ms); the label is their difference. */
  startedAt?: number
  endedAt?: number
}) {
  const [localOpen, setLocalOpen] = useState(false)
  const open = expanded !== undefined ? expanded : localOpen
  const [localScrollable, setLocalScrollable] = useState(false)
  const isScrollable = scrollable ?? localScrollable
  const seconds = startedAt !== undefined && endedAt !== undefined ? Math.round((endedAt - startedAt) / 1000) : 0
  const hasThoughtDuration = seconds > 0
  const label = hasThoughtDuration ? `Thought for ${seconds}s` : 'Thought Process'

  const shown = !!isStreaming || open
  // The body stays mounted through the close animation, then leaves the DOM.
  const [mounted, setMounted] = useState(shown)
  if (shown && !mounted) setMounted(true)
  const bodyRef    = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const fadeRef    = useRef<HTMLDivElement>(null)
  const [shadows, setShadows] = useState({ top: false, bottom: true })

  const handleToggle = () => {
    if (onToggle) onToggle()
    else setLocalOpen(v => !v)
  }

  // Streaming: the viewport follows the content (20–96 px, its height transitions as before) and pins to the bottom.
  useLayoutEffect(() => {
    const el = bodyRef.current, inner = contentRef.current
    if (!isStreaming || !el || !inner) return
    const natural = Math.ceil(inner.getBoundingClientRect().height)
    el.style.height = `${Math.max(20, Math.min(96, natural))}px`
    el.scrollTop = el.scrollHeight
    if (fadeRef.current) fadeRef.current.style.display = natural >= 96 ? '' : 'none'
  }, [content, isStreaming])

  // Open and close: one measurement, a 200 ms height (and 150 ms opacity) animation, then the height is CSS's again.
  const wasShown = useRef(shown)
  const wasStreaming = useRef(!!isStreaming)
  useLayoutEffect(() => {
    const el = bodyRef.current, inner = contentRef.current
    const prevShown = wasShown.current, prevStreaming = wasStreaming.current
    wasShown.current = shown
    wasStreaming.current = !!isStreaming
    if (!el || !inner) return
    if (!isStreaming && open && (!prevShown || prevStreaming)) {
      const natural = Math.ceil(inner.getBoundingClientRect().height) - (isScrollable ? 12 : 0)
      const scrolls = natural > THINK_MAX - 12
      if (scrolls !== isScrollable) { setLocalScrollable(scrolls); onScrollableChange?.(scrolls) }
      setShadows({ top: false, bottom: true })
      const to = scrolls ? THINK_MAX : Math.max(20, natural)
      const from = prevStreaming ? el.getBoundingClientRect().height : 0
      el.style.height = ''
      if (!prefersReducedMotion() && typeof el.animate === 'function') {
        el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 200, easing: 'ease-out' })
        if (!prevStreaming) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' })
      }
    } else if (prevShown && !shown) {
      const from = el.getBoundingClientRect().height
      if (prefersReducedMotion() || typeof el.animate !== 'function') { setMounted(false); return }
      el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-out', fill: 'forwards' })
      const anim = el.animate([{ height: `${from}px` }, { height: '0px' }], { duration: 200, easing: 'ease-out', fill: 'forwards' })
      anim.onfinish = () => setMounted(false)
    }
  }, [shown, open, isStreaming]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget
    const top = scrollTop > 2, bottom = scrollTop + clientHeight < scrollHeight - 2
    if (top !== shadows.top || bottom !== shadows.bottom) setShadows({ top, bottom })
  }

  return (
    <div className={cn('mb-2', className)}>
      <button
        disabled={isStreaming}
        onClick={handleToggle}
        className={cn(
          // No overflow-hidden here: the labels are leading-none (13 px box) and glyphs reach past it, so a clip
          // on this button cut them. The streaming label truncates on its own.
          "flex items-center gap-2 mb-0 py-0 text-left select-none transition-colors duration-100 min-w-0",
          isStreaming ? "cursor-default" : "cursor-pointer group/tp"
        )}
      >
        {isStreaming ? (
          <span
            className="shimmer-text font-mono text-[13px] leading-none font-medium text-white/45 tracking-[0.03em] select-none truncate py-[3px] -my-[3px]"
            style={{ fontFamily: "'SF Mono', 'Fira Code', ui-monospace, monospace" }}
          >
            Reasoning
          </span>
        ) : (
          <>
            <span className={`font-mono text-[13px] tracking-[0.03em] ${!hasThoughtDuration ? 'capitalize' : ''} text-white/40 group-hover/tp:text-white/60 transition-colors duration-100 leading-none`}>
              {label}
            </span>
            <ChevronIcon open={open} className="text-white/35 group-hover/tp:text-white/55 transition-colors duration-150" />
          </>
        )}
      </button>

      <div className="relative mt-1">
        {mounted && isStreaming && (
          <div
            ref={fadeRef}
            className="pointer-events-none absolute top-0 left-0 right-0 h-6 z-10"
            style={{ display: 'none', background: 'linear-gradient(to bottom, #0f0f0f, transparent)' }}
          />
        )}
        {mounted && !isStreaming && open && isScrollable && (
          <>
            {/* Top scroll shadow */}
            <div
              className="pointer-events-none absolute top-0 left-0 right-0 h-12 z-10 transition-opacity duration-150"
              style={{ background: 'linear-gradient(to bottom, #0f0f0f, transparent)', opacity: shadows.top ? 1 : 0 }}
            />
            {/* Bottom scroll shadow */}
            <div
              className="pointer-events-none absolute left-0 right-0 h-8 z-10 transition-opacity duration-150"
              style={{ bottom: -2, background: 'linear-gradient(to top, #0f0f0f, transparent)', opacity: shadows.bottom ? 1 : 0 }}
            />
          </>
        )}
        {mounted && (
          <div
            ref={bodyRef}
            onScroll={isStreaming ? undefined : handleScroll}
            className="font-mono text-[11px] text-white/30 leading-relaxed scrollbar-none"
            style={isStreaming
              ? { maxHeight: 96, minHeight: 20, overflow: 'hidden', transition: 'height 200ms ease-out' }
              : { maxHeight: THINK_MAX, minHeight: shown ? 20 : 0, overflowY: shown ? 'auto' : 'hidden', overflowX: 'hidden' }}
          >
            <div
              ref={contentRef}
              className={cn(
                "whitespace-pre-wrap pt-[6px] selectable",
                (isStreaming || !isScrollable) ? "pb-0" : "pb-3"
              )}
            >
              {content}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── StockChartBlock ───────────────────────────────────────────────
/** bare: no bottom margin (a chat row; the next row carries it as its gap). */
export function StockChartBlock({
  symbol,
  fileUri,
  phase,
  error,
  bare = false,
}: {
  symbol:  string
  fileUri: string
  phase:   'loading' | 'ready' | 'error'
  error?:  string
  bare?:   boolean
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  // The iframe mounts within one viewport of view and unmounts beyond three; the 380 px box stays (5.6).
  const [frameOn, setFrameOn] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const el = boxRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const near = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setFrameOn(true) }, { rootMargin: '100% 0px' })
    const far = new IntersectionObserver((e) => { if (e.every((x) => !x.isIntersecting)) setFrameOn(false) }, { rootMargin: '300% 0px' })
    near.observe(el)
    far.observe(el)
    return () => { near.disconnect(); far.disconnect() }
  }, [phase])

  // The chart page posts Cmd/Ctrl zoom keys and Ctrl+wheel here (see
  // chartProtocol.ts) so they zoom the app instead of the chart.
  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow || typeof e.data !== 'string') return
      try {
        const data = JSON.parse(e.data)
        if (data.type === 'webview-zoom') {
          const currentZoom = window.api.getZoomLevel()
          if (data.action === '+' || data.action === '=') {
            window.api.setZoomLevel(currentZoom + 0.5)
          } else if (data.action === '-') {
            window.api.setZoomLevel(currentZoom - 0.5)
          } else if (data.action === '0') {
            window.api.setZoomLevel(0)
          }
        } else if (data.type === 'webview-zoom-wheel') {
          const currentZoom = window.api.getZoomLevel()
          if (data.deltaY < 0) {
            window.api.setZoomLevel(currentZoom + 0.1)
          } else if (data.deltaY > 0) {
            window.api.setZoomLevel(currentZoom - 0.1)
          }
        }
      } catch {
        // Not a JSON zoom message, ignore
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [])

  if (phase === 'error') {
    return (
      <div className={cn(!bare && 'mb-2', 'text-[13px] text-red-400 font-mono')}>
        Chart unavailable for {symbol}{error ? `: ${error}` : ''}
      </div>
    )
  }
  return (
    <div
      ref={boxRef}
      className={cn(!bare && 'mb-3', 'rounded-lg overflow-hidden border border-white/[0.07]')}
      style={{ height: 380 }}
      onMouseLeave={() => frameRef.current?.blur()}
    >
      {/* fileUri is the file:// path writeChartFile() saved; the page is served by name. */}
      {frameOn && <iframe
        ref={frameRef}
        src={`di-chart://charts/${encodeURIComponent(fileUri.split('/').pop() ?? '')}`}
        sandbox="allow-scripts allow-same-origin"
        title={`${symbol} chart`}
        style={{ width: '100%', height: '100%', border: 0 }}
      />}
    </div>
  )
}

// ── Block grouping: lib/chatRows.ts (groupBlocks, segmentBlocks, isBreakBlock, searchKey, shellDone) ──
type SearchBlock = Extract<MessageBlock, { type: 'search' }>

// ── MergedSearchGroup ─────────────────────────────────────────────
// Renders 2+ consecutive done web-search blocks as a single collapsed unit.
export function MergedSearchGroup({
  blocks,
  className,
  autoCollapse,
  expanded: propExpanded,
  onToggle,
}: {
  blocks: SearchBlock[]
  className?: string
  autoCollapse?: boolean
  expanded?: boolean
  onToggle?: () => void
}) {
  const [localExpanded, setLocalExpanded] = useState(true)
  const expanded = propExpanded !== undefined ? propExpanded : localExpanded
  const body = useMotionBody(expanded, 6)  // collapsed, the inner div's 6 px top padding stays (as before)
  const totalResults = blocks.reduce((sum, b) => sum + (b.results?.length ?? 0), 0)
  // Per search: which detail toggles are open (all collapsed by default).
  const [open, setOpen] = useState<Record<string, { syn?: boolean; sent?: boolean }>>({})
  const details = blocks.map((b) => ({
    id: b.id,
    syn: b.provider === 'exa' && !!b.synthesis?.text,
    sent: !!b.provider && !!(b.sentToModel ?? b.formattedContent),
  }))
  const briefs = details.filter((d) => d.syn).length
  const allOpen = details.every((d) => (!d.syn || open[d.id]?.syn) && (!d.sent || open[d.id]?.sent))
  const hasDetails = details.some((d) => d.syn || d.sent)
  const flip = (id: string, k: 'syn' | 'sent') => setOpen((o) => ({ ...o, [id]: { ...o[id], [k]: !o[id]?.[k] } }))
  const setAll = (v: boolean) => setOpen(Object.fromEntries(details.map((d) => [d.id, { syn: v, sent: v }])))
  const exa = blocks[0].provider === 'exa'
  const costs = blocks.flatMap((b) => (b.costDollars !== undefined ? [b.costDollars] : []))
  const times = blocks.flatMap((b) => (b.searchTimeMs !== undefined ? [b.searchTimeMs] : []))
  const totals = exa ? [
    ...(costs.length ? [`$${costs.reduce((a, c) => a + c, 0).toFixed(3)}`] : []),
    ...(times.length ? [`${(times.reduce((a, c) => a + c, 0) / 1000).toFixed(1)} s`] : []),
  ] : []

  const handleToggle = () => {
    if (onToggle) {
      onToggle()
    } else {
      setLocalExpanded(v => !v)
    }
  }

  useEffect(() => {
    if (autoCollapse && !onToggle) {
      setLocalExpanded(false)
    }
  }, [autoCollapse, onToggle])

  return (
    <div className={cn('mb-2', className)}>
      <div className="flex items-center justify-between gap-2.5 flex-wrap">
      <button
        onClick={handleToggle}
        aria-expanded={expanded}
        className="flex items-center gap-1.5 mb-0 py-0 group/sh select-none flex-wrap text-left"
      >
        <span className="font-mono text-[13px] leading-none text-white/40 font-medium
                         group-hover/sh:text-white/60 transition-colors duration-100">
          Searched the web
        </span>
        <span className="font-mono text-[13px] leading-none text-white/[0.22]">via</span>
        <ProviderChip provider={blocks[0].provider} mode={blocks[0].mode} className={CHIP_IN_HEADER} />
        <ChevronIcon open={expanded} className="text-white/20 group-hover/sh:text-white/35 transition-colors duration-150" />
        <span className="font-mono text-[13px] leading-none text-white/20" data-testid="merged-search-counts">
          {[`${totalResults} results`, `${blocks.length} searches`, ...totals].join(' · ')}
        </span>
        {!expanded && briefs > 0 && (
          <span data-testid="briefs-badge" className="-my-[3px] font-mono text-[10px] leading-none text-[#7aa2f7] border-[0.5px] border-[#7aa2f7]/40 rounded-[5px] px-1.5 py-[3px] bg-[#7aa2f7]/[0.07]">
            {briefs} {briefs === 1 ? 'brief' : 'briefs'}
          </span>
        )}
      </button>
      {expanded && hasDetails && (
        <button data-testid="details-link" onClick={() => setAll(!allOpen)}
          className="font-mono text-[10.5px] leading-none text-white/40 hover:text-white/60 underline underline-offset-[3px] decoration-white/20">
          {allOpen ? 'collapse details' : 'expand details'}
        </button>
      )}
      </div>

      <div ref={body.ref} className={cn('accordion-body', expanded && 'open')}>
        <div style={{ overflow: 'hidden', paddingTop: 6 }}>
          {body.mounted && (<>
          <div className="mt-0.5 flex flex-col gap-0">
            {blocks.map((b, idx) => {
              const d = details[idx]
              const sent = b.sentToModel ?? b.formattedContent ?? ''
              const meta = b.provider && [b.provider, ...(b.provider === 'exa' && b.mode ? [`type ${b.mode}`] : []),
                ...(b.searchTimeMs !== undefined ? [`${(b.searchTimeMs / 1000).toFixed(1)} s`] : []),
                ...(b.provider === 'exa' && b.costDollars !== undefined ? [`$${b.costDollars.toFixed(3)}`] : [])].join(' · ')
              return (
                <div key={b.id} data-testid="merged-search-row" className={cn('flex flex-col gap-1.5', idx > 0 && 'mt-2.5 pt-3 border-t-[0.5px] border-white/[0.05]')}>
                  <div className="flex justify-between gap-2.5 flex-wrap items-baseline">
                    <span className="font-mono text-[10.5px] text-white/30 min-w-0 break-words">• "{b.query}"</span>
                    {meta && <span data-testid="search-meta" className="font-mono text-[10.5px] text-white/[0.22] whitespace-nowrap">{meta}</span>}
                  </div>
                  {(d.syn || d.sent) && (
                    <div className="flex gap-1.5 flex-wrap">
                      {d.syn && (
                        <SearchDetailToggle synthesis open={!!open[b.id]?.syn} onToggle={() => flip(b.id, 'syn')} testId="toggle-synthesis">
                          Synthesis · {b.synthesis!.text.split(/\s+/).filter(Boolean).length} words
                        </SearchDetailToggle>
                      )}
                      {d.sent && (
                        <SearchDetailToggle open={!!open[b.id]?.sent} onToggle={() => flip(b.id, 'sent')} testId="toggle-sent">
                          Sent to model · {sent.length.toLocaleString('en-US')} chars
                        </SearchDetailToggle>
                      )}
                    </div>
                  )}
                  {d.syn && open[b.id]?.syn && <SearchSynthesis synthesis={b.synthesis} />}
                  {d.sent && open[b.id]?.sent && (
                    <pre data-testid="sent-to-model-text" className="m-0 max-h-[170px] overflow-auto whitespace-pre-wrap break-words rounded-lg border-[0.5px] border-white/[0.09] bg-[#0c0c0c] px-3 py-2.5 font-mono text-[11px] leading-[1.55] text-white/60">
                      {sent}
                    </pre>
                  )}
                  <ResultRows results={b.results ?? []} />
                </div>
              )
            })}
          </div>
          </>)}
        </div>
      </div>
    </div>
  )
}

// ── Assistant bubble ─────────────────────────────────────────────
interface AssistantBubbleProps {
  content:     string
  isThinking:  boolean
  isStreaming:  boolean
  isSearching:  boolean
  stats:       GenerationStats | null
  error:       string | null
  toolCall?:     Message['toolCall']
  liveToolCall?: Message['liveToolCall']
}

function AssistantBubble({
  content, isThinking, isStreaming, isSearching, stats, error, toolCall, liveToolCall
}: AssistantBubbleProps) {
  const copyText = useMemo(() => messageCopyText(content), [content])
  const showCopy = stats === null && !isThinking && !isStreaming && !isSearching && !error && copyText.trim().length > 0

  return (
    <div className="flex">
      {/* Content — pl-9 (2.25rem = 36px) matches the old avatar+gap width so
          message text stays left-aligned with the rest of the chat column.     */}
      <div className="flex-1 min-w-0 pb-1 pl-9">

        {/* Legacy flat-field render path (old messages without blocks; block messages render as rows, ChatRows.tsx) */}
        {(
          /* ── Legacy flat-field render path (old messages / fallback) ── */
          <>
            {/* Tool call notification */}
            {(liveToolCall || toolCall) && (
              <ToolCallNotification
                phase={liveToolCall?.phase ?? 'done'}
                query={liveToolCall?.query ?? toolCall!.query}
                results={liveToolCall?.results ?? toolCall?.results}
                error={liveToolCall?.error}
              />
            )}

            {/* Working indicator — covers both thinking and searching states */}
            {(isThinking || isSearching) && !content && <WorkingIndicator />}

            {/* Markdown content */}
            {content && (
              // Spec B 7a: the multi-agent run's answer message gets claim chips (only when it is that run's answer).
              <ClaimLinkedMarkdown text={content} isStreaming={isStreaming} onlyIf={(links) => !isStreaming && isRunAnswer(content, links.view.finalOutput)} />
            )}
          </>
        )}

        {/* Error */}
        {error && (
          <div className="mt-2 px-3 py-2 rounded-lg bg-red-950/30 border border-red-900/40 text-xs text-red-400">
            {error}
          </div>
        )}

        {/* Copy — only for finished messages without a StatsBar (reloaded chats) */}
        {showCopy && (
          <div className="flex justify-end mt-1">
            <CopyMessageButton text={copyText} />
          </div>
        )}

        {/* Stats bar */}
        <StatsBar
          isThinking={isThinking}
          isStreaming={isStreaming && !!content}
          stats={stats}
        />
      </div>
    </div>
  )
}

// ── Mode divider ─────────────────────────────────────────────────
function ModeDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 py-1 select-none">
      <div className="flex-1 h-px bg-surface-border/60" />
      <span className="text-[10px] text-content-muted tracking-wide font-medium whitespace-nowrap">
        {label}
      </span>
      <div className="flex-1 h-px bg-surface-border/60" />
    </div>
  )
}

// ── Public component ─────────────────────────────────────────────
interface MessageBubbleProps {
  message: Message
}

export const MessageBubble = memo(function MessageBubble({ message }: MessageBubbleProps) {
  if (message.role === 'divider') {
    return <ModeDivider label={message.content} />
  }

  if (message.role === 'assistant' && message.blocks && message.blocks.length > 0) {
    return <MessageRows message={message} />
  }

  return (
    <div>
      {message.role === 'user'
        ? <UserBubble content={message.content} attachments={message.attachments} />
        : (
          <AssistantBubble
            content={message.content}
            isThinking={message.isThinking}
            isStreaming={message.isStreaming}
            isSearching={message.isSearching}
            stats={message.stats}
            error={message.error}
            toolCall={message.toolCall}
            liveToolCall={message.liveToolCall}
          />
        )
      }
    </div>
  )
})
