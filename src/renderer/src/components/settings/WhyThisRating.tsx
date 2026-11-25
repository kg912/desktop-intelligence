import { useState } from 'react'
import { CHECK_LABELS, LAYER_NAME, SERIOUS_CHECKS, type ScanLayer, type TierReason } from '../../../../shared/skills'

/**
 * "Why this rating" (SKILL_SCREENER_SPEC §08, Appendix D): short points built from the stored reasons, never by a model.
 * One point per check, per rule and per coverage gap, merged across files, so nothing repeats. Always collapsed: a native
 * <details> whose open state lives nowhere (the parent keys it on the skill and the scan, so a new scan resets it).
 */

export type WhySource = 'models' | 'rules' | 'rating' | 'coverage' | 'note'
export interface WhyPoint { id: string; source: WhySource; lead: string; details: string[] }

const label = (check: string): string => CHECK_LABELS[check] ?? check
const pct = (p: number): string => `${Math.round(p * 100)}%`
const layerList = (ls: ScanLayer[]): string => {
  const names = ls.map((l) => LAYER_NAME[l])
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
}
const UNCOVERED: Record<Extract<TierReason, { t: 'uncovered' }>['why'], string> = {
  binary: 'Not readable as text, so the skill cannot be rated Low.',
  archive: 'An archive, not readable as text, so the skill cannot be rated Low.',
  'too-large': 'Too large to scan in full, so the skill cannot be rated Low.',
  'invalid-output': 'No readable answer from a model layer, so the skill cannot be rated Low.',
  'not-run': 'Not read by a model layer, so the skill cannot be rated Low.',
}
const NOT_GUARANTEE = 'Not a guarantee: read what you install.'

export function whyPoints(reasons: TierReason[], opts: { tier: string; overridden: boolean }): WhyPoint[] {
  const of = <T extends TierReason['t']>(t: T) => reasons.filter((r): r is Extract<TierReason, { t: T }> => r.t === t)
  const out: WhyPoint[] = []

  const flagged = new Map<string, { max: number; details: string[] }>()
  for (const r of of('flagged')) {
    const e = flagged.get(r.check) ?? { max: 0, details: [] }
    e.details.push([r.file, ...r.layers.map((l) => `${LAYER_NAME[l.layer]} ${pct(l.p)}`)].join(' · '))
    e.max = Math.max(e.max, ...r.layers.map((l) => l.p))
    flagged.set(r.check, e)
  }
  for (const [check, e] of [...flagged].sort((a, b) => b[1].max - a[1].max)) {
    out.push({ id: `flagged:${check}`, source: 'models', lead: label(check), details: e.details })
  }

  const confirmed = of('confirmed')
  if (confirmed.length) {
    // compose() confirms Jev + LLM agreement only on serious checks; any other confirmation is a rule hit + model flag.
    const byModels = (c: { check: string; file: string }): boolean => SERIOUS_CHECKS.has(c.check)
      && of('flagged').some((f) => f.check === c.check && f.file === c.file && f.layers.some((l) => l.layer === 'jev') && f.layers.some((l) => l.layer === 'llm'))
    out.push({
      id: 'confirmed', source: 'rating', lead: 'Rating raised one step',
      details: confirmed.map((c) => `${label(c.check)} · ${c.file} · ${byModels(c) ? 'Jev and LLM scan agree' : 'rule hit and model flag agree'}`),
    })
  }

  const rules = new Map<string, Map<string, number[]>>()
  for (const r of of('rule')) {
    const files = rules.get(r.title) ?? new Map<string, number[]>()
    const lines = files.get(r.file) ?? []
    if (r.line && !lines.includes(r.line)) lines.push(r.line)
    files.set(r.file, lines)
    rules.set(r.title, files)
  }
  for (const [title, files] of rules) {
    out.push({
      id: `rule:${title}`, source: 'rules', lead: title,
      details: [...files].map(([file, lines]) => (lines.length ? `${file} · ${lines.length > 1 ? 'lines' : 'line'} ${lines.sort((a, b) => a - b).join(', ')}` : file)),
    })
  }

  for (const r of of('unreadable')) {
    out.push({ id: `unreadable:${r.layer}`, source: 'models', lead: `Unreadable answers from ${LAYER_NAME[r.layer]}`, details: [`${r.checks.length} of 13 checks. Counts as not safe. A scanner problem, not a finding about the skill.`] })
  }
  for (const r of of('uncovered')) out.push({ id: `uncovered:${r.path}`, source: 'coverage', lead: `${r.path} was not screened`, details: [UNCOVERED[r.why]] })
  for (const r of of('partial')) out.push({ id: `partial:${r.layer}`, source: 'coverage', lead: `${LAYER_NAME[r.layer]} did not cover every file`, details: [] })
  if (of('rules-only').length) out.push({ id: 'rules-only', source: 'rating', lead: 'Rules only', details: ['No model has read the text yet, so this is not Low.'] })
  for (const r of of('low-by')) out.push({ id: 'low-by', source: 'rating', lead: `No risk signal found by ${layerList(r.layers)}`, details: [NOT_GUARANTEE] })
  if (!out.length && (opts.tier === 'low' || opts.tier === 'rules-only')) out.push({ id: 'no-signal', source: 'rating', lead: 'No risk signal found', details: [NOT_GUARANTEE] })
  if (opts.overridden) out.push({ id: 'override', source: 'note', lead: 'Override on', details: ['The skill can load. The rating is unchanged.'] })
  return out
}

export function WhyThisRating({ reasons, tier, overridden }: { reasons: TierReason[]; tier: string; overridden: boolean }) {
  const points = whyPoints(reasons, { tier, overridden })
  const [open, setOpen] = useState(false) // mirrors the native toggle only so closed points are not rendered
  if (!points.length) return null
  return (
    <details className="skp-disc skp-why-d" data-why="" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="skp-dh"><span>Why this rating</span><span>{points.length} {points.length === 1 ? 'point' : 'points'}</span></summary>
      {open && (
        <ul className="skp-why-list">
          {points.map((p) => (
            <li key={p.id} className="skp-why-pt" data-why-point={p.id}>
              <span className="skp-why-h skp-why-src">{p.source.toUpperCase()}</span>
              <span className="skp-why-dot" aria-hidden="true" />
              <div className="skp-why-body">
                {/* A flagged reason exists only at or above FLAG_LINE, so every flagged lead is red. */}
                <div className={`skp-why-lead${p.id.startsWith('flagged:') ? ' skp-why-lead-flag' : ''}`} title={p.lead}>{p.lead}</div>
                {p.details.map((d, i) => <div key={i} className="skp-mono skp-why-det">{d}</div>)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}
