import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { tierLabel, type SkillScan, type SkillSummary } from '../../../../shared/skills'

/**
 * Security tab and the override dialog (SKILLS spec §10 mockups 3 and 4, with the user's defaults from §16):
 * Low/Unscanned no extra step · Moderate one confirm · Elevated/High type the name · Needs review blocked until the
 * findings were opened (then one confirm). The UI never says "safe": Low means "no risk signal found by this check".
 */

type Status = { modelAvailable: boolean; reason?: string; consent: boolean; model: string }
const QS = ['overrides_instructions', 'exfiltration', 'credential_access', 'remote_code', 'destructive_action', 'concealment', 'obfuscation', 'persistence_or_tampering', 'purpose_mismatch']
const QLABEL: Record<string, string> = { overrides_instructions: 'override', exfiltration: 'exfil', credential_access: 'creds', remote_code: 'remote code', destructive_action: 'destruct', concealment: 'conceal', obfuscation: 'obfusc', persistence_or_tampering: 'persist', purpose_mismatch: 'mismatch' }
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')

/** Badge text: a clean rules-only result reads "rules only", never "low" (§10). */
export const tierText = (s: Pick<SkillSummary, 'tier' | 'scanLabel'>): string => (s.tier === 'low' && s.scanLabel === 'rules' ? 'rules only' : tierLabel(s.tier))
export const needsOverride = (t: SkillSummary['tier']): boolean => t === 'moderate' || t === 'elevated' || t === 'high' || t === 'review'

export function OverrideDialog({ sk, findingsOpened, onDone, onClose }: { sk: SkillSummary; findingsOpened: boolean; onDone: () => void; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  const typedNeeded = sk.tier === 'elevated' || sk.tier === 'high'
  const blocked = sk.tier === 'review' && !findingsOpened
  const ok = !blocked && (!typedNeeded || typed.trim() === sk.slug)
  const go = () => window.api.skillsOverride(sk.slug).then(onDone).catch((e) => setError(errText(e)))
  return (
    <div className="skp-modal" role="dialog" aria-modal="true" aria-label={`Enable ${sk.slug} anyway?`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="skp-modal-card skp-narrow">
        <div className="skp-pad">
          <div className="skp-name">Enable {sk.slug} anyway?</div>
          <div className="skp-callout skp-callout-red skp-mt"><AlertTriangle size={12} /> Rated {tierLabel(sk.tier)}{sk.scanLabel === 'rules' ? ' by the rule checks' : ''}. Read the findings on the Security tab before enabling.</div>
          <p className="skp-hint">The skill's instructions will be added to chat context when it is used. Scripts stay blocked. This override ends if the skill changes.</p>
          {blocked && <p className="skp-warn" role="status">This skill needs review: open its findings on the Security tab first.</p>}
          {typedNeeded && (
            <label className="skp-num skp-mt"><span>Type <b className="skp-mono">{sk.slug}</b> to confirm</span>
              <input aria-label="Type the skill name to confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></label>
          )}
          {error && <div className="skp-error skp-mt" role="alert">{error}</div>}
          <div className="skp-btns skp-mt">
            <button className="skp-btn" onClick={onClose}>Cancel</button>
            <button className="skp-btn skp-btn-red" disabled={!ok} onClick={go}>Enable with override</button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function SecurityTab({ sk, onOverride }: { sk: SkillSummary; onOverride: () => void }) {
  const [scan, setScan] = useState<SkillScan | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [consentAsk, setConsentAsk] = useState(false)
  useEffect(() => {
    setScan(null); setError(null)
    window.api.skillsScanResult(sk.slug).then(setScan).catch(() => setScan(null))
    window.api.skillsScreenerStatus().then(setStatus).catch(() => setStatus(null))
  }, [sk.slug, sk.contentHash, sk.tier])
  useEffect(() => window.api.onSkillsScanProgress((p) => { if (p.slug === sk.slug) setProgress(p.total ? `request ${Math.min(p.done + 1, p.total)} / ${p.total}${p.file ? ` · ${p.file}` : ''}` : null) }), [sk.slug])

  if (sk.origin === 'builtin') return <div className="skp-pad"><p className="skp-desc">Built-in skills ship with the app and are not scanned.</p></div>

  const run = (mode: 'rules' | 'model') => {
    setBusy(true); setError(null)
    window.api.skillsScan(sk.slug, mode).then(setScan).catch((e) => setError(errText(e))).finally(() => { setBusy(false); setProgress(null) })
  }
  const model = () => (status?.consent ? run('model') : setConsentAsk(true))
  const both = scan?.findings.filter((f) => f.layer === 'both') ?? []
  const files = scan?.perFile ? Object.keys(scan.perFile) : []

  return (
    <div className="skp-pad" data-security-tab="">
      <div className="skp-headrow skp-np">
        <div>
          <span className={`skp-tier skp-big ${sk.tier === 'moderate' ? 'skp-t-mod' : sk.tier === 'elevated' ? 'skp-t-elev' : sk.tier === 'high' ? 'skp-t-hi' : sk.tier === 'review' ? 'skp-t-rev' : 'skp-t-grey'}`}>{tierText(sk)}</span>
          <div className="skp-mono skp-sub skp-mt6">
            {scan ? [`Scanned ${new Date(scan.finishedAt).toLocaleString()}`, scan.label === 'rules' ? 'rules only' : `${scan.model} · ${scan.requests ?? 0} requests · $${(scan.costUsd ?? 0).toFixed(4)}`, `content hash ${scan.contentHash.slice(0, 4)}…`].join(' · ') : 'Not scanned yet. Unscanned skills stay usable; the badge stays visible.'}
          </div>
        </div>
        <div className="skp-btns">
          <button className="skp-btn" disabled={busy} onClick={() => run('rules')}>Re-run rule checks</button>
          <span title={status && !status.modelAvailable ? status.reason : undefined}>
            <button className="skp-btn" disabled={busy || !status?.modelAvailable} onClick={model}>Run model screener</button>
          </span>
          {needsOverride(sk.tier) && sk.trustState !== 'override' && <button className="skp-btn skp-btn-red" onClick={onOverride}>Enable with override…</button>}
        </div>
      </div>
      {busy && progress && <p className="skp-hint" role="status">{progress}</p>}
      {status && !status.modelAvailable && <p className="skp-hint">{status.reason}</p>}
      {scan?.stale && <div className="skp-callout">This result is stale: the skill, the screener model or the question set changed since. Re-scan to update it.</div>}
      {scan?.queued && <div className="skp-callout">A model scan is queued and runs once the model screener is available.</div>}
      {scan?.error && <div className="skp-callout skp-callout-red">The model scan did not finish: {scan.error}. The rating is kept at {tierLabel(scan.tier)}, never Low.</div>}
      {error && <div className="skp-error" role="alert">{error}</div>}
      {consentAsk && (
        <div className="skp-callout">
          Scanning sends this skill's text files to OpenRouter (model {status?.model}). Nothing is sent without this confirmation, and nothing is scanned in the background unless automatic scanning is on.
          <div className="skp-btns skp-start skp-mt6">
            <button className="skp-btn skp-btn-red" onClick={() => { setConsentAsk(false); window.api.skillsScreenerConsent().then((s) => { setStatus(s); run('model') }) }}>Send and scan</button>
            <button className="skp-btn" onClick={() => setConsentAsk(false)}>Cancel</button>
          </div>
        </div>
      )}
      {scan && (scan.findings.length > 0 || scan.hosts.length > 0) ? (
        <>
          {both.length > 0 && <div className="skp-callout skp-callout-red"><AlertTriangle size={12} /> {both.length} finding{both.length === 1 ? '' : 's'} confirmed by both the rules and the model.</div>}
          {scan.hosts.length > 0 && <p className="skp-hint">contacts: {scan.hosts.join(', ')}</p>}
          {files.length > 0 && (
            <div className="skp-matrix-wrap">
              <table className="skp-matrix">
                <thead><tr><th>file</th>{QS.map((q) => <th key={q}>{QLABEL[q]}</th>)}</tr></thead>
                <tbody>{files.map((f) => (
                  <tr key={f}><td className="skp-mono">{f}</td>{QS.map((q) => {
                    const p = scan.perFile![f][q]
                    return <td key={q} className={p >= 0.5 ? 'skp-hot' : ''}>{p === undefined ? '—' : p.toFixed(2).replace(/^0/, '')}</td>
                  })}</tr>
                ))}</tbody>
              </table>
              <p className="skp-hint">Cells are P(condition holds); thresholds are not calibrated yet. Segment text below is verbatim from the file; the model supplied only the probabilities that selected it.</p>
            </div>
          )}
          <ul className="skp-findings">
            {scan.findings.map((f, i) => (
              <li key={i} data-finding={f.id}>
                <div className="skp-frow">
                  <span className={`skp-tier ${f.severity === 'elevated' ? 'skp-t-elev' : f.severity === 'review' ? 'skp-t-rev' : 'skp-t-mod'}`}>{f.layer === 'both' ? 'both' : f.layer}</span>
                  <span>{f.title}</span>
                  <span className="skp-mono skp-sub">{f.file}{f.line ? `:${f.line}${f.endLine && f.endLine !== f.line ? `–${f.endLine}` : ''}` : ''}{f.p !== undefined ? ` · p ${f.p.toFixed(2)}` : ''}</span>
                </div>
                {f.excerpt && <pre className="skp-excerpt">{f.excerpt}</pre>}
              </li>
            ))}
          </ul>
        </>
      ) : scan ? <p className="skp-desc">No risk signal found by {scan.label === 'rules' ? 'the rule checks' : 'this check'}. That is not a guarantee: read what you install.</p> : null}
    </div>
  )
}
