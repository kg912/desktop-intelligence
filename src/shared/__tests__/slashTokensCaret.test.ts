// INPUT_BOX_SPEC §4 "Token range": the command under the caret for the slash popup.
import { describe, it, expect } from 'vitest'
import { tokenAtCaret } from '../slashTokens'

describe('tokenAtCaret', () => {
  it('a bare "/" at the start or after whitespace gives the empty query', () => {
    expect(tokenAtCaret('/', 1)).toEqual({ start: 0, end: 1, query: '' })
    expect(tokenAtCaret('hi /', 4)).toEqual({ start: 3, end: 4, query: '' })
  })
  it('the caret anywhere after the "/" of a token gives the whole token', () => {
    expect(tokenAtCaret('use /char now', 9)).toEqual({ start: 4, end: 9, query: 'char' })
    expect(tokenAtCaret('use /char now', 6)).toEqual({ start: 4, end: 9, query: 'char' })
  })
  it('null: caret before the "/", outside a token, in a path, in code, in a fence, on another line', () => {
    expect(tokenAtCaret('use /char', 4)).toBeNull()
    expect(tokenAtCaret('use /char now', 12)).toBeNull()
    expect(tokenAtCaret('/usr/local', 4)).toBeNull()
    expect(tokenAtCaret('a/b', 2)).toBeNull()
    expect(tokenAtCaret('`/abc`', 5)).toBeNull()
    expect(tokenAtCaret('```\n/abc', 8)).toBeNull()
    expect(tokenAtCaret('/Abc', 4)).toBeNull()
    expect(tokenAtCaret('', 0)).toBeNull()
  })
  it('works on later lines and after a closed fence', () => {
    expect(tokenAtCaret('one\ntwo /ab', 11)).toEqual({ start: 8, end: 11, query: 'ab' })
    expect(tokenAtCaret('```\nx\n```\n/ab', 13)).toEqual({ start: 10, end: 13, query: 'ab' })
  })
})
