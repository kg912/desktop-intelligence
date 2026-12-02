/**
 * Row heights by row key, owned outside React and cleared on chat switch (specs/chat-renderer-rebuild.md 5.2), and the
 * window maths over them: which rows are mounted and how tall the spacers above and below are. A remounted row starts
 * at its last measured height, so nothing below it moves.
 */
export class RowHeightCache {
  private map = new Map<string, number>()
  get(key: string): number | undefined { return this.map.get(key) }
  /** true when the height changed. */
  set(key: string, height: number): boolean {
    if (this.map.get(key) === height) return false
    this.map.set(key, height)
    return true
  }
  clear(): void { this.map.clear() }
}

export interface RowWindow { start: number; end: number; padTop: number; padBottom: number }

/**
 * Rows [start, end) intersecting [top - overscan, top + viewport + overscan] in list coordinates, with the spacer
 * sizes. At most `max` rows: the overscan is trimmed (the visible rows always stay).
 */
export function computeWindow(heights: readonly number[], top: number, viewport: number, overscan: number, max = Infinity): RowWindow {
  const n = heights.length
  if (n === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 }
  const at: number[] = new Array(n + 1)
  at[0] = 0
  for (let i = 0; i < n; i++) at[i + 1] = at[i] + heights[i]
  /** First row whose bottom is past y. */
  const rowAt = (y: number): number => {
    let lo = 0, hi = n - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid + 1] > y) hi = mid; else lo = mid + 1 }
    return lo
  }
  let start = rowAt(Math.max(0, top - overscan))
  let end = rowAt(Math.min(at[n], top + viewport + overscan) - 0.001) + 1
  if (end - start > max) {
    const vs = rowAt(Math.max(0, top)), ve = rowAt(Math.min(at[n], top + viewport) - 0.001) + 1
    const spare = Math.max(0, max - (ve - vs))
    const above = Math.min(vs - start, Math.floor(spare / 2))
    start = vs - above
    end = Math.min(end, ve + (spare - above))
  }
  return { start, end, padTop: at[start], padBottom: at[n] - at[end] }
}
