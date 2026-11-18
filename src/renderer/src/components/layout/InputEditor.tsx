import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import type { Signal } from '@preact/signals-react'
import { highlight, tierFor } from '../../lib/inputHighlight'
import './inputEditor.css'

export interface InputEditorProps {
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  textareaRef: React.RefObject<HTMLTextAreaElement>
  textAreaSignal: Signal<string>
  placeholder?: string
}

/**
 * The composer field (specs/INPUT_BOX_SPEC.html §3, option A): a transparent <textarea> over a pointer-less
 * mirror that draws the same text highlighted. The textarea keeps caret, selection, IME, undo, spellcheck
 * and accessibility. Only this component reads textAreaSignal, so a keystroke re-renders only it (P6).
 * The mirror is written with innerHTML in a layout effect — same frame as the keystroke (P2), never through
 * React children, and skipped when the HTML did not change (P3). No layout is read here (P5): the mirror is
 * absolutely positioned over the textarea, so its size follows the textarea's in CSS.
 */
export function InputEditor({
  textareaRef,
  handleKeyDown,
  textAreaSignal,
  placeholder = 'Message… (Shift+Enter for newline)',
}: InputEditorProps) {
  const value = textAreaSignal.value
  const tier = tierFor(value.length)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const lastHtml = useRef('')

  useLayoutEffect(() => {
    const m = mirrorRef.current
    if (!m) return
    const html = tier === 'off' ? '' : highlight(value)
    if (html === lastHtml.current) return
    m.innerHTML = html
    lastHtml.current = html
  }, [value, tier])

  return (
    <div className="ie-wrap" data-ie-tier={tier}>
      <div ref={mirrorRef} className="ie-layer ie-mirror" data-ie-mirror="" aria-hidden="true" />
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => { textAreaSignal.value = e.target.value }}
        onKeyDown={handleKeyDown}
        onScroll={(e) => { if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop }}
        onCompositionStart={(e) => { e.currentTarget.parentElement?.setAttribute('data-composing', '') }}
        onCompositionEnd={(e) => { e.currentTarget.parentElement?.removeAttribute('data-composing') }}
        placeholder={placeholder}
        rows={1}
        className="ie-layer ie-input placeholder:text-content-muted selectable"
        style={{ height: 24, overflowY: 'hidden' }}
      />
    </div>
  )
}
