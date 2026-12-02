// specs/chat-renderer-rebuild.md 5.5 / D6: only the streaming tail is re-tokenised per tick, and the split is
// prefix-stable (a block that closed never changes) and equal to the whole-string pipeline.
import { describe, it, expect } from 'vitest'
import { createMarkdownSplitter } from '../incrementalMarkdown'
import { escapeCurrencyDollars, splitMarkdownIntoBlocks } from '../markdownUtils'

const whole = (s: string) => splitMarkdownIntoBlocks(escapeCurrencyDollars(s))
const SAMPLE = [
  '# Title', '', 'Costs $5 and $1,200 per seat; math $x$ stays.', '', '- a', '- b', '',
  '````md', '```ts', 'inner fence', '```', '', 'still inside', '````', '',
  '~~~', 'tilde fence', '', 'with a blank line', '~~~', '', 'text $$ x $$ more', '', 'tail paragraph',
].join('\n')

function stream(text: string, step: number) {
  const s = createMarkdownSplitter()
  const seen: string[][] = []
  let r = s.update('')
  for (let i = step; i < text.length + step; i += step) {
    r = s.update(text.slice(0, Math.min(i, text.length)))
    seen.push([...r.closed])
  }
  return { s, r, seen }
}

describe('incremental markdown splitter', () => {
  it('equals the whole-string pipeline at every prefix (tilde and nested fences, currency, $$)', () => {
    const s = createMarkdownSplitter()
    for (let i = 0; i <= SAMPLE.length; i++) {
      const p = SAMPLE.slice(0, i)
      const r = s.update(p)
      expect([...r.closed, ...r.tail]).toEqual(whole(p))
    }
  })
  it('is prefix-stable: a closed block never changes or disappears', () => {
    const { seen } = stream(SAMPLE, 3)
    for (let i = 1; i < seen.length; i++) expect(seen[i].slice(0, seen[i - 1].length)).toEqual(seen[i - 1])
  })
  it('re-parses only the tail: each complete line is processed once, however many ticks', () => {
    const big = Array.from({ length: 200 }, (_, i) => `para ${i} with some words`).join('\n\n')
    const { s } = stream(big, 7)
    const lines = big.split('\n').length
    expect(s.stats.committedLines).toBeLessThanOrEqual(lines)
    // tail work per tick is bounded by the tail, not the answer: total tail chars ≪ ticks × answer length
    expect(s.stats.tailChars).toBeLessThan((big.length / 7) * 60)
  })
  it('parse calls are bounded by frames, not tokens: 1000 tokens over 10 frames → 10 updates', () => {
    const s = createMarkdownSplitter()
    let text = ''
    for (let frame = 0; frame < 10; frame++) {
      for (let t = 0; t < 100; t++) text += `w${t} ` + (t % 25 === 24 ? '\n\n' : '')
      s.update(text)
    }
    expect(s.stats.updates).toBe(10)
    expect([...s.update(text).closed, ...s.update(text).tail]).toEqual(whole(text))
  })
  it('a replaced (not appended) text resets and still matches', () => {
    const s = createMarkdownSplitter()
    s.update('alpha\n\nbeta')
    const r = s.update('gamma\n\ndelta\n\n')
    expect([...r.closed, ...r.tail]).toEqual(whole('gamma\n\ndelta\n\n'))
  })
})
