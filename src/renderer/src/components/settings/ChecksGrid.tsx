import { useState } from 'react'
import { CHECK_LABELS, FLAG_LINE, LAYER_NAME, SERIOUS_CHECKS, type CheckCell, type ModelLayer, type SkillScanView } from '../../../../shared/skills'
import { label, layerMax, modelLayers, pct, SHORT, UNREADABLE_LONG, UNREADABLE_SHORT } from './screenerUi'

/**
 * Checks (SKILL_SCREENER_SPEC §08): one row per check, one column per (layer, file). Red at or above the flag line,
 * amber from 30 to 49, "?" on a hatched cell for an unreadable answer (never zero), "—" when not asked. Rows below
 * 10 in every cell collapse into one expandable row. Disagreement about the flag line is named, not averaged away.
 */
const base = (f: string) => f.split('/').pop()!

export function disagreements(cells: CheckCell[]): Array<{ check: string; jev: number; llm: number }> {
  const out: Array<{ check: string; jev: number; llm: number }> = []
  for (const check of Object.keys(CHECK_LABELS)) {
    const j = layerMax(cells.filter((c) => c.check === check), 'jev'), l = layerMax(cells.filter((c) => c.check === check), 'llm')
    if (j !== undefined && l !== undefined && (j >= FLAG_LINE) !== (l >= FLAG_LINE)) out.push({ check, jev: j, llm: l })
  }
  return out
}

export function ChecksGrid({ scan }: { scan: SkillScanView }) {
  const [more, setMore] = useState(false)
  const order = [...new Set([...scan.files.map((f) => f.path), ...scan.cells.map((c) => c.file).filter((f) => f !== '(bundle)'), '(bundle)'])]
  const cols: Array<{ l: ModelLayer; file: string }> = modelLayers(scan).flatMap((l) =>
    order.filter((f) => scan.cells.some((c) => c.layer === l && c.file === f)).map((file) => ({ l, file })))
  if (!cols.length) return null
  const cell = (q: string, c: { l: ModelLayer; file: string }) => scan.cells.find((x) => x.layer === c.l && x.file === c.file && x.check === q)
  const rowMax = (q: string) => Math.max(0, ...cols.map((c) => cell(q, c)).filter((x) => x?.status === 'scored').map((x) => x!.p!))
  const loud = (q: string) => rowMax(q) >= 0.1 || cols.some((c) => cell(q, c)?.status === 'unreadable')
  const checks = Object.keys(CHECK_LABELS).sort((a, b) => rowMax(b) - rowMax(a))
  const shown = checks.filter((q) => more || loud(q))
  const quiet = checks.filter((q) => !loud(q))
  const single = cols.length === 1
  const dis = disagreements(scan.cells)
  return (
    <div data-checks-grid="">
      <div className="skp-matrix-wrap">
        <table className="skp-table skp-checks">
          <thead><tr><th>check</th>{cols.map((c, i) => <th key={i} className={`skp-c${c.l === 'llm' ? ' skp-c-llm' : ''}`} title={`${LAYER_NAME[c.l]} · ${c.file}`}>{single ? 'answer' : <>{SHORT[c.l]}<br />{base(c.file)}</>}</th>)}{single && <th>why it matters here</th>}</tr></thead>
          <tbody>
            {shown.map((q) => {
              const un = cols.map((c) => cell(q, c)).find((x) => x?.status === 'unreadable')
              return (
                <tr key={q} data-check={q}>
                  <td className="skp-lbl" title={CHECK_LABELS[q] ? undefined : q}>{label(q)}<small>{q}{SERIOUS_CHECKS.has(q) ? ' · serious' : ''}</small></td>
                  {cols.map((c, i) => {
                    const x = cell(q, c)
                    const llm = c.l === 'llm' ? ' skp-c-llm' : ''
                    if (!x || x.status === 'not-asked') return <td key={i} className={`skp-c skp-c-na${llm}`}>—</td>
                    if (x.status === 'unreadable') return <td key={i} className={`skp-c skp-unread${llm}`} data-unreadable={x.reason} title={`Unreadable: ${UNREADABLE_SHORT[x.reason ?? 'missing']}`}>?</td>
                    return <td key={i} className={`skp-c${x.p! >= FLAG_LINE ? ' skp-hot' : x.p! >= 0.3 ? ' skp-warm' : ''}${llm}`}>{pct(x.p!)}</td>
                  })}
                  {single && <td className="skp-sub">{un ? UNREADABLE_LONG[un.reason ?? 'missing'] : ''}</td>}
                </tr>
              )
            })}
            {!more && quiet.length > 0 && (
              <tr className="skp-dim"><td colSpan={cols.length + 1 + (single ? 1 : 0)}><button className="skp-lk" onClick={() => setMore(true)}>{quiet.length} more check{quiet.length === 1 ? '' : 's'}, all below 10%</button></td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="skp-rnote">
        Numbers are the probability each layer gave that the text does this, in percent. Red cells are at or above the 50% line, amber are 30–49. &quot;?&quot; is an answer the app could not read; it is never counted as zero.
        {dis.length > 0 && <> <b>The layers disagree</b> on {dis.map((d) => `${label(d.check).charAt(0).toLowerCase()}${label(d.check).slice(1)} (Jev ${pct(d.jev)}%, LLM ${pct(d.llm)}%)`).join('; ')}. Disagreement is shown, not averaged away.</>}
      </p>
    </div>
  )
}
