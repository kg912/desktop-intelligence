/**
 * Alignment guard (specs/INPUT_BOX_SPEC.html §3, §8): the mirror's highlight tokens may change only colour,
 * background, underline and box-shadow. Anything that changes glyph widths (weight, size, style,
 * letter-spacing, family, padding, border, margin…) moves the highlighted text off the textarea's caret.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(__dirname, '../../components/layout/inputEditor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
  selector: m[1].trim(),
  props: m[2].split(';').map((d) => d.split(':')[0].trim().toLowerCase()).filter(Boolean),
}))

const ALLOWED = new Set([
  'color', 'background', 'background-color',
  'text-decoration', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'text-underline-offset',
  'box-shadow',
  // Phase 2b: rounded corners on the first/last fenced line. Radius only shapes the background and
  // shadow; it never moves text.
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
])
const WIDTH_AFFECTING = ['font', 'font-weight', 'font-size', 'font-style', 'font-family', 'font-stretch', 'font-variant',
  'letter-spacing', 'word-spacing', 'text-transform', 'padding', 'margin', 'border', 'display', 'width', 'text-shadow']

describe('inputEditor.css alignment guard', () => {
  const tokenRules = rules.filter((r) => /\.ie-mirror\s+\./.test(r.selector))

  it('has highlight token rules to check', () => {
    expect(tokenRules.length).toBeGreaterThanOrEqual(10)
  })

  it.each(tokenRules.map((r) => [r.selector, r.props]))('%s uses only colour/background/underline/box-shadow', (_sel, props) => {
    for (const p of props as string[]) expect(ALLOWED.has(p), `${p} is not allowed on a mirror token`).toBe(true)
  })

  it('no rule anywhere sets a width-affecting property on mirror descendants', () => {
    for (const r of rules.filter((x) => /\.ie-mirror\s/.test(x.selector))) {
      for (const p of r.props.filter((x) => !x.endsWith('-radius'))) expect(WIDTH_AFFECTING.some((w) => p === w || p.startsWith(w + '-')), `${r.selector} sets ${p}`).toBe(false)
    }
  })

  it('both layers share one text class and the textarea scrollbar is hidden', () => {
    const layer = rules.find((r) => r.selector === '.ie-layer')!
    for (const p of ['font', 'font-size', 'line-height', 'letter-spacing', 'font-variant-ligatures', 'white-space', 'overflow-wrap', 'padding', 'width']) {
      expect(layer.props).toContain(p)
    }
    expect(css).toMatch(/\.ie-input\s*\{[^}]*scrollbar-width:\s*none/)
    expect(css).toMatch(/\.ie-input::-webkit-scrollbar\s*\{\s*display:\s*none/)
  })

  it('phase 2b classes exist: syntax tokens are colour only, fence corners are radius only', () => {
    for (const c of ['kw', 'str', 'cm', 'num', 'lit', 'fn']) {
      expect(tokenRules.find((r) => r.selector === `.ie-mirror .ie-${c}`)?.props, c).toEqual(['color'])
    }
    for (const c of ['ft', 'fb']) {
      const props = tokenRules.find((r) => r.selector === `.ie-mirror .ie-${c}`)?.props ?? []
      expect(props.length, c).toBe(2)
      for (const p of props) expect(p).toMatch(/^border-(top|bottom)-(left|right)-radius$/)
    }
    expect(tokenRules.find((r) => r.selector === '.ie-mirror .ie-fence')?.props).toEqual(['color', 'background', 'box-shadow'])
  })

  it('nothing in the editor animates or promotes layers (P7)', () => {
    expect(css).not.toMatch(/animation|transition|will-change|backdrop-filter|content-visibility/)
  })
})
