import { describe, it, expect } from 'vitest'
import { CODE_LINE_MAX, CODE_RUN_MAX, langOf, tokenizeLine } from '../codeTokens'

const s = (c: string, t: string) => `<span class="ie-${c}">${t}</span>`
const kw = (t: string) => s('kw', t), str = (t: string) => s('str', t), cm = (t: string) => s('cm', t)
const num = (t: string) => s('num', t), lit = (t: string) => s('lit', t), fn = (t: string) => s('fn', t)
const tok = (line: string, lang: Parameters<typeof tokenizeLine>[1], inBlock = false) => tokenizeLine(line, lang, inBlock)

describe('langOf — info string', () => {
  it.each<[string, string | null]>([
    ['```ts', 'js'], ['```tsx', 'js'], ['```js', 'js'], ['```jsx', 'js'], ['```TypeScript', 'js'],
    ['```json', 'json'], ['```py', 'py'], ['```python', 'py'], ['```bash', 'sh'], ['```sh', 'sh'], ['```sql', 'sql'],
    ['  ```ts title="a.ts"', 'js'], ['```', null], ['```rust', null], ['````ts', 'js'],
  ])('%j → %j', (line, lang) => expect(langOf(line)).toBe(lang))
})

describe('tokenizeLine — exact classes per language', () => {
  it.each<[string, Parameters<typeof tokenizeLine>[1], string]>([
    ['const x = 1', 'js', `${kw('const')} x = ${num('1')}`],
    ['if (a) return foo("s") // c', 'js', `${kw('if')} (a) ${kw('return')} ${fn('foo')}(${str('"s"')}) ${cm('// c')}`],
    ["let t = 'a\\'b' + `x${y}`", 'js', `${kw('let')} t = ${str("'a\\'b'")} + ${str('`x${y}`')}`],
    ['x = null ?? undefined ?? true', 'js', `x = ${lit('null')} ?? ${lit('undefined')} ?? ${lit('true')}`],
    ['a < b && c > 0x1F', 'js', `a &lt; b &amp;&amp; c &gt; ${num('0x1F')}`],
    ['f /* c */ (1)', 'js', `f ${cm('/* c */')} (${num('1')})`],
    ['{"k": [1.5e3, -2, true, null]}', 'json', `{${str('"k"')}: [${num('1.5e3')}, ${num('-2')}, ${lit('true')}, ${lit('null')}]}`],
    ['def f(x): return None # n', 'py', `${kw('def')} ${fn('f')}(x): ${kw('return')} ${lit('None')} ${cm('# n')}`],
    ['print(f"{a}", \'b\')', 'py', `${fn('print')}(f${str('"{a}"')}, ${str("'b'")})`],
    ['if [ "$a" ]; then echo $# # c; fi', 'sh', `${kw('if')} [ ${str('"$a"')} ]; ${kw('then')} echo $# ${cm('# c; fi')}`],
    ["echo 'it''s'", 'sh', `echo ${str("'it'")}${str("'s'")}`],
    ['SELECT count(*) FROM t WHERE a = \'x\' -- c', 'sql', `${kw('SELECT')} ${fn('count')}(*) ${kw('FROM')} t ${kw('WHERE')} a = ${str("'x'")} ${cm('-- c')}`],
    ['select null, 42', 'sql', `${kw('select')} ${lit('null')}, ${num('42')}`],
  ])('%j (%s)', (line, lang, html) => expect(tok(line, lang)).toEqual({ html, inBlock: false }))
})

describe('tokenizeLine — block comment state and robustness', () => {
  it('an unclosed /* carries to the next line, which closes it', () => {
    expect(tok('a /* open', 'js')).toEqual({ html: `a ${cm('/* open')}`, inBlock: true })
    expect(tok('still', 'js', true)).toEqual({ html: cm('still'), inBlock: true })
    expect(tok('', 'js', true)).toEqual({ html: '', inBlock: true })
    expect(tok('end */ x = 1', 'js', true)).toEqual({ html: `${cm('end */')} x = ${num('1')}`, inBlock: false })
  })

  it('sql block comments too; py, sh and json have none', () => {
    expect(tok('/* x', 'sql').inBlock).toBe(true)
    expect(tok('/* x', 'py')).toEqual({ html: '/* x', inBlock: false })
    expect(tok('/* x', 'json').inBlock).toBe(false)
  })

  it('unterminated strings run to the end of the line and do not throw', () => {
    expect(tok('x = "abc', 'js')).toEqual({ html: `x = ${str('"abc')}`, inBlock: false })
    expect(tok("x = 'a\\", 'py')).toEqual({ html: `x = ${str("'a\\")}`, inBlock: false })
    expect(tok('"', 'json')).toEqual({ html: str('"'), inBlock: false })
  })

  it('escapes HTML everywhere', () => {
    expect(tok('"<b>" // <i>&', 'js').html).toBe(`${str('"&lt;b&gt;"')} ${cm('// &lt;i&gt;&amp;')}`)
  })

  it(`lines over ${CODE_LINE_MAX} chars stay plain and keep the state`, () => {
    const long = 'const a = "' + 'x'.repeat(2_500) + '"'
    expect(tok(long, 'js')).toEqual({ html: long, inBlock: false })
    expect(tok(long, 'js', true)).toEqual({ html: long, inBlock: true })
    expect(tok('const a = 1'.padEnd(CODE_LINE_MAX, ' '), 'js').html).toContain(kw('const'))
  })

  it(`a whitespace-free run over ${CODE_RUN_MAX} chars (minified code) keeps the line plain, so it wraps like the textarea`, () => {
    const min = 'const m={' + 'a:1,'.repeat(9) + 'b}'
    expect(min.replace(/^const /, '').length).toBe(CODE_RUN_MAX + 1)
    expect(tok(min, 'js')).toEqual({ html: min, inBlock: false })
    const ok = 'const m={' + 'a:1,'.repeat(9) + '}'
    expect(ok.replace(/^const /, '').length).toBe(CODE_RUN_MAX)
    expect(tok(ok, 'js').html).toContain(kw('const'))
  })

  it('empty lines and every language terminate', () => {
    for (const l of ['js', 'json', 'py', 'sh', 'sql'] as const) {
      expect(tok('', l)).toEqual({ html: '', inBlock: false })
      expect(() => tok('@#$%^&*()[]{}<>?/\\|`~"\'', l)).not.toThrow()
    }
  })
})
