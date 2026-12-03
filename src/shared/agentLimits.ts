// H5, H6 (specs/agent-harness-reliability.md 5.6): the agent round limit and spend cap, and the pause they cause.

/** Single chat: tool rounds per agent turn (file or shell tools offered). null = Unlimited. Tools-off turns keep 30. */
export const AGENT_ROUNDS_DEFAULT = 100
export const AGENT_ROUNDS_MIN = 10
export const AGENT_ROUNDS_MAX = 200

/** The turn ended with a Continue button, not a forced answer. */
export const PAUSE_REASONS: ReadonlySet<string> = new Set(['step_limit', 'no_progress', 'spend_cap'])
export const CONTINUE_MESSAGE = 'Continue from where you paused.'

/** A saved value as the turn uses it: undefined → the default, null → Unlimited, numbers clamped to 10..200. */
export function agentRoundLimit(saved: unknown): number | null {
  if (saved === null) return null
  if (typeof saved !== 'number' || !Number.isFinite(saved)) return AGENT_ROUNDS_DEFAULT
  return Math.min(AGENT_ROUNDS_MAX, Math.max(AGENT_ROUNDS_MIN, Math.round(saved)))
}

/** The spend cap in USD, or null for none (a missing, non-positive or non-numeric value). */
export function agentSpendCap(saved: unknown): number | null {
  return typeof saved === 'number' && Number.isFinite(saved) && saved > 0 ? saved : null
}
