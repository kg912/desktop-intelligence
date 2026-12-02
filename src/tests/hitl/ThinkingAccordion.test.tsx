// specs/chat-renderer-rebuild.md 5.5 (Phase 3): the thinking row. The label comes from the block's timestamps, so it
// does not depend on when the row mounted; collapsed content is not in the DOM; no per-instance ResizeObserver and no
// measurement loop (a bounded number of renders while streaming).
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { Profiler } from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ThinkingAccordion } from '../../renderer/src/components/chat/MessageBubble'
import { RowView, UiStateCtx } from '../../renderer/src/components/chat/ChatRows'
import { buildRows } from '../../renderer/src/lib/chatRows'
import { createUiState } from '../../renderer/src/lib/uiState'
import type { Message } from '../../renderer/src/components/chat/MessageBubble'

let observers = 0
beforeEach(() => {
  observers = 0
  ;(window as any).ResizeObserver = class { constructor() { observers++ } observe() {} unobserve() {} disconnect() {} }
  ;(window as any).api = { onShellCallView: () => () => {}, shellCallViews: async () => [] }
})
afterEach(() => { cleanup(); vi.useRealTimers(); delete (window as any).ResizeObserver })

describe('ThinkingAccordion', () => {
  it('label from startedAt and endedAt, identical on every mount and at any later time', () => {
    vi.useFakeTimers()
    const view = () => <ThinkingAccordion content="x" startedAt={1_000} endedAt={8_400} />
    const a = render(view())
    expect(screen.getByRole('button').textContent).toBe('Thought for 7s')
    a.unmount()
    vi.advanceTimersByTime(30_000)
    render(view())
    expect(screen.getByRole('button').textContent).toBe('Thought for 7s')
  })

  it('without timestamps (older chats) the label is "Thought Process", however long the row was mounted', () => {
    vi.useFakeTimers()
    const { rerender } = render(<ThinkingAccordion content="x" isStreaming />)
    vi.advanceTimersByTime(5_000)
    rerender(<ThinkingAccordion content="x" />)
    expect(screen.getByRole('button').textContent).toBe('Thought Process')
  })

  it('collapsed content is not in the DOM; opening mounts it', () => {
    render(<ThinkingAccordion content="secret reasoning" startedAt={0} endedAt={2_000} />)
    expect(screen.queryByText('secret reasoning')).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('secret reasoning')).toBeTruthy()
  })

  it('streaming: the body shows in a 96 px viewport', () => {
    render(<ThinkingAccordion content="live" isStreaming />)
    const body = screen.getByText('live').parentElement as HTMLElement
    expect(body.style.maxHeight).toBe('96px')
  })

  it('no ResizeObserver, and renders bounded by updates while streaming', () => {
    let renders = 0
    const tree = (content: string) => <Profiler id="t" onRender={() => { renders++ }}><ThinkingAccordion content={content} isStreaming /></Profiler>
    const { rerender } = render(tree('a'))
    for (let i = 0; i < 30; i++) rerender(tree('a'.repeat(i + 2)))
    rerender(<Profiler id="t" onRender={() => { renders++ }}><ThinkingAccordion content="done" startedAt={0} endedAt={3_000} /></Profiler>)
    expect(observers).toBe(0)
    expect(renders).toBeLessThanOrEqual(32 + 3)
  })

  it('a thinking row keeps its expansion and label across unmount and remount (state in the list store)', () => {
    const m: Message = {
      id: 'm', role: 'assistant', content: 'ok', stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null,
      blocks: [{ id: 't', type: 'thinking', content: 'thoughts here', startedAt: 0, endedAt: 4_000 }, { id: 'a', type: 'answer', content: 'ok', isStreaming: false }],
    }
    const [row] = buildRows([m], null, {})
    const ui = createUiState()
    const view = () => <UiStateCtx.Provider value={ui}><RowView row={row} inset /></UiStateCtx.Provider>
    const a = render(view())
    expect(screen.getByRole('button').textContent).toBe('Thought for 4s')
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('thoughts here')).toBeTruthy()
    a.unmount()
    render(view())
    expect(screen.getByRole('button').textContent).toBe('Thought for 4s')
    expect(screen.getByText('thoughts here')).toBeTruthy()
  })
})
