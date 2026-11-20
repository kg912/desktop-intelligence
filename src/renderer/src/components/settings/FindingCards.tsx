import type { ReactNode } from 'react'
import type { SkillScanFinding } from '../../../../shared/skills'
import { pct } from './screenerUi'

/**
 * Findings (SKILL_SCREENER_SPEC §08): severity dot, plain-English name, layer chips with probabilities, file and lines,
 * the excerpt with the matched text highlighted, the quote check for LLM evidence, and "Open file at line". All text
 * is rendered as plain text, never markdown or links.
 */
const DOT: Record<SkillScanFinding['severity'], string> = { elevated: 'skp-d-el', moderate: 'skp-d-md', review: 'skp-d-rv' }

function mark(line: string, match?: string): ReactNode {
  const i = match ? line.indexOf(match) : -1
  if (!match || i < 0) return line
  return <>{line.slice(0, i)}<mark>{match}</mark>{line.slice(i + match.length)}</>
}

function Excerpt({ f }: { f: SkillScanFinding }) {
  const lines = f.excerpt!.split('\n')
  const hit = f.match && lines.some((l) => l.includes(f.match!)) ? f.match : undefined
  return (
    <pre className="skp-ex">{lines.map((l, i) => (
      <div key={i}>{f.line !== undefined && <span className="skp-ln">{(f.excerptLine ?? f.line) + i}</span>}{mark(l, hit)}</div>
    ))}</pre>
  )
}

export function FindingCards({ findings, onOpenFile }: { findings: SkillScanFinding[]; onOpenFile?: (path: string, line?: number) => void }) {
  return (
    <div data-findings="">
      {findings.map((f, i) => {
        const prob = (l: 'jev' | 'llm') => f.probabilities?.[l] ?? (f.layers.length === 1 ? f.p : undefined)
        const lines = f.line ? (f.endLine && f.endLine !== f.line ? `lines ${f.line}–${f.endLine}` : `line ${f.line}`) : ''
        return (
          <div key={i} className="skp-fd" data-finding={f.id}>
            <div className="skp-fh">
              <span className={`skp-dot ${DOT[f.severity]}`} />
              <span>{f.title}</span>
              {f.layers.map((l) => {
                if (l === 'rules') return <span key={l} className="skp-chip">rule</span>
                const p = prob(l)
                return <span key={l} className={`skp-chip${l === 'llm' ? ' skp-chip-rev' : ''}`}>{l === 'jev' ? 'Jev' : 'LLM'}{p !== undefined ? ` ${pct(p)}%` : ''}</span>
              })}
              <span className="skp-floc skp-mono">{f.file}{lines ? ` · ${lines}` : ''}</span>
            </div>
            {f.excerpt && <Excerpt f={f} />}
            {(f.verified !== undefined || (onOpenFile && f.line && f.file !== '(bundle)')) && (
              <div className="skp-fb">
                {f.verified === true && <span className="skp-chip">quote verified in file{f.correctedLine ? ' · line corrected' : ''}</span>}
                {f.verified === false && <span className="skp-chip skp-chip-bad">unverified · flagged without quotable evidence</span>}
                {onOpenFile && f.line && f.file !== '(bundle)' && <button className="skp-lk skp-auto" onClick={() => onOpenFile(f.file, f.line)}>Open file at line</button>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
