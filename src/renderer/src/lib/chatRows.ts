/**
 * The chat list's row model (specs/chat-renderer-rebuild.md 5.1). Pure: messages in, small flat rows out — one per
 * user turn, divider, rail group, live search, markdown block, stock chart, notice and stats bar — so the window
 * removes work inside a long agentic turn and a row's height is cached by a stable key.
 *
 * A completed message's rows are built once (cached by the message object). The streaming message is rebuilt each
 * frame, but every row whose data did not change keeps its object identity (pass the previous result), and its answer
 * text is split incrementally, so only the tail is re-processed.
 *
 * Spacing: rows are separate block formatting contexts, so the margins that used to collapse between neighbours inside
 * one message are carried as data: `gap` is the previous sibling's bottom margin, which the row places before its
 * content where it collapses with the content's own top margin (the renderer draws it as an empty block).
 */
import type { Message } from '../components/chat/MessageBubble'
import type { MessageBlock, GenerationStats } from '../../../shared/types'
import type { SkillBlock } from '../../../shared/skills'
import { isWebSearchToolName } from '../../../shared/webSearch'
import { isShellTool, shellBlockModel } from './shellResult'
import { escapeCurrencyDollars, messageCopyText, parseThinkBlocks, splitMarkdownIntoBlocks } from './markdownUtils'
import { createMarkdownSplitter, type MarkdownSplitter } from './incrementalMarkdown'

// ── Grouping (moved unchanged from MessageBubble.tsx) ─────────────────────────────────────────────────────────────────
export type SearchBlock = Extract<MessageBlock, { type: 'search' }>
export type VersionState = 'current' | 'earlier' | 'removed'

export type BlockGroup =
  | { kind: 'merged-search'; blocks: SearchBlock[] }
  | { kind: 'merged-skill'; blocks: SkillBlock[] }
  | { kind: 'merged-shell'; blocks: SearchBlock[] }
  | { kind: 'single'; block: MessageBlock; index: number }

export function isWebSearchBlock(b: SearchBlock): boolean {
  if (b.toolName !== undefined) return isWebSearchToolName(b.toolName)
  return !b.query.includes('__')
}

/** Searches merge only with the same provider and Exa type: a change starts a new block. Old blocks (no provider) were Brave. */
export const searchKey = (b: SearchBlock): string => (b.provider === 'exa' ? `exa:${b.mode ?? ''}` : 'brave')

/** The shell model of a block, computed once per block object (it was recomputed on every render, D3). */
const modelCache = new WeakMap<MessageBlock, boolean>()
export const shellDone = (b: MessageBlock): boolean => {
  if (!(b.type === 'search' && isShellTool(b.toolName) && b.phase === 'done')) return false
  let done = modelCache.get(b)
  if (done === undefined) {
    done = shellBlockModel({ toolName: b.toolName, args: b.toolArgs, phase: 'done', text: b.formattedContent ?? '', isError: b.shellError }).state === 'done'
    modelCache.set(b, done)
  }
  return done
}
export const shellMs = (b: SearchBlock): number => (b.startedAt && b.endedAt ? b.endedAt - b.startedAt : 0)

export function groupBlocks(blocks: MessageBlock[], skillVersions: Record<string, string> = {}): BlockGroup[] {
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
      groups.push(run.length === 1 ? { kind: 'single', block: run[0], index: i - 1 } : { kind: 'merged-search', blocks: run })
    } else {
      groups.push({ kind: 'single', block: b, index: i })
      i++
    }
  }
  return groups
}

export function isBreakBlock(block: MessageBlock): boolean {
  return block.type === 'stock_chart' || block.type === 'answer' || block.type === 'notice'
}

export type Segment =
  | { kind: 'rail'; blocks: MessageBlock[] }
  | { kind: 'pane'; block: MessageBlock }

export function segmentBlocks(blocks: MessageBlock[]): Segment[] {
  const segments: Segment[] = []
  let rail: MessageBlock[] = []
  for (const block of blocks) {
    if (isBreakBlock(block)) {
      if (rail.length > 0) { segments.push({ kind: 'rail', blocks: rail }); rail = [] }
      segments.push({ kind: 'pane', block })
    } else {
      rail.push(block)
    }
  }
  if (rail.length > 0) segments.push({ kind: 'rail', blocks: rail })
  return segments
}

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type IconType = 'thinking' | 'web-search' | 'mcp' | 'skill'
interface RowBase { key: string; messageId: string; /** The previous sibling's bottom margin (px), drawn before the content. */ gap: number }

export type Row = RowBase & (
  | { kind: 'user'; message: Message }
  | { kind: 'divider'; label: string; message: Message }
  /** An assistant message without blocks (old chats): rendered whole, as before. */
  | { kind: 'legacy'; message: Message }
  | {
      kind: 'rail-group'; group: BlockGroup; iconType: IconType
      /** uiState key: the group's first block id (as the old RailSegment keyed its state). */
      stateKey: string
      /** Last group of its rail segment: draws the end of the line, not a connector. */
      segLast: boolean
      hasNonSearch: boolean; activeThink: boolean; defaultExpanded: boolean
      /** The message has finished: the default is frozen. */
      final: boolean
      messageStreaming: boolean
      skillRemoved: boolean
    }
  | { kind: 'rail-live'; block: SearchBlock }
  | {
      kind: 'answer-block' | 'answer-tail'; blockId: string; index: number; content: string
      /** First or last markdown block of its answer (the answer's top and bottom margins). */
      first: boolean; last: boolean
      /** StreamingCtx for this block (the answer's last block while it streams). */
      streaming: boolean
      cursor: boolean
      thought: { text: string; isThinking: boolean } | null
    }
  | { kind: 'stock-chart'; block: Extract<MessageBlock, { type: 'stock_chart' }> }
  | { kind: 'notice'; block: Extract<MessageBlock, { type: 'notice' }> }
  | {
      kind: 'stats'; working: boolean; error: string | null; stats: GenerationStats | null
      isThinking: boolean; statsStreaming: boolean; copyText: string | null
    }
)

/** The old containers' bottom margins (px): rail segment 0.5rem, stock chart mb-3 / mb-2, notice 0.6rem, answer 0.8rem. */
const TRAIL = { rail: 8, stock: 12, stockError: 8, notice: 9.6, answer: 12.8 }

/** An answer's bottom margin: 0.8rem, unless its only element carries a larger one (a fence or table box is my-4). */
function answerTrail(md: string[], cursor: boolean): number {
  if (cursor || md.length !== 1) return TRAIL.answer
  const b = md[0].trim()
  const lines = b.split('\n')
  if (/^(`{3,}|~{3,})/.test(b) && lines.length > 1 && /^(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1].trim())) return 16
  if (lines.every((l) => l.trim().startsWith('|'))) return 16
  if (lines.length === 1 && /^(\*\s*){3,}$|^(-\s*){3,}$|^(_\s*){3,}$/.test(b)) return 18
  return TRAIL.answer
}

const splitters = new Map<string, MarkdownSplitter>()

function answerMarkdown(block: Extract<MessageBlock, { type: 'answer' }>) {
  const parsed = parseThinkBlocks(block.content, !block.isStreaming)
  let md: string[]
  let closedCount: number
  const fast = parsed.thought === '' && parsed.answer === block.content && !parsed.isThinking
  if (block.isStreaming && fast) {
    let s = splitters.get(block.id)
    if (!s) { s = createMarkdownSplitter(); splitters.set(block.id, s) }
    const r = s.update(block.content)
    md = [...r.closed, ...r.tail]
    closedCount = r.closed.length
  } else {
    splitters.delete(block.id)
    md = splitMarkdownIntoBlocks(escapeCurrencyDollars(parsed.answer))
    closedCount = block.isStreaming ? md.length - 1 : md.length
  }
  return { parsed, md, closedCount }
}

function assistantRows(m: Message, versions: Record<string, VersionState>, final: boolean): Row[] {
  const blocks = m.blocks!
  const rows: Row[] = []
  let trail = 0
  for (const seg of segmentBlocks(blocks)) {
    if (seg.kind === 'rail') {
      const lastBlock = seg.blocks[seg.blocks.length - 1]
      const live = lastBlock?.type === 'search' && lastBlock.phase === 'searching'
      const done = live ? seg.blocks.slice(0, -1) : seg.blocks
      const groups = groupBlocks(done, versions)
      groups.forEach((group, gi) => {
        const iconType: IconType = group.kind === 'merged-search' ? 'web-search' : group.kind === 'merged-shell' ? 'mcp' : group.kind === 'merged-skill' ? 'skill'
          : group.block.type === 'thinking' ? 'thinking' : group.block.type === 'skill' ? 'skill' : isWebSearchBlock(group.block as SearchBlock) ? 'web-search' : 'mcp'
        const lastOf = group.kind === 'single' ? group.block : group.blocks[group.blocks.length - 1]
        const hasNonSearch = blocks.slice(blocks.indexOf(lastOf) + 1).some((b) => b.type !== 'search')
        const activeThink = group.kind === 'single' && group.block.type === 'thinking' && m.isStreaming && group.block.id === blocks[blocks.length - 1].id
        let defaultExpanded = false
        if (group.kind === 'merged-search') defaultExpanded = !hasNonSearch
        else if (group.kind === 'single' && group.block.type === 'skill') defaultExpanded = group.block.phase === 'blocked' || group.block.phase === 'error' // only failures open
        else if (group.kind === 'single' && group.block.type === 'thinking') defaultExpanded = activeThink
        else if (group.kind === 'single' && group.block.type === 'search' && group.block.phase === 'done') defaultExpanded = isWebSearchBlock(group.block) ? !hasNonSearch : false
        const stateKey = group.kind === 'single' ? group.block.id : group.blocks[0].id
        rows.push({
          kind: 'rail-group', key: `${m.id}:${stateKey}`, messageId: m.id, gap: gi === 0 ? trail : 0, group, iconType, stateKey,
          segLast: gi === groups.length - 1, hasNonSearch, activeThink, defaultExpanded, final, messageStreaming: m.isStreaming,
          skillRemoved: group.kind === 'single' && versions[group.block.id] === 'removed',
        })
      })
      if (live) rows.push({ kind: 'rail-live', key: `${m.id}:live:${lastBlock.id}`, messageId: m.id, gap: groups.length === 0 ? trail : 0, block: lastBlock as SearchBlock })
      trail = TRAIL.rail
      continue
    }
    const b = seg.block
    if (b.type === 'stock_chart') {
      rows.push({ kind: 'stock-chart', key: `${m.id}:${b.id}`, messageId: m.id, gap: trail, block: b })
      trail = b.phase === 'error' ? TRAIL.stockError : TRAIL.stock
    } else if (b.type === 'notice') {
      rows.push({ kind: 'notice', key: `${m.id}:${b.id}`, messageId: m.id, gap: trail, block: b })
      trail = TRAIL.notice
    } else if (b.type === 'answer') {
      const { parsed, md, closedCount } = answerMarkdown(b)
      const cursor = b.isStreaming && (parsed.isThinking || parsed.answer !== '')
      const thought = parsed.thought ? { text: parsed.thought, isThinking: parsed.isThinking } : null
      const items = md.length > 0 ? md : cursor || thought ? [''] : []
      items.forEach((content, i) => {
        rows.push({
          kind: i < closedCount ? 'answer-block' : 'answer-tail', key: `${m.id}:${b.id}:${i}`, messageId: m.id, gap: i === 0 ? trail : 0,
          blockId: b.id, index: i, content, first: i === 0, last: i === items.length - 1,
          streaming: b.isStreaming && i === items.length - 1, cursor: cursor && i === items.length - 1, thought: i === 0 ? thought : null,
        })
      })
      trail = items.length > 0 ? answerTrail(md, cursor) : Math.max(trail, TRAIL.answer)
    }
  }
  // The stats row: Working indicators, error, copy and the stats bar (the old bubble's tail), always last.
  const active = m.isStreaming || (!m.isThinking && !m.isSearching && blocks.length > 0)
  const last = blocks[blocks.length - 1]
  const workingAfter = active && !m.stats && !m.error && !blocks.some((x) => x.type === 'answer') && blocks.length > 0
    && !(last.type === 'search' && last.phase === 'searching') && last.type !== 'thinking' && !(last.type === 'skill' && last.phase === 'loading')
  const workingFirst = m.isThinking && !blocks.some((x) => x.type === 'thinking' || x.type === 'answer')
  const finished = m.stats === null && !m.isThinking && !m.isStreaming && !m.isSearching && !m.error && !blocks.some((x) => x.type === 'answer' && x.isStreaming)
  const copy = finished ? messageCopyText(m.content, blocks) : ''
  rows.push({
    kind: 'stats', key: `${m.id}:stats`, messageId: m.id, gap: trail, working: workingFirst || workingAfter, error: m.error, stats: m.stats,
    isThinking: m.isThinking, statsStreaming: m.isStreaming && blocks.some((x) => x.type === 'answer' && x.isStreaming),
    copyText: copy.trim().length > 0 ? copy : null,
  })
  return rows
}

function messageRows(m: Message, versions: Record<string, VersionState>, final: boolean): Row[] {
  if (m.role === 'divider') return [{ kind: 'divider', key: `${m.id}:divider`, messageId: m.id, gap: 0, label: m.content, message: m }]
  if (m.role === 'user') return [{ kind: 'user', key: `${m.id}:user`, messageId: m.id, gap: 0, message: m }]
  if (!m.blocks || m.blocks.length === 0) return [{ kind: 'legacy', key: `${m.id}:legacy`, messageId: m.id, gap: 0, message: m }]
  return assistantRows(m, versions, final)
}

/** A message's skill versions, as a cache key (rows are rebuilt only when one of them changes). */
const versionSig = (m: Message, v: Record<string, VersionState>): string =>
  m.blocks?.some((b) => b.type === 'skill') ? m.blocks.filter((b) => b.type === 'skill').map((b) => v[b.id] ?? '').join(',') : ''

const completedCache = new WeakMap<Message, { sig: string; rows: Row[] }>()

/** Shallow equality three levels deep (rows hold groups, which hold arrays of blocks; blocks compare by identity). */
function same(a: unknown, b: unknown, depth = 3): boolean {
  if (a === b) return true
  if (depth === 0 || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1))
}

/**
 * Rows for the completed messages and the streaming one. `prev` (the last result) lets unchanged rows of the streaming
 * message keep their identity.
 */
export function buildRows(completed: Message[], streaming: Message | null, skillVersions: Record<string, VersionState>, prev?: readonly Row[]): Row[] {
  const out: Row[] = []
  for (const m of completed) {
    const sig = versionSig(m, skillVersions)
    let hit = completedCache.get(m)
    if (!hit || hit.sig !== sig) {
      for (const b of m.blocks ?? []) splitters.delete(b.id)
      hit = { sig, rows: messageRows(m, skillVersions, true) }
      completedCache.set(m, hit)
    }
    for (const r of hit.rows) out.push(r)
  }
  if (streaming) {
    const old = new Map<string, Row>()
    if (prev) for (const r of prev) if (r.messageId === streaming.id) old.set(r.key, r)
    for (const r of messageRows(streaming, skillVersions, false)) {
      const o = old.get(r.key)
      out.push(o && same(o, r) ? o : r)
    }
  }
  return out
}

/** messageId → index of its first row (for jumping to a message). */
export function messageRowIndex(rows: readonly Row[]): Map<string, number> {
  const idx = new Map<string, number>()
  rows.forEach((r, i) => { if (!idx.has(r.messageId)) idx.set(r.messageId, i) })
  return idx
}
