/**
 * Tints known /skill-name commands in the user's bubble (skill-chat-mockups.html `.bub .cmd`). A tiny rehype pass:
 * text outside code/pre is split on the slash-token grammar and known names become <span class="skill-cmd">.
 * The text itself is unchanged (the bubble shows the message exactly as typed).
 */
import { SLASH_TOKEN_SOURCE } from '../../../shared/slashTokens'

interface HNode { type: string; tagName?: string; value?: string; children?: HNode[]; properties?: Record<string, unknown> }

export function rehypeSkillCommands(opts: { slugs: Set<string> }) {
  return (tree: HNode): void => {
    if (!opts.slugs.size) return
    const walk = (n: HNode): void => {
      if (!n.children || n.tagName === 'code' || n.tagName === 'pre') return
      const out: HNode[] = []
      for (const c of n.children) {
        if (c.type !== 'text' || !c.value?.includes('/')) { walk(c); out.push(c); continue }
        let at = 0
        for (const m of c.value.matchAll(new RegExp(SLASH_TOKEN_SOURCE, 'g'))) {
          if (!opts.slugs.has(m[0].slice(1))) continue
          const i = m.index ?? 0
          if (i > at) out.push({ type: 'text', value: c.value.slice(at, i) })
          out.push({ type: 'element', tagName: 'span', properties: { className: ['skill-cmd'] }, children: [{ type: 'text', value: m[0] }] })
          at = i + m[0].length
        }
        if (at < c.value.length) out.push({ type: 'text', value: c.value.slice(at) })
      }
      n.children = out
    }
    walk(tree)
  }
}
