import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'

// Unlike the other InputBar tests, this mock keeps the real signals timing: setting .value runs every
// signal effect synchronously, BEFORE React commits the new value to the controlled textarea. That is
// the window in which resize() used to read a stale el.value.
const sig = vi.hoisted(() => ({ effects: new Set<() => void>(), text: null as any }))
vi.mock('@preact/signals-react/runtime', () => {
  const { useState, useEffect, useRef } = require('react')
  return {
    useSignals: () => {},
    useSignal: (init: any) => {
      const ref = useRef<any>(null)
      const [, forceUpdate] = useState(0)
      if (!ref.current) {
        ref.current = {
          _val: init,
          get value() { return this._val },
          set value(v) { this._val = v; sig.effects.forEach((f) => f()); forceUpdate((x: number) => x + 1) },
          peek() { return this._val },
        }
        if (init === '') sig.text = ref.current
      }
      return ref.current
    },
    useSignalEffect: (cb: any) => {
      const ref = useRef(cb)
      ref.current = cb
      useEffect(() => {
        const f = () => ref.current()
        sig.effects.add(f)
        f()
        return () => { sig.effects.delete(f) }
      }, [])
    },
    useComputed: (cb: any) => ({ get value() { return cb() }, peek() { return cb() } }),
  }
})

import { InputBar } from '../../renderer/src/components/layout/InputBar'
import { ModelStoreProvider } from '../../renderer/src/store/ModelStore'
import { isStreamingSignal } from '../../renderer/src/signals/chatSignals'

;(window as any).api = {
  setBypassPermissions: vi.fn().mockResolvedValue(undefined),
  getFilePath: vi.fn((f: any) => `/mock/${f.name}`),
  getBackendSettings: vi.fn().mockResolvedValue({ provider: 'lmstudio' }),
}

const MAX = '200px' // MAX_TEXTAREA_HEIGHT (jsdom innerHeight 768 × 0.35 = 268 is larger)
const MIN = '24px'  // MIN_TEXTAREA_HEIGHT
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')

// jsdom has no layout: long text measures tall, short text one line.
const scrollDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'scrollHeight')
let frames: FrameRequestCallback[] = []
const rafOrig = window.requestAnimationFrame
const cafOrig = window.cancelAnimationFrame
const flush = () => act(() => { const f = frames; frames = []; f.forEach((cb) => cb(0)) })

function setup() {
  act(() => { render(<ModelStoreProvider><InputBar onSend={vi.fn()} onAbort={vi.fn()} /></ModelStoreProvider>) })
  flush()
  return screen.getByRole('textbox') as HTMLTextAreaElement
}

describe('InputBar resize after a programmatic text change', () => {
  beforeEach(() => {
    act(() => { isStreamingSignal.value = false })
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLTextAreaElement) { return this.value.length > 100 ? 500 : 24 },
    })
    window.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length }
    window.cancelAnimationFrame = (id) => { if (frames[id - 1]) frames[id - 1] = () => {} }
  })
  afterEach(() => {
    act(() => { cleanup() })
    frames = []
    window.requestAnimationFrame = rafOrig
    window.cancelAnimationFrame = cafOrig
    if (scrollDesc) Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', scrollDesc)
    else delete (HTMLTextAreaElement.prototype as any).scrollHeight
  })

  it('grows to the max for programmatic long text and shrinks back when it is set to ""', () => {
    const ta = setup()
    expect(ta.style.height).toBe(MIN)
    act(() => { sig.text.value = lines(40) })
    flush()
    expect(ta.style.height).toBe(MAX)
    act(() => { sig.text.value = '' })
    flush()
    expect(ta.value).toBe('')
    expect(ta.style.height).toBe(MIN)
  })

  it('snippet "Insert inline", then select-all + delete, shrinks back to one line', () => {
    const ta = setup()
    const ev = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? lines(40) : ''), files: [] } })
    act(() => { ta.dispatchEvent(ev) })
    act(() => { fireEvent.click(document.querySelector('[data-snippet-card]')!) })
    act(() => { fireEvent.click(screen.getByText('Insert inline')) })
    flush()
    expect(ta.value).toBe(lines(40))
    expect(ta.style.height).toBe(MAX)
    act(() => { fireEvent.change(ta, { target: { value: '' } }) })
    flush()
    expect(ta.style.height).toBe(MIN)
  })
})
