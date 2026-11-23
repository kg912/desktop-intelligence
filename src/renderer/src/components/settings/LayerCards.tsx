import { FLAG_LINE, type Locality, type ModelLayer, type ScreenerStatus, type SkillScanView } from '../../../../shared/skills'
import { clock, PROVIDER_LABEL } from './screenerUi'

/**
 * One card per layer (SKILL_SCREENER_SPEC §08): status, files covered, requests, tokens or cost, model, and where the
 * text went. A layer that is not set up says what is missing; a stale layer says so. The header is the title, then the
 * locality chip on its own line, so a long chip never leaves its tile (UI_POLISH_AND_SKILLS_FIXES_SPEC §3). The highest
 * probability is shown once, in the risk rows, not here.
 */
export const LOCALITY_CHIP: Record<Locality, string> = { 'this-machine': 'this machine', network: 'your network', remote: 'leaves this machine' }

export function LocalityChip({ locality, destination }: { locality?: Locality; destination?: string }) {
  if (!locality) return null
  const text = destination === 'openrouter.ai' ? 'OpenRouter' : locality === 'network' && destination ? destination : LOCALITY_CHIP[locality]
  return <span className={`skp-chip ${locality === 'remote' ? 'skp-chip-cloud' : 'skp-chip-loc'}`} data-locality={locality} title={text}><i /><span className="skp-chip-t">{text}</span></span>
}

const toSettings = () => document.querySelector('[data-skills-settings]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })

function ModelCard({ scan, l, status, title }: { scan: SkillScanView; l: ModelLayer; status: ScreenerStatus | null; title: string }) {
  const run = scan.layers[l]
  const text = scan.files.filter((f) => f.rules === 'read')
  const covered = text.filter((f) => f[l] === 'scanned').length
  const flagged = scan.cells.filter((c) => c.layer === l && c.status === 'scored' && c.p! >= FLAG_LINE)
  const unavailable = l === 'jev' ? status?.jev && !status.jev.available ? status.jev.reason : undefined : status?.llm && !status.llm.available ? status.llm.reason : undefined
  if (!run) {
    return (
      <div className={`skp-card${unavailable ? ' skp-card-mute' : ''}`} data-layer-card={l}>
        <div className="skp-ct"><b>{title}</b>{l === 'jev' ? <span className="skp-chip">{unavailable ? 'not set up' : 'not run'}</span> : null}</div>
        {l === 'jev'
          ? <p className="skp-card-p">{unavailable ?? 'Not run yet. Sends the skill text to OpenRouter after you confirm once.'}</p>
          : <p className="skp-card-p">Not run yet. Uses the model selected in chat, with no tools, outside the agent loop. Where the text goes is shown before it runs.</p>}
        {unavailable && <button className="skp-lk" onClick={toSettings}>{l === 'jev' ? 'Set up Jev in Settings → Skills' : unavailable}</button>}
      </div>
    )
  }
  const cost = run.costUsd !== undefined ? ` · $${run.costUsd.toFixed(4)}` : ''
  const tokens = run.tokensIn !== undefined ? ` · ${(run.tokensIn + (run.tokensOut ?? 0)).toLocaleString()} tokens` : ''
  return (
    <div className="skp-card" data-layer-card={l}>
      <div className="skp-ct"><b>{title}</b><LocalityChip locality={run.locality} destination={run.destination} /></div>
      {run.status === 'failed' && <p className="skp-card-p skp-err">Did not finish: {run.error ?? 'unknown error'}</p>}
      <div className="skp-kvs">
        {run.model && (() => { const m = `${run.model}${run.provider ? ` via ${PROVIDER_LABEL[run.provider] ?? run.provider}` : ''}`; return <div className="skp-kv1" title={m}>model <span>{m}</span></div> })()}
        {run.status === 'cancelled' && <div><span>cancelled · the finished files are kept</span></div>}
        <div>files <span>{covered} of {text.length} · {run.requests} request{run.requests === 1 ? '' : 's'}{cost || tokens}</span></div>
        {run.status !== 'failed' && <div>flagged <span>{new Set(flagged.map((c) => c.check)).size} checks in {new Set(flagged.map((c) => c.file)).size} files</span></div>}
        {run.parsing && run.parsing !== 'schema' && <div><span>fallback parsing ({run.parsing})</span></div>}
        {l === 'llm' && <div><span>no tools · outside the agent loop</span></div>}
        {run.stale && <div className="skp-warn">stale: re-scan to update</div>}
      </div>
    </div>
  )
}

export function LayerCards({ scan, status }: { scan: SkillScanView; status: ScreenerStatus | null }) {
  const rules = scan.layers.rules
  const ruleFindings = scan.findings.filter((f) => f.layers.includes('rules'))
  const read = scan.files.filter((f) => f.rules === 'read').length
  return (
    <div className="skp-cards">
      <div className="skp-card" data-layer-card="rules">
        <div className="skp-ct"><b>Rules</b><span className="skp-chip skp-chip-loc"><i />local</span></div>
        <div className="skp-kvs">
          <div>findings <span>{ruleFindings.length}</span></div>
          <div>files <span>{read} of {scan.files.length} read</span></div>
          {rules && <div>ran <span>{clock(rules.finishedAt)} · {((rules.finishedAt - rules.startedAt) / 1000).toFixed(1)} s</span></div>}
          {scan.hosts.length > 0 && <div>found <span>{scan.hosts.length} outside host{scan.hosts.length === 1 ? '' : 's'} ({scan.hosts.join(', ')})</span></div>}
          {rules?.stale && <div className="skp-warn">stale: re-run to update</div>}
        </div>
      </div>
      <ModelCard scan={scan} l="jev" status={status} title="Jev" />
      <ModelCard scan={scan} l="llm" status={status} title="LLM scan" />
    </div>
  )
}
