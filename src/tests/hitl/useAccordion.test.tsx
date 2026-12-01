// specs/agent-shell-v3.md V12, Y21 (jsdom half): one shared motion hook. The open class and aria-expanded follow the
// state; the body stays mounted about 300 ms after collapse so the close animates real content; under
// prefers-reduced-motion every duration is 0. The CSS carries the exact timings and the reduced-motion rules.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { renderHook, act, cleanup } from '@testing-library/react'
import { useAccordion, MOTION, motionDurations } from '../../renderer/src/hooks/useAccordion'

const setReduced = (on: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({ matches: on && q.includes('prefers-reduced-motion'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
}
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('useAccordion', () => {
  it('collapsed by default; open toggles the class and aria-expanded; the body stays mounted ~300 ms after collapse', () => {
    setReduced(false)
    vi.useFakeTimers()
    const { result } = renderHook(() => useAccordion())
    expect([result.current.open, result.current.mounted, result.current.triggerProps['aria-expanded'], result.current.bodyClass]).toEqual([false, false, false, 'shell-accordion'])
    act(() => result.current.toggle())
    // Mounted closed first, so the height has a frame to animate from; the open class follows two frames later.
    expect([result.current.open, result.current.mounted, result.current.triggerProps['aria-expanded'], result.current.bodyClass]).toEqual([true, true, true, 'shell-accordion'])
    act(() => { vi.advanceTimersByTime(40) })
    expect(result.current.bodyClass).toBe('shell-accordion open')
    act(() => result.current.toggle())
    expect([result.current.open, result.current.mounted]).toEqual([false, true])
    act(() => { vi.advanceTimersByTime(299) })
    expect(result.current.mounted).toBe(true)
    act(() => { vi.advanceTimersByTime(2) })
    expect(result.current.mounted).toBe(false)
  })

  it('reduced motion: every duration is 0 and the body unmounts at once', () => {
    setReduced(true)
    vi.useFakeTimers()
    expect(Object.values(motionDurations()).every((v) => v === 0)).toBe(true)
    const { result } = renderHook(() => useAccordion())
    act(() => result.current.toggle())
    act(() => result.current.toggle())
    act(() => { vi.advanceTimersByTime(0) })
    expect(result.current.mounted).toBe(false)
  })

  it('the durations are the spec\'s', () => {
    setReduced(false)
    expect(MOTION).toEqual({ expandMs: 280, fadeMs: 220, unmountMs: 300, chevronMs: 150, paneInMs: 180, paneOutMs: 140, chipMs: 120 })
    expect(motionDurations()).toEqual(MOTION)
  })
})

describe('the CSS (V12)', () => {
  const css = readFileSync(join(__dirname, '../../renderer/src/styles/globals.css'), 'utf8')
  it('timings: 280 ms cubic-bezier height, 220 ms opacity, 150 ms chevron, 120 ms chips, pane 16 px over 180 ms in and 140 ms out', () => {
    expect(css).toMatch(/\.shell-accordion \{[^}]*grid-template-rows: 0fr;[^}]*transition:\s*grid-template-rows 280ms cubic-bezier\(0\.4, 0, 0\.2, 1\),\s*opacity 220ms ease;/)
    expect(css).toMatch(/\.shell-chevron \{[^}]*transition: transform 150ms ease;/)
    expect(css).toMatch(/\.shell-chevron\.open \{[^}]*transform: rotate\(90deg\);/)
    expect(css).toMatch(/\.shell-chip \{[^}]*transition: opacity 120ms ease, color 120ms ease, border-color 120ms ease;/)
    expect(css).toMatch(/@keyframes shell-pane-in \{ from \{ transform: translateX\(16px\); opacity: 0 \}/)
    expect(css).toMatch(/\.shell-pane-in \{ animation: shell-pane-in 180ms ease-out both; \}/)
    expect(css).toMatch(/\.shell-pane-out \{ animation: shell-pane-out 140ms ease-in both; \}/)
  })
  it('a reduced-motion rule turns every one of them off', () => {
    const rules = css.split('@media (prefers-reduced-motion: reduce) {').slice(1).map((r) => r.slice(0, r.indexOf('\n}') + 2))
    const rule = rules.find((r) => r.includes('.shell-accordion')) ?? ''
    for (const sel of ['.shell-accordion', '.shell-chevron', '.shell-chip']) expect(rule).toContain(sel)
    expect(rule).toMatch(/transition: none/)
    expect(rule).toMatch(/\.shell-pane-in, \.shell-pane-out \{ animation: none; \}/)
  })
})
