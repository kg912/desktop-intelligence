import { describe, it, expect } from 'vitest'
import { highlight, tierFor, escapeHtml } from '../inputHighlight'

const mk = (s: string) => `<span class="ie-mk">${s}</span>`
const sp = (c: string, s: string) => `<span class="${c}">${s}</span>`
// Phase 2b: fenced lines are block-level divs (one contiguous surface); no '\n' after a block.
const dv = (c: string, s: string) => `<div class="${c}">${s}</div>`

describe('tierFor (P1 length tiers)', () => {
  it.each([
    [0, 'full'], [4_000, 'full'], [4_001, 'lite'], [12_000, 'lite'], [12_001, 'off'],
  ])('%i chars → %s', (n, tier) => expect(tierFor(n)).toBe(tier))
})

describe('highlight — full tier, exact output', () => {
  it.each([
    ['plain text', 'plain text'],
    ['', ''],
    ['escapes < > & but not quotes "\'', 'escapes &lt; &gt; &amp; but not quotes "\''],
    ['<script>alert(1)</script>', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['# Title', mk('#') + ' ' + sp('ie-h', 'Title')],
    ['## ', mk('##') + ' '],
    ['###', mk('###')],
    ['#hashtag', '#hashtag'],
    ['a **bold** b', 'a ' + mk('**') + sp('ie-b', 'bold') + mk('**') + ' b'],
    ['a **unclosed bold', 'a ' + mk('**') + sp('ie-b', 'unclosed bold')],
    ['**', '**'],
    ['an *em* word', 'an ' + mk('*') + sp('ie-i', 'em') + mk('*') + ' word'],
    ['an _em_ word', 'an ' + mk('_') + sp('ie-i', 'em') + mk('_') + ' word'],
    ['snake_case_name', 'snake_case_name'],
    ['2 * 3 * 4', '2 * 3 * 4'],
    ['use `x < y` here', 'use ' + mk('`') + sp('ie-ic', 'x &lt; y') + mk('`') + ' here'],
    ['`**not bold**`', mk('`') + sp('ie-ic', '**not bold**') + mk('`')],
    ['an `unclosed code', 'an `unclosed code'],
    ['[t](https://e.com/a&b)', mk('[') + sp('ie-lk', 't') + mk('](') + sp('ie-lk', 'https://e.com/a&amp;b') + mk(')')],
    ['- item **b**', sp('ie-li', '-') + ' item ' + mk('**') + sp('ie-b', 'b') + mk('**')],
    ['  12. nested', '  ' + sp('ie-li', '12.') + ' nested'],
    ['> quote `c`', mk('&gt; ') + sp('ie-bq', 'quote ' + mk('`') + sp('ie-ic', 'c') + mk('`'))],
  ])('%j', (input, expected) => expect(highlight(input, 'full')).toBe(expected))

  it('fenced code: marker lines dimmed, body tinted, no markdown inside', () => {
    expect(highlight('```\nconst a = **b** < 1\n```\nafter **x**', 'full')).toBe([
      dv('ie-fence ie-fm ie-ft', '```'),
      dv('ie-fence', 'const a = **b** &lt; 1'),
      dv('ie-fence ie-fm ie-fb', '```'),
      'after ' + mk('**') + sp('ie-b', 'x') + mk('**'),
    ].join(''))
  })

  it('an unclosed fence colours to the end of the text and does not throw', () => {
    expect(highlight('```\n# not a heading\n**x**', 'full')).toBe([
      dv('ie-fence ie-fm ie-ft', '```'), dv('ie-fence', '# not a heading'), dv('ie-fence ie-fb', '**x**'),
    ].join(''))
  })

  it('a trailing newline gets a zero-width space; a final empty line keeps height', () => {
    expect(highlight('a\n', 'full')).toBe('a\n​')
    expect(highlight('\n\n', 'full')).toBe('\n\n​')
  })

  it('the per-line cache returns the same output as a cold run', () => {
    const text = '# h\n- a **b**\n```\ncode\n```\ntext *i*'
    const first = highlight(text, 'full')
    expect(highlight(text, 'full')).toBe(first)
    expect(highlight(text + '\nx', 'full')).toBe(first + '\nx')
  })
})

describe('highlight — lite and off tiers', () => {
  it('lite keeps fences, drops markdown', () => {
    expect(highlight('# h **b**\n```\nc\n```', 'lite')).toBe(['# h **b**', dv('ie-fence ie-fm ie-ft', '```'), dv('ie-fence', 'c'), dv('ie-fence ie-fm ie-fb', '```')].join(''))
  })
  it('lite still escapes', () => expect(highlight('<b>&', 'lite')).toBe('&lt;b&gt;&amp;'))
  it('off is empty', () => expect(highlight('anything', 'off')).toBe(''))
  it('default tier follows the length', () => {
    expect(highlight('**b**')).toBe(mk('**') + sp('ie-b', 'b') + mk('**'))
    expect(highlight('**b**' + ' '.repeat(4_000))).toBe('**b**' + ' '.repeat(4_000))
    expect(highlight('x'.repeat(12_001))).toBe('')
  })
})

describe('escapeHtml', () => {
  it('escapes the three HTML-significant characters', () => expect(escapeHtml('&<>')).toBe('&amp;&lt;&gt;'))
})
