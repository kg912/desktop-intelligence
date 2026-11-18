import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { MessageBubble, type Message } from '../../renderer/src/components/chat/MessageBubble'
import { makeSnippet } from '../../shared/snippets'

const base = { stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null }
const log = Array.from({ length: 40 }, (_, i) => `row ${i}`).join('\n')

describe('sent user message with pasted-text snippets (spec §6)', () => {
  afterEach(() => cleanup())

  it('shows collapsed cards plus file pills, not the pasted text, and expands a card on click', () => {
    const msg: Message = {
      ...base, id: 'm1', role: 'user', content: 'why does this fail?',
      attachments: [{ name: 'notes.pdf', type: 'document' }, makeSnippet(log, 's1')],
    }
    render(<MessageBubble message={msg} />)
    const card = document.querySelector('[data-snippet-card]') as HTMLElement
    expect(card.textContent).toContain('40 ln')
    expect(screen.getByText('notes.pdf')).toBeTruthy()
    expect(document.body.textContent).not.toContain('row 39')
    expect(card.querySelector('button')).toBeNull() // no remove on a sent message
    act(() => { fireEvent.click(card) })
    const modal = document.querySelector('[data-snippet-modal]') as HTMLElement
    expect(modal.querySelector('pre')!.textContent).toBe(log)
    expect(screen.queryByText('Insert inline')).toBeNull()
  })

  it('a snippet-only message renders no empty text bubble', () => {
    render(<MessageBubble message={{ ...base, id: 'm2', role: 'user', content: '', attachments: [makeSnippet(log, 's2')] }} />)
    expect(document.querySelectorAll('[data-snippet-card]')).toHaveLength(1)
    expect(document.querySelector('.rounded-tr-sm')).toBeNull()
  })
})
