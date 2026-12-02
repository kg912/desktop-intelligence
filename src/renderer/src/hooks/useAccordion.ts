// Expand/collapse motion for every expandable surface in the chat (specs/chat-renderer-rebuild.md 5.6; durations from
// specs/agent-shell-v3.md V12). The body mounts on open and leaves the DOM when the close finishes. Its height animates
// in pixels with the Web Animations API on a contained wrapper, then is CSS's again; opacity fades with it. Under
// prefers-reduced-motion nothing animates. A body inside a wrapper that is animating opens at its final height. While
// anything animates, motionGate holds the chat list's row measurement.
import { useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { UiStateCtx } from '../lib/uiState'
import { motionGate } from '../lib/motionGate'

export const MOTION = { expandMs: 280, fadeMs: 220, unmountMs: 300, chevronMs: 150, paneInMs: 180, paneOutMs: 140, chipMs: 120 } as const
export type MotionDurations = { [K in keyof typeof MOTION]: number }
const EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

export const motionDurations = (reduced = prefersReducedMotion()): MotionDurations =>
  reduced ? { expandMs: 0, fadeMs: 0, unmountMs: 0, chevronMs: 0, paneInMs: 0, paneOutMs: 0, chipMs: 0 } : { ...MOTION }

/**
 * The body of an expandable surface: `mounted` says whether its content is in the DOM (open, or closing); `ref` goes
 * on the wrapper that animates. rest: the wrapper's height with the content out (a padding that stays), which a fresh
 * open starts from and a close ends at.
 */
export function useMotionBody(open: boolean, rest = 0) {
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  const el = useRef<HTMLElement | null>(null)
  const was = useRef(open)
  const held = useRef(false)
  const release = () => { if (held.current) { held.current = false; motionGate.end() } }

  useLayoutEffect(() => {
    const node = el.current
    const prev = was.current
    was.current = open
    if (prev === open || !node) { if (!open && prev !== open) setMounted(false); return undefined }
    // Mid-animation (reversed before it finished): start from the height on screen. A fresh open starts from 0.
    const running = node.getAnimations?.() ?? []
    const from = running.length ? node.getBoundingClientRect().height : open ? rest : node.getBoundingClientRect().height
    for (const a of running) a.cancel()
    release()
    const nested = !!node.parentElement?.closest('[data-animating]')
    if (prefersReducedMotion() || nested) {
      if (!open) setMounted(false)
      return undefined
    }
    if (typeof node.animate !== 'function') {
      // No Web Animations: the body still leaves after the close's length, as before.
      if (open) return undefined
      const t = setTimeout(() => setMounted(false), MOTION.unmountMs)
      return () => clearTimeout(t)
    }
    const to = open ? node.scrollHeight : rest
    motionGate.begin()
    held.current = true
    node.dataset.animating = ''
    const h = node.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: MOTION.expandMs, easing: EASE, fill: open ? 'none' : 'forwards' })
    node.animate([{ opacity: open ? 0 : 1 }, { opacity: open ? 1 : 0 }], { duration: MOTION.fadeMs, easing: 'ease', fill: open ? 'none' : 'forwards' })
    h.onfinish = () => {
      delete node.dataset.animating
      release()
      if (!open) setMounted(false)
    }
    return undefined
  }, [open])
  useLayoutEffect(() => release, [])

  const ref = useCallback((node: HTMLElement | null) => { el.current = node }, [])
  return { mounted, ref }
}

const noSubscribe = () => () => {}

/**
 * Open state plus motion. persistKey: inside the chat list, the open state lives in the list's store under this key
 * (a block id), so a row that is windowed out and back comes back as the reader left it, without animating.
 */
export function useAccordion(initial = false, persistKey?: string) {
  const ui = useContext(UiStateCtx)
  const key = ui && persistKey ? `open:${persistKey}` : null
  const stored = useSyncExternalStore(ui && key ? ui.subscribe : noSubscribe, () => (ui && key ? ui.get<boolean>(key) : undefined))
  const [localOpen, setLocalOpen] = useState(initial)
  const open = stored ?? localOpen
  const setOpen = useCallback((v: boolean | ((o: boolean) => boolean)) => {
    if (!ui || !key) { setLocalOpen(v); return }
    const cur = ui.get<boolean>(key) ?? initial
    ui.set(key, typeof v === 'function' ? v(cur) : v)
  }, [ui, key, initial])
  const body = useMotionBody(open)
  const toggle = useCallback(() => setOpen((o) => !o), [setOpen])
  return {
    open,
    mounted: body.mounted,
    bodyRef: body.ref,
    toggle,
    setOpen,
    bodyClass: open ? 'shell-accordion open' : 'shell-accordion',
    chevronClass: open ? 'shell-chevron open' : 'shell-chevron',
    triggerProps: { 'aria-expanded': open, onClick: toggle },
  }
}
