// specs/chat-renderer-rebuild.md 5.6: row measurement pauses while an accordion animates and is flushed once after.
import { describe, it, expect, vi } from 'vitest'
import { createMotionGate } from '../motionGate'

describe('motionGate', () => {
  it('whenIdle runs at once when nothing moves', () => {
    const g = createMotionGate()
    const cb = vi.fn()
    g.whenIdle(cb)
    expect(cb).toHaveBeenCalledTimes(1)
  })
  it('waits for every running animation to end, then runs each waiter once', () => {
    const g = createMotionGate()
    const a = vi.fn(), b = vi.fn()
    g.begin(); g.begin()
    g.whenIdle(a); g.whenIdle(b)
    expect(g.active).toBe(true)
    g.end()
    expect(a).not.toHaveBeenCalled()
    g.end()
    expect([a.mock.calls.length, b.mock.calls.length, g.active]).toEqual([1, 1, false])
    g.end() // unbalanced end: no effect
    expect(a).toHaveBeenCalledTimes(1)
  })
  it('a cancelled waiter does not run', () => {
    const g = createMotionGate()
    const a = vi.fn()
    g.begin()
    const cancel = g.whenIdle(a)
    cancel()
    g.end()
    expect(a).not.toHaveBeenCalled()
  })
})
