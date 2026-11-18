import { describe, it, expect } from 'vitest'
import { findSlashTokens, lineTokenRanges, MAX_COMMANDS } from '../slashTokens'
import { highlight } from '../inputHighlight'
import NULL_PROVIDER, { getSkillIndexProvider, registerSkillIndexProvider, type SkillIndexProvider } from '../skillIndex'

const names = (t: string) => findSlashTokens(t).map((x) => x.name)

describe('findSlashTokens — grammar boundaries (spec §4)', () => {
  it.each<[string, string, string[]]>([
    ['start of text', '/charts plot this', ['charts']],
    ['after a space mid-text', 'please /charts now', ['charts']],
    ['after a newline', 'first line\n/charts', ['charts']],
    ['after a tab', 'x\t/charts', ['charts']],
    ['a/b is not a command', 'a/b', []],
    ['/usr/local/bin is not a command', 'see /usr/local/bin', []],
    ['/usr/local followed by space', 'cd /usr/local now', []],
    ['trailing full stop', 'run /charts.', ['charts']],
    ['trailing comma', 'run /charts, then', ['charts']],
    ['trailing semicolon', 'run /charts; then', ['charts']],
    ['trailing colon', 'run /charts: data', ['charts']],
    ['trailing exclamation', 'run /charts!', ['charts']],
    ['trailing question mark', 'run /charts?', ['charts']],
    ['trailing close paren', '(run /charts)', ['charts']],
    ['open paren before is not whitespace', '(/charts)', []],
    ['followed by a slash', '/charts/', []],
    ['followed by a quote', '/charts"', []],
    ['followed by a bracket', '/charts]', []],
    ['hyphens and digits', '/pdf-extract-2 x', ['pdf-extract-2']],
    ['must start with a letter or digit', '/-x', []],
    ['uppercase is not a command', '/Charts', []],
    ['underscore ends the name and is not an end char', '/skill_name', []],
    ['bare slash', 'a / b', []],
    ['URL path', 'https://example.com/path', []],
  ])('%s: %j', (_label, text, expected) => expect(names(text)).toEqual(expected))

  it('64-char names are commands; 65-char runs are not', () => {
    expect(names('/' + 'a'.repeat(64))).toEqual(['a'.repeat(64)])
    expect(names('/' + 'a'.repeat(65))).toEqual([])
  })

  it('reports exact offsets', () => {
    expect(findSlashTokens('hi /a\n/bc.')).toEqual([
      { name: 'a', start: 3, end: 5 },
      { name: 'bc', start: 6, end: 9 },
    ])
  })

  it('ignores tokens inside fenced code, including an unclosed fence', () => {
    expect(names('```\n/inside\n```\n/after')).toEqual(['after'])
    expect(names('/before\n```sh\n/inside')).toEqual(['before'])
  })

  it('ignores tokens inside inline code, and masking creates no new boundary', () => {
    expect(names('use `/inside` and /outside')).toEqual(['outside'])
    expect(names('`x`/after')).toEqual([])
    expect(names('/before`x`')).toEqual([])
    expect(names('an `unclosed /tick')).toEqual(['tick'])
  })

  it('caps at 3 commands per message, across lines', () => {
    expect(MAX_COMMANDS).toBe(3)
    expect(names('/a /b\n/c /d /e')).toEqual(['a', 'b', 'c'])
  })

  it('lineTokenRanges is uncapped and per line', () => {
    expect(lineTokenRanges('/a /b /c /d')).toEqual([[0, 2], [3, 5], [6, 8], [9, 11]])
    expect(lineTokenRanges('no slash')).toEqual([])
  })
})

const sk = (s: string) => `<span class="ie-sk">${s}</span>`

describe('highlight — neutral skill tokens (spec §4 matrix, no skills framework)', () => {
  it.each<[string, string]>([
    ['/charts plot', sk('/charts') + ' plot'],
    ['see /usr/local/bin', 'see /usr/local/bin'],
    ['a/b', 'a/b'],
    ['run /charts.', 'run ' + sk('/charts') + '.'],
    ['`/inside` /out', '<span class="ie-mk">`</span><span class="ie-ic">/inside</span><span class="ie-mk">`</span> ' + sk('/out')],
    ['# /title-cmd', '<span class="ie-mk">#</span> <span class="ie-h">' + sk('/title-cmd') + '</span>'],
    ['- /item', '<span class="ie-li">-</span> ' + sk('/item')],
    ['**x /in-bold y**', '<span class="ie-mk">**</span><span class="ie-b">x ' + sk('/in-bold') + ' y</span><span class="ie-mk">**</span>'],
    ['**x /not**', '<span class="ie-mk">**</span><span class="ie-b">x /not</span><span class="ie-mk">**</span>'],
    ['>/not-after-gt', '<span class="ie-mk">&gt;</span><span class="ie-bq">/not-after-gt</span>'],
    ['/a&b', '/a&amp;b'],
  ])('%j', (input, expected) => expect(highlight(input, 'full')).toBe(expected))

  it('only the first 3 tokens in the message are highlighted', () => {
    expect(highlight('/a /b\n/c /d', 'full')).toBe(`${sk('/a')} ${sk('/b')}\n${sk('/c')} /d`)
  })

  it('no tokens inside a fence', () => {
    expect(highlight('```\n/inside\n```', 'full')).toBe('<div class="ie-fence ie-fm ie-ft">```</div><div class="ie-fence">/inside</div><div class="ie-fence ie-fm ie-fb">```</div>')
  })

  it('lite tier keeps tokens (and skips inline code) but no markdown', () => {
    expect(highlight('**b** /cmd `/no`', 'lite')).toBe('**b** ' + sk('/cmd') + ' `/no`')
  })

  it('the cache respects the cap: the same line renders differently once the budget is used', () => {
    expect(highlight('/x', 'full')).toBe(sk('/x'))
    expect(highlight('/a /b /c\n/x', 'full')).toBe(`${sk('/a')} ${sk('/b')} ${sk('/c')}\n/x`)
  })

  it('highlighted tokens are exactly the parser\'s tokens', () => {
    const samples = [
      '/one and /two then /three and /four', '# /h\n- /l\n> /q\n**b /in b**', '[see /x y](u /z)', '*it /t s*',
      '_u /v w_', '`/c` /d', '```\n/f\n```\n/g', 'a/b /usr/local /ok.', '/' + 'k'.repeat(64) + ' /' + 'k'.repeat(65),
    ]
    for (const t of samples) {
      const html = highlight(t, 'full')
      const shown = [...html.matchAll(/<span class="ie-sk">\/([^<]*)<\/span>/g)].map((m) => m[1])
      expect(shown, t).toEqual(names(t))
    }
  })
})

describe('SkillIndexProvider seam (spec §4 "Standalone seam")', () => {
  it('defaults to the null provider: unavailable, empty, no-op subscribe', () => {
    const p = getSkillIndexProvider()
    expect(p).toBe(NULL_PROVIDER)
    expect(p.state).toBe('unavailable')
    expect(p.list()).toEqual([])
    const unsub = p.subscribe(() => { throw new Error('never fires') })
    expect(typeof unsub).toBe('function')
    unsub()
  })

  it('registerSkillIndexProvider swaps the provider', () => {
    const real: SkillIndexProvider = {
      state: 'ready',
      list: () => [{ slug: 'charts', description: 'd', tier: 'builtin', bodyTokens: 10, locked: false }],
      subscribe: () => () => {},
    }
    registerSkillIndexProvider(real)
    expect(getSkillIndexProvider().list()[0].slug).toBe('charts')
    registerSkillIndexProvider(NULL_PROVIDER)
    expect(getSkillIndexProvider()).toBe(NULL_PROVIDER)
  })
})
