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

function Harness({ initial = '' }: { initial?: string }) {
  const sig = useSignal(initial)
  const ref = useRef<HTMLTextAreaElement>(null)
  return <InputEditor textareaRef={ref} handleKeyDown={vi.fn()} textAreaSignal={sig} />
}
const mirror = () => document.querySelector('[data-ie-mirror]') as HTMLDivElement
const ta = () => screen.getByRole('textbox') as HTMLTextAreaElement
const SK = '<span class="ie-sk">/</span>'
// React's onSelect follows the selection on key/mouse events; this mimics an arrow key moving the caret.
const moveCaret = (at: number) => act(() => { ta().focus(); ta().setSelectionRange(at, at); fireEvent.keyUp(ta(), { key: 'ArrowLeft' }) })
const typeTo = (v: string) => act(() => { ta().focus(); fireEvent.change(ta(), { target: { value: v } }); ta().setSelectionRange(v.length, v.length); fireEvent.keyUp(ta(), { key: v.slice(-1) }) })

afterEach(cleanup)

describe('InputEditor phase 2b', () => {
  it('spellcheck is off on the textarea', () => {
    render(<Harness />)
    expect(ta().getAttribute('spellcheck')).toBe('false')
  })

  it('typing a lone "/" lights it; typing on, or moving the caret away, clears it', () => {
    render(<Harness />)
    typeTo('hi /')
    expect(mirror().innerHTML).toBe('hi ' + SK)
    moveCaret(2)
    expect(mirror().innerHTML).toBe('hi /')
    moveCaret(4)
    expect(mirror().innerHTML).toBe('hi ' + SK)
    typeTo('hi / ')
    expect(mirror().innerHTML).toBe('hi / ')
  })

  it('caret moves that change nothing do not rewrite the mirror', () => {
    render(<Harness initial={'abc def'} />)
    const spy = vi.spyOn(mirror(), 'innerHTML', 'set')
    moveCaret(1); moveCaret(5); moveCaret(7)
    expect(spy).not.toHaveBeenCalled()
  })

  it('a selection (not a caret) never lights the slash', () => {
    render(<Harness initial={'a /'} />)
    act(() => { ta().focus(); ta().setSelectionRange(0, 3); fireEvent.keyUp(ta(), { key: 'ArrowLeft', shiftKey: true }) })
    expect(mirror().innerHTML).toBe('a /')
  })
})
