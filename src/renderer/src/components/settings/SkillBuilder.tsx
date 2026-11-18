import { useEffect, useRef, useState } from 'react'
import type { SkillDraft, SkillScanFinding, SkillSummary } from '../../../../shared/skills'
import { compose, setTestDraft } from '../../lib/skillTestDraft'

/**
 * Skill builder editor (SKILLS spec §08, mockup 2): name with index cost, description with the linter, SKILL.md body
 * with a live token meter (exact counts come from main, debounced), the exact text a turn would inject, rule checks,
 * Test in chat (the draft forced active), Publish. Publishing is a person's click; the model only writes drafts.
 */
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')
export const CLOSE_SETTINGS_EVENT = 'di:close-settings'

type Check = Awaited<ReturnType<typeof window.api.skillsCheckDraft>>

export function SkillBuilder({ draft, onDone }: { draft: SkillDraft | null; onDone: (published?: SkillSummary) => void }) {
  const [id, setId] = useState<string | undefined>(draft?.id)
  const [name, setName] = useState(draft?.name ?? '')
  const [description, setDescription] = useState(draft?.description ?? '')
  const [body, setBody] = useState(draft?.body ?? '')
  const [check, setCheck] = useState<Check | null>(null)
  const [rules, setRules] = useState<{ tier: string; findings: SkillScanFinding[] } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fromSlug = draft?.fromSlug
  const seq = useRef(0)

  useEffect(() => {
    const n = ++seq.current
    const t = setTimeout(() => {
      window.api.skillsCheckDraft({ name, description, body, ...(fromSlug ? { fromSlug } : {}) })
        .then((c) => { if (n === seq.current) setCheck(c) }).catch(() => {})
    }, 300)
    return () => clearTimeout(t)
  }, [name, description, body, fromSlug])
  useEffect(() => { setRules(null) }, [description, body])

  const save = async (): Promise<SkillDraft | null> => {
    setError(null)
    try {
      const d = await window.api.skillsSaveDraft({ ...(id ? { id } : {}), name, description, body, ...(fromSlug ? { fromSlug } : {}) })
      setId(d.id)
      return d
    } catch (e) { setError(errText(e)); return null }
  }
  const publish = async () => {
    const d = await save()
    if (!d) return
    try { onDone(await window.api.skillsPublishDraft(d.id)) } catch (e) { setError(errText(e)) }
  }
  const test = async () => {
    const d = await save()
    if (!d || !check) return
    setTestDraft({ id: d.id, name: d.name || 'untitled', tokens: check.bodyTokens })
    window.dispatchEvent(new Event(CLOSE_SETTINGS_EVENT))
  }
  const remove = async () => {
    if (id) await window.api.skillsDeleteDraft(id)
    onDone()
  }

  return (
    <div className="skp-builder" data-skill-builder="">
      <div className="skp-bcol">
        <div className="skp-brow">
          <label className="skp-field skp-grow"><span>NAME</span>
            <input className="skp-input skp-tight" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="weekly-report" aria-label="Skill name" spellCheck={false} /></label>
          <div className="skp-field skp-w90"><span>INDEX COST</span><div className="skp-input skp-tight skp-ro">{check ? `${check.indexTokens} tok` : '…'}</div></div>
        </div>
        <label className="skp-field"><span>DESCRIPTION · when should this load?</span>
          <textarea className="skp-input skp-desc-in" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Use when the user …" aria-label="Skill description" /></label>
        {check && (
          <div className="skp-lint" aria-live="polite">
            {check.lint.map((l) => <span key={l.text} className={l.ok ? 'skp-ok' : 'skp-no'}>{l.ok ? '✓' : '✗'} {l.text}</span>)}
            <span className="skp-tip">tip: say what the skill does not cover</span>
          </div>
        )}
        <label className="skp-field skp-grow"><span>SKILL.md BODY</span>
          <textarea className="skp-input skp-body-in" value={body} onChange={(e) => setBody(e.target.value)} placeholder={'# Title\nSteps:\n1. …'} aria-label="Skill body" spellCheck={false} /></label>
        {check?.errors.map((e) => <div key={e} className="skp-err">{e}</div>)}
        {error && <div className="skp-error" role="alert">{error}</div>}
        {msg && <div className="skp-hint" role="status">{msg}</div>}
        <div className="skp-btns skp-start">
          <button className="skp-btn skp-btn-red" disabled={!check || check.errors.length > 0} onClick={publish}>{fromSlug ? 'Publish changes' : 'Publish skill'}</button>
          <button className="skp-btn" onClick={() => save().then((d) => d && setMsg('Draft saved.'))}>Save draft</button>
          <button className="skp-btn" onClick={() => window.api.skillsDraftRules({ name, description, body }).then(setRules)}>Run rule checks</button>
          <button className="skp-btn" disabled={!body.trim()} onClick={test}>Test in chat</button>
          <button className="skp-btn" onClick={remove}>{id ? 'Delete draft' : 'Cancel'}</button>
          <span className="skp-mono skp-sub skp-auto">body {check ? check.bodyTokens.toLocaleString() : '…'} tok · files 1</span>
        </div>
        {rules && (
          <div className={`skp-callout${rules.tier === 'low' ? '' : ' skp-callout-red'}`} data-draft-rules="">
            {rules.tier === 'low' ? 'Rule checks found nothing (rules only — not a guarantee).' : `Rule checks: ${rules.tier}. ${rules.findings.map((f) => `${f.title}${f.line ? ` (line ${f.line})` : ''}`).join('; ')}`}
          </div>
        )}
      </div>
      <div className="skp-bcol skp-bside">
        <div className="skp-cap">WHAT THE MODEL SEES · {check ? `${check.bodyTokens.toLocaleString()} tok` : '…'}</div>
        <pre className="skp-viewer skp-inj" aria-label="Injected text">{check?.injected ?? ''}</pre>
        <p className="skp-hint">Test in chat loads this draft on every message until you stop it from the chip above the message box. Nothing is published until you click Publish.</p>
        <button className="skp-btn" onClick={() => { compose('/skill-builder '); window.dispatchEvent(new Event(CLOSE_SETTINGS_EVENT)) }}>Draft with the model instead</button>
      </div>
    </div>
  )
}
