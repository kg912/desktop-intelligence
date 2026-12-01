import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { LAYER_NAME, tierLabel, type LlmPreflight, type ScreenerStatus, type SkillScanView, type SkillSummary } from '../../../../shared/skills'
import { WhyThisRating } from './WhyThisRating'
import { RiskBar } from './RiskBar'
import { ReviewerNote } from './ReviewerNote'
import { LayerCards } from './LayerCards'
import { CoverageTable } from './CoverageTable'
import { ChecksGrid } from './ChecksGrid'
import { FindingCards } from './FindingCards'
import { RawDrawer } from './RawDrawer'
import { modelLayers, PROVIDER_LABEL, when } from './screenerUi'
import { LlmScanDialog } from './LlmScanDialog'
import { LlmScanProgress, type LlmRows } from './LlmScanProgress'
import { useSelectedModel } from '../../store/ModelStore'

/**
 * Security tab and the override dialog (SKILLS spec §10 mockups 3 and 4, with the user's defaults from §16):
 * Low/Unscanned no extra step · Moderate one confirm · Elevated/High type the name · Needs review blocked until the
 * findings were opened (then one confirm). The UI never says "safe": Low means "no risk signal found by this check".
 * The rating is the composite of the rule checks and the model layers (SKILL_SCREENER_SPEC §02); "Why this rating" is
 * built from its stored reasons.
 */

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')

/** Remounts "Why this rating" (collapsed again) for another skill, another version or any new scan result. */
const whyKey = (slug: string, scan: SkillScanView): string =>
  [slug, scan.contentHash, ...Object.values(scan.layers).map((l) => `${l?.layer}:${l?.startedAt}:${l?.finishedAt}`)].join('|')

/** Badge text: a clean rules-only result reads "rules only", never "low" (§10). */
export const tierText = (s: Pick<SkillSummary, 'tier' | 'scanLabel'>): string => (s.tier === 'low' && s.scanLabel === 'rules' ? 'rules only' : tierLabel(s.tier))
export const needsOverride = (t: SkillSummary['tier']): boolean => t === 'moderate' || t === 'elevated' || t === 'high' || t === 'review'
/** D4: an override shows beside the rating; it never changes the rating. */
export const isApproved = (s: Pick<SkillSummary, 'tier' | 'trustState'>): boolean => s.trustState === 'override' && needsOverride(s.tier)

/** The layers behind a rating, in words (the override dialog names them, §08). */
export const layersBehind = (label?: SkillSummary['scanLabel']): string =>
  label === 'jev' || label === 'model' ? 'the rule checks and Jev' : label === 'llm' ? 'the rule checks and Scan with LLM' : label === 'jev+llm' || label === 'both' ? 'the rule checks, Jev and Scan with LLM' : 'the rule checks'

export function OverrideDialog({ sk, findingsOpened, onDone, onClose, onShowFindings }: { sk: SkillSummary; findingsOpened: boolean; onDone: () => void; onClose: () => void; onShowFindings?: () => void }) {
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
          <div className="skp-callout skp-callout-red skp-mt"><AlertTriangle size={12} /><span>Rated {tierLabel(sk.tier)} by {layersBehind(sk.scanLabel)}. Read the findings on the Security tab before enabling.{onShowFindings && <> <button className="skp-lk" onClick={onShowFindings}>Show the findings</button></>}</span></div>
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

const H3 = ({ children, right }: { children: ReactNode; right?: string }) => <h3 className="skp-h3">{children}{right && <span className="skp-h3r">{right}</span>}</h3>

export function SecurityTab({ sk, onOverride, onOpenFile }: { sk: SkillSummary; onOverride: () => void; onOpenFile?: (path: string, line?: number) => void }) {
  const [scan, setScan] = useState<SkillScanView | null>(null)
  const [status, setStatus] = useState<ScreenerStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [consentAsk, setConsentAsk] = useState(false)
  const [rawOpen, setRawOpen] = useState(false)
  // Scan with LLM uses the composer's selection: the provider from Settings → Provider and the selected model.
  const model = useSelectedModel()
  const [provider, setProvider] = useState('')
  const sel = provider && model ? { provider, model } : undefined
  const [ask, setAsk] = useState<LlmPreflight | null>(null)
  const [llm, setLlm] = useState<{ pf: LlmPreflight; rows: LlmRows; queued: boolean; contended: boolean } | null>(null)
  useEffect(() => { window.api.getBackendSettings?.().then((b) => setProvider(b.provider)).catch(() => {}) }, [])
  useEffect(() => {
    setScan(null); setError(null)
    window.api.skillsScanResult(sk.slug, sel).then(setScan).catch(() => setScan(null))
    window.api.skillsScreenerStatus(sel).then(setStatus).catch(() => setStatus(null))
  }, [sk.slug, sk.contentHash, sk.tier, provider, model])
  useEffect(() => window.api.onSkillsScanProgress((p) => {
    if (p.slug !== sk.slug) return
    if (p.layer === 'llm') {
      setLlm((l) => l && ({ ...l, queued: p.state === 'queued', contended: !!p.contended, rows: p.file && p.state && p.state !== 'queued' ? { ...l.rows, [p.file]: { state: p.state, ...(p.error ? { error: p.error } : {}) } } : l.rows }))
      return
    }
    setProgress(p.total ? `request ${Math.min(p.done + 1, p.total)} / ${p.total}${p.file ? ` · ${p.file}` : ''}` : null)
  }), [sk.slug])

  if (sk.origin === 'builtin') return <div className="skp-pad"><p className="skp-desc">Built-in skills ship with the app and are not scanned.</p></div>

  const run = (mode: 'rules' | 'jev') => {
    setBusy(true); setError(null)
    window.api.skillsScan(sk.slug, mode).then(setScan).catch((e) => setError(errText(e))).finally(() => { setBusy(false); setProgress(null) })
  }
  const jev = status?.jev
  const scanJev = () => (jev?.consent ? run('jev') : setConsentAsk(true))
  const llmStatus = status?.llm
  const runLlm = (pf: LlmPreflight, rememberThisMachine: boolean) => {
    if (!sel) return
    setAsk(null); setError(null)
    setLlm({ pf, rows: {}, queued: false, contended: false })
    window.api.skillsScan(sk.slug, 'llm', { ...sel, ...(rememberThisMachine ? { rememberThisMachine } : {}) })
      .then(setScan).catch((e) => setError(errText(e))).finally(() => setLlm(null))
  }
  const scanLlm = () => {
    if (!sel) return
    window.api.skillsLlmPreflight(sk.slug, sel).then((pf) => (pf.askRequired ? setAsk(pf) : runLlm(pf, false))).catch((e) => setError(errText(e)))
  }
  const llmPrimary = !jev?.available
  const jevRun = scan?.layers.jev
  const runs = scan ? Object.values(scan.layers).filter((l) => l!.status === 'done' || l!.status === 'partial') : []
  const finished = runs.length ? Math.max(...runs.map((l) => l!.finishedAt)) : 0
  const models = scan ? modelLayers(scan) : []
  const tierShown = scan && !scan.legacy ? (scan.label === 'rules' && scan.tier === 'low' ? 'rules-only' : scan.tier) : sk.tier
  const anyStale = !!scan && Object.values(scan.layers).some((l) => l!.stale)
  const meta = !scan
    ? 'Not scanned yet. Unscanned skills stay usable; the badge stays visible.'
    : scan.legacy ? `content hash ${scan.contentHash.slice(0, 4)}…`
      : !finished ? `content hash ${scan.contentHash.slice(0, 4)}…`
        : !models.length
          ? `Rule checks ran ${when(finished)} · ${scan.files.filter((f) => f.rules === 'read').length} of ${scan.files.length} files · no model has looked at this skill yet`
          : [`Scanned ${when(finished)}`, `content hash ${scan.contentHash.slice(0, 4)}…`, anyStale ? 'part of this result is stale' : 'every layer ran on this exact version'].join(' · ')
  const unreadable = scan?.reasons.find((r) => r.t === 'unreadable')

  return (
    <div className="skp-pad" data-security-tab="">
      <div className="skp-np">
        <div>
          <span className={`skp-tier skp-big ${sk.tier === 'moderate' ? 'skp-t-mod' : sk.tier === 'elevated' ? 'skp-t-elev' : sk.tier === 'high' ? 'skp-t-hi' : sk.tier === 'review' ? 'skp-t-rev' : 'skp-t-grey'}`}>{tierText(sk)}</span>
          {isApproved(sk) && <span className="skp-chip skp-approved" data-approved=""><i />you approved this version</span>}
          <div className="skp-mono skp-sub skp-mt6">{meta}</div>
        </div>
        <div className="skp-btns skp-start skp-mt">
          <button className="skp-btn" disabled={busy} onClick={() => run('rules')}>Re-run rule checks</button>
          <span title={jev && !jev.available ? jev.reason : undefined}>
            <button className="skp-btn" disabled={busy || !jev?.available} onClick={scanJev}>{jevRun && jevRun.status !== 'failed' ? 'Re-run Jev' : 'Scan with Jev'}</button>
          </span>
          <span title={llmStatus && !llmStatus.available ? llmStatus.reason : undefined}>
            <button className={`skp-btn${llmPrimary ? ' skp-btn-pri' : ''}`} disabled={busy || !!llm || !llmStatus?.available || !sel} onClick={scanLlm}>
              Scan with LLM{llmPrimary && sel && <small>{sel.model} · {PROVIDER_LABEL[sel.provider] ?? sel.provider}</small>}
            </button>
          </span>
          {needsOverride(sk.tier) && sk.trustState !== 'override' && <button className="skp-btn skp-btn-red" onClick={onOverride}>Enable with override…</button>}
        </div>
      </div>
      {ask && <LlmScanDialog slug={sk.slug} pf={ask} onClose={() => setAsk(null)} onRun={(r) => runLlm(ask, r)} />}
      {llm && <LlmScanProgress pf={llm.pf} rows={llm.rows} queued={llm.queued} contended={llm.contended} onCancel={() => { void window.api.skillsScanCancel(sk.slug) }} onShowRaw={() => setRawOpen(true)} />}
      {busy && progress && <p className="skp-hint" role="status">{progress}</p>}
      {scan?.legacy && <div className="skp-callout" data-legacy="">Scanned before details were recorded. Re-scan to see per-check results.</div>}
      {scan && !scan.legacy && anyStale && <div className="skp-callout">Part of this result is stale: the Jev model, the question set or the rule set changed since. Re-scan to update it.</div>}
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
      {scan && !scan.legacy && <WhyThisRating key={whyKey(sk.slug, scan)} reasons={scan.reasons} tier={tierShown} overridden={isApproved(sk)} />}
      {scan && !scan.legacy && (
        <>
          <H3 right="highest check score across all layers and files">Risk signal</H3>
          <RiskBar scan={scan} />
          <ReviewerNote scan={scan} onScan={scanLlm} scanDisabled={busy || !!llm || !llmStatus?.available || !sel} onShowRaw={() => setRawOpen(true)} />
          <H3>Layers</H3>
          <LayerCards scan={scan} status={status} />
          <H3 right="every file in the skill">Coverage</H3>
          <CoverageTable files={scan.files} />
          {models.length > 0 && <><H3 right="what each layer scored, per file">Checks</H3><ChecksGrid scan={scan} /></>}
          {unreadable && (
            <div className="skp-callout skp-callout-blue">
              <span><b>Two ways forward.</b> Re-run {LAYER_NAME[unreadable.layer]}, or scan with the other model layer for a second reading of the same text. A clean second reading does not remove Needs review by itself while these answers stay unreadable, but you can read both and decide. <button className="skp-lk" onClick={() => setRawOpen(true)}>Show raw response</button> opens exactly what came back.</span>
            </div>
          )}
        </>
      )}
      {scan && scan.findings.length > 0 && (
        <>
          <H3 right={`${scan.findings.length} · each with the exact lines`}>Findings</H3>
          <FindingCards findings={scan.findings} onOpenFile={onOpenFile} />
        </>
      )}
      {scan && scan.hosts.length > 0 && <p className="skp-hint">contacts: {scan.hosts.join(', ')}</p>}
      {scan && !scan.legacy && models.length > 0 && <RawDrawer slug={sk.slug} layers={models} open={rawOpen} onToggle={setRawOpen} />}
    </div>
  )
}
