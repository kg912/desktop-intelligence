import { flushSync } from 'react-dom'
import { useRef, useEffect, useLayoutEffect, useMemo, useReducer, useImperativeHandle, forwardRef, createContext, useCallback } from 'react'
import { AnimatePresence } from 'framer-motion'
import { ShellChatPanel } from '../chat/ShellChatPanel'
import { CompactToast } from '../chat/CompactToast'
import { ContinueCtx, RowView, RowMeasureCtx, UiStateCtx } from '../chat/ChatRows'
import { useModelRuntime } from '../../store/ModelStore'
import { completedMessages, streamingMessage, chatRows, skillVersionsSignal } from '../../signals/chatSignals'
import { useSkillVersions } from '../../lib/skillHistory'
import { createUiState } from '../../lib/uiState'
import { RowHeightCache, computeWindow, shiftAbove } from '../../lib/rowHeightCache'
import { estimateRowSize, MAX_MOUNTED_ROWS } from '../../lib/estimateRowSize'
import { createScrollController, type ScrollIntent } from '../../lib/scrollController'
import { motionGate } from '../../lib/motionGate'
import type { SkillBlock } from '../../../../shared/skills'
import type { Message } from '../chat/MessageBubble'
import { EmptyState } from './EmptyState'

// ----------------------------------------------------------------
// ChatArea (specs/chat-renderer-rebuild.md 5.1–5.4, 5.8)
//
// The list is small flat rows (lib/chatRows.ts) windowed in normal document flow between two spacers sized from the
// row height cache. One shared ResizeObserver measures the mounted rows; one scroll controller is the only scroll
// writer (at most one write per frame, none while the reader has scrolled up). Handlers never read layout: the frame
// reads scrollTop once, the observers supply the rest.
// ----------------------------------------------------------------
interface ChatAreaProps {
  activeChatId:             string | null
  onSuggest?:               (text: string) => void
  chatSystemInstructions?:  string | null
  /** Rendered after the last message, in the same column (e.g. a live multi-agent synthesis). */
  footer?:                  React.ReactNode
  /** Extra space above the first message, for chrome floating over the top of the list. */
  topInset?:                number
}

export const ChatIdCtx = createContext<string | null>(null)

export interface ChatAreaHandle {
  /** Immediately snap to the bottom of the message list. */
  scrollToBottom: () => void
}

/** Overscan above and below, in viewport heights. */
const OVERSCAN = 1.5
/** The list's padding (py-8), plus topInset above. */
const PAD = 32

const doneSkills = (msgs: readonly Message[]): SkillBlock[] =>
  msgs.flatMap((m) => (m.blocks ?? []).filter((b): b is SkillBlock => b.type === 'skill' && b.phase === 'done'))

export const ChatArea = forwardRef<ChatAreaHandle, ChatAreaProps>(
function ChatArea({ activeChatId, onSuggest, chatSystemInstructions, footer, topInset = 0 }, ref) {
  const { compactToast } = useModelRuntime()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const completed = completedMessages.value
  const streaming = streamingMessage.value
  const hasMessages = completed.length > 0 || streaming !== null

  // Skill versions are looked up once for the whole list and passed to the row builder as data.
  const completedSkills = useMemo(() => doneSkills(completed), [completed])
  const versions = useSkillVersions(streaming ? [...completedSkills, ...doneSkills([streaming])] : completedSkills)
  useEffect(() => { skillVersionsSignal.value = versions }, [versions])
  const rows = chatRows.value
  // H6: Continue sends through the same path as a suggestion, and only the last message's pause notice offers it.
  const lastMessageId = rows.at(-1)?.messageId ?? null
  const continueCtx = useMemo(() => (onSuggest ? { send: onSuggest, lastMessageId } : null), [onSuggest, lastMessageId])

  // Per chat: the height cache and the UI state store (expansion and the like) start empty.
  const heights = useMemo(() => new RowHeightCache(), [activeChatId])
  const ui = useMemo(() => createUiState(), [activeChatId])
  const heightsRef = useRef(heights)
  heightsRef.current = heights

  // ── Scroll metrics, written by the observers and the frame, read by render ──
  const m = useRef({ scrollTop: 0, clientHeight: 0 })
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const rendered = useRef({ start: -1, end: -1 })
  const rafRef = useRef(0)
  const frameRef = useRef<() => void>(() => {})
  const schedule = useCallback(() => { if (!rafRef.current) rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; frameRef.current() }) }, [])

  const ctl = useMemo(() => createScrollController((top) => {
    const el = scrollerRef.current
    if (el) { el.scrollTop = top; m.current.scrollTop = top }
  }), [])

  // ── The window: computed in render from the cached heights and the last frame's metrics ──
  // shift: growth of rows above the viewport, taken out of the top spacer so it moves nothing on screen (no browser
  // scroll anchoring, no scroll write while the reader scrolls). Settled once the first row is mounted, before paint.
  const shift = useRef(0)
  useMemo(() => { shift.current = 0 }, [activeChatId])
  const sizes = rows.map((r) => heights.get(r.key) ?? estimateRowSize(r))
  const keyIndex = useRef(new Map<string, number>())
  keyIndex.current = new Map(rows.map((r, i) => [r.key, i]))
  const listTop = PAD + topInset
  const viewport = m.current.clientHeight || 900
  const win = computeWindow(sizes, m.current.scrollTop - listTop - shift.current, viewport, viewport * OVERSCAN, MAX_MOUNTED_ROWS)
  const settle = shift.current !== 0 && (win.start === 0 || win.padTop + shift.current < 0) ? shift.current : 0
  rendered.current = { start: win.start, end: win.end }
  const windowArgs = useRef({ sizes, listTop })
  windowArgs.current = { sizes, listTop }
  useLayoutEffect(() => {
    if (!settle) return
    shift.current -= settle
    const el = scrollerRef.current
    if (el) { const top = Math.max(0, m.current.scrollTop - settle); el.scrollTop = top; m.current.scrollTop = top; ctl.metrics({ scrollTop: top }) }
  })

  frameRef.current = () => {
    const el = scrollerRef.current
    if (!el) return
    const st = el.scrollTop // the one layout read per frame
    m.current.scrollTop = st
    ctl.metrics({ scrollTop: st })
    ctl.frame() // may write (and update m.current.scrollTop)
    const { sizes: s, listTop: lt } = windowArgs.current
    const vp = m.current.clientHeight || 900
    const next = computeWindow(s, m.current.scrollTop - lt - shift.current, vp, vp * OVERSCAN, MAX_MOUNTED_ROWS)
    if (next.start !== rendered.current.start || next.end !== rendered.current.end) rerender()
  }

  // ── One ResizeObserver for the mounted rows; heights go to the cache, applied once per frame ──
  /** New heights by row key into the cache; growth above the viewport goes into the shift. true when any changed. */
  const applyHeights = (measured: ReadonlyArray<readonly [string, number]>): boolean => {
    const changes: Array<[number, number]> = []
    for (const [key, h] of measured) {
      const index = keyIndex.current.get(key)
      if (index === undefined) continue
      if (h !== windowArgs.current.sizes[index]) changes.push([index, h])
      heightsRef.current.set(key, h)
    }
    if (!changes.length) return false
    const { sizes: s, listTop: lt } = windowArgs.current
    shift.current -= shiftAbove(s, changes, m.current.scrollTop - lt - shift.current)
    return true
  }
  const applyRef = useRef(applyHeights)
  applyRef.current = applyHeights
  // A row mounted for the first time is measured in the commit, before paint and before any frame reads the layout:
  // its height and the spacer's correction land together.
  useLayoutEffect(() => {
    const fresh: Array<[string, number]> = []
    for (const [key, el] of measureRef.current) if (heights.get(key) === undefined) fresh.push([key, el.getBoundingClientRect().height])
    if (fresh.length && applyHeights(fresh)) rerender()
  })
  // Later changes (an image decoded, a block expanded) arrive through one ResizeObserver, also before paint.
  const held = useRef(new Map<string, number>()).current
  const waiting = useRef<(() => void) | null>(null)
  useEffect(() => () => waiting.current?.(), [])
  const rowObserver = useMemo(() => typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
    const measured: Array<[string, number]> = []
    for (const e of entries) {
      const key = (e.target as HTMLElement).dataset.rowKey
      if (key !== undefined) measured.push([key, e.borderBoxSize?.[0]?.blockSize ?? (e.target as HTMLElement).getBoundingClientRect().height])
    }
    // While an accordion animates, hold the heights and apply them once when it ends (no re-layout per frame).
    if (motionGate.active) {
      for (const [k, h] of measured) held.set(k, h)
      if (!waiting.current) waiting.current = motionGate.whenIdle(() => {
        waiting.current = null
        const all = [...held]
        held.clear()
        if (applyRef.current(all)) { rerender(); schedule() }
      })
      return
    }
    if (!applyRef.current(measured)) return
    flushSync(rerender)
    schedule()
  }), [schedule])
  useEffect(() => () => rowObserver?.disconnect(), [rowObserver])
  const measureRef = useRef(new Map<string, HTMLElement>())
  const measure = useCallback((el: HTMLElement | null, key: string) => {
    const known = measureRef.current.get(key)
    if (known && known !== el) { rowObserver?.unobserve(known); measureRef.current.delete(key) }
    if (el && known !== el) { measureRef.current.set(key, el); rowObserver?.observe(el) }
  }, [rowObserver])

  // ── Scroller and content sizes; user intent; scroll events (no layout reads in any handler) ──
  useEffect(() => {
    const el = scrollerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const h = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height
        if (e.target === el) { m.current.clientHeight = h; ctl.metrics({ clientHeight: h }) } else ctl.metrics({ scrollHeight: h })
      }
      schedule()
    })
    ro.observe(el)
    if (contentRef.current) ro.observe(contentRef.current)
    const intent = (k: ScrollIntent) => { ctl.intent(k); schedule() }
    const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) intent('up'); else if (e.deltaY > 0) intent('down') }
    let touchY = 0
    const onTouchStart = (e: TouchEvent) => { touchY = e.touches[0]?.clientY ?? 0 }
    const onTouchMove = (e: TouchEvent) => { const y = e.touches[0]?.clientY ?? touchY; if (y > touchY) intent('up'); else if (y < touchY) intent('down'); touchY = y }
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home' || (e.key === ' ' && e.shiftKey)) intent('up')
      else if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'End' || e.key === ' ') intent('down')
    }
    // A press on the scroller itself (not on content) is the scrollbar: pause, and let the drag resume at the bottom.
    const onPointerDown = (e: PointerEvent) => { if (e.target === el) intent('drag') }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    document.addEventListener('keydown', onKey)
    el.addEventListener('pointerdown', onPointerDown)
    el.addEventListener('scroll', schedule, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      document.removeEventListener('keydown', onKey)
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('scroll', schedule)
    }
  }, [ctl, schedule, hasMessages])
  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }, [])

  // Streaming growth reaches the controller through the content observer; a new frame is asked for on every update.
  ctl.setStreaming(streaming !== null)
  useEffect(() => { schedule() }, [rows, schedule])

  // ── Imperative handle — lets Layout snap to bottom before async send and after a chat loads ──
  useImperativeHandle(ref, () => ({
    scrollToBottom() {
      const el = scrollerRef.current
      ctl.snapToBottom()
      if (el) { ctl.metrics({ scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }); m.current.clientHeight = el.clientHeight }
      frameRef.current()
      schedule()
    },
  }), [ctl, schedule])

  // ── Snap to bottom on send: the user message plus the empty assistant placeholder appear together ──
  const count = completed.length + (streaming ? 1 : 0)
  useEffect(() => {
    const last = streaming ?? completed[completed.length - 1]
    const secondLast = streaming ? completed[completed.length - 1] : completed[completed.length - 2]
    if (last?.role === 'assistant' && last.content === '' && last.isThinking && secondLast?.role === 'user') {
      ctl.snapToBottom()
      schedule()
    }
  }, [count]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Chat switch: a short fade on the list, without remounting it ──
  useLayoutEffect(() => {
    if (!hasMessages) return
    listRef.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease-out' })
  }, [activeChatId, hasMessages])

  return (
    <div
      ref={scrollerRef}
      data-testid="chat-scroll"
      className="flex-1 overflow-y-auto relative no-drag"
      style={{ overflowAnchor: 'none' }}
    >
      <AnimatePresence>
        {compactToast && (
          <CompactToast
            tokensBefore={compactToast.tokensBefore}
            tokensAfter={compactToast.tokensAfter}
            hasDocuments={compactToast.hasDocuments}
          />
        )}
      </AnimatePresence>

      {!hasMessages ? (
        <div key="empty" className="h-full">
          <EmptyState
            onSuggest={onSuggest ?? (() => {})}
            pendingInstructions={!activeChatId ? chatSystemInstructions : null}
          />
        </div>
      ) : (
        <div ref={contentRef}>
          <div ref={listRef} className="chat-column" style={{ paddingTop: listTop, paddingBottom: PAD }}>
            <ChatIdCtx.Provider value={activeChatId}>
              <ContinueCtx.Provider value={continueCtx}>
              <UiStateCtx.Provider value={ui}>
                <RowMeasureCtx.Provider value={measure}>
                  <div style={{ height: win.padTop + shift.current - settle }} />
                  {rows.slice(win.start, win.end).map((r) => <RowView key={r.key} row={r} inset />)}
                  <div style={{ height: win.padBottom }} />
                </RowMeasureCtx.Provider>
              </UiStateCtx.Provider>
              </ContinueCtx.Provider>
            </ChatIdCtx.Provider>
          </div>
          {activeChatId && <div className="chat-column px-6"><ShellChatPanel chatId={activeChatId} /></div>}
          {footer && <div className="chat-column px-6 pb-40">{footer}</div>}
        </div>
      )}
    </div>
  )
})
