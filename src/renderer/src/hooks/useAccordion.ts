// Shell block motion (specs/agent-shell-v3.md V12): one hook for every expandable shell surface (block, group row).
// Height and opacity animate together in CSS (.shell-accordion: grid rows 0fr → 1fr); the body stays mounted until
// the close finishes so it animates real content (as ToolCallNotification does); under prefers-reduced-motion every
// duration is 0 (CSS and here).
import { useCallback, useEffect, useState } from 'react'

export const MOTION = { expandMs: 280, fadeMs: 220, unmountMs: 300, chevronMs: 150, paneInMs: 180, paneOutMs: 140, chipMs: 120 } as const
export type MotionDurations = { [K in keyof typeof MOTION]: number }

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

export const motionDurations = (reduced = prefersReducedMotion()): MotionDurations =>
  reduced ? { expandMs: 0, fadeMs: 0, unmountMs: 0, chevronMs: 0, paneInMs: 0, paneOutMs: 0, chipMs: 0 } : { ...MOTION }

export function useAccordion(initial = false) {
  const [open, setOpen] = useState(initial)
  const [mounted, setMounted] = useState(initial)
  // The open class goes on a frame after the body mounts, so the grid has a 0fr frame to animate from (found in
  // Electron by scripts/e2e/shell-motion.mjs: mounting already open painted the final height at once).
  const [shown, setShown] = useState(initial)
  useEffect(() => {
    if (open) {
      setMounted(true)
      if (motionDurations().expandMs === 0) { setShown(true); return }
      let inner = 0
      const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => setShown(true)) })
      return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
    }
    setShown(false)
    if (!mounted) return
    const t = setTimeout(() => setMounted(false), motionDurations().unmountMs)
    return () => clearTimeout(t)
  }, [open, mounted])
  const toggle = useCallback(() => setOpen((o) => !o), [])
  return {
    open,
    mounted,
    toggle,
    setOpen,
    bodyClass: shown && open ? 'shell-accordion open' : 'shell-accordion',
    chevronClass: open ? 'shell-chevron open' : 'shell-chevron',
    triggerProps: { 'aria-expanded': open, onClick: toggle },
  }
}
