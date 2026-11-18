import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'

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
          set value(v) { this._val = v; forceUpdate((x: number) => x + 1) },
          peek() { return this._val },
        }
      }
      return ref.current
    },
    useSignalEffect: (cb: any) => { useEffect(() => { cb() }) },
    useComputed: (cb: any) => ({ get value() { return cb() }, peek() { return cb() } }),
  }
})

import { InputBar } from '../../renderer/src/components/layout/InputBar'
import { ModelStoreProvider } from '../../renderer/src/store/ModelStore'
import { isStreamingSignal } from '../../renderer/src/signals/chatSignals'
import { contextUsageSignal } from '../../renderer/src/store/runtimeSignals'

;(window as any).api = {
  setBypassPermissions: vi.fn().mockResolvedValue(undefined),
  getFilePath: vi.fn((f: any) => `/mock/${f.name}`),
  getBackendSettings: vi.fn().mockResolvedValue({ provider: 'lmstudio' }),
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')

function setup(props: Record<string, unknown> = {}) {
  const onSend = vi.fn()
  act(() => { render(<ModelStoreProvider><InputBar onSend={onSend} onAbort={vi.fn()} {...props} /></ModelStoreProvider>) })
  return { onSend, ta: screen.getByRole('textbox') as HTMLTextAreaElement }
}

/** Dispatches a paste; returns true when the app took it (default prevented). */
function paste(ta: HTMLTextAreaElement, text: string, files: File[] = []) {
  const ev = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : ''), files } })
  let notPrevented = true
  act(() => { notPrevented = ta.dispatchEvent(ev) })
  return !notPrevented
}
const cards = () => document.querySelectorAll('[data-snippet-card]')

describe('InputBar large paste → snippet cards (spec §6)', () => {
  beforeEach(() => { act(() => { isStreamingSignal.value = false; contextUsageSignal.value = { used: 0, total: 0 } }) })
  afterEach(() => act(() => { cleanup() }))

  it('1,199 chars paste inline; 1,200 chars become a card and stay out of the field', () => {
    const { ta } = setup()
    expect(paste(ta, 'a'.repeat(1_199))).toBe(false)
    expect(cards()).toHaveLength(0)
    expect(paste(ta, 'b'.repeat(1_200))).toBe(true)
    expect(cards()).toHaveLength(1)
    expect(ta.value).toBe('')
  })

  it('11 lines paste inline; 12 lines become a card', () => {
    const { ta } = setup()
    expect(paste(ta, lines(11))).toBe(false)
    expect(paste(ta, lines(12))).toBe(true)
    expect(cards()).toHaveLength(1)
    expect(cards()[0].textContent).toContain('12 ln')
    expect(cards()[0].textContent).toContain('PASTED')
  })

  it('⌘⇧V pastes inline regardless of size, once', () => {
    const { ta } = setup()
    fireEvent.keyDown(ta, { key: 'V', metaKey: true, shiftKey: true })
    expect(paste(ta, lines(50))).toBe(false)
    expect(paste(ta, lines(50))).toBe(true)
    fireEvent.keyDown(ta, { key: 'v', ctrlKey: true, shiftKey: true })
    fireEvent.keyUp(ta, { key: 'v' })
    expect(paste(ta, lines(50))).toBe(true)
  })

  it('a clipboard with files is not intercepted', () => {
    const { ta } = setup()
    expect(paste(ta, lines(50), [new File(['x'], 'img.png', { type: 'image/png' })])).toBe(false)
    expect(cards()).toHaveLength(0)
  })

  it('five cards per message; the sixth paste goes inline with a notice', () => {
    const { ta } = setup()
    for (let i = 0; i < 5; i++) expect(paste(ta, lines(20))).toBe(true)
    expect(cards()).toHaveLength(5)
    expect(paste(ta, lines(20))).toBe(false)
    expect(cards()).toHaveLength(5)
    expect(screen.getByText(/up to 5 pasted-text cards/)).toBeTruthy()
  })

  it('in a multi-agent chat a large paste goes inline with a notice', () => {
    const { ta } = setup({ modeLock: 'multi-agent' })
    expect(paste(ta, lines(20))).toBe(false)
    expect(cards()).toHaveLength(0)
    expect(screen.getByText(/agent runs do not take pasted-text cards/)).toBeTruthy()
  })

  it('a snippet alone enables Send; Send passes the stored snippet and clears the tray', () => {
    const { ta, onSend } = setup()
    paste(ta, 'x'.repeat(1_300))
    const send = screen.getByLabelText('Send message') as HTMLButtonElement
    expect(send.disabled).toBe(false)
    act(() => { fireEvent.click(send) })
    expect(onSend).toHaveBeenCalledWith('', [], [{ kind: 'snippet', id: expect.any(String), text: 'x'.repeat(1_300), lines: 1, chars: 1_300 }])
    expect(cards()).toHaveLength(0)
  })

  it('remove drops the card; the preview modal shows the text and Insert inline moves it into the field', () => {
    const { ta } = setup()
    paste(ta, lines(12))
    paste(ta, lines(13))
    act(() => { fireEvent.click(screen.getByLabelText('Remove Pasted text #1')) })
    expect(cards()).toHaveLength(1)
    act(() => { fireEvent.click(cards()[0]) })
    const modal = document.querySelector('[data-snippet-modal]') as HTMLElement
    expect(modal.textContent).toContain('13 lines')
    expect(modal.querySelector('pre')!.textContent).toBe(lines(13))
    act(() => { fireEvent.change(ta, { target: { value: 'typed' } }) })
    act(() => { fireEvent.click(screen.getByText('Insert inline')) })
    expect(ta.value).toBe('typed\n' + lines(13))
    expect(cards()).toHaveLength(0)
    expect(document.querySelector('[data-snippet-modal]')).toBeNull()
  })

  it('Escape closes the preview modal', () => {
    const { ta } = setup()
    paste(ta, lines(12))
    act(() => { fireEvent.click(cards()[0]) })
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(document.querySelector('[data-snippet-modal]')).toBeNull()
  })

  it('a card larger than the remaining context shows the amber warning', () => {
    act(() => { contextUsageSignal.value = { used: 7_000, total: 8_000 } })
    const { ta } = setup()
    paste(ta, 'y'.repeat(4_000))   // ~1,000 tokens: fits the 1,000 remaining
    paste(ta, 'z'.repeat(4_004))   // ~1,001 tokens: does not
    expect(cards()[0].textContent).not.toContain('exceeds context')
    expect(cards()[1].textContent).toContain('exceeds context')
  })
})
