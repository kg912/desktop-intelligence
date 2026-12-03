/**
 * Row views for the chat list (specs/chat-renderer-rebuild.md 5.1): one component per row kind from lib/chatRows.ts.
 * The rail group, live search, answer block, stock chart, notice and stats rows are what the old AssistantBubble drew
 * as one tall block; each now stands alone, with its expansion state in the uiState store (5.4) so a row that unmounts
 * and remounts comes back the same. Geometry is the old one: rows are block formatting contexts and the margins that
 * used to collapse between siblings arrive as `row.gap`, drawn as an empty block before the content.
 */
import { createContext, memo, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Plug, FileText, BookOpen, AlertCircle } from 'lucide-react'
import type { Row } from '../../lib/chatRows'
import { buildRows, shellMs, isWebSearchBlock, type SearchBlock } from '../../lib/chatRows'
import { createUiState, UiStateCtx, type UiState } from '../../lib/uiState'
import { useSkillVersions } from '../../lib/skillHistory'
import { isFsTool } from '../../lib/fsToolLabel'
import { isShellTool } from '../../lib/shellResult'
import type { SkillBlock } from '../../../../shared/skills'
import { SkillRow, MergedSkillGroup, skillNodeTone } from './SkillRow'
import { ToolCallNotification, SearchingIndicator } from './ToolCallNotification'
import { ChatShellBlock, ShellGroup } from './ShellBlock'
import { MarkdownRow } from './MarkdownRenderer'
import { StatsBar } from './StatsBar'
import { CopyMessageButton } from './CopyMessageButton'
import { MessageBubble, ThinkingAccordion, WorkingIndicator, StockChartBlock, MergedSearchGroup, type Message } from './MessageBubble'
import { CONTINUE_MESSAGE, PAUSE_REASONS } from '../../../../shared/agentLimits'

// ── Stores the rows read ──────────────────────────────────────────────────────────────────────────────────────────────
export { UiStateCtx }
/** Row measurement (ChatArea's shared ResizeObserver); absent outside the virtual list. */
export const RowMeasureCtx = createContext<((el: HTMLElement | null, key: string) => void) | null>(null)
/** H6: Continue on the last message's pause notice sends CONTINUE_MESSAGE (null: no Continue, e.g. the print view). */
export const ContinueCtx = createContext<{ send: (text: string) => void; lastMessageId: string | null } | null>(null)

export function useUiState(): UiState {
  const ui = useContext(UiStateCtx)
  if (!ui) throw new Error('row views need a UiStateCtx provider')
  return ui
}

/** Expanded state from the store: survives unmount; the default follows the live rule until the message is final. */
export function useExpanded(id: string, liveDefault: boolean, final: boolean): [boolean, () => void] {
  const ui = useUiState()
  const open = useSyncExternalStore(ui.subscribe, () => ui.expanded(id, liveDefault, final))
  return [open, () => ui.setExpanded(id, !open)]
}

export function useUiValue<T>(key: string): T | undefined {
  const ui = useUiState()
  return useSyncExternalStore(ui.subscribe, () => ui.get<T>(key))
}

// ── Rail group ────────────────────────────────────────────────────────────────────────────────────────────────────────
function RailGroupRow({ row }: { row: Extract<Row, { kind: 'rail-group' }> }) {
  const { group, iconType, stateKey, segLast: isLastGroup, hasNonSearch, activeThink: isActiveThink } = row
  const ui = useUiState()
  const [isExpanded, handleToggle] = useExpanded(stateKey, row.defaultExpanded, row.final)
  const isScrollable = useUiValue<boolean>(`${stateKey}:scrollable`) ?? false
  const isThinkingBlock = group.kind === 'single' && group.block.type === 'thinking'
  const isStreaming = row.messageStreaming

  // Skills: neutral grey like search; amber for unscanned/moderate, red only for blocked or failed (§05).
  const skillTone = iconType === 'skill'
    ? skillNodeTone(group.kind === 'merged-skill' ? group.blocks : group.kind === 'single' ? [group.block as SkillBlock] : [])
    : null
  const nodeBackground = skillTone === 'red' ? 'rgba(255,82,82,0.12)' : skillTone === 'amber' ? 'rgba(255,152,0,0.1)'
    : iconType === 'mcp' ? 'rgba(229,57,53,0.08)' : 'rgba(255,255,255,0.06)'
  const nodeBorder = skillTone === 'red' ? '0.5px solid rgba(255,82,82,0.45)' : skillTone === 'amber' ? '0.5px solid rgba(255,152,0,0.4)'
    : iconType === 'mcp' ? '0.5px solid rgba(229,57,53,0.35)' : '0.5px solid rgba(255,255,255,0.15)'

  return (
    <div className="flex" style={{ alignItems: 'stretch' }}>
      {/* Left gutter: 22px wide — icon node at top, connecting line fills height to next block */}
      <div style={{ width: 22, display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
        <div style={{
          width: 16, height: 16, borderRadius: '50%', background: nodeBackground, border: nodeBorder,
          display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: 0,
        }}>
          {iconType === 'skill' && (
            <BookOpen size={9} aria-hidden="true" style={{ color: skillTone === 'red' ? 'rgba(255,82,82,0.95)' : skillTone === 'amber' ? 'rgba(255,183,77,0.9)'
              : row.skillRemoved ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.55)' }} />
          )}
          {iconType === 'thinking' && <div style={{ width: 5, height: 5, borderRadius: '50%', background: 'rgba(255,255,255,0.3)' }} />}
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
        {/* Connecting line to the next group's node (adjacent rows join seamlessly), or the end dot */}
        {!isLastGroup ? (
          <div style={{ width: 1, flex: 1, minHeight: 8, background: 'rgba(255,255,255,0.1)' }} />
        ) : isExpanded ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, width: '100%' }}>
            <div style={{ width: 1, flex: 1, background: 'rgba(255,255,255,0.1)' }} />
            <div style={{
              width: 8, height: 8, borderRadius: '50%', background: iconType === 'mcp' ? 'rgba(229,57,53,0.2)' : 'rgba(255,255,255,0.1)',
              flexShrink: 0, marginTop: 0, marginBottom: 2,
            }} />
          </div>
        ) : null}
      </div>
      {/* Right body: block content sits flush with the icon */}
      <div style={{
        flex: 1, paddingLeft: 8, paddingTop: 2, minWidth: 0,
        paddingBottom: (isLastGroup && isExpanded && isThinkingBlock && isScrollable && !isStreaming) ? 2 : ((isLastGroup && !isExpanded) ? 6 : 14),
      }}>
        {group.kind === 'merged-search' && (
          <MergedSearchGroup blocks={group.blocks} autoCollapse={hasNonSearch} className="mb-0" expanded={isExpanded} onToggle={handleToggle} />
        )}
        {group.kind === 'single' && group.block.type === 'thinking' && (
          <ThinkingAccordion
            content={group.block.content}
            isStreaming={isActiveThink}
            className="mb-0"
            expanded={isExpanded}
            onToggle={handleToggle}
            scrollable={isScrollable}
            onScrollableChange={(scrollable) => ui.set(`${stateKey}:scrollable`, scrollable)}
            startedAt={group.block.startedAt}
            endedAt={group.block.endedAt}
          />
        )}
        {group.kind === 'single' && group.block.type === 'skill' && <SkillRow block={group.block} expanded={isExpanded} onToggle={handleToggle} />}
        {group.kind === 'merged-skill' && <MergedSkillGroup blocks={group.blocks} expanded={isExpanded} onToggle={handleToggle} />}
        {group.kind === 'merged-shell' && (
          <ShellGroup count={group.blocks.length} totalMs={group.blocks.reduce((n, b) => n + shellMs(b), 0)} persistKey={`group:${group.blocks[0].id}`}>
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
}

/** Live search: no gutter node — plain Working (or provider chip and timer) aligned with the body column. */
function RailLiveRow({ block: live }: { block: SearchBlock }) {
  return (
    <div style={{ paddingLeft: 30 }}>
      {live.provider && isWebSearchBlock(live)
        ? <SearchingIndicator key={live.id} provider={live.provider} mode={live.mode} />
        : <WorkingIndicator />}
    </div>
  )
}

function StatsRow({ row }: { row: Extract<Row, { kind: 'stats' }> }) {
  return (
    <>
      {row.working && <WorkingIndicator />}
      {row.error && (
        <div className="mt-2 px-3 py-2 rounded-lg bg-red-950/30 border border-red-900/40 text-xs text-red-400">{row.error}</div>
      )}
      {/* Copy — only for finished messages without a StatsBar (reloaded chats) */}
      {row.copyText && (
        <div className="flex justify-end mt-1">
          <CopyMessageButton text={row.copyText} />
        </div>
      )}
      <StatsBar isThinking={row.isThinking} isStreaming={row.statsStreaming} stats={row.stats} />
    </>
  )
}

function rowContent(row: Row): ReactNode {
  switch (row.kind) {
    case 'rail-group': return <RailGroupRow row={row} />
    case 'rail-live': return <RailLiveRow block={row.block} />
    case 'answer-block':
    case 'answer-tail':
      return <MarkdownRow content={row.content} first={row.first} streaming={row.streaming} cursor={row.cursor} thought={row.thought} />
    case 'stock-chart':
      return <StockChartBlock symbol={row.block.symbol} fileUri={row.block.fileUri} phase={row.block.phase} error={row.block.error} bare />
    case 'notice':
      // Why the turn ended early (end payload notice): one muted line under the partial answer. A pause (H6) adds Continue.
      return <NoticeRow block={row.block} messageId={row.messageId} />
    case 'stats': return <StatsRow row={row} />
    default: return null
  }
}

function NoticeRow({ block, messageId }: { block: Extract<Row, { kind: 'notice' }>['block']; messageId: string }) {
  const cont = useContext(ContinueCtx)
  const canContinue = !!cont && cont.lastMessageId === messageId && PAUSE_REASONS.has(block.endReason)
  return (
    <div role="status" data-end-reason={block.endReason} className="flex items-start gap-1.5 text-xs text-content-muted" style={{ marginTop: '0.25rem' }}>
      <AlertCircle size={12} className="text-accent-500 shrink-0" style={{ marginTop: 2 }} />
      <span>{block.text}</span>
      {canContinue && (
        <button
          type="button" onClick={() => cont.send(CONTINUE_MESSAGE)}
          className="ml-2 rounded-md border border-accent-600 bg-accent-600 px-2.5 py-0.5 text-xs font-medium text-white hover:bg-accent-500"
        >Continue</button>
      )}
    </div>
  )
}

/**
 * One row. `inset`: inside the chat list, which adds the message column's side padding and the 24 px after each
 * message (the old virtual row's padding); MessageBubble and the print view render rows without it.
 */
export const RowView = memo(function RowView({ row, inset }: { row: Row; inset: boolean }) {
  const measure = useContext(RowMeasureCtx)
  const ends = row.kind === 'stats' || row.kind === 'user' || row.kind === 'divider' || row.kind === 'legacy'
  const whole = row.kind === 'user' || row.kind === 'divider' || row.kind === 'legacy'
  return (
    <div
      data-row-key={row.key}
      ref={measure ? (el) => measure(el, row.key) : undefined}
      style={inset ? { paddingLeft: '1.5rem', paddingRight: '1.5rem', paddingBottom: ends ? 24 : 0 } : undefined}
    >
      {whole ? <MessageBubble message={row.message} /> : (
        // pl-9 (2.25rem) keeps assistant content aligned with the old avatar column; pb-1 closes the message.
        <div className="pl-9 chat-row-body" style={row.kind === 'stats' ? { paddingBottom: 4 } : undefined}>
          {row.gap > 0 && <div aria-hidden style={{ marginBottom: row.gap }} />}
          {rowContent(row)}
        </div>
      )}
    </div>
  )
})

/** A single assistant message's rows, unvirtualized (MessageBubble, and through it the print view). */
export function MessageRows({ message }: { message: Message }) {
  const parent = useContext(UiStateCtx)
  const [own] = useState(createUiState)
  const versions = useSkillVersions((message.blocks ?? []).filter((b): b is SkillBlock => b.type === 'skill' && b.phase === 'done'))
  const rows = message.isStreaming ? buildRows([], message, versions) : buildRows([message], null, versions)
  return (
    <UiStateCtx.Provider value={parent ?? own}>
      <div>{rows.map((r) => <RowView key={r.key} row={r} inset={false} />)}</div>
    </UiStateCtx.Provider>
  )
}
