import type { ReactNode } from 'react'
import type { SkillScanView } from '../../../../shared/skills'

/**
 * Reviewer's note (UI_POLISH_AND_SKILLS_FIXES_SPEC §4, mockup §4): Scan with LLM's short assessment, advisory and never
 * part of the rating. Plain React text nodes only (no markdown, no HTML). A highlight is an exact substring of the note
 * equal to a quote the app verified against the skill's file; nothing is highlighted by guessing.
 */

/** The note split into text and <mark> runs: each verified quote, where it appears verbatim, earliest first. */
export function highlightRuns(note: string, quotes: string[]): Array<{ text: string; mark: boolean }> {
  const runs: Array<{ text: string; mark: boolean }> = []
  let at = 0
  for (;;) {
    let best: { i: number; q: string } | null = null
    for (const q of quotes) {
      if (!q) continue
      const i = note.indexOf(q, at)
      if (i >= 0 && (!best || i < best.i || (i === best.i && q.length > best.q.length))) best = { i, q }
    }
    if (!best) break
    if (best.i > at) runs.push({ text: note.slice(at, best.i), mark: false })
    runs.push({ text: best.q, mark: true })
    at = best.i + best.q.length
  }
  if (at < note.length) runs.push({ text: note.slice(at), mark: false })
  return runs
}

const Card = ({ children, model }: { children: ReactNode; model?: string }) => (
  <div className="skp-rn" data-reviewer-note="">
    <div className="skp-rn-t"><b>Reviewer's note</b>{model && <span>written by {model} · advisory · not part of the rating</span>}</div>
    {children}
  </div>
)

export function ReviewerNote({ scan, onScan, scanDisabled, onShowRaw }: { scan: SkillScanView; onScan?: () => void; scanDisabled?: boolean; onShowRaw?: () => void }) {
  const s = scan.summary
  if (s) {
    return (
      <Card model={s.model}>
        <p className="skp-rn-p">{highlightRuns(s.note, s.wording.map((w) => w.quote)).map((r, i) => (r.mark ? <mark key={i}>{r.text}</mark> : r.text))}</p>
        {s.wording.length
          ? (
            <div className="skp-rn-w">
              {s.wording.map((w, i) => (
                <div key={i} className="skp-rn-wi">
                  <q>{w.quote}</q><span className="skp-rn-where">{w.file}:{w.line}</span>
                  {w.why && <span className="skp-rn-why">{w.why}</span>}
                </div>
              ))}
            </div>
          )
          : <p className="skp-rn-adv">No wording was flagged.</p>}
      </Card>
    )
  }
  if (scan.summaryError) {
    return (
      <Card>
        <p className="skp-rn-adv" data-note-state="unavailable">
          Reviewer's note unavailable: {scan.summaryError}. The scan result is kept.{onShowRaw && <> <button className="skp-lk" onClick={onShowRaw}>Show raw reply</button></>}
        </p>
      </Card>
    )
  }
  return (
    <div className="skp-rn-empty" data-reviewer-note="" data-note-state="none">
      <span>No reviewer's note yet. Jev gives probabilities only; Scan with LLM writes the note.</span>
      {onScan && <button className="skp-btn" disabled={scanDisabled} onClick={onScan}>Scan with LLM</button>}
    </div>
  )
}
