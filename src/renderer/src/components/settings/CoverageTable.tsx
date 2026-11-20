import { useState } from 'react'
import type { FileCoverage, LayerCoverage } from '../../../../shared/skills'
import { kb, label, pct } from './screenerUi'

/**
 * Coverage (SKILL_SCREENER_SPEC §05, §08): one row per file in the skill, including files nothing could read, with
 * which layers covered it and the file's highest check. Nothing is hidden.
 */
const CELL: Record<LayerCoverage, [string, string, string]> = {
  scanned: ['✓', 'skp-cv-y', 'scanned'],
  partial: ['~', 'skp-cv-x', 'partial: too large to scan in full'],
  unreadable: ['?', 'skp-cv-q', 'no readable answer'],
  'not-run': ['–', 'skp-cv-n', 'not run'],
  'not-applicable': ['–', 'skp-cv-n', 'cannot be read as text'],
}
const Cv = ({ c }: { c: LayerCoverage }) => <span className={`skp-cv ${CELL[c][1]}`} title={CELL[c][2]}>{CELL[c][0]}</span>

export function coverageSummary(files: FileCoverage[]): string {
  const n = files.length
  const rules = files.filter((f) => f.rules === 'read').length
  const model = files.filter((f) => f.jev === 'scanned' || f.llm === 'scanned').length
  const opaque = files.some((f) => f.rules === 'opaque')
  return `${rules} of ${n} file${n === 1 ? '' : 's'} read by the rules. ${model} of ${n} read by a model.${opaque ? ' A file no layer can read is shown, never hidden, and it keeps the rating at Needs review at best.' : ''}`
}

export function CoverageTable({ files }: { files: FileCoverage[] }) {
  const [open, setOpen] = useState(files.length > 1)
  return (
    <div data-coverage="">
      {open && (
        <div className="skp-matrix-wrap">
          <table className="skp-table">
            <thead><tr><th>file</th><th>kind</th><th>size</th><th>rules</th><th>jev</th><th>llm</th><th>highest check</th></tr></thead>
            <tbody>{files.map((f) => {
              const uncovered = f.rules === 'opaque' || (f.jev !== 'scanned' && f.llm !== 'scanned')
              return (
                <tr key={f.path} data-file={f.path} className={uncovered ? 'skp-uncov' : ''}>
                  <td className="skp-mono skp-tf">{f.path}</td>
                  <td>{f.kind}</td>
                  <td>{kb(f.bytes)}</td>
                  <td>{f.rules === 'read' ? <Cv c="scanned" /> : <span className="skp-cv skp-cv-bad" title="cannot be read as text">!</span>}</td>
                  <td><Cv c={f.jev} /></td>
                  <td><Cv c={f.llm} /></td>
                  <td>{f.rules === 'opaque'
                    ? <span className="skp-chip skp-chip-bad">cannot be screened as text</span>
                    : f.highest
                      ? <span className="skp-rowrisk" title={`${label(f.highest.check)} (${f.highest.layer})`}><span className="skp-mini skp-w90"><i style={{ width: `${pct(f.highest.p)}%`, background: f.highest.p >= 0.5 ? '#ff6b6b' : f.highest.p >= 0.3 ? '#ff9800' : 'rgba(255,255,255,.35)' }} /></span><span>{pct(f.highest.p)}%</span></span>
                      : <span className="skp-sub">—</span>}</td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      )}
      <p className="skp-rnote">{coverageSummary(files)}{!open && <> <button className="skp-lk" onClick={() => setOpen(true)}>Show file list</button></>}</p>
    </div>
  )
}
