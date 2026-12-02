/**
 * Counts running expand/collapse animations (specs/chat-renderer-rebuild.md 5.6). The chat list holds its row
 * measurements while any runs and applies them once when the last one ends, instead of re-laying out every frame.
 */
export function createMotionGate() {
  let running = 0
  const waiters = new Set<() => void>()
  return {
    get active(): boolean { return running > 0 },
    begin(): void { running++ },
    end(): void {
      if (running === 0) return
      if (--running > 0) return
      const due = [...waiters]
      waiters.clear()
      for (const fn of due) fn()
    },
    /** Runs fn now if nothing moves, else once when the last animation ends. Returns a cancel. */
    whenIdle(fn: () => void): () => void {
      if (running === 0) { fn(); return () => {} }
      waiters.add(fn)
      return () => { waiters.delete(fn) }
    },
  }
}

export const motionGate = createMotionGate()
