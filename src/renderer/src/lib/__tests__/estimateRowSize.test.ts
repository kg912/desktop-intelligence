// specs/chat-renderer-rebuild.md 5.2 and Phase 0 check 5: the fallback estimate per kind, and the bound on mounted rows.
import { describe, it, expect } from 'vitest'
import { estimateRowSize, MAX_MOUNTED_ROWS, MIN_ROW_HEIGHT } from '../estimateRowSize'
import { computeWindow } from '../rowHeightCache'
import { buildRows } from '../chatRows'
import { chatFixtureMessages } from '../../gallery/chatFixtures'

describe('estimateRowSize', () => {
  const rows = buildRows(chatFixtureMessages(), null, {})
  it('gives every fixture row a positive estimate', () => {
    for (const r of rows) expect(estimateRowSize(r)).toBeGreaterThan(0)
  })
  it('estimates a long answer block taller than a short one, and a chart block at its reserved box', () => {
    const md = rows.filter((r) => r.kind === 'answer-block')
    const long = md.find((r) => r.kind === 'answer-block' && r.content.includes('```ts'))!
    const short = md.find((r) => r.kind === 'answer-block' && r.content.length < 140)!
    expect(estimateRowSize(long)).toBeGreaterThan(estimateRowSize(short))
    const chart = md.find((r) => r.kind === 'answer-block' && r.content.startsWith('```matplotlib'))!
    expect(estimateRowSize(chart)).toBeGreaterThanOrEqual(300)
  })
  it('the bound holds: a 1600 px viewport with 1.5 viewports of overscan each side never mounts more than MAX_MOUNTED_ROWS', () => {
    const heights = Array.from({ length: 5000 }, () => MIN_ROW_HEIGHT)
    for (const top of [0, 20_000, 5000 * MIN_ROW_HEIGHT - 1600]) {
      const w = computeWindow(heights, top, 1600, 2400, MAX_MOUNTED_ROWS)
      expect(w.end - w.start).toBeLessThanOrEqual(MAX_MOUNTED_ROWS)
    }
    expect(MAX_MOUNTED_ROWS).toBeLessThan(400)
  })
})
