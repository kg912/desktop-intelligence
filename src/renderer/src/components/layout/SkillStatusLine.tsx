import { useState } from 'react'
import type { Signal } from '@preact/signals-react'
import { useSignalEffect } from '@preact/signals-react/runtime'
import { findSlashTokens } from '../../../../shared/slashTokens'
import { getSkillIndexProvider, type SkillCommandInfo } from '../../lib/skillIndex'
import { fmtTokens } from '../../../../shared/skills'
import './skillPopup.css'

/**
 * The line under the field naming the skills that will load (INPUT_BOX_SPEC §4 "Status line"). It reads the text
 * signal but re-renders only when the set of recognised commands changes (P6). Sending is never blocked: a locked
 * skill is named here and the reply shows a "not loaded" row.
 */
export function SkillStatusLine({ textAreaSignal }: { textAreaSignal: Signal<string> }) {
  const [found, setFound] = useState<SkillCommandInfo[]>([])
  useSignalEffect(() => {
    const text = textAreaSignal.value
    const p = getSkillIndexProvider()
    if (p.state !== 'ready' || !text.includes('/')) { setFound((f) => (f.length ? [] : f)); return }
    const bySlug = new Map(p.list().map((s) => [s.slug, s]))
    const next: SkillCommandInfo[] = []
    for (const t of findSlashTokens(text)) {
      const s = bySlug.get(t.name)
      if (s && !next.includes(s)) next.push(s)
    }
    setFound((f) => (f.length === next.length && f.every((s, i) => s === next[i]) ? f : next))
  })
  if (!found.length) return null
  return (
    <div className="sk-status" data-skill-status="">
      {found.map((s) => (
        <span key={s.slug}>
          ◈ <b>{s.slug}</b> · {fmtTokens(s.bodyTokens)} tok
          {s.locked ? <> · <span className="sk-lock">{s.lockReason ?? 'will not load'} — will not load</span></>
            : s.tier === 'unscanned' ? <> · <span className="sk-warn">unscanned</span></> : null}
        </span>
      ))}
    </div>
  )
}
