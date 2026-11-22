import { describe, it, expect, vi, afterEach } from 'vitest'
import { appendOutput, errorFromOutput, MAX_LOG_LINES, mtplxModelFromOutput, throttle } from '../daemonOutput'

afterEach(() => vi.useRealTimers())

describe('appendOutput', () => {
  it('splits chunks into lines, drops blanks and ANSI codes, and caps the log', () => {
    expect(appendOutput(['a'], '\x1b[32mb\x1b[0m\r\n\nc  \rd')).toEqual(['a', 'b', 'c', 'd'])
    const big = appendOutput([], Array.from({ length: MAX_LOG_LINES + 5 }, (_, i) => `l${i}`).join('\n'))
    expect(big).toHaveLength(MAX_LOG_LINES)
    expect(big[0]).toBe('l5')
  })

  it('returns a new array (state snapshots stay immutable)', () => {
    const log = ['a']
    expect(appendOutput(log, 'b')).not.toBe(log)
    expect(log).toEqual(['a'])
  })
})

describe('mtplxModelFromOutput', () => {
  it('reads the banner, and prefers the later error line', () => {
    expect(mtplxModelFromOutput(['│    Loading  org/Model-A  │'])).toBe('org/Model-A')
    expect(mtplxModelFromOutput(['│    Loading  org/Model-A  │', 'model: org/Model-B'])).toBe('org/Model-B')
    expect(mtplxModelFromOutput(['Loading weights...'])).toBeNull()
  })
})

describe('errorFromOutput', () => {
  it('joins the first error with its try: hints; null without an error line', () => {
    expect(errorFromOutput(['error: boom', 'try: x', 'try: y'])).toBe('boom. Try: x or y')
    expect(errorFromOutput(['Error: boom'])).toBe('boom')
    expect(errorFromOutput(['all good'])).toBeNull()
  })
})

describe('throttle', () => {
  it('runs the first call now, then at most once per window, and never drops the last call', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const t = throttle(fn, 250)
    t(); t(); t()
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(250)
    expect(fn).toHaveBeenCalledTimes(2)
  })
})
