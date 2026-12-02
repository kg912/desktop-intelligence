// specs/chat-renderer-rebuild.md 5.2: heights by row key, owned outside React; the window is computed from them.
import { describe, it, expect } from 'vitest'
import { RowHeightCache, computeWindow, shiftAbove } from '../rowHeightCache'

describe('RowHeightCache', () => {
  it('stores heights by key, reports changes, clears', () => {
    const c = new RowHeightCache()
    expect(c.get('a')).toBeUndefined()
    expect(c.set('a', 40)).toBe(true)
    expect(c.set('a', 40)).toBe(false)
    expect(c.set('a', 40.2)).toBe(true)
    c.clear()
    expect(c.get('a')).toBeUndefined()
  })
})

describe('computeWindow', () => {
  const h = Array.from({ length: 100 }, () => 50) // 5000 px
  it('covers the viewport plus overscan and sizes the spacers from the heights', () => {
    const w = computeWindow(h, 1000, 500, 750)
    // visible 1000..1500, overscan 250..2250 → rows 5..44
    expect([w.start, w.end]).toEqual([5, 45])
    expect(w.padTop).toBe(250)
    expect(w.padBottom).toBe(5000 - 45 * 50)
  })
  it('clamps at both ends and handles an empty list', () => {
    expect(computeWindow(h, 0, 500, 750)).toMatchObject({ start: 0, padTop: 0 })
    expect(computeWindow(h, 4500, 500, 750)).toMatchObject({ end: 100, padBottom: 0 })
    expect(computeWindow([], 0, 500, 750)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 })
  })
  it('caps the mounted rows, keeping the visible ones', () => {
    const tiny = Array.from({ length: 10_000 }, () => 2)
    const w = computeWindow(tiny, 10_000, 100, 1000, 120)
    expect(w.end - w.start).toBeLessThanOrEqual(120)
    expect(w.start * 2).toBeLessThanOrEqual(10_000)
    expect(w.end * 2).toBeGreaterThanOrEqual(10_100)
  })
})

describe('shiftAbove', () => {
  // rows of 100 at list y 0,100,200,300; the viewport top at 250
  const sizes = [100, 100, 100, 100]
  it('sums the height changes of rows wholly above the viewport top', () => {
    expect(shiftAbove(sizes, [[0, 130], [1, 80]], 250)).toBe(10)
  })
  it('ignores the row the viewport top is inside, and rows below', () => {
    expect(shiftAbove(sizes, [[2, 150], [3, 50]], 250)).toBe(0)
  })
  it('a row ending exactly at the viewport top is above', () => {
    expect(shiftAbove(sizes, [[1, 120]], 200)).toBe(20)
  })
})
