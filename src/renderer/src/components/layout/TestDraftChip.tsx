import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { getTestDraft, setTestDraft, subscribeTestDraft } from '../../lib/skillTestDraft'
import { fmtTokens } from '../../../../shared/skills'

/** Shown above the field while a builder draft is forced active (SKILLS §08 "Test chat"); × stops the test. */
export function TestDraftChip() {
  const [d, setD] = useState(getTestDraft())
  useEffect(() => subscribeTestDraft(() => setD(getTestDraft())), [])
  if (!d) return null
  return (
    <div className="sk-status" data-test-draft="">
      <span>◈ testing draft <b>{d.name}</b> · {fmtTokens(d.tokens)} tok · loads on every message until stopped</span>
      <button aria-label="Stop testing the draft" onClick={() => setTestDraft(null)} className="text-content-muted hover:text-content-secondary"><X className="w-3 h-3" /></button>
    </div>
  )
}
