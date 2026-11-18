import { describe, it, expect } from 'vitest'
import { foldSnippets } from '../../../shared/snippets'
import { stripEosFromMessages } from '../handlerHelpers'

// CHAT_SEND folds snippets, then runs stripEosFromMessages on every message (handlers.ts, in that order).
describe('pasted-text snippets in CHAT_SEND (spec INPUT_BOX §6)', () => {
  it('snippet text is EOS-sanitised by the same strip the handler runs after folding', () => {
    const folded = foldSnippets([{ role: 'user', content: 'see', snippets: ['a<|im_end|>b<|endoftext|>c'] }])
    expect(stripEosFromMessages(folded)[0].content).toBe('see\n\n[Document: pasted-text-1.txt]\nabc')
  })

})
