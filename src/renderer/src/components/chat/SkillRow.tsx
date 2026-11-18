import type { SkillBlock } from '../../../../shared/skills'
import { fmtTokens } from '../../../../shared/skills'

/** Phase 1 skill rail row: one line naming what loaded (the full row, per skill-chat-mockups.html, is Phase 2). */
export function SkillRow({ block }: { block: SkillBlock }) {
  const tag = block.trigger === 'slash' ? `via /${block.slug}` : block.trigger === 'auto' ? `auto · ${(block.score ?? 0).toFixed(2)}` : 'model'
  const text = block.phase === 'loading' ? `Reading ${block.slug} skill`
    : block.phase === 'done' ? `Read ${block.slug} skill · ${fmtTokens(block.tokens)} tok · ${tag}`
    : block.phase === 'blocked' ? `Couldn't read ${block.slug} skill · ${block.reason ?? ''}`
    : `No skill named ${block.slug}`
  return <div data-skill-row="" className="font-mono text-[13px] text-content-tertiary">{text}</div>
}
