// specs/chat-renderer-rebuild.md 5.1 and 5.5: the chat list's rows. Each row carries its key for measurement, and a
// row's expansion lives in the list's uiState, so unmounting a row (windowed out) and mounting it again keeps it.
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/react'
import { RowView, UiStateCtx } from '../../renderer/src/components/chat/ChatRows'
import { buildRows } from '../../renderer/src/lib/chatRows'
import { createUiState } from '../../renderer/src/lib/uiState'
import type { Message } from '../../renderer/src/components/chat/MessageBubble'
import type { MessageBlock } from '../../shared/types'

beforeEach(() => { (window as any).api = { onShellCallView: () => () => {}, shellCallViews: async () => [] } })
afterEach(cleanup)

const web = (id: string): MessageBlock => ({ id, type: 'search', query: `q ${id}`, toolName: 'brave_web_search', phase: 'done', results: [{ title: `Result ${id}`, url: `https://example.com/${id}`, snippet: 's' }] } as MessageBlock)
const message: Message = {
  id: 'm', role: 'assistant', content: 'Done.', stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null,
  blocks: [web('a'), web('b'), { id: 'ans', type: 'answer', content: 'Done.', isStreaming: false }],
}

describe('chat rows', () => {
  it('every row renders with its key', () => {
    const rows = buildRows([message], null, {})
    const ui = createUiState()
    const { container } = render(<UiStateCtx.Provider value={ui}>{rows.map((r) => <RowView key={r.key} row={r} inset />)}</UiStateCtx.Provider>)
    expect([...container.querySelectorAll('[data-row-key]')].map((e) => e.getAttribute('data-row-key'))).toEqual(rows.map((r) => r.key))
  })

  it('a rail group expanded by the reader stays expanded after its row unmounts and mounts again', () => {
    const [group] = buildRows([message], null, {})
    expect(group.kind).toBe('rail-group')
    const ui = createUiState()
    const view = () => <UiStateCtx.Provider value={ui}><RowView row={group} inset /></UiStateCtx.Provider>
    const first = render(view())
    const collapsed = first.container.innerHTML
    fireEvent.click(first.container.querySelector('button')!)
    const expanded = first.container.innerHTML
    expect(expanded).not.toBe(collapsed)
    first.unmount()
    const again = render(view())
    expect(again.container.innerHTML).toBe(expanded)
  })

  it('a shell group and a command inside it, opened by the reader, stay open after the row unmounts and mounts again', () => {
    const sh = (id: string): MessageBlock => ({ id, type: 'search', query: 'bash', toolName: 'bash', phase: 'done', results: [], callId: `c-${id}`, startedAt: 0, endedAt: 200,
      toolArgs: { command: `echo ${id}`, description: `Step ${id}` }, formattedContent: `exit 0 in /work/app\n${id}\n`, shellIsolation: 'vm' } as MessageBlock)
    const m: Message = { ...message, blocks: [sh('x'), sh('y'), sh('z'), { id: 'ans', type: 'answer', content: 'Done.', isStreaming: false }] }
    const [group] = buildRows([m], null, {})
    const ui = createUiState()
    const view = () => <UiStateCtx.Provider value={ui}><RowView row={group} inset /></UiStateCtx.Provider>
    const first = render(view())
    fireEvent.click(first.getByTestId('shell-group-toggle'))
    fireEvent.click(first.getAllByTestId('shell-header')[1])
    const open = () => [first.getByTestId('shell-group-toggle'), ...first.getAllByTestId('shell-header')].map((b) => b.getAttribute('aria-expanded'))
    expect(open()).toEqual(['true', 'false', 'true', 'false'])
    first.unmount()
    const again = render(view())
    expect([again.getByTestId('shell-group-toggle'), ...again.getAllByTestId('shell-header')].map((b) => b.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'true', 'false'])
  })
})
