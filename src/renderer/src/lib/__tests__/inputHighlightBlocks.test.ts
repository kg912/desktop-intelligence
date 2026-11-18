/**
 * Input box phase 2b: contiguous fenced blocks, syntax colours in fences, bare "/" highlight.
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import { highlight } from '../inputHighlight'

const Z = '​'
const dv = (c: string, s: string) => `<div class="${c}">${s}</div>`
const sk = (s: string) => `<span class="ie-sk">${s}</span>`
const kw = (t: string) => `<span class="ie-kw">${t}</span>`
const cm = (t: string) => `<span class="ie-cm">${t}</span>`

describe('fenced code: one contiguous surface', () => {
  it('blank lines inside a fence are blocks with a zero-width space; no "\\n" next to a block', () => {
    expect(highlight('a\n```\nx\n\n\ny\n```\nb', 'full')).toBe([
      'a',
      dv('ie-fence ie-fm ie-ft', '```'), dv('ie-fence', 'x'), dv('ie-fence', Z), dv('ie-fence', Z), dv('ie-fence', 'y'),
      dv('ie-fence ie-fm ie-fb', '```'),
      'b',
    ].join(''))
  })

  it('in the DOM, a fence with blank lines is only block elements, no text node between them', () => {
    const el = document.createElement('div')
    el.innerHTML = highlight('before\n```ts\nconst a = 1\n\n/* c */\n\nlet b\n```\nafter', 'full')
    const nodes = [...el.childNodes]
    expect(nodes.map((n) => n.nodeName)).toEqual(['#text', 'DIV', 'DIV', 'DIV', 'DIV', 'DIV', 'DIV', 'DIV', '#text'])
    expect(nodes[0].textContent).toBe('before')
    expect(nodes[8].textContent).toBe('after')
    // Every line keeps its text exactly (the ZWSP stands in for empty lines only).
    expect(nodes.slice(1, 8).map((n) => n.textContent)).toEqual(['```ts', 'const a = 1', Z, '/* c */', Z, 'let b', '```'])
  })

  it('a text run ending in an empty line keeps its height before a block and at the end', () => {
    expect(highlight('a\n\n```\n```\n', 'full')).toBe('a\n' + Z + dv('ie-fence ie-fm ie-ft', '```') + dv('ie-fence ie-fm ie-fb', '```') + Z)
    expect(highlight('\n```', 'full')).toBe(Z + dv('ie-fence ie-fm ie-ft ie-fb', '```'))
  })

  it('a fence ending in an empty line keeps its height (unclosed fence runs to the end)', () => {
    expect(highlight('```\nx\n', 'full')).toBe(dv('ie-fence ie-fm ie-ft', '```') + dv('ie-fence', 'x') + dv('ie-fence ie-fb', Z))
  })

  it('a lone opening marker is both first and last', () => {
    expect(highlight('```', 'full')).toBe(dv('ie-fence ie-fm ie-ft ie-fb', '```'))
  })
})

describe('fenced code: syntax colours (P12)', () => {
  it('known language: tokens in the full tier, with /* */ carried across lines', () => {
    expect(highlight('```ts\nconst a /* x\ny */ = 1\n```', 'full')).toBe([
      dv('ie-fence ie-fm ie-ft', '```ts'),
      dv('ie-fence', `${kw('const')} a ${cm('/* x')}`),
      dv('ie-fence', `${cm('y */')} = <span class="ie-num">1</span>`),
      dv('ie-fence ie-fm ie-fb', '```'),
    ].join(''))
  })

  it('unknown or no language stays plain', () => {
    expect(highlight('```rust\nlet x = 1\n```', 'full')).toBe(dv('ie-fence ie-fm ie-ft', '```rust') + dv('ie-fence', 'let x = 1') + dv('ie-fence ie-fm ie-fb', '```'))
    expect(highlight('```\nconst x\n```', 'full')).toContain(dv('ie-fence', 'const x'))
  })

  it('lite keeps the block surface but no syntax colours', () => {
    expect(highlight('```ts\nconst x\n```', 'lite')).toBe(dv('ie-fence ie-fm ie-ft', '```ts') + dv('ie-fence', 'const x') + dv('ie-fence ie-fm ie-fb', '```'))
  })

  it('a 2,500-char single code line stays plain', () => {
    const long = 'const s = "' + 'a'.repeat(2_488) + '"'
    expect(long.length).toBe(2_500)
    expect(highlight('```ts\n' + long + '\n```', 'full')).toBe(dv('ie-fence ie-fm ie-ft', '```ts') + dv('ie-fence', long) + dv('ie-fence ie-fm ie-fb', '```'))
  })

  it('an unterminated string and an unclosed /* do not throw and colour to the end', () => {
    expect(() => highlight('```js\nx = "abc\n/* open\nmore', 'full')).not.toThrow()
    expect(highlight('```js\n/* open\nmore', 'full')).toBe(dv('ie-fence ie-fm ie-ft', '```js') + dv('ie-fence', cm('/* open')) + dv('ie-fence ie-fb', cm('more')))
  })

  it('a new fence resets the block-comment state', () => {
    expect(highlight('```js\n/* open\n```\n```js\nlet', 'full')).toContain(dv('ie-fence ie-fb', kw('let')))
  })
})

describe('bare "/" while the caret is right after it', () => {
  it.each<[string, string, number, string]>([
    ['start of text', '/', 1, sk('/')],
    ['after a space', 'hi /', 4, 'hi ' + sk('/')],
    ['after a newline', 'a\n/', 3, 'a\n' + sk('/')],
    ['inside "and / or", caret after the slash', 'and / or', 5, 'and ' + sk('/') + ' or'],
    ['"and / or", caret at the end (moved away)', 'and / or', 8, 'and / or'],
    ['caret moved away (before the slash)', 'hi /', 3, 'hi /'],
    ['no caret', 'hi /', -1, 'hi /'],
    ['"/usr/local", caret after the first slash', '/usr/local', 1, '/usr/local'],
    ['"/usr/local", caret after the second slash', '/usr/local', 5, '/usr/local'],
    ['a/ is not bare', 'a/', 2, 'a/'],
    ['non-command character follows', '/,', 1, '/,'],
    ['name character follows: a command, not bare', '/x', 1, sk('/x')],
    ['inside inline code', '`a /` b', 4, '<span class="ie-mk">`</span><span class="ie-ic">a /</span><span class="ie-mk">`</span> b'],
  ])('%s', (_l, text, caret, html) => expect(highlight(text, 'full', caret)).toBe(html))

  it('not inside a fence', () => {
    expect(highlight('```\n/', 'full', 5)).toBe(dv('ie-fence ie-fm ie-ft', '```') + dv('ie-fence ie-fb', '/'))
  })

  it('does not use up one of the 3 commands', () => {
    expect(highlight('/ /a /b /c', 'full', 1)).toBe(`${sk('/')} ${sk('/a')} ${sk('/b')} ${sk('/c')}`)
  })

  it('works in headings and lists, and in the lite tier', () => {
    expect(highlight('# /', 'full', 3)).toBe('<span class="ie-mk">#</span> <span class="ie-h">' + sk('/') + '</span>')
    expect(highlight('- /', 'full', 3)).toBe('<span class="ie-li">-</span> ' + sk('/'))
    expect(highlight('**b** /', 'lite', 7)).toBe('**b** ' + sk('/'))
  })

  it('the cache does not leak the bare highlight to other caret positions', () => {
    expect(highlight('x /', 'full', 3)).toBe('x ' + sk('/'))
    expect(highlight('x /', 'full', -1)).toBe('x /')
    expect(highlight('x /', 'full', 3)).toBe('x ' + sk('/'))
  })
})
