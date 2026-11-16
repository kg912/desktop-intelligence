// specs/agent-parity-part-2.md 3.4 and F5 (decision D13): no user-facing renderer string says "DI". Checks string
// literals, template text and JSX text in renderer source (identifiers and comments excepted) with the TypeScript
// parser. The component gallery and the browser-preview mocks are developer tools, not shown to users.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'

const ROOT = join(__dirname, '../../..')
const SKIP = /(__tests__|\/gallery\/|\/mocks\/)/

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(tsx?|html)$/.test(n) && !SKIP.test(p) ? [p] : []
  })
}

function userStrings(path: string): Array<{ line: number; text: string }> {
  const src = readFileSync(path, 'utf8')
  if (path.endsWith('.html')) return src.replace(/<!--[\s\S]*?-->/g, '').split('\n').map((text, i) => ({ line: i + 1, text }))
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: Array<{ line: number; text: string }> = []
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) {
      out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: n.getText() })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

describe('F5: "DI" copy sweep', () => {
  it('no renderer user-facing string contains the word DI', () => {
    const hits = files(ROOT).flatMap((f) => userStrings(f).filter((s) => /\bDI\b/.test(s.text)).map((s) => `${relative(ROOT, f)}:${s.line}`))
    expect(hits).toEqual([])
  })
})
