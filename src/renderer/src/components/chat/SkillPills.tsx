import { useEffect, useState } from 'react'
import { FileText, Lock } from 'lucide-react'
import { findSlashTokens } from '../../../../shared/slashTokens'
import { getSkillIndexProvider } from '../../lib/skillIndex'

/**
 * /skill-name commands pilled above the user's bubble, like attachments (SKILLS spec §05 "Slash commands"): red for
 * a normal skill, amber for unscanned, struck through with a lock for one that will not load. Unknown names get no
 * pill (they were plain text). The bubble keeps the text exactly as typed.
 * ponytail: the pill reflects the skill's state now, not at send time; the rail row below is the truthful record.
 */
export function SkillPills({ content }: { content: string }) {
  const provider = getSkillIndexProvider()
  const [, bump] = useState(0)
  useEffect(() => provider.subscribe(() => bump((n) => n + 1)), [provider])
  if (provider.state !== 'ready' || !content.includes('/')) return null
  const bySlug = new Map(provider.list().map((s) => [s.slug, s]))
  const seen = new Set<string>()
  const pills = findSlashTokens(content).flatMap((t) => {
    const s = bySlug.get(t.name)
    if (!s || seen.has(s.slug)) return []
    seen.add(s.slug)
    return [s]
  })
  if (!pills.length) return null
  return (
    <div className="flex flex-wrap gap-1.5 mb-2 justify-end" data-skill-pills="">
      {pills.map((s) => (
        <div
          key={s.slug}
          title={s.locked ? s.lockReason : undefined}
          className={`text-xs px-2 py-1 rounded-md flex items-center gap-1.5 ${
            s.locked ? 'bg-[rgba(255,82,82,0.1)] text-[#ff8a80] line-through decoration-[rgba(255,82,82,0.55)]'
              : s.tier === 'unscanned' || s.tier === 'moderate' ? 'bg-[rgba(255,152,0,0.12)] text-[#ffb74d]'
              : 'bg-red-950/40 text-red-400'}`}
        >
          {s.locked ? <Lock className="w-3 h-3 flex-shrink-0" /> : <FileText className="w-3 h-3 flex-shrink-0" />}
          <span className="truncate max-w-[160px]">/{s.slug}</span>
        </div>
      ))}
    </div>
  )
}
