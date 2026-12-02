// specs/chat-renderer-rebuild.md 5.3: one scroll writer, at most one write per frame, none while the user has scrolled up.
import { describe, it, expect, vi } from 'vitest'
import { createScrollController } from '../scrollController'

function setup(m = { scrollTop: 0, scrollHeight: 1000, clientHeight: 500 }) {
  const write = vi.fn()
  const c = createScrollController(write)
  c.metrics(m)
  c.setStreaming(true)
  return { c, write }
}

describe('scrollController', () => {
  it('follows the bottom: pins once per frame, only when the content height changed', () => {
    const { c, write } = setup()
    c.frame()
    expect(write).toHaveBeenLastCalledWith(500)
    c.metrics({ scrollTop: 500 })
    c.frame(); c.frame()
    expect(write).toHaveBeenCalledTimes(1)
    c.metrics({ scrollHeight: 1100 }); c.frame()
    expect(write).toHaveBeenLastCalledWith(600)
    expect(write).toHaveBeenCalledTimes(2)
  })
  it('growth between frames: several metric updates, one write with the latest height', () => {
    const { c, write } = setup()
    c.frame(); write.mockClear()
    c.metrics({ scrollHeight: 1100 }); c.metrics({ scrollHeight: 1200 }); c.metrics({ scrollHeight: 1300 })
    c.frame()
    expect(write.mock.calls).toEqual([[800]])
  })
  it('zero writes while the user has scrolled up, across 60 growing ticks', () => {
    const { c, write } = setup()
    c.frame(); write.mockClear()
    c.intent('up')
    c.metrics({ scrollTop: 300 })
    for (let i = 0; i < 60; i++) { c.metrics({ scrollHeight: 1000 + i * 20 }); c.frame() }
    expect(write).not.toHaveBeenCalled()
    expect(c.following).toBe(false)
  })
  it('no resume by timing or by position alone: only a downward intent near the bottom resumes', () => {
    vi.useFakeTimers()
    const { c, write } = setup()
    c.frame(); write.mockClear()
    c.intent('up')
    c.metrics({ scrollTop: 490 }) // near the bottom, but the gesture was upward
    vi.advanceTimersByTime(5000)
    for (let i = 0; i < 10; i++) c.frame()
    expect(c.following).toBe(false)
    c.intent('down'); c.frame()
    expect(c.following).toBe(true)
    c.metrics({ scrollHeight: 1200 }); c.frame()
    expect(write).toHaveBeenLastCalledWith(700)
    vi.useRealTimers()
  })
  it('a downward intent far from the bottom does not resume', () => {
    const { c } = setup({ scrollTop: 0, scrollHeight: 5000, clientHeight: 500 })
    c.intent('up'); c.intent('down'); c.frame()
    expect(c.following).toBe(false)
  })
  it('snapToBottom resumes and writes even without a height change', () => {
    const { c, write } = setup()
    c.frame(); c.metrics({ scrollTop: 500 }); c.intent('up'); c.metrics({ scrollTop: 0 }); write.mockClear()
    c.snapToBottom(); c.frame()
    expect([c.following, write.mock.calls]).toEqual([true, [[500]]])
  })
  it('a zero-height container never writes and never produces NaN', () => {
    const { c, write } = setup({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 })
    c.frame(); c.snapToBottom(); c.frame()
    expect(write).not.toHaveBeenCalled()
    c.metrics({ clientHeight: 400, scrollHeight: 900 }); c.frame()
    expect(write).toHaveBeenLastCalledWith(500)
  })
  it('not streaming: growth never pins (a reader or another component may have scrolled)', () => {
    const { c, write } = setup()
    c.frame(); write.mockClear()
    c.setStreaming(false)
    c.metrics({ scrollTop: 100 })
    for (let i = 0; i < 10; i++) { c.metrics({ scrollHeight: 1100 + i * 50 }); c.frame() }
    expect(write).not.toHaveBeenCalled()
  })
  it('a snap keeps the bottom while rows settle, and stops at the first frame without a height change', () => {
    const { c, write } = setup()
    c.setStreaming(false)
    c.snapToBottom(); c.frame()
    c.metrics({ scrollHeight: 1300 }); c.frame()
    c.metrics({ scrollHeight: 1450 }); c.frame()
    expect(write.mock.calls).toEqual([[500], [800], [950]])
    c.frame() // stable: settling ends
    c.metrics({ scrollHeight: 1600 }); c.frame()
    expect(write).toHaveBeenCalledTimes(3)
  })
  it('a user intent ends a snap that is still settling', () => {
    const { c, write } = setup()
    c.setStreaming(false)
    c.snapToBottom(); c.frame(); write.mockClear()
    c.intent('up'); c.metrics({ scrollHeight: 1300 }); c.frame()
    expect(write).not.toHaveBeenCalled()
  })
})
