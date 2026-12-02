// specs/chat-renderer-rebuild.md 5.6 (Phase 5), replacing the agent-shell-v3 V12 grid-CSS internals: one motion hook
// for every expandable surface. The body mounts on open (a collapsed body is not in the DOM); its height animates in
// pixels with the Web Animations API (280 ms cubic-bezier, opacity 220 ms) on a contained wrapper, then is CSS's again;
// the close keeps the body until it finishes. Reduced motion is instant. A child does not animate while its parent
// does. While anything animates, the chat list's row measurement waits (motionGate).
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { MOTION, motionDurations } from '../../renderer/src/hooks/useAccordion'
import { ShellGroup, ShellBlock } from '../../renderer/src/components/chat/ShellBlock'
import { MergedSearchGroup } from '../../renderer/src/components/chat/MessageBubble'
import { shellBlockModel } from '../../renderer/src/lib/shellResult'
import { motionGate } from '../../renderer/src/lib/motionGate'
import type { MessageBlock } from '../../shared/types'

type FakeAnim = { el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions; onfinish: (() => void) | null; cancel: () => void; finish: () => void }
let anims: FakeAnim[] = []
const setReduced = (on: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({ matches: on && q.includes('prefers-reduced-motion'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
}
beforeEach(() => {
  anims = []
  setReduced(false)
  ;(Element.prototype as any).animate = function (keyframes: Keyframe[], opts: KeyframeAnimationOptions) {
    const a: FakeAnim = { el: this, keyframes, opts, onfinish: null, cancel: vi.fn(), finish() { this.onfinish?.() } }
    anims.push(a)
    return a
  }
  ;(Element.prototype as any).getAnimations = function () { return anims.filter((a) => a.el === this) }
  ;(window as any).api = { onShellCallView: () => () => {}, shellCallViews: async () => [] }
})
afterEach(() => { cleanup(); while (motionGate.active) motionGate.end() })

const model = (id: string) => shellBlockModel({ toolName: 'bash', args: { command: `echo ${id}`, description: `Step ${id}` }, phase: 'done', text: `exit 0 in /work/app\n${id}\n` })
const heights = () => anims.filter((a) => 'height' in a.keyframes[0])
const finishAll = () => act(() => { for (const a of [...anims]) a.finish() })

describe('accordion motion', () => {
  it('collapsed: no body in the DOM; open mounts it and animates height 280 ms and opacity 220 ms', () => {
    const { container } = render(<ShellGroup count={2} totalMs={10}><span>child</span></ShellGroup>)
    expect(container.querySelector('.shell-accordion')).toBeNull()
    expect(screen.queryByText('child')).toBeNull()
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    expect(screen.getByText('child')).toBeTruthy()
    const [h] = heights()
    expect(h.el.classList.contains('shell-accordion')).toBe(true)
    expect([h.keyframes[0].height, h.opts.duration, h.opts.easing]).toEqual(['0px', 280, 'cubic-bezier(0.4, 0, 0.2, 1)'])
    expect(anims.find((a) => 'opacity' in a.keyframes[0])!.opts.duration).toBe(220)
  })

  it('close animates to 0 and keeps the body until the animation finishes', () => {
    render(<ShellGroup count={2} totalMs={10}><span>child</span></ShellGroup>)
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    finishAll()
    anims = []
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    const [h] = heights()
    expect([h.keyframes[h.keyframes.length - 1].height, h.opts.duration]).toEqual(['0px', 280])
    expect(screen.getByText('child')).toBeTruthy()
    finishAll()
    expect(screen.queryByText('child')).toBeNull()
  })

  it('reduced motion: no animation; open and close are instant', () => {
    setReduced(true)
    expect(Object.values(motionDurations()).every((v) => v === 0)).toBe(true)
    render(<ShellGroup count={2} totalMs={10}><span>child</span></ShellGroup>)
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    expect(screen.getByText('child')).toBeTruthy()
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    expect(screen.queryByText('child')).toBeNull()
    expect(anims).toHaveLength(0)
  })

  it('a child does not animate while its parent is animating (it opens at final height)', () => {
    render(<ShellGroup count={2} totalMs={10}><ShellBlock model={model('a')} /></ShellGroup>)
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    const before = anims.length
    fireEvent.click(screen.getByTestId('shell-header'))
    expect(screen.getByTestId('shell-header').getAttribute('aria-expanded')).toBe('true')
    expect(anims.length).toBe(before)
  })

  it('the motion gate is held while an accordion animates and released when it finishes', () => {
    render(<ShellGroup count={2} totalMs={10}><span>child</span></ShellGroup>)
    const idle = vi.fn()
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    expect(motionGate.active).toBe(true)
    motionGate.whenIdle(idle)
    expect(idle).not.toHaveBeenCalled()
    finishAll()
    expect([motionGate.active, idle.mock.calls.length]).toEqual([false, 1])
  })

  it('search and tool bodies (.accordion-body) are not in the DOM while collapsed', () => {
    const web = (id: string) => ({ id, type: 'search', query: `q ${id}`, toolName: 'brave_web_search', phase: 'done', results: [{ title: `Result ${id}`, url: `https://example.com/${id}`, snippet: 's' }] }) as Extract<MessageBlock, { type: 'search' }>
    const view = (expanded: boolean) => <MergedSearchGroup blocks={[web('a'), web('b')]} expanded={expanded} onToggle={() => {}} />
    const { rerender, container } = render(view(false))
    expect(container.textContent).not.toContain('Result a')
    rerender(view(true))
    expect(container.textContent).toContain('Result a')
  })

  it("the durations are the spec's", () => {
    expect(MOTION).toEqual({ expandMs: 280, fadeMs: 220, unmountMs: 300, chevronMs: 150, paneInMs: 180, paneOutMs: 140, chipMs: 120 })
    expect(motionDurations()).toEqual(MOTION)
  })
})

describe('the CSS', () => {
  const css = readFileSync(join(__dirname, '../../renderer/src/styles/globals.css'), 'utf8')
  it('bodies are contained wrappers; chevron 150 ms, chips 120 ms, pane 16 px over 180 ms in and 140 ms out', () => {
    expect(css).toMatch(/\.shell-accordion,\s*\.accordion-body \{[^}]*contain: layout paint style;/)
    expect(css).toMatch(/\.shell-chevron \{[^}]*transition: transform 150ms ease;/)
    expect(css).toMatch(/\.shell-chevron\.open \{[^}]*transform: rotate\(90deg\);/)
    expect(css).toMatch(/\.shell-chip \{[^}]*transition: opacity 120ms ease, color 120ms ease, border-color 120ms ease;/)
    expect(css).toMatch(/@keyframes shell-pane-in \{ from \{ transform: translateX\(16px\); opacity: 0 \}/)
    expect(css).toMatch(/\.shell-pane-in \{ animation: shell-pane-in 180ms ease-out both; \}/)
    expect(css).toMatch(/\.shell-pane-out \{ animation: shell-pane-out 140ms ease-in both; \}/)
  })
  it('a reduced-motion rule turns the CSS transitions off', () => {
    const rules = css.split('@media (prefers-reduced-motion: reduce) {').slice(1).map((r) => r.slice(0, r.indexOf('\n}') + 2))
    const rule = rules.find((r) => r.includes('.shell-chevron')) ?? ''
    for (const sel of ['.shell-chevron', '.shell-chip']) expect(rule).toContain(sel)
    expect(rule).toMatch(/transition: none/)
    expect(rule).toMatch(/\.shell-pane-in, \.shell-pane-out \{ animation: none; \}/)
  })
})
