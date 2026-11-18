import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Lock } from 'lucide-react'
import { getSkillIndexProvider, type SkillCommandInfo } from '../../lib/skillIndex'
import { rankSkills, type RankedSkill } from '../../lib/skillRank'
import { fmtTokens, tierLabel } from '../../../../shared/skills'
import './skillPopup.css'

/**
 * Slash autocomplete (SKILLS spec §05, INPUT_BOX_SPEC §4 and §9). Opens above the input box, aligned to the token's
 * column; built from the cached provider list (no IPC per keystroke). Geometry is read once per token start (P5),
 * never per keystroke. Keys reach it before InputBar through `keyHandler` (the editor's interception hook).
 */
export interface SlashToken { start: number; end: number; query: string }

const MAX_ROWS = 50
const TIER_CLASS: Record<SkillCommandInfo['tier'], string> = {
  builtin: 'sp-t-grey', low: 'sp-t-grey', unscanned: 'sp-t-grey', moderate: 'sp-t-mod', elevated: 'sp-t-elev', high: 'sp-t-hi', review: 'sp-t-rev',
}

// One persistent hidden measurer (INPUT_BOX_SPEC P5): only used when the popup opens or the token moves.
let measurer: HTMLDivElement | null = null
function caretX(ta: HTMLTextAreaElement, idx: number): number {
  if (!measurer) {
    measurer = document.createElement('div')
    measurer.setAttribute('aria-hidden', 'true')
    measurer.style.cssText = 'position:absolute;visibility:hidden;left:-9999px;top:0;white-space:pre-wrap;overflow-wrap:break-word;font-size:14px;line-height:24px;font-variant-ligatures:none'
    document.body.appendChild(measurer)
  }
  measurer.style.fontFamily = getComputedStyle(ta).fontFamily
  measurer.style.width = `${ta.clientWidth}px`
  measurer.textContent = ta.value.slice(0, idx)
  const probe = document.createElement('span')
  probe.textContent = '​'
  measurer.appendChild(probe)
  return probe.offsetLeft
}

function Name({ slug, marks }: { slug: string; marks: number[] }) {
  if (!marks.length) return <>/{slug}</>
  const set = new Set(marks)
  return <>/{slug.split('').map((c, i) => (set.has(i) ? <mark key={i}>{c}</mark> : c))}</>
}

export function SkillPopup({ tok, textareaRef, onAccept, keyHandler }: {
  tok: SlashToken
  textareaRef: React.RefObject<HTMLTextAreaElement>
  onAccept: (tok: SlashToken, slug: string) => void
  /** The editor calls this first on ↑ ↓ Home End PgUp PgDn ⏎ Tab Esc; true = consumed. */
  keyHandler: React.MutableRefObject<((e: KeyboardEvent<HTMLTextAreaElement>) => boolean) | null>
}) {
  const provider = getSkillIndexProvider()
  const [list, setList] = useState(() => provider.list())
  useEffect(() => provider.subscribe(() => setList(provider.list())), [provider])
  const [dismissed, setDismissed] = useState<string | null>(null)
  const prev = useRef<{ query: string; result: RankedSkill[]; list: SkillCommandInfo[] } | null>(null)
  const ranked = useMemo(() => {
    const p = prev.current && prev.current.list === list ? prev.current : undefined
    const result = rankSkills(list, tok.query, p)
    prev.current = { query: tok.query, result, list }
    return result
  }, [list, tok.query])
  const [sel, setSel] = useState(0)
  useEffect(() => setSel(0), [tok.query])
  const key = `${tok.start}:${tok.query}`
  const open = dismissed !== key
  const shown = ranked.slice(0, MAX_ROWS)

  // Geometry: once per token start (and on open).
  const [geo, setGeo] = useState<{ left: number; bottom: number; width: number; listMax: number; compact: boolean } | null>(null)
  useLayoutEffect(() => {
    const ta = textareaRef.current
    const box = ta?.closest('[data-input-box]') as HTMLElement | null
    if (!ta || !box) return
    const b = box.getBoundingClientRect()
    const t = ta.getBoundingClientRect()
    const width = Math.min(430, b.width - 24)
    const x = t.left - b.left + caretX(ta, tok.start) - 8
    setGeo({
      left: b.left + Math.max(12, Math.min(x, b.width - width - 12)),
      bottom: window.innerHeight - b.top + 8,
      width,
      listMax: Math.max(60, Math.min(300, b.top - 16 - 64)),
      compact: b.width < 420,
    })
  }, [tok.start, textareaRef])

  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    (listRef.current?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' })
  }, [sel, open])

  keyHandler.current = (e) => {
    if (!open || e.nativeEvent.isComposing) return false
    if (e.key === 'Escape') { e.preventDefault(); setDismissed(key); return true }
    if (!shown.length) return false // ⏎ sends normally, so a path never traps the user
    const page = Math.max(1, Math.floor((geo?.listMax ?? 240) / 34))
    const move = (i: number) => { e.preventDefault(); setSel(i); return true }
    switch (e.key) {
      case 'ArrowDown': return move((sel + 1) % shown.length)
      case 'ArrowUp': return move((sel - 1 + shown.length) % shown.length)
      case 'Home': return move(0)
      case 'End': return move(shown.length - 1)
      case 'PageDown': return move(Math.min(shown.length - 1, sel + page))
      case 'PageUp': return move(Math.max(0, sel - page))
      case 'Tab':
      case 'Enter':
        if (e.key === 'Enter' && e.shiftKey) return false
        e.preventDefault()
        onAccept(tok, shown[sel].info.slug)
        return true
    }
    return false
  }

  // aria on the textarea (combobox pattern)
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.setAttribute('aria-expanded', String(open))
    if (open && shown[sel]) ta.setAttribute('aria-activedescendant', `skill-opt-${shown[sel].info.slug}`)
    else ta.removeAttribute('aria-activedescendant')
  }, [open, sel, shown, textareaRef])
  useEffect(() => () => { textareaRef.current?.setAttribute('aria-expanded', 'false'); textareaRef.current?.removeAttribute('aria-activedescendant') }, [textareaRef])

  const lastPointer = useRef({ x: -1, y: -1 })
  if (!open || !geo) return null
  return (
    <div
      className={`sp-pop${geo.compact ? ' sp-compact' : ''}`}
      data-skill-popup=""
      style={{ left: geo.left, bottom: geo.bottom, width: geo.width }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="sp-hd"><span>Skills</span><span aria-live="polite">{ranked.length} match{ranked.length === 1 ? '' : 'es'}</span></div>
      <div className="sp-list" id="skill-popup-list" role="listbox" ref={listRef} style={{ maxHeight: geo.listMax }}>
        {shown.length === 0 ? (
          <div className="sp-none">No skill named <b>/{tok.query}</b>. Keep typing to send it as text, or create a skill in the Skills browser.</div>
        ) : shown.map((r, i) => (
          <div
            key={r.info.slug}
            id={`skill-opt-${r.info.slug}`}
            role="option"
            aria-selected={i === sel}
            aria-disabled={r.info.locked || undefined}
            className={`sp-it${i === sel ? ' sp-sel' : ''}${r.info.locked ? ' sp-dim' : ''}`}
            title={r.info.locked ? r.info.lockReason : undefined}
            onMouseMove={(e) => {
              if (e.clientX === lastPointer.current.x && e.clientY === lastPointer.current.y) return
              lastPointer.current = { x: e.clientX, y: e.clientY }
              if (i !== sel) setSel(i)
            }}
            onClick={() => onAccept(tok, r.info.slug)}
          >
            <span className="sp-nm"><Name slug={r.info.slug} marks={r.marks} /></span>
            <span className="sp-ds">{r.info.locked ? r.info.lockReason : r.info.description}</span>
            <span className="sp-meta">
              {r.info.locked && <Lock className="w-3 h-3" aria-label={r.info.lockReason} />}
              <span className={`sp-tier ${TIER_CLASS[r.info.tier]}`}>{tierLabel(r.info.tier)}</span>
              <span>{fmtTokens(r.info.bodyTokens)}</span>
            </span>
          </div>
        ))}
        {ranked.length > MAX_ROWS && <div className="sp-more">{ranked.length - MAX_ROWS} more, keep typing</div>}
      </div>
      <div className="sp-ft"><span>↑↓ navigate</span><span>⏎ / Tab select</span><span>Esc dismiss</span></div>
    </div>
  )
}
