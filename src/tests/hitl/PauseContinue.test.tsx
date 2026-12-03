// H6 (specs/agent-harness-reliability.md 5.6; mockup cards 2 to 4): a paused turn's notice names why and offers
// Continue, which sends the fixed message. Only the chat's last message offers it; other notices never do.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, fireEvent, cleanup, screen } from '@testing-library/react'
import { ContinueCtx, RowView, UiStateCtx } from '../../renderer/src/components/chat/ChatRows'
import { buildRows } from '../../renderer/src/lib/chatRows'
import { createUiState } from '../../renderer/src/lib/uiState'
import { CONTINUE_MESSAGE } from '../../shared/agentLimits'
import type { Message } from '../../renderer/src/components/chat/MessageBubble'

beforeEach(() => { (window as any).api = { onShellCallView: () => () => {}, shellCallViews: async () => [] } })
afterEach(cleanup)

const paused = (endReason: string, text: string, id = 'm'): Message => ({
  id, role: 'assistant', content: 'Read two files.', stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null,
  blocks: [{ id: 'a', type: 'answer', content: 'Read two files.', isStreaming: false }, { id: 'n', type: 'notice', endReason, text } as never],
})
const show = (m: Message, ctx: { send: (t: string) => void; lastMessageId: string | null } | null) =>
  render(<ContinueCtx.Provider value={ctx}><UiStateCtx.Provider value={createUiState()}>{buildRows([m], null, {}).map((r) => <RowView key={r.key} row={r} inset />)}</UiStateCtx.Provider></ContinueCtx.Provider>)

describe('pause notice', () => {
  it.each([
    ['step_limit', 'Paused after 100 tool rounds. Nothing was lost.'],
    ['no_progress', 'Paused: the last 6 rounds returned nothing new.'],
    ['spend_cap', 'Paused: this turn reached its $0.50 spend cap.'],
  ])('%s: shows the reason and a Continue button that sends the fixed message', (reason, text) => {
    const send = vi.fn()
    show(paused(reason, text), { send, lastMessageId: 'm' })
    expect(screen.getByText(text)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(send).toHaveBeenCalledWith(CONTINUE_MESSAGE)
  })

  it('an older paused message, or another end reason, has no Continue', () => {
    show(paused('step_limit', 'Paused after 100 tool rounds. Nothing was lost.'), { send: vi.fn(), lastMessageId: 'later' })
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    cleanup()
    show(paused('stall', 'The model stopped responding mid-answer.'), { send: vi.fn(), lastMessageId: 'm' })
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
  })
})
