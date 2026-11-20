import { CHECK_LABELS, type CheckCell, type ModelLayer, type SkillScanView } from '../../../../shared/skills'

/** Small shared helpers for the Security tab components (SKILL_SCREENER_SPEC §08). */
export const pct = (p: number): number => Math.round(p * 100)
export const label = (check: string): string => CHECK_LABELS[check] ?? check
export const SHORT: Record<ModelLayer, string> = { jev: 'Jev', llm: 'LLM' }
export const UNREADABLE_SHORT: Record<string, string> = { missing: 'no answer', 'not-a-number': 'not a number', 'out-of-range': 'out of range', refusal: 'refused', malformed: 'malformed reply' }
export const UNREADABLE_LONG: Record<string, string> = {
  missing: 'No answer came back for this check',
  'not-a-number': 'Response had no readable number for this check',
  'out-of-range': 'Probability outside 0 to 1',
  refusal: 'The model refused to answer this check',
  malformed: 'The reply did not match the required format on any attempt',
}

/** The highest scored probability a layer gave, anywhere. */
export const layerMax = (cells: CheckCell[], l: ModelLayer): number | undefined => {
  const ps = cells.filter((c) => c.layer === l && c.status === 'scored').map((c) => c.p!)
  return ps.length ? Math.max(...ps) : undefined
}
export const modelLayers = (v: SkillScanView): ModelLayer[] => (['jev', 'llm'] as const).filter((l) => v.cells.some((c) => c.layer === l))
export const PROVIDER_LABEL: Record<string, string> = { lmstudio: 'LM Studio', mtplx: 'MTPLX', ollama: 'Ollama', nvidia: 'NVIDIA', openrouter: 'OpenRouter' }
export const kb = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`)
export const when = (t: number): string => new Date(t).toLocaleString()
export const clock = (t: number): string => new Date(t).toLocaleTimeString()
