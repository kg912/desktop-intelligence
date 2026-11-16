import { describe, it, expect } from 'vitest'
import { countTokens, countMessagesTokens } from '../tokenUtils'

describe('tokenUtils — normal mode', () => {
  it('countTokens: works under normal tiktoken encoder', () => {
    const text = 'Hello world, this is Antigravity'
    const count = countTokens(text)
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(text.length)
  })

  it('countMessagesTokens: sums token count and adds per-message overhead', () => {
    const messages = [
      { content: 'Hello' },
      { content: { type: 'text', text: 'Nested content object' } }
    ]

    const count = countMessagesTokens(messages)
    expect(count).toBeGreaterThan(0)
  })
})

// countTokens must count, never throw: tiktoken's encode() rejects special-token text by default, and a project
// CLAUDE.md, a pasted log or a user message can quote one (found in agent parity part 2, Phase F).
describe('countTokens with special-token text', () => {
  it('counts text that contains <|endoftext|> and other special tokens', () => {
    expect(countTokens('plain')).toBeGreaterThan(0)
    expect(countTokens('stop on "<|endoftext|>" or <|fim_prefix|>')).toBeGreaterThan(0)
    expect(countMessagesTokens([{ content: 'a <|endoftext|> b' }])).toBeGreaterThan(4)
  })
})
