/**
 * The seam between the composer and a future skills framework (specs/INPUT_BOX_SPEC.html §4, "Standalone
 * seam"). The editor never imports the skills framework; the framework calls registerSkillIndexProvider()
 * once when it exists. Until then the null provider below is used and no IPC is made.
 */

export interface SkillCommandInfo {
  slug:        string
  description: string
  tier:        'builtin' | 'low' | 'moderate' | 'elevated' | 'high' | 'review' | 'unscanned'
  bodyTokens:  number
  locked:      boolean
  lockReason?: string
  /** Optional ranking hints (skills framework): built-in skills sort first on an empty query. */
  origin?:     'builtin' | 'created' | 'imported'
  /** Last load, ms since epoch: recently used sort first. */
  lastUsedAt?: number
}

export interface SkillIndexProvider {
  state: 'unavailable' | 'ready'
  /** Empty when unavailable. */
  list(): SkillCommandInfo[]
  /** Fires on change; returns an unsubscribe function. */
  subscribe(fn: () => void): () => void
}

const NULL_PROVIDER: SkillIndexProvider = { state: 'unavailable', list: () => [], subscribe: () => () => {} }
export default NULL_PROVIDER

let current: SkillIndexProvider = NULL_PROVIDER

export function registerSkillIndexProvider(provider: SkillIndexProvider): void {
  current = provider
}

export function getSkillIndexProvider(): SkillIndexProvider {
  return current
}
