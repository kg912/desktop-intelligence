import { LAYER_NAME, type SkillScanView } from '../../../../shared/skills'
import { label, layerMax, modelLayers, pct, SHORT } from './screenerUi'

/**
 * Risk signal (SKILL_SCREENER_SPEC §02, §08): the highest probability any check got in any file and layer, the 50%
 * line, one marker per model layer at its own highest, and a hatched range when answers are unreadable (an unreadable
 * answer could be anywhere above the highest readable one). Rules have no probability, so they get words, not a mark.
 */
export function RiskBar({ scan }: { scan: SkillScanView }) {
  const rs = scan.riskSignal
  const rules = scan.findings.filter((f) => f.layers.includes('rules'))
  const sev = [...new Set(rules.map((f) => f.severity))].join(', ')
  const rulesLine = rules.length ? `${rules.length} finding${rules.length === 1 ? '' : 's'} (${sev}).` : 'Rules found nothing.'
  const marks = modelLayers(scan).flatMap((l) => { const p = layerMax(scan.cells, l); return p === undefined ? [] : [{ l, p: pct(p) }] })
  const v = rs?.percent ?? 0
  const un = rs?.unreadableCount ?? 0
  const aria = rs
    ? `Risk signal ${v}%${rs.layer ? ` from ${LAYER_NAME[rs.layer]}, ${label(rs.check!)}, in ${rs.file}` : ''}. Flag line 50%.${marks.map((m) => ` ${LAYER_NAME[m.l]} highest ${m.p}%.`).join('')}${un ? ` ${un} unreadable answers could be anywhere from ${v}% to 100%.` : ''}`
    : 'No model result yet. Flag line 50%.'
  return (
    <div data-risk-bar="">
      <div className="skp-rtop">
        {rs
          ? <div className="skp-rbig">{v}%<small>{un ? `highest readable check · ${un} unreadable` : rs.layer ? `${SHORT[rs.layer]} · ${rs.check}` : ''}</small></div>
          : <div className="skp-rbig skp-rnone">—<small>no model result yet</small></div>}
        <span className="skp-chip">flag line 50%</span>
      </div>
      <div className="skp-track" role="img" aria-label={aria}>
        <div className="skp-flagzone" />
        {rs && <div className="skp-fill" style={{ width: `${v}%`, backgroundSize: `${v ? 10000 / v : 100}% 100%` }} />}
        {rs && un > 0 && <div className="skp-hatch" style={{ left: `${v}%`, right: 0 }} data-hatch="" />}
        <div className="skp-thr" />
      </div>
      <div className="skp-scale"><span>0</span><span style={{ left: '25%' }}>25</span><span style={{ left: '50%' }}>50 · flag</span><span style={{ left: '75%' }}>75</span><span>100</span></div>
      {marks.length > 0 && (
        <div className="skp-marks">{marks.map((m) => <span key={m.l} className={`skp-mk skp-mk-${m.l}`} style={{ left: `${m.p}%` }}>{SHORT[m.l]} {m.p}%</span>)}</div>
      )}
      {rs ? (
        <p className="skp-rnote"><b>What the % is.</b> Each check is a question, and the model answers it as a probability that the text does that thing. The bar shows the highest probability any check got, in any file. The 50% line is where a check counts as flagged. It is the worst case, not an average, and not the probability that the skill is harmful.</p>
      ) : null}
      {un > 0 && <p className="skp-rnote"><b>Hatched</b> = the range the {un} unreadable answer{un === 1 ? '' : 's'} could still be in. The bar cannot show a clean result until they are read.</p>}
      <p className="skp-rnote"><b>Rules:</b> {rulesLine} Rules give findings, not probabilities, so they have no mark on the bar.</p>
    </div>
  )
}
