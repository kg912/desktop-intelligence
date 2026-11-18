import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { useRef } from 'react'
import { useSignal } from '@preact/signals-react/runtime'
import { InputEditor } from '../../renderer/src/components/layout/InputEditor'

vi.mock('@preact/signals-react/runtime', () => {
  const { useState, useRef } = require('react')
  return {
    useSignals: () => {},
    useSignal: (init: any) => {
      const ref = useRef<any>(null)
      const [, forceUpdate] = useState(0)
      if (!ref.current) {
        ref.current = {
          _val: init,
          get value() { return this._val },
          set value(v) { this._val = v; forceUpdate((x: number) => x + 1) },
          peek() { return this._val },
        }
      }
      return ref.current
    },
  }
})

let sig: any
function Harness({ initial = '' }: { initial?: string }) {
  sig = useSignal(initial)
  const ref = useRef<HTMLTextAreaElement>(null)
  return <InputEditor textareaRef={ref} handleKeyDown={vi.fn()} textAreaSignal={sig} />
}
const mirror = () => document.querySelector('[data-ie-mirror]') as HTMLDivElement
const type = (v: string) => act(() => { fireEvent.change(screen.getByRole('textbox'), { target: { value: v } }) })

describe('InputEditor shell', () => {
  afterEach(() => cleanup())

  it('mirrors the text escaped, with a zero-width space after a trailing newline', () => {
    render(<Harness />)
    type('a < b & c\n')
    expect(mirror().innerHTML).toBe('a &lt; b &amp; c\n​')
    expect(mirror().getAttribute('aria-hidden')).toBe('true')
  })

  it('skips the mirror write when the HTML would not change', () => {
    render(<Harness initial="same" />)
    const setter = vi.spyOn(mirror(), 'innerHTML', 'set')
    act(() => { sig.value = 'same' })
    expect(setter).not.toHaveBeenCalled()
    type('different')
    expect(setter).toHaveBeenCalledTimes(1)
  })

  it('switches the mirror off above 12,000 characters and back on below', () => {
    render(<Harness />)
    const wrap = mirror().parentElement as HTMLElement
    type('x'.repeat(12_000))
    expect(wrap.getAttribute('data-ie-tier')).toBe('lite')
    type('x'.repeat(12_001))
    expect(wrap.getAttribute('data-ie-tier')).toBe('off')
    expect(mirror().innerHTML).toBe('')
    type('short')
    expect(wrap.getAttribute('data-ie-tier')).toBe('full')
    expect(mirror().innerHTML).toBe('short')
  })

  it('reads no layout while typing', () => {
    const reads = vi.fn().mockReturnValue(0)
    for (const p of ['scrollHeight', 'offsetHeight', 'clientHeight', 'offsetWidth', 'clientWidth']) {
      Object.defineProperty(HTMLElement.prototype, p, { get: reads, configurable: true })
    }
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    try {
      render(<Harness />)
      type('one'); type('one two'); type('one two\nthree')
      expect(reads).not.toHaveBeenCalled()
      expect(rect).not.toHaveBeenCalled()
    } finally {
      for (const p of ['scrollHeight', 'offsetHeight', 'clientHeight', 'offsetWidth', 'clientWidth']) delete (HTMLElement.prototype as any)[p]
      rect.mockRestore()
    }
  })

  it('shows the textarea text during IME composition', () => {
    render(<Harness />)
    const ta = screen.getByRole('textbox')
    fireEvent.compositionStart(ta)
    expect(ta.parentElement!.hasAttribute('data-composing')).toBe(true)
    fireEvent.compositionEnd(ta)
    expect(ta.parentElement!.hasAttribute('data-composing')).toBe(false)
  })
})
