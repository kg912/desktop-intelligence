import { FLAG_LINE, LAYER_NAME, type ModelLayer, type SkillScanView } from '../../../../shared/skills'
import { label, layerMax, pct } from './screenerUi'

/**
 * Risk signal, one row per layer on a shared 0–100 scale (UI_POLISH_AND_SKILLS_FIXES_SPEC §5, mockup §3). The header
 * is the highest check probability in any layer. Rules give findings, not probabilities, so their row has chips and
 * no bar. A model row's bar runs to that layer's highest check; unreadable answers add a hatched range up to 100
 * (they could be anywhere above it). A layer that has not run says "not run", never 0%. One dashed line at FLAG_LINE
 * crosses every row. Colour never carries meaning alone: every bar has its percentage and its check label beside it.
 */

const FLAG = pct(FLAG_LINE)
/** Layer colour squares and bar fills (mockup §3). Below the flag the fill stays neutral; it turns red only at or above it. */
const SQUARE: Record<'rules' | ModelLayer, string> = { rules: '#9a9a9a', jev: '#e57373', llm: '#7aa2f7' }
const FILL: Record<ModelLayer, string> = { jev: '#7a6a55, #d9a757', llm: '#56637f, #6f86b8' }
const fill = (l: ModelLayer, p: number): string => `linear-gradient(90deg, ${FILL[l]}${p >= FLAG ? ` ${Math.round((FLAG / p) * 100)}%, #e5534b` : ''})`

function ModelRow({ scan, l }: { scan: SkillScanView; l: ModelLayer }) {
  const mine = scan.cells.filter((c) => c.layer === l)
  const max = layerMax(scan.cells, l)
  const top = max === undefined ? undefined : mine.find((c) => c.status === 'scored' && c.p === max)
  const un = mine.filter((c) => c.status === 'unreadable').length
  const name = <div className="skp-lname"><i style={{ background: SQUARE[l] }} aria-hidden="true" />{LAYER_NAME[l]}</div>
  if (!mine.length) {
    const failed = scan.layers[l]?.status === 'failed'
    return (
      <div className="skp-lrow" data-risk-row={l} data-state="not-run">
        {name}<div className="skp-lbar skp-lbar-off" /><div className="skp-lval skp-na">{failed ? 'did not finish' : 'not run'}</div>
      </div>
    )
  }
  const p = max === undefined ? 0 : pct(max)
  const flagged = p >= FLAG
  return (
    <div className="skp-lrow" data-risk-row={l} data-state={un ? 'partial' : 'done'}>
      {name}
      <div className="skp-lbar">
        {p > 0 && <div className="skp-lf" style={{ width: `${p}%`, background: fill(l, p) }} />}
        {un > 0 && <div className="skp-lh" style={{ left: `${p}%` }} data-hatch="" />}
      </div>
      <div className={`skp-lval${flagged ? ' skp-lval-flag' : ''}`}>{p}%{un ? '+' : ''}</div>
      <div className="skp-lsub">
        {top && <><b>{label(top.check)}</b> · {top.file}</>}
        {un > 0 && <>{top ? ' · ' : ''}{un} unreadable answer{un === 1 ? '' : 's'} could be higher</>}
      </div>
    </div>
  )
}

export function RiskBar({ scan }: { scan: SkillScanView }) {
  const rs = scan.riskSignal
  const rules = scan.findings.filter((f) => f.layers.includes('rules'))
  const strong = rules.find((f) => f.severity !== 'moderate')
  const read = scan.files.filter((f) => f.rules === 'read').length
  const ran = (['jev', 'llm'] as const).filter((l) => scan.cells.some((c) => c.layer === l))
  const flagged = new Set(scan.cells.filter((c) => c.status === 'scored' && c.p! >= FLAG_LINE).map((c) => `${c.layer}\0${c.check}`)).size
  const un = rs?.unreadableCount ?? 0
  return (
    <div data-risk-bar="">
      <div className="skp-rhead">
        {rs && ran.length
          ? <div className={`skp-rbig${flagged ? ' skp-rbig-flag' : ''}`}>{rs.percent}%{un ? '+' : ''}<small>highest check, any layer</small></div>
          : <div className="skp-rbig skp-rnone">—<small>no model has looked at this skill yet</small></div>}
        <span className={`skp-verdict${flagged ? ' skp-verdict-flag' : ''}`} data-verdict="">
          {!ran.length ? 'rules only' : flagged ? `${flagged} check${flagged === 1 ? '' : 's'} flagged` : `below the ${FLAG}% flag line`}
        </span>
      </div>
      <div className="skp-lrows" style={{ ['--flag' as string]: FLAG_LINE }}>
        <span className="skp-flaglbl" aria-hidden="true">{FLAG}% flag</span><span className="skp-flagline" aria-hidden="true" />
        <div className="skp-lrow" data-risk-row="rules" data-state={scan.layers.rules ? 'done' : 'not-run'}>
          <div className="skp-lname"><i style={{ background: SQUARE.rules }} aria-hidden="true" />Rules</div>
          {scan.layers.rules ? <>
            <div className="skp-lchips">
              <span className={`skp-chip${strong ? ' skp-chip-bad' : ''}`}>{rules.length} finding{rules.length === 1 ? '' : 's'}{strong ? ` · ${strong.severity}` : ''}</span>
              <span className="skp-chip">{read} of {scan.files.length} files read</span>
            </div>
            <div className={`skp-lval${rules.length ? '' : ' skp-na'}`}>{rules.length || 'none'}</div>
          </> : <><div className="skp-lbar skp-lbar-off" /><div className="skp-lval skp-na">not run</div></>}
        </div>
        <ModelRow scan={scan} l="jev" />
        <ModelRow scan={scan} l="llm" />
      </div>
      <details className="skp-how">
        <summary>How to read this</summary>
        <p>Each check is a question the model answers as a probability that the text does that thing. A row shows the highest probability any check got in any file for that layer. The dashed line is where a check counts as flagged. It is the worst case, not an average, and not the probability that the skill is harmful. A hatched range is where unreadable answers could still be. Rules give findings, not probabilities, so they have no bar.</p>
      </details>
    </div>
  )
}
