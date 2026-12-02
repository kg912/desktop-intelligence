/**
 * The chat list's only scroll writer (specs/chat-renderer-rebuild.md 5.3). Pure: the hook feeds it metrics (from
 * ResizeObservers and one scrollTop read per frame) and user intent (wheel, touch, keys, scrollbar), and calls frame()
 * once per animation frame; frame() writes at most once.
 *
 * Following the bottom, it pins only when the content height changed. An upward intent pauses it at once; it resumes
 * only on a downward intent (or a scrollbar drag) that reaches the bottom zone, never by timing, and never because a
 * layout change made the distance look small. snapToBottom() (send) resumes and writes.
 */
export interface ScrollMetrics { scrollTop: number; scrollHeight: number; clientHeight: number }
export type ScrollIntent = 'up' | 'down' | 'drag'

/** The resume zone: 20 % of the viewport, at most 300 px (as before). */
export const resumeThreshold = (clientHeight: number): number => Math.min(clientHeight * 0.2, 300)

export function createScrollController(write: (top: number) => void) {
  const m: ScrollMetrics = { scrollTop: 0, scrollHeight: 0, clientHeight: 0 }
  let following = true
  let mayResume = false
  let pinnedHeight = -1
  let snap = false
  return {
    get following() { return following },
    metrics(p: Partial<ScrollMetrics>) { Object.assign(m, p) },
    intent(kind: ScrollIntent) {
      if (kind === 'down') { mayResume = true; return }
      following = false
      mayResume = kind === 'drag'
    },
    snapToBottom() { following = true; mayResume = false; snap = true },
    /** One animation frame: at most one write. Returns whether it wrote. */
    frame(): boolean {
      if (m.clientHeight <= 0) return false
      const bottom = Math.max(0, m.scrollHeight - m.clientHeight)
      if (!following) {
        if (!mayResume || bottom - m.scrollTop > resumeThreshold(m.clientHeight)) return false
        following = true
        mayResume = false
      }
      if (!snap && m.scrollHeight === pinnedHeight) return false
      snap = false
      pinnedHeight = m.scrollHeight
      if (Math.abs(m.scrollTop - bottom) < 0.5) return false
      write(bottom)
      m.scrollTop = bottom
      return true
    },
  }
}
export type ScrollController = ReturnType<typeof createScrollController>
