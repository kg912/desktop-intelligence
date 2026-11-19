import { CHECK_LABELS, LAYER_NAME, type ScanLayer, type TierReason } from '../../../../shared/skills'

/**
 * "Why this rating" (SKILL_SCREENER_SPEC §08, Appendix D): fixed sentences built from the stored reasons, never by a
 * model. The "No risk signal found" sentence exists only for the low-by reason, or for an empty Low / Rules only.
 */

const label = (check: string): string => CHECK_LABELS[check] ?? check
const pct = (p: number): string => `${Math.round(p * 100)}%`
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)
const layerList = (ls: ScanLayer[]): string => {
  const names = ls.map((l) => (l === 'rules' ? 'the rule checks' : LAYER_NAME[l]))
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
}
const NO_SIGNAL = 'No risk signal found by this check. That is not a guarantee: read what you install.'

const ORDER: Array<TierReason['t']> = ['flagged', 'confirmed', 'rule', 'unreadable', 'uncovered', 'partial', 'rules-only', 'low-by']

function sentence(r: TierReason): string {
  switch (r.t) {
    case 'flagged': {
      const [first, ...rest] = r.layers.map((l) => `${LAYER_NAME[l.layer]} ${pct(l.p)}`)
      return `${label(r.check)}: ${first ?? ''}${rest.length ? ` (and ${rest.join(', ')})` : ''}, in ${r.file}.`
    }
    case 'confirmed': return `Two layers agree on ${lower(label(r.check))} in ${r.file}, so the rating is one step higher.`
    case 'rule': return `The rule checks found ${lower(r.title)} in ${r.file}${r.line ? `:${r.line}` : ''}.`
    case 'unreadable': return `${r.checks.length} of 13 checks came back in a form the app could not read from ${LAYER_NAME[r.layer]}, and an unreadable answer cannot count as safe. This is a scanner problem, not a finding about the skill.`
    case 'uncovered':
      return r.why === 'binary' || r.why === 'archive'
        ? `${r.path} could not be read as text, so it was not screened and this skill cannot be rated Low.`
        : r.why === 'too-large' ? `${r.path} was too large to scan in full, so this skill cannot be rated Low.`
          : r.why === 'invalid-output' ? `${r.path} got no readable answer from a model layer, so this skill cannot be rated Low.`
            : `${r.path} was not read by a model layer, so this skill cannot be rated Low.`
    case 'partial': return `${LAYER_NAME[r.layer]} did not cover every file.`
    case 'rules-only': return 'Rules only means the rule checks found nothing. It is not Low, because no model has read the text yet.'
    case 'low-by': return `No risk signal found by ${layerList(r.layers)}. That is not a guarantee: read what you install.`
  }
}

export function whySentences(reasons: TierReason[], opts: { tier: string; overridden: boolean }): string[] {
  const out = [...reasons].sort((a, b) => ORDER.indexOf(a.t) - ORDER.indexOf(b.t)).map(sentence)
  if (!out.length && (opts.tier === 'low' || opts.tier === 'rules-only')) out.push(NO_SIGNAL)
  if (opts.overridden) out.push('Your override lets the skill load. It does not change the rating.')
  return out
}

export function WhyThisRating({ reasons, tier, overridden }: { reasons: TierReason[]; tier: string; overridden: boolean }) {
  const lines = whySentences(reasons, { tier, overridden })
  if (!lines.length) return null
  return (
    <div className="skp-why" data-why="">
      <div className="skp-why-h">Why this rating</div>
      <p className="skp-desc">{lines.join(' ')}</p>
    </div>
  )
}
