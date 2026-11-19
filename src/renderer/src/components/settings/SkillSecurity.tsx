import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { CHECK_LABELS, FLAG_LINE, LAYER_NAME, tierLabel, type ScreenerStatus, type SkillScanView, type SkillSummary } from '../../../../shared/skills'
import { WhyThisRating } from './WhyThisRating'

/**
 * Security tab and the override dialog (SKILLS spec §10 mockups 3 and 4, with the user's defaults from §16):
 * Low/Unscanned no extra step · Moderate one confirm · Elevated/High type the name · Needs review blocked until the
 * findings were opened (then one confirm). The UI never says "safe": Low means "no risk signal found by this check".
 * The rating is the composite of the rule checks and the model layers (SKILL_SCREENER_SPEC §02); "Why this rating" is
 * built from its stored reasons.
 */

const UNREADABLE: Record<string, string> = { missing: 'no answer', 'not-a-number': 'not a number', 'out-of-range': 'out of range', refusal: 'refused', malformed: 'malformed reply' }
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')

/** Badge text: a clean rules-only result reads "rules only", never "low" (§10). */
export const tierText = (s: Pick<SkillSummary, 'tier' | 'scanLabel'>): string => (s.tier === 'low' && s.scanLabel === 'rules' ? 'rules only' : tierLabel(s.tier))
export const needsOverride = (t: SkillSummary['tier']): boolean => t === 'moderate' || t === 'elevated' || t === 'high' || t === 'review'
/** D4: an override shows beside the rating; it never changes the rating. */
export const isApproved = (s: Pick<SkillSummary, 'tier' | 'trustState'>): boolean => s.trustState === 'override' && needsOverride(s.tier)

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
  const [scan, setScan] = useState<SkillScanView | null>(null)
  const [status, setStatus] = useState<ScreenerStatus | null>(null)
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

  const run = (mode: 'rules' | 'jev') => {
    setBusy(true); setError(null)
    window.api.skillsScan(sk.slug, mode).then(setScan).catch((e) => setError(errText(e))).finally(() => { setBusy(false); setProgress(null) })
  }
  const jev = status?.jev
  const scanJev = () => (jev?.consent ? run('jev') : setConsentAsk(true))
  const jevRun = scan?.layers.jev
  const finished = scan ? Math.max(0, ...Object.values(scan.layers).map((l) => l!.finishedAt)) : 0
  const jevFiles = scan ? [...new Set(scan.cells.filter((c) => c.layer === 'jev').map((c) => c.file))] : []
  const checks = Object.keys(CHECK_LABELS)
  const tierShown = scan && !scan.legacy ? (scan.label === 'rules' && scan.tier === 'low' ? 'rules-only' : scan.tier) : sk.tier
  const layersText = scan ? (scan.label === 'rules' ? 'rules only' : scan.label.split('+').map((l) => LAYER_NAME[l as 'jev' | 'llm'] ?? l).join(' + ')) : ''

  return (
    <div className="skp-pad" data-security-tab="">
      <div className="skp-headrow skp-np">
        <div>
          <span className={`skp-tier skp-big ${sk.tier === 'moderate' ? 'skp-t-mod' : sk.tier === 'elevated' ? 'skp-t-elev' : sk.tier === 'high' ? 'skp-t-hi' : sk.tier === 'review' ? 'skp-t-rev' : 'skp-t-grey'}`}>{tierText(sk)}</span>
          {isApproved(sk) && <span className="skp-chip skp-approved" data-approved=""><i aria-hidden="true" />you approved this version</span>}
          <div className="skp-mono skp-sub skp-mt6">
            {scan && finished ? [`Scanned ${new Date(finished).toLocaleString()}`, layersText, `content hash ${scan.contentHash.slice(0, 4)}…`].join(' · ') : scan?.legacy ? `content hash ${scan.contentHash.slice(0, 4)}…` : 'Not scanned yet. Unscanned skills stay usable; the badge stays visible.'}
            {jevRun && jevRun.status !== 'failed' && ` · Jev ${jevRun.model} · ${jevRun.requests} requests${jevRun.costUsd !== undefined ? ` · $${jevRun.costUsd.toFixed(4)}` : ''}`}
          </div>
        </div>
        <div className="skp-btns">
          <button className="skp-btn" disabled={busy} onClick={() => run('rules')}>Re-run rule checks</button>
          <span title={jev && !jev.available ? jev.reason : undefined}>
            <button className="skp-btn" disabled={busy || !jev?.available} onClick={scanJev}>Scan with Jev</button>
          </span>
          {needsOverride(sk.tier) && sk.trustState !== 'override' && <button className="skp-btn skp-btn-red" onClick={onOverride}>Enable with override…</button>}
        </div>
      </div>
      {busy && progress && <p className="skp-hint" role="status">{progress}</p>}
      {jev && !jev.available && <p className="skp-hint">{jev.reason}</p>}
      {scan?.legacy && <div className="skp-callout" data-legacy="">Scanned before details were recorded. Re-scan to see per-check results.</div>}
      {scan && !scan.legacy && Object.values(scan.layers).some((l) => l!.stale) && <div className="skp-callout">Part of this result is stale: the skill, the Jev model or the question set changed since. Re-scan to update it.</div>}
      {scan?.queued && <div className="skp-callout">A Jev scan is queued and runs once Jev is available.</div>}
      {jevRun?.status === 'failed' && <div className="skp-callout skp-callout-red">The last Jev scan did not finish: {jevRun.error}. Earlier results are kept; a failed scan never lowers the rating.</div>}
      {error && <div className="skp-error" role="alert">{error}</div>}
      {consentAsk && (
        <div className="skp-callout">
          Scanning sends this skill's text files to OpenRouter (model {jev?.model}). Nothing is sent without this confirmation, and nothing is scanned in the background unless automatic scanning is on.
          <div className="skp-btns skp-start skp-mt6">
            <button className="skp-btn skp-btn-red" onClick={() => { setConsentAsk(false); window.api.skillsScreenerConsent().then((s) => { setStatus(s); run('jev') }) }}>Send and scan</button>
            <button className="skp-btn" onClick={() => setConsentAsk(false)}>Cancel</button>
          </div>
        </div>
      )}
      {scan && !scan.legacy && <WhyThisRating reasons={scan.reasons} tier={tierShown} overridden={isApproved(sk)} />}
      {scan && scan.hosts.length > 0 && <p className="skp-hint">contacts: {scan.hosts.join(', ')}</p>}
      {jevFiles.length > 0 && (
        <div className="skp-matrix-wrap">
          <table className="skp-matrix">
            <thead><tr><th>check</th>{jevFiles.map((f) => <th key={f} className="skp-mono">{f}</th>)}</tr></thead>
            <tbody>{checks.map((q) => (
              <tr key={q}><td title={q}>{CHECK_LABELS[q]}</td>{jevFiles.map((f) => {
                const c = scan!.cells.find((x) => x.layer === 'jev' && x.file === f && x.check === q)
                if (!c || c.status === 'not-asked') return <td key={f}>—</td>
                if (c.status === 'unreadable') return <td key={f} className="skp-unread" data-unreadable={c.reason} title={`Unreadable: ${UNREADABLE[c.reason ?? 'missing']}`}>?</td>
                return <td key={f} className={c.p! >= FLAG_LINE ? 'skp-hot' : ''}>{Math.round(c.p! * 100)}</td>
              })}</tr>
            ))}</tbody>
          </table>
          <p className="skp-hint">Each cell is the probability Jev gave, in percent. A check counts as flagged at 50 or more. &quot;?&quot; is an answer the app could not read; it is never counted as zero.</p>
        </div>
      )}
      {scan && scan.findings.length > 0 && (
        <ul className="skp-findings">
          {scan.findings.map((f, i) => (
            <li key={i} data-finding={f.id}>
              <div className="skp-frow">
                <span className={`skp-tier ${f.severity === 'elevated' ? 'skp-t-elev' : f.severity === 'review' ? 'skp-t-rev' : 'skp-t-mod'}`}>{f.layers.map((l) => LAYER_NAME[l]).join(' + ')}</span>
                <span>{f.title}</span>
                <span className="skp-mono skp-sub">{f.file}{f.line ? `:${f.line}${f.endLine && f.endLine !== f.line ? `–${f.endLine}` : ''}` : ''}{f.p !== undefined ? ` · ${Math.round(f.p * 100)}%` : ''}</span>
              </div>
              {f.excerpt && <pre className="skp-excerpt">{f.excerpt}</pre>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
