// specs/chat-renderer-rebuild.md 5.1: the row model. Stable keys, completed rows keep identity across streaming ticks,
// and grouping, icons and default expansion match the old RailSegment (its derivation is copied below as the oracle).
import { describe, it, expect } from 'vitest'
import { buildRows, messageRowIndex, groupBlocks, segmentBlocks, isWebSearchBlock, type Row } from '../chatRows'
import { chatFixtureMessages, streamingFixture } from '../../gallery/chatFixtures'
import type { Message } from '../../components/chat/MessageBubble'
import type { MessageBlock } from '../../../../shared/types'

type SearchBlock = Extract<MessageBlock, { type: 'search' }>
const msg = (id: string, blocks: MessageBlock[], extra: Partial<Message> = {}): Message => ({
  id, role: 'assistant', content: '', stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null, blocks, ...extra,
})
const skill = (id: string, phase: string, extra = {}) => ({ id, type: 'skill', slug: `s-${id}`, name: id, phase, contentHash: `h${id}`, ...extra }) as unknown as MessageBlock
const web = (id: string, phase: SearchBlock['phase'] = 'done', extra = {}): MessageBlock => ({ id, type: 'search', query: id, toolName: 'brave_web_search', phase, results: [], ...extra })
const tool = (id: string, toolName: string, phase: SearchBlock['phase'] = 'done'): MessageBlock => ({ id, type: 'search', query: 'q', toolName, phase, formattedContent: 'ok' })

/** Extra cases the fixtures lack: skills, live and errored searches, file tools, a running shell, notices, charts. */
function edgeMessages(): Message[] {
  return [
    msg('e1', [skill('k1', 'done'), skill('k2', 'done'), skill('k3', 'error'), web('w1'), web('w2', 'done', { provider: 'exa', mode: 'fast' }), tool('f1', 'fs_edit'), { id: 'n1', type: 'notice', endReason: 'length', text: 'Stopped at the limit.' }]),
    msg('e2', [web('w3'), web('w4'), { id: 'a1', type: 'answer', content: 'Done.', isStreaming: false }, { id: 'sc', type: 'stock_chart', symbol: 'ACME', fileUri: 'file:///work/charts/acme.html', phase: 'ready' }]),
    msg('e3', [{ id: 't1', type: 'thinking', content: 'x' }, tool('m1', 'memory__search_nodes', 'error'), web('w5', 'searching')], { isStreaming: true }),
    msg('e4', [{ id: 't2', type: 'thinking', content: 'thinking now' }], { isStreaming: true }),
    msg('e5', [skill('k4', 'blocked'), skill('k5', 'done'), skill('k6', 'done')]),
  ]
}

/** The old RailSegment derivation, verbatim in substance: per group, its icon and default expansion. */
function oracle(m: Message, skillVersions: Record<string, string>) {
  const all = m.blocks!
  const out: Array<{ key: string; icon: string; expanded: boolean; last: boolean }> = []
  for (const seg of segmentBlocks(all)) {
    if (seg.kind !== 'rail') continue
    const lastBlock = seg.blocks[seg.blocks.length - 1]
    const live = lastBlock?.type === 'search' && lastBlock.phase === 'searching'
    const done = live ? seg.blocks.slice(0, -1) : seg.blocks
    const groups = groupBlocks(done, skillVersions)
    groups.forEach((g, gi) => {
      const icon = g.kind === 'merged-search' ? 'web-search' : g.kind === 'merged-shell' ? 'mcp' : g.kind === 'merged-skill' ? 'skill'
        : g.block.type === 'thinking' ? 'thinking' : g.block.type === 'skill' ? 'skill' : isWebSearchBlock(g.block as SearchBlock) ? 'web-search' : 'mcp'
      const lastOf = g.kind === 'single' ? g.block : g.blocks[g.blocks.length - 1]
      const hasNonSearch = all.slice(all.indexOf(lastOf) + 1).some((b) => b.type !== 'search')
      const activeThink = g.kind === 'single' && g.block.type === 'thinking' && m.isStreaming && g.block.id === all[all.length - 1].id
      let ex = false
      if (g.kind === 'merged-search') ex = !hasNonSearch
      else if (g.kind === 'single' && g.block.type === 'skill') ex = g.block.phase === 'blocked' || g.block.phase === 'error'
      else if (g.kind === 'single' && g.block.type === 'thinking') ex = activeThink
      else if (g.kind === 'single' && g.block.type === 'search' && g.block.phase === 'done') ex = isWebSearchBlock(g.block as SearchBlock) ? !hasNonSearch : false
      out.push({ key: g.kind === 'single' ? g.block.id : g.blocks[0].id, icon, expanded: ex, last: gi === groups.length - 1 })
    })
  }
  return out
}

const railRows = (rows: Row[], id: string) => rows.filter((r): r is Extract<Row, { kind: 'rail-group' }> => r.kind === 'rail-group' && r.messageId === id)

describe('buildRows', () => {
  it('keys are unique and stable across builds', () => {
    const a = buildRows(chatFixtureMessages(), null, {})
    const b = buildRows(chatFixtureMessages(), null, {})
    expect(new Set(a.map((r) => r.key)).size).toBe(a.length)
    expect(a.map((r) => r.key)).toEqual(b.map((r) => r.key))
  })

  it('one row per rail group, closed markdown block, chart, notice, user turn and stats bar (not per message)', () => {
    const rows = buildRows(chatFixtureMessages(), null, {})
    const tall = rows.filter((r) => r.messageId === 'tall')
    expect(tall.length).toBeGreaterThan(30)
    expect(tall.filter((r) => r.kind === 'stats')).toHaveLength(1)
    expect(tall[tall.length - 1].kind).toBe('stats')
    expect(rows.filter((r) => r.kind === 'user')).toHaveLength(32)
    expect(rows.filter((r) => r.kind === 'divider')).toHaveLength(1)
    const charts = tall.filter((r) => r.kind === 'answer-block' && /^```(matplotlib|echarts|mermaid)/.test(r.content))
    expect(charts).toHaveLength(4)
  })

  it('grouping, icons and default expansion match the old RailSegment over the fixtures and edge cases', () => {
    const versions = { k2: 'earlier' as const }
    const messages = [...chatFixtureMessages(), ...edgeMessages()].filter((m) => m.role === 'assistant' && m.blocks?.length)
    const rows = buildRows(messages.filter((m) => !m.isStreaming), null, versions)
    for (const m of messages) {
      const got = m.isStreaming ? railRows(buildRows([], m, versions), m.id) : railRows(rows, m.id)
      expect(got.map((r) => ({ key: r.stateKey, icon: r.iconType, expanded: r.defaultExpanded, last: r.segLast })), m.id).toEqual(oracle(m, versions))
    }
  })

  it('a trailing live search becomes its own row after the rail groups', () => {
    const rows = buildRows([], edgeMessages()[2], {})
    const kinds = rows.map((r) => r.kind)
    expect(kinds).toEqual(['rail-group', 'rail-group', 'rail-live', 'stats'])
  })

  it('completed rows keep identity across streaming ticks; only the tail changes', () => {
    const { completed, streaming } = streamingFixture()
    const r1 = buildRows(completed, streaming, {})
    const blocks2 = streaming.blocks!.map((b) => (b.type === 'answer' && b.isStreaming ? { ...b, content: b.content + ' more words' } : b))
    const r2 = buildRows(completed, { ...streaming, blocks: blocks2 }, {}, r1)
    const changed = r2.filter((r, i) => r !== r1[i])
    expect(r2.length).toBe(r1.length)
    expect(changed.map((r) => r.kind)).toEqual(['answer-tail'])
    // a new paragraph closes the tail: the closed block keeps its key, a new tail row follows
    const blocks3 = blocks2.map((b) => (b.type === 'answer' && b.isStreaming ? { ...b, content: b.content + '\n\nnext' } : b))
    const r3 = buildRows(completed, { ...streaming, blocks: blocks3 }, {}, r2)
    expect(r3.length).toBe(r2.length + 1)
    const tailKey = r2.find((r) => r.kind === 'answer-tail')!.key
    expect(r3.find((r) => r.key === tailKey)!.kind).toBe('answer-block')
    expect(r3.filter((r) => r.messageId !== 'tall').every((r, i) => r === r2[i])).toBe(true)
  })

  it('the default expansion of a finished message is frozen data on the row (no live flip on rebuild)', () => {
    const m = msg('f', [web('a'), web('b'), { id: 'ans', type: 'answer', content: 'x', isStreaming: false }])
    const [g] = railRows(buildRows([m], null, {}), 'f')
    expect([g.defaultExpanded, g.final]).toEqual([false, true])
  })

  it('exposes the first row index per message', () => {
    const rows = buildRows(chatFixtureMessages(), null, {})
    const idx = messageRowIndex(rows)
    expect(rows[idx.get('tall')!].messageId).toBe('tall')
    expect(idx.get('u0')).toBe(0)
    expect(rows[idx.get('tall')! - 1].messageId).toBe('u-tall')
  })

  it('carries the old margins between rows: rail end 8, answer end 12.8 (16 after a lone fence), notice 9.6', () => {
    const rows = buildRows([
      msg('g', [web('a'), { id: 'ans', type: 'answer', content: '```ts\nx\n```', isStreaming: false }, { id: 'n', type: 'notice', endReason: 'length', text: 't' }]),
    ], null, {})
    expect(rows.map((r) => [r.kind, r.gap])).toEqual([['rail-group', 0], ['answer-block', 8], ['notice', 16], ['stats', 9.6]])
  })
})
