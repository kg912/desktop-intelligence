/**
 * The sampling fields each provider's chat request carries (specs/provider-settings.md section 4.1).
 *
 * One table and one pure function, used by ChatService to build the request body and by Settings → Provider to
 * show the Request preview, so the two cannot drift. Pinned by ChatService.samplingContract.test.ts.
 */
import type { BackendProvider, OpenRouterReasoningEffort } from './types'

export interface SamplingSupport {
  /** Body key path, or null when the provider never receives the field. */
  temperature: string
  topP: string
  maxTokens: string
  repeatPenalty: string | null
  reasoningEffort: string | null
  /** Largest max-tokens value ever sent. */
  maxTokensCap?: number
}

export const SAMPLING_SUPPORT: Record<BackendProvider, SamplingSupport> = {
  lmstudio:   { temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: 'repeat_penalty', reasoningEffort: null },
  mtplx:      { temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: null, reasoningEffort: null },
  openrouter: { temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: null, reasoningEffort: 'reasoning.effort', maxTokensCap: 32768 },
  ollama:     { temperature: 'options.temperature', topP: 'options.top_p', maxTokens: 'options.num_predict', repeatPenalty: null, reasoningEffort: null },
  nvidia:     { temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: null, reasoningEffort: null, maxTokensCap: 8192 },
}

export const SAMPLING_DEFAULTS = {
  temperature: 0.7,
  /** OpenRouter and NVIDIA default when thinking is on. */
  thinkingTemperature: 0.6,
  topP: 0.95,
  maxOutputTokens: 16384,
  repeatPenalty: 1.1,
} as const

/** The persisted settings the sampling fields come from (SettingsStore keys). */
export interface SamplingSettings {
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  unlimitedOutputTokens?: boolean
  repeatPenalty?: number
  openrouterReasoningEffort?: OpenRouterReasoningEffort | string
}

export interface SamplingFlat {
  temperature: number
  top_p: number
  max_tokens?: number
  repeat_penalty?: number
  reasoning?: { effort: string }
}

export interface SamplingPayload extends Partial<SamplingFlat> {
  options?: { temperature: number; top_p: number; num_predict?: number }
}

/**
 * Exactly the sampling fields of the request body: flat for OpenAI-style providers, under `options` for Ollama.
 * `??` throughout: 0 is a value, not "unset".
 */
export function samplingPayload(provider: BackendProvider, s: SamplingSettings, ctx: { thinking: boolean }): SamplingPayload {
  const sup = SAMPLING_SUPPORT[provider]
  const thinkingDefault = provider === 'openrouter' || provider === 'nvidia'
  const temperature = s.temperature ?? (thinkingDefault && ctx.thinking ? SAMPLING_DEFAULTS.thinkingTemperature : SAMPLING_DEFAULTS.temperature)
  const top_p = s.topP ?? SAMPLING_DEFAULTS.topP
  const cap = sup.maxTokensCap
  const max = s.unlimitedOutputTokens ? undefined : cap ? Math.min(s.maxOutputTokens ?? cap, cap) : s.maxOutputTokens ?? SAMPLING_DEFAULTS.maxOutputTokens

  if (provider === 'ollama') return { options: { temperature, top_p, ...(max === undefined ? {} : { num_predict: max }) } }

  const effort = s.openrouterReasoningEffort ?? 'auto'
  return {
    temperature,
    top_p,
    ...(max === undefined ? {} : { max_tokens: max }),
    ...(sup.repeatPenalty ? { repeat_penalty: s.repeatPenalty ?? SAMPLING_DEFAULTS.repeatPenalty } : {}),
    ...(sup.reasoningEffort && ctx.thinking && effort !== 'auto' ? { reasoning: { effort } } : {}),
  }
}
