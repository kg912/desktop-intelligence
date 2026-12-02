// specs/chat-renderer-rebuild.md 5.4: expansion and similar UI state live in a store keyed by block id.
import { describe, it, expect, vi } from 'vitest'
import { createUiState } from '../uiState'

describe('uiState', () => {
  it('a toggle survives (the store outlives rows) and wins over the default', () => {
    const s = createUiState()
    expect(s.expanded('b1', true, false)).toBe(true)
    s.setExpanded('b1', false)
    expect(s.expanded('b1', true, false)).toBe(false)
  })
  it('a default follows the live rule until the block is final, then is frozen', () => {
    const s = createUiState()
    expect(s.expanded('w', true, false)).toBe(true)     // web search open while nothing follows
    expect(s.expanded('w', false, true)).toBe(false)    // a later non-search block arrived, message final → frozen
    expect(s.expanded('w', true, true)).toBe(false)     // frozen: a later recomputation does not change it
  })
  it('generic values, subscription and clear (chat switch)', () => {
    const s = createUiState()
    const fn = vi.fn()
    const off = s.subscribe(fn)
    s.set('x:scrollable', true)
    expect(s.get('x:scrollable')).toBe(true)
    expect(fn).toHaveBeenCalledTimes(1)
    s.set('x:scrollable', true)
    expect(fn).toHaveBeenCalledTimes(1) // unchanged value: no notification
    s.clear()
    expect(s.get('x:scrollable')).toBeUndefined()
    expect(s.expanded('w', true, false)).toBe(true)
    off()
  })
})
