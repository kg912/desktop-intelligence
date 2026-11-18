import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import type { Signal } from '@preact/signals-react'
import { highlight, tierFor } from '../../lib/inputHighlight'
import { isLargePaste } from '../../../../shared/snippets'
import './inputEditor.css'

export interface InputEditorProps {
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  textareaRef: React.RefObject<HTMLTextAreaElement>
  textAreaSignal: Signal<string>
  placeholder?: string
  /**
   * A large text paste (≥ 1,200 chars or ≥ 12 lines, spec §6). Return true to take it as a snippet card
   * (the paste is then not inserted); false lets the browser paste it inline as usual.
   */
  onSnippet?: (text: string) => boolean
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
  onSnippet,
}: InputEditorProps) {
  const value = textAreaSignal.value
  const tier = tierFor(value.length)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const lastHtml = useRef('')
  // ⌘⇧V / Ctrl+Shift+V pastes inline regardless of size: set on keydown, used by the paste it triggers.
  const forceInline = useRef(false)

  useLayoutEffect(() => {
    const m = mirrorRef.current
    if (!m) return
    const html = highlight(value, tier)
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
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'v') forceInline.current = true
          handleKeyDown(e)
        }}
        onKeyUp={(e) => { if (e.key.toLowerCase() === 'v') forceInline.current = false }}
        onPaste={(e) => {
          const inline = forceInline.current
          forceInline.current = false
          // Files and images keep the attachment flow; only plain text is intercepted.
          if (inline || !onSnippet || e.clipboardData.files.length > 0) return
          const text = e.clipboardData.getData('text/plain')
          if (text && isLargePaste(text) && onSnippet(text)) e.preventDefault()
        }}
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
