import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Signal } from '@preact/signals-react'
import { highlight, tierFor, type HighlightTier } from '../../lib/inputHighlight'
import { isLargePaste } from '../../../../shared/snippets'
import { getSkillIndexProvider } from '../../lib/skillIndex'
import { tokenAtCaret } from '../../../../shared/slashTokens'
import { SkillPopup, type SlashToken } from './SkillPopup'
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
 * mirror that draws the same text highlighted. The textarea keeps caret, selection, IME, undo
 * and accessibility. Only this component reads textAreaSignal, so a keystroke re-renders only it (P6).
 * The mirror is written with innerHTML in a layout effect — same frame as the keystroke (P2), never through
 * React children, and skipped when the HTML did not change (P3). No layout is read here (P5): the mirror is
 * absolutely positioned over the textarea, so its size follows the textarea's in CSS.
 */
export function InputEditor({
  textareaRef,
  handleKeyDown,
  textAreaSignal,
  placeholder,
  onSnippet,
}: InputEditorProps) {
  // Skills seam (INPUT_BOX_SPEC §4): the provider is read, never imported from the framework. Unavailable → no
  // popup, no IPC, the neutral highlight only — the editor works the same with no skills installed.
  const provider = getSkillIndexProvider()
  const [skillsReady, setSkillsReady] = useState(provider.state === 'ready')
  const [tok, setTok] = useState<SlashToken | null>(null)
  const popupKeys = useRef<((e: KeyboardEvent<HTMLTextAreaElement>) => boolean) | null>(null)
  const pendingCaret = useRef<number | null>(null)
  const composing = useRef(false)
  useEffect(() => provider.subscribe(() => {
    setSkillsReady(provider.state === 'ready')
    last.current = { v: '', t: '', c: -1 } // repaint: token colours depend on the list
    const v = textAreaSignal.peek()
    paint(v, tierFor(v.length))
  }), [provider])
  const trackToken = (el: HTMLTextAreaElement, v: string) => {
    const t = skillsReady && !composing.current && el.selectionStart === el.selectionEnd ? tokenAtCaret(v, el.selectionStart) : null
    setTok((p) => (p && t && p.start === t.start && p.end === t.end && p.query === t.query) || (!p && !t) ? p : t)
  }
  const accept = (t: SlashToken, slug: string) => {
    const v = textAreaSignal.peek()
    const ins = `/${slug} `
    pendingCaret.current = t.start + ins.length
    textAreaSignal.value = v.slice(0, t.start) + ins + v.slice(t.end)
    setTok(null)
  }
  const value = textAreaSignal.value
  const tier = tierFor(value.length)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const lastHtml = useRef('')
  // ⌘⇧V / Ctrl+Shift+V pastes inline regardless of size: set on keydown, used by the paste it triggers.
  const forceInline = useRef(false)

  const last = useRef({ v: '', t: '', c: -1 })

  // Writes the mirror for (text, tier, caret). The caret comes from selectionStart, which reads no layout;
  // it only matters right after a "/" (bare-slash highlight, phase 2b), so any other caret maps to -1 and a
  // caret move is a no-op unless it lands on or leaves such a "/". Unchanged HTML is never rewritten (P3).
  const paint = (v: string, t: HighlightTier) => {
    const m = mirrorRef.current
    if (!m) return
    const ta = textareaRef.current
    const s = ta && ta.selectionStart === ta.selectionEnd ? ta.selectionStart : -1
    const c = s > 0 && v[s - 1] === '/' ? s : -1
    const p = last.current
    if (p.v === v && p.t === t && p.c === c) return
    last.current = { v, t, c }
    const html = highlight(v, t, c)
    if (html === lastHtml.current) return
    m.innerHTML = html
    lastHtml.current = html
  }

  useLayoutEffect(() => {
    paint(value, tier)
    const ta = textareaRef.current
    if (ta && pendingCaret.current !== null) {
      ta.setSelectionRange(pendingCaret.current, pendingCaret.current)
      pendingCaret.current = null
      ta.focus()
    }
  }, [value, tier])

  return (
    <div className="ie-wrap" data-ie-tier={tier}>
      <div ref={mirrorRef} className="ie-layer ie-mirror" data-ie-mirror="" aria-hidden="true" />
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => { textAreaSignal.value = e.target.value; trackToken(e.target, e.target.value) }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'v') forceInline.current = true
          if (tok && popupKeys.current?.(e)) return
          handleKeyDown(e)
        }}
        onBlur={() => setTok(null)}
        onKeyUp={(e) => { if (e.key.toLowerCase() === 'v') forceInline.current = false }}
        onPaste={(e) => {
          const inline = forceInline.current
          forceInline.current = false
          // Files and images keep the attachment flow; only plain text is intercepted.
          if (inline || !onSnippet || e.clipboardData.files.length > 0) return
          const text = e.clipboardData.getData('text/plain')
          if (text && isLargePaste(text) && onSnippet(text)) e.preventDefault()
        }}
        onSelect={(e) => { const v = textAreaSignal.peek(); paint(v, tierFor(v.length)); trackToken(e.currentTarget, v) }}
        onScroll={(e) => { if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop }}
        onCompositionStart={(e) => { composing.current = true; setTok(null); e.currentTarget.parentElement?.setAttribute('data-composing', '') }}
        onCompositionEnd={(e) => { composing.current = false; e.currentTarget.parentElement?.removeAttribute('data-composing') }}
        placeholder={placeholder ?? (skillsReady ? 'Message… (type / for skills)' : 'Message… (Shift+Enter for newline)')}
        {...(skillsReady ? { role: 'combobox', 'aria-controls': 'skill-popup-list', 'aria-autocomplete': 'list' as const } : {})}
        rows={1}
        spellCheck={false}
        className="ie-layer ie-input placeholder:text-content-muted selectable"
        style={{ height: 24, overflowY: 'hidden' }}
      />
      {tok && skillsReady && <SkillPopup tok={tok} textareaRef={textareaRef} onAccept={accept} keyHandler={popupKeys} />}
    </div>
  )
}
