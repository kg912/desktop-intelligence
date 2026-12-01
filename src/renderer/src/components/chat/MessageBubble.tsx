/**
 * MessageBubble
 *
 * User  → right-aligned, subtle dark red/burgundy tint
 * AI    → left-aligned, transparent bg, full markdown + LaTeX + stats bar
 */

import { isRunAnswer } from '../../lib/claimsView'
import { useState, useEffect, useRef, useMemo, memo } from 'react'
import { Paperclip, Plug, FileText, BookOpen, AlertCircle } from 'lucide-react'
import { SkillRow, MergedSkillGroup, skillNodeTone } from './SkillRow'
import type { SkillBlock } from '../../../../shared/skills'
import { SkillPills } from './SkillPills'
import { useSkillVersions } from '../../lib/skillHistory'
import { isFsTool } from '../../lib/fsToolLabel'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ClaimLinkedMarkdown } from './ClaimLinks'
import { StatsBar } from './StatsBar'
import { CopyMessageButton } from './CopyMessageButton'
import { messageCopyText } from '../../lib/markdownUtils'
import { ToolCallNotification, ResultRows, ProviderChip, SearchingIndicator, SearchSynthesis, SearchDetailToggle, CHIP_IN_HEADER } from './ToolCallNotification'
import { ChatShellBlock, ShellGroup } from './ShellBlock'
import { isShellTool, shellBlockModel } from '../../lib/shellResult'
import { isWebSearchToolName } from '../../../../shared/webSearch'
import { ChevronIcon } from './ChevronIcon'
import { cn } from '../../lib/utils'
import type { GenerationStats, MessageBlock } from '../../../../shared/types'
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
function WorkingIndicator() {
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
 * ThinkingAccordion
 *
 * isStreaming=true  → inline shimmer "Reasoning" header + scrolling thought content
 * isStreaming=false → collapses to "Thought process › Xs" pill, toggleable
 */
export function ThinkingAccordion({
  content,
  isStreaming,
  className,
  expanded,
  onToggle,
  onScrollableChange,
}: {
  content: string
  isStreaming?: boolean
  className?: string
  expanded?: boolean
  onToggle?: () => void
  onScrollableChange?: (scrollable: boolean) => void
}) {
  const [localOpen, setLocalOpen] = useState(false)
  const open = expanded !== undefined ? expanded : localOpen
  const [duration, setDuration] = useState<number | null>(null)
  const startedAtRef            = useRef<number>(Date.now())
  const scrollRef               = useRef<HTMLDivElement>(null)
  const contentRef              = useRef<HTMLDivElement>(null)
  const [measuredHeight, setMeasuredHeight] = useState<number>(20)
  const [showTopShadow, setShowTopShadow] = useState(false)
  const [showBottomShadow, setShowBottomShadow] = useState(false)
  const [isScrollable, setIsScrollable] = useState(false)
  const hasThoughtDuration = duration !== null && duration > 0;
  const label = hasThoughtDuration ? `Thought for ${duration}s` : 'Thought Process'

  const handleToggle = () => {
    if (onToggle) {
      onToggle()
    } else {
      setLocalOpen(v => !v)
    }
  }

  // Record elapsed seconds when streaming ends
  useEffect(() => {
    if (!isStreaming && duration === null) {
      setDuration(Math.round((Date.now() - startedAtRef.current) / 1000))
    }
  }, [isStreaming, duration])

  // Propagate scrollability to parent
  useEffect(() => {
    onScrollableChange?.(isScrollable)
  }, [isScrollable, onScrollableChange])

  // Measure height dynamically using ResizeObserver
  useEffect(() => {
    if ((!isStreaming && !open) || !contentRef.current) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const rectHeight = Math.ceil(entry.target.getBoundingClientRect().height)
        if (isStreaming) {
          setMeasuredHeight(Math.max(20, Math.min(96, rectHeight)))
          setIsScrollable(false)
        } else {
          const naturalHeight = isScrollable ? (rectHeight - 12) : rectHeight
          const scrollable = naturalHeight > 318
          setIsScrollable(scrollable)
          if (scrollable) {
            setMeasuredHeight(330)
          } else {
            setMeasuredHeight(Math.max(20, naturalHeight))
          }
        }
      }
    })
    observer.observe(contentRef.current)
    return () => observer.disconnect()
  }, [isStreaming, open, isScrollable])

  // Auto-scroll to bottom while streaming
  useEffect(() => {
    if (isStreaming && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [content, isStreaming])

  const updateScrollShadows = (target: HTMLDivElement) => {
    const { scrollTop, scrollHeight, clientHeight } = target
    const hasMore = scrollHeight > clientHeight
    if (!hasMore) {
      setShowTopShadow(false)
      setShowBottomShadow(false)
    } else {
      setShowTopShadow(scrollTop > 2)
      setShowBottomShadow(scrollTop + clientHeight < scrollHeight - 2)
    }
  }

  // Update scroll shadows when state or size changes
  // Collapsed and finished: shadows aren't rendered, so skip the geometry read (it forces layout on every
  // virtualized row mount — round 5 §6).
  useEffect(() => {
    if ((!open && !isStreaming) || !scrollRef.current) return
    updateScrollShadows(scrollRef.current)
  }, [open, isStreaming, measuredHeight])

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    updateScrollShadows(e.currentTarget)
  }

  const containerHeight = isStreaming ? `${measuredHeight}px` : (open ? `${measuredHeight}px` : '0px')
  const containerOpacity = (isStreaming || open) ? 1 : 0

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
        {isStreaming && measuredHeight >= 96 && (
          <div
            className="pointer-events-none absolute top-0 left-0 right-0 h-6 z-10"
            style={{ background: 'linear-gradient(to bottom, #0f0f0f, transparent)' }}
          />
        )}
        {!isStreaming && open && isScrollable && (
          <>
            {/* Top scroll shadow */}
            <div
              className="pointer-events-none absolute top-0 left-0 right-0 h-12 z-10 transition-opacity duration-150"
              style={{
                background: 'linear-gradient(to bottom, #0f0f0f, transparent)',
                opacity: showTopShadow ? 1 : 0
              }}
            />
            {/* Bottom scroll shadow */}
            <div
              className="pointer-events-none absolute left-0 right-0 h-8 z-10 transition-opacity duration-150"
              style={{
                bottom: -2,
                background: 'linear-gradient(to top, #0f0f0f, transparent)',
                opacity: showBottomShadow ? 1 : 0
              }}
            />
          </>
        )}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="font-mono text-[11px] text-white/30 leading-relaxed scrollbar-none"
          style={{
            height: containerHeight,
            opacity: containerOpacity,
            overflowY: isStreaming ? 'hidden' : (open ? 'auto' : 'hidden'),
            overflowX: 'hidden',
            transition: 'height 200ms ease-out, opacity 150ms ease-out'
          }}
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
      </div>
    </div>
  )
}

// ── StockChartBlock ───────────────────────────────────────────────
function StockChartBlock({
  symbol,
  fileUri,
  phase,
  error,
}: {
  symbol:  string
  fileUri: string
  phase:   'loading' | 'ready' | 'error'
  error?:  string
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)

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
      <div className="mb-2 text-[13px] text-red-400 font-mono">
        Chart unavailable for {symbol}{error ? `: ${error}` : ''}
      </div>
    )
  }
  return (
    <div
      className="mb-3 rounded-lg overflow-hidden border border-white/[0.07]"
      style={{ height: 380 }}
      onMouseLeave={() => frameRef.current?.blur()}
    >
      {/* fileUri is the file:// path writeChartFile() saved; the page is served by name. */}
      <iframe
        ref={frameRef}
        src={`di-chart://charts/${encodeURIComponent(fileUri.split('/').pop() ?? '')}`}
        sandbox="allow-scripts allow-same-origin"
        title={`${symbol} chart`}
        style={{ width: '100%', height: '100%', border: 0 }}
      />
    </div>
  )
}

// ── Block grouping ────────────────────────────────────────────────
// Groups consecutive done web-search blocks into merged runs.
// All other blocks pass through as single-item groups.
type SearchBlock = Extract<MessageBlock, { type: 'search' }>

type BlockGroup =
  | { kind: 'merged-search'; blocks: SearchBlock[] }
  | { kind: 'merged-skill'; blocks: SkillBlock[] }
  | { kind: 'merged-shell'; blocks: SearchBlock[] }
  | { kind: 'single'; block: MessageBlock; index: number }

function isWebSearchBlock(b: SearchBlock): boolean {
  if (b.toolName !== undefined) return isWebSearchToolName(b.toolName)
  return !b.query.includes('__')
}

/** Searches merge only with the same provider and Exa type: a change starts a new block. Old blocks (no provider) were Brave. */
const searchKey = (b: SearchBlock): string => (b.provider === 'exa' ? `exa:${b.mode ?? ''}` : 'brave')

const shellDone = (b: MessageBlock): boolean =>
  b.type === 'search' && isShellTool(b.toolName) && b.phase === 'done' &&
  shellBlockModel({ toolName: b.toolName, args: b.toolArgs, phase: 'done', text: b.formattedContent ?? '', isError: b.shellError }).state === 'done'
const shellMs = (b: SearchBlock): number => (b.startedAt && b.endedAt ? b.endedAt - b.startedAt : 0)

function groupBlocks(blocks: MessageBlock[], skillVersions: Record<string, string> = {}): BlockGroup[] {
  const groups: BlockGroup[] = []
  let i = 0
  while (i < blocks.length) {
    const b = blocks[i]
    // Skills: two or more consecutive loaded skills merge (a failure never merges into a success group).
    // Rows whose version is earlier or removed stay separate so history says so (mockup tab 5).
    const mergeable = (x: MessageBlock): boolean => x.type === 'skill' && x.phase === 'done' && (skillVersions[x.id] ?? 'current') === 'current'
    if (mergeable(b)) {
      const run: SkillBlock[] = []
      while (i < blocks.length && mergeable(blocks[i])) run.push(blocks[i++] as SkillBlock)
      groups.push(run.length === 1 ? { kind: 'single', block: run[0], index: i - 1 } : { kind: 'merged-skill', blocks: run })
      continue
    }
    // v3 Y23: two or more consecutive successful, finished shell commands fold into "Ran N commands".
    if (shellDone(b)) {
      const run: SearchBlock[] = []
      while (i < blocks.length && shellDone(blocks[i])) run.push(blocks[i++] as SearchBlock)
      groups.push(run.length === 1 ? { kind: 'single', block: run[0], index: i - 1 } : { kind: 'merged-shell', blocks: run })
      continue
    }
    // Only merge done web-search blocks
    if (b.type === 'search' && b.phase === 'done' && isWebSearchBlock(b)) {
      const run: SearchBlock[] = []
      while (
        i < blocks.length &&
        blocks[i].type === 'search' &&
        (blocks[i] as SearchBlock).phase === 'done' &&
        isWebSearchBlock(blocks[i] as SearchBlock) &&
        searchKey(blocks[i] as SearchBlock) === searchKey(b)
      ) {
        run.push(blocks[i] as SearchBlock)
        i++
      }
      if (run.length === 1) {
        groups.push({ kind: 'single', block: run[0], index: i - 1 })
      } else {
        groups.push({ kind: 'merged-search', blocks: run })
      }
    } else {
      groups.push({ kind: 'single', block: b, index: i })
      i++
    }
  }
  return groups
}

// ── MergedSearchGroup ─────────────────────────────────────────────
// Renders 2+ consecutive done web-search blocks as a single collapsed unit.
function MergedSearchGroup({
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

      <div className={cn('accordion-body', expanded && 'open')}>
        <div style={{ overflow: 'hidden', paddingTop: 6 }}>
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
        </div>
      </div>
    </div>
  )
}

// ── Rail layout helpers ───────────────────────────────────────────
function isBreakBlock(block: MessageBlock): boolean {
  return block.type === 'stock_chart' || block.type === 'answer' || block.type === 'notice'
}

type Segment =
  | { kind: 'rail'; blocks: MessageBlock[] }
  | { kind: 'pane'; block: MessageBlock }

function segmentBlocks(blocks: MessageBlock[]): Segment[] {
  const segments: Segment[] = []
  let railBuffer: MessageBlock[] = []

  function flushRail() {
    if (railBuffer.length > 0) {
      segments.push({ kind: 'rail', blocks: [...railBuffer] })
      railBuffer = []
    }
  }

  for (const block of blocks) {
    if (isBreakBlock(block)) {
      flushRail()
      segments.push({ kind: 'pane', block })
    } else {
      railBuffer.push(block)
    }
  }
  flushRail()
  return segments
}

function RailSegment({
  blocks,
  allBlocks,
  isStreaming,
}: {
  blocks: MessageBlock[]
  allBlocks: MessageBlock[]
  isStreaming: boolean
}) {
  // A trailing live-searching block is excluded from the gutter rail and rendered
  // as a plain WorkingIndicator below all done nodes.
  const lastBlock     = blocks[blocks.length - 1]
  const hasLiveSearch = lastBlock?.type === 'search' && (lastBlock as Extract<MessageBlock, { type: 'search' }>).phase === 'searching'
  const doneBlocks    = hasLiveSearch ? blocks.slice(0, -1) : blocks
  const skillVersions = useSkillVersions(doneBlocks.filter((b): b is SkillBlock => b.type === 'skill' && b.phase === 'done'))
  const groups        = groupBlocks(doneBlocks, skillVersions)

  const [expandedStates, setExpandedStates] = useState<Record<string, boolean>>({})
  const [scrollableStates, setScrollableStates] = useState<Record<string, boolean>>({})

  return (
    <div style={{ marginBottom: '0.5rem' }}>
      {groups.map((group, groupIdx) => {
        const isLastGroup = groupIdx === groups.length - 1

        // Determine icon type for the gutter node
        let iconType: 'thinking' | 'web-search' | 'mcp' | 'skill'
        if (group.kind === 'merged-search') {
          iconType = 'web-search'
        } else if (group.kind === 'merged-shell') {
          iconType = 'mcp'
        } else if (group.kind === 'merged-skill') {
          iconType = 'skill'
        } else if (group.block.type === 'thinking') {
          iconType = 'thinking'
        } else if (group.block.type === 'skill') {
          iconType = 'skill'
        } else {
          iconType = isWebSearchBlock(group.block as SearchBlock) ? 'web-search' : 'mcp'
        }

        // Node circle styles — type-default colours only
        // Skills: neutral grey like search; amber for unscanned/moderate, red only for blocked or failed (§05).
        const skillTone = iconType === 'skill'
          ? skillNodeTone(group.kind === 'merged-skill' ? group.blocks : group.kind === 'single' ? [group.block as SkillBlock] : [])
          : null
        const nodeBackground = skillTone === 'red' ? 'rgba(255,82,82,0.12)' : skillTone === 'amber' ? 'rgba(255,152,0,0.1)'
          : iconType === 'mcp' ? 'rgba(229,57,53,0.08)' : 'rgba(255,255,255,0.06)'
        const nodeBorder     = skillTone === 'red' ? '0.5px solid rgba(255,82,82,0.45)' : skillTone === 'amber' ? '0.5px solid rgba(255,152,0,0.4)'
          : iconType === 'mcp' ? '0.5px solid rgba(229,57,53,0.35)' : '0.5px solid rgba(255,255,255,0.15)'

        // Per-block props computed before render to avoid inline complexity
        const globalLastBlock = group.kind === 'merged-search' || group.kind === 'merged-skill' || group.kind === 'merged-shell'
          ? group.blocks[group.blocks.length - 1]
          : group.block
        const globalIdx    = allBlocks.indexOf(globalLastBlock)
        const hasNonSearch = allBlocks.slice(globalIdx + 1).some(b => b.type !== 'search')
        const isActiveThink = group.kind === 'single'
          && group.block.type === 'thinking'
          && isStreaming
          && group.block.id === allBlocks[allBlocks.length - 1].id

        const isThinkingBlock = group.kind === 'single' && group.block.type === 'thinking'
        const rowKey = group.kind === 'merged-search' || group.kind === 'merged-skill' || group.kind === 'merged-shell' ? group.blocks[0].id : group.block.id
        const isScrollable = scrollableStates[rowKey] ?? false

        // Compute default expanded state
        let defaultExpanded = false
        if (group.kind === 'merged-search') {
          defaultExpanded = !hasNonSearch
        } else if (group.kind === 'merged-skill' || group.kind === 'merged-shell') {
          defaultExpanded = false
        } else if (group.block.type === 'skill') {
          defaultExpanded = group.block.phase === 'blocked' || group.block.phase === 'error' // only failures open
        } else if (group.block.type === 'thinking') {
          defaultExpanded = isActiveThink
        } else if (group.block.type === 'search') {
          const isWebSearch = isWebSearchBlock(group.block as SearchBlock)
          if (group.block.phase === 'done') {
            defaultExpanded = isWebSearch ? !hasNonSearch : false
          } else {
            defaultExpanded = false
          }
        }

        const isExpanded = expandedStates[rowKey] ?? defaultExpanded

        const handleToggle = () => {
          setExpandedStates(prev => ({
            ...prev,
            [rowKey]: !isExpanded
          }))
        }

        return (
          <div key={rowKey} className="flex" style={{ alignItems: 'stretch' }}>
            {/* Left gutter: 22px wide — icon node at top, connecting line fills height to next block */}
            <div style={{
              width: 22,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              flexShrink: 0,
            }}>
              <div style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                background: nodeBackground,
                border: nodeBorder,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                marginTop: 0,
              }}>
                {iconType === 'skill' && (
                  <BookOpen size={9} aria-hidden="true" style={{ color: skillTone === 'red' ? 'rgba(255,82,82,0.95)' : skillTone === 'amber' ? 'rgba(255,183,77,0.9)'
                    : group.kind === 'single' && skillVersions[group.block.id] === 'removed' ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.55)' }} />
                )}
                {iconType === 'thinking' && (
                  <div style={{ width: 5, height: 5, borderRadius: '50%', background: 'rgba(255,255,255,0.3)' }} />
                )}
                {iconType === 'web-search' && (
                  <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
                    <circle cx="3.5" cy="3.5" r="2.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1"/>
                    <line x1="5.5" y1="5.5" x2="7.5" y2="7.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" strokeLinecap="round"/>
                  </svg>
                )}
                {iconType === 'mcp' && (
                  group.kind === 'single' && group.block.type === 'search' && isFsTool(group.block.toolName)
                    ? <FileText size={8} style={{ color: 'rgba(229,57,53,0.7)' }} />
                    : <Plug size={8} style={{ color: 'rgba(229,57,53,0.7)' }} />
                )}
              </div>
              {/* Connecting line from bottom of this icon to top of next block */}
              {!isLastGroup ? (
                <div style={{ width: 1, flex: 1, minHeight: 8, background: 'rgba(255,255,255,0.1)' }} />
              ) : isExpanded ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, width: '100%' }}>
                  <div style={{ width: 1, flex: 1, background: 'rgba(255,255,255,0.1)' }} />
                  <div style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: iconType === 'mcp' ? 'rgba(229,57,53,0.2)' : 'rgba(255,255,255,0.1)',
                    flexShrink: 0,
                    marginTop: 0,
                    marginBottom: 2
                  }} />
                </div>
              ) : null}
            </div>
            {/* Right body: block content sits flush with the icon */}
            <div
              style={{
                flex: 1,
                paddingLeft: 8,
                paddingTop: 2,
                minWidth: 0,
                paddingBottom: (isLastGroup && isExpanded && isThinkingBlock && isScrollable && !isStreaming)
                  ? 2
                  : ((isLastGroup && !isExpanded) ? 6 : 14)
              }}
            >
              {group.kind === 'merged-search' && (
                <MergedSearchGroup
                  blocks={group.blocks}
                  autoCollapse={hasNonSearch}
                  className="mb-0"
                  expanded={isExpanded}
                  onToggle={handleToggle}
                />
              )}
              {group.kind === 'single' && group.block.type === 'thinking' && (
                <ThinkingAccordion
                  content={group.block.content}
                  isStreaming={isActiveThink}
                  className="mb-0"
                  expanded={isExpanded}
                  onToggle={handleToggle}
                  onScrollableChange={(scrollable) => {
                    if (scrollableStates[rowKey] !== scrollable) {
                      setScrollableStates(prev => ({
                        ...prev,
                        [rowKey]: scrollable
                      }))
                    }
                  }}
                />
              )}
              {group.kind === 'single' && group.block.type === 'skill' && <SkillRow block={group.block} expanded={isExpanded} onToggle={handleToggle} />}
              {group.kind === 'merged-skill' && <MergedSkillGroup blocks={group.blocks} expanded={isExpanded} onToggle={handleToggle} />}
              {group.kind === 'merged-shell' && (
                <ShellGroup count={group.blocks.length} totalMs={group.blocks.reduce((n, b) => n + shellMs(b), 0)}>
                  {group.blocks.map((b) => <ChatShellBlock key={b.id} block={b} />)}
                </ShellGroup>
              )}
              {group.kind === 'single' && group.block.type === 'search' && isShellTool(group.block.toolName) && <ChatShellBlock block={group.block} />}
              {group.kind === 'single' && group.block.type === 'search' && !isShellTool(group.block.toolName) && (
                <ToolCallNotification
                  phase={group.block.phase}
                  query={group.block.query}
                  toolName={group.block.toolName}
                  results={group.block.results}
                  error={group.block.error}
                  formattedContent={group.block.formattedContent}
                  toolArgs={group.block.toolArgs}
                  toolImages={group.block.toolImages}
                  toolDiff={group.block.toolDiff}
                  provider={group.block.provider}
                  mode={group.block.mode}
                  contentMode={group.block.contentMode}
                  searchTimeMs={group.block.searchTimeMs}
                  costDollars={group.block.costDollars}
                  synthesis={group.block.synthesis}
                  sentToModel={group.block.sentToModel}
                  autoCollapse={hasNonSearch}
                  className="mb-0"
                  expanded={isExpanded}
                  onToggle={handleToggle}
                />
              )}
            </div>
          </div>
        )
      })}
      {/* Live search: no gutter node — plain WorkingIndicator aligned with the body column */}
      {hasLiveSearch && (
        <div style={{ paddingLeft: 30 }}>
          {(() => {
            // Web search with a provider (new blocks): Working + provider chip + elapsed timer.
            const live = lastBlock as SearchBlock
            return live.provider && isWebSearchBlock(live)
              ? <SearchingIndicator key={live.id} provider={live.provider} mode={live.mode} />
              : <WorkingIndicator />
          })()}
        </div>
      )}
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
  blocks?:       Message['blocks']
}

function AssistantBubble({
  content, isThinking, isStreaming, isSearching, stats, error, toolCall, liveToolCall, blocks
}: AssistantBubbleProps) {
  const hasBlocks = blocks && blocks.length > 0
  const copyText = useMemo(() => messageCopyText(content, blocks), [content, blocks])
  const showCopy = stats === null && !isThinking && !isStreaming && !isSearching && !error
    && !blocks?.some(b => b.type === 'answer' && b.isStreaming)
    && copyText.trim().length > 0

  return (
    <div className="flex">
      {/* Content — pl-9 (2.25rem = 36px) matches the old avatar+gap width so
          message text stays left-aligned with the rest of the chat column.     */}
      <div className="flex-1 min-w-0 pb-1 pl-9">

        {hasBlocks ? (
          /* ── v2.1 block-based render path ─────────────────────── */
          <>
            {(() => {
              const segments = segmentBlocks(blocks)
              return segments.map((seg, si) => {
                if (seg.kind === 'rail') {
                  return (
                    <RailSegment
                      key={`rail-${si}`}
                      blocks={seg.blocks}
                      allBlocks={blocks}
                      isStreaming={isStreaming}
                    />
                  )
                }
                if (seg.kind === 'pane') {
                  const block = seg.block
                  if (block.type === 'stock_chart') {
                    return (
                      <StockChartBlock
                        key={block.id}
                        symbol={block.symbol}
                        fileUri={block.fileUri}
                        phase={block.phase}
                        error={block.error}
                      />
                    )
                  }
                  if (block.type === 'notice') {
                    // Why the turn ended early (end payload notice): one muted line under the partial answer.
                    return (
                      <div key={block.id} role="status" data-end-reason={block.endReason} className="flex items-start gap-1.5 text-xs text-content-muted" style={{ marginTop: '0.25rem', marginBottom: '0.6rem' }}>
                        <AlertCircle size={12} className="text-accent-500 shrink-0" style={{ marginTop: 2 }} />
                        <span>{block.text}</span>
                      </div>
                    )
                  }
                  if (block.type === 'answer') {
                    return (
                      <div key={block.id} style={{ marginTop: '0.6rem', marginBottom: '0.8rem' }}>
                        <MarkdownRenderer
                          content={block.content}
                          isStreaming={block.isStreaming}
                        />
                      </div>
                    )
                  }
                  return null
                }
                return null
              })
            })()}

            {/* Working: pre-first-token — covers both empty blocks and when only
                a searching block is present (tool fired before first think token) */}
            {isThinking && !blocks.some(b => b.type === 'thinking' || b.type === 'answer') && <WorkingIndicator />}

            {/* Working: post-gap — streaming, no answer yet, and the last block is
                idle. "Idle" means: a done search, OR a done thinking block
                (i.e. NOT the last block which ThinkingAccordion marks as active).
                Active searches already render Working via ToolCallNotification.
                Active thinking renders Reasoning via ThinkingAccordion. */}
            {(() => {
              // Show Working when the model is active but nothing is currently
              // rendering as a loading state. Two entry conditions:
              // (a) isStreaming=true: chunks are flowing but we're between blocks
              // (b) isStreaming=false but isSearching=false and last block is a
              //     done search: tool fired before any answer tokens so isStreaming
              //     never flipped true, but model is still running
              const active = isStreaming || (!isStreaming && !isThinking && !isSearching && hasBlocks)
              // A finished turn (stats or an error recorded) is never "working", e.g. a skill row with no answer.
              if (!active || stats || error) return null
              if (blocks.some(b => b.type === 'answer')) return null
              if (blocks.length === 0) return null
              const last = blocks[blocks.length - 1]
              // Active search: ToolCallNotification already shows Working
              if (last.type === 'search' && last.phase === 'searching') return null
              // Active thinking: ThinkingAccordion already shows Reasoning
              if (last.type === 'thinking') return null
              // A skill being read already shimmers "Reading X skill"
              if (last.type === 'skill' && last.phase === 'loading') return null
              return <WorkingIndicator />
            })()}
          </>
        ) : (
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
          isStreaming={isStreaming && (hasBlocks ? blocks.some(b => b.type === 'answer' && b.isStreaming) : !!content)}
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
            blocks={message.blocks}
          />
        )
      }
    </div>
  )
})
