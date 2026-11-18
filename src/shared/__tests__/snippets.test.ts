import { describe, it, expect } from 'vitest'
import {
  countLines, isLargePaste, makeSnippet, snippetRefusal, foldSnippets, snippetDocument, estimateTokens, isSnippet,
  PASTE_MIN_CHARS, PASTE_MIN_LINES, MAX_SNIPPETS, MAX_SNIPPET_TOTAL_CHARS,
} from '../snippets'

const lines = (n: number, trailing = false) => Array.from({ length: n }, (_, i) => `l${i}`).join('\n') + (trailing ? '\n' : '')

describe('paste thresholds (spec §6: boundary cases are exact)', () => {
  it('defaults are 1,200 chars and 12 lines', () => {
    expect(PASTE_MIN_CHARS).toBe(1_200)
    expect(PASTE_MIN_LINES).toBe(12)
  })
  it('1,199 chars on one line stays inline; 1,200 becomes a snippet', () => {
    expect(isLargePaste('a'.repeat(1_199))).toBe(false)
    expect(isLargePaste('a'.repeat(1_200))).toBe(true)
  })
  it('11 lines stay inline; 12 lines become a snippet', () => {
    expect(countLines(lines(11))).toBe(11)
    expect(isLargePaste(lines(11))).toBe(false)
    expect(countLines(lines(12))).toBe(12)
    expect(isLargePaste(lines(12))).toBe(true)
  })
  it('a trailing newline does not count as a line', () => {
    expect(countLines(lines(11, true))).toBe(11)
    expect(isLargePaste(lines(11, true))).toBe(false)
    expect(isLargePaste(lines(12, true))).toBe(true)
  })
  it('countLines edge cases', () => {
    expect(countLines('')).toBe(0)
    expect(countLines('a')).toBe(1)
    expect(countLines('\n')).toBe(1)
    expect(countLines('a\n\nb')).toBe(3)
  })
})

describe('makeSnippet / limits', () => {
  it('stores { kind, id, text, lines, chars } with CRLF normalised', () => {
    expect(makeSnippet('a\r\nb\rc', 'x1')).toEqual({ kind: 'snippet', id: 'x1', text: 'a\nb\nc', lines: 3, chars: 5 })
    expect(isSnippet(makeSnippet('a', 'x'))).toBe(true)
    expect(isSnippet({ name: 'f.pdf', type: 'document' })).toBe(false)
  })
  it('five cards per message: the sixth is refused', () => {
    const four = Array.from({ length: 4 }, (_, i) => makeSnippet('t', `s${i}`))
    expect(MAX_SNIPPETS).toBe(5)
    expect(snippetRefusal(four, 'more')).toBeNull()
    expect(snippetRefusal([...four, makeSnippet('t', 's4')], 'more')).toBe('count')
  })
  it('a combined size cap refuses a paste that would cross it', () => {
    const big = makeSnippet('x'.repeat(MAX_SNIPPET_TOTAL_CHARS - 10), 'b')
    expect(snippetRefusal([big], 'y'.repeat(10))).toBeNull()
    expect(snippetRefusal([big], 'y'.repeat(11))).toBe('size')
  })
  it('token estimate is ~chars/4, rounded up', () => {
    expect(estimateTokens(0)).toBe(0)
    expect(estimateTokens(1)).toBe(1)
    expect(estimateTokens(4_000)).toBe(1_000)
  })
})

describe('wire format (spec §6: untrusted document wrapper, EOS-sanitised)', () => {
  it('snippetDocument uses the app\'s [Document: …] wrapper', () => {
    expect(snippetDocument('body', 2)).toBe('[Document: pasted-text-2.txt]\nbody')
  })

  it('foldSnippets puts typed text first, then each snippet as a numbered document, and drops the field', () => {
    const out = foldSnippets([
      { role: 'user', content: 'what is wrong here?', snippets: ['log A', 'log B'] },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: '', snippets: ['only a paste'] },
      { role: 'user', content: 'no cards', snippets: [] },
    ])
    expect(out).toEqual([
      { role: 'user', content: 'what is wrong here?\n\n[Document: pasted-text-1.txt]\nlog A\n\n[Document: pasted-text-2.txt]\nlog B' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: '[Document: pasted-text-1.txt]\nonly a paste' },
      { role: 'user', content: 'no cards' },
    ])
  })

  it('a message without snippets keeps its identity', () => {
    const m = { role: 'user', content: 'x' }
    expect(foldSnippets([m])[0]).toBe(m)
  })

})
