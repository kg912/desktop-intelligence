import { describe, it, expect } from 'vitest'
import { buildWireMessages } from '../wireMessages'
import { makeSnippet } from '../../../../shared/snippets'

describe('buildWireMessages with pasted-text snippets', () => {
  it('buildWireMessages sends a user turn\'s snippets beside its typed text, not inside it', () => {
    const base = { stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null }
    const wire = buildWireMessages([
      { ...base, id: '1', role: 'user', content: 'typed', attachments: [{ name: 'f.pdf', type: 'document' }, makeSnippet('pasted', 's1')] },
      { ...base, id: '2', role: 'assistant', content: 'ok' },
      { ...base, id: '3', role: 'user', content: 'plain', attachments: [{ name: 'f.pdf', type: 'document' }] },
    ])
    expect(wire).toEqual([
      { role: 'user', content: 'typed', snippets: ['pasted'] },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'plain' },
    ])
  })
})
