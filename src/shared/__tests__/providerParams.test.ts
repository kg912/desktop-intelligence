// specs/provider-settings.md U4: SAMPLING_SUPPORT and samplingPayload, every branch.
import { describe, it, expect } from 'vitest'
import { SAMPLING_SUPPORT, samplingPayload, SAMPLING_DEFAULTS } from '../providerParams'

describe('SAMPLING_SUPPORT', () => {
  it('names the exact body key per provider, null where never sent', () => {
    expect(SAMPLING_SUPPORT.lmstudio).toEqual({ temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: 'repeat_penalty', reasoningEffort: null })
    expect(SAMPLING_SUPPORT.mtplx).toEqual({ temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: null, reasoningEffort: null })
    expect(SAMPLING_SUPPORT.openrouter).toEqual({ temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: null, reasoningEffort: 'reasoning.effort', maxTokensCap: 32768 })
    expect(SAMPLING_SUPPORT.ollama).toEqual({ temperature: 'options.temperature', topP: 'options.top_p', maxTokens: 'options.num_predict', repeatPenalty: null, reasoningEffort: null })
    expect(SAMPLING_SUPPORT.nvidia).toEqual({ temperature: 'temperature', topP: 'top_p', maxTokens: 'max_tokens', repeatPenalty: null, reasoningEffort: null, maxTokensCap: 8192 })
  })

  it('defaults are the ones ChatService uses', () => {
    expect(SAMPLING_DEFAULTS).toEqual({ temperature: 0.7, thinkingTemperature: 0.6, topP: 0.95, maxOutputTokens: 16384, repeatPenalty: 1.1 })
  })
})

describe('samplingPayload', () => {
  const off = { thinking: false }
  const on = { thinking: true }

  it('lmstudio: defaults, set values, zeros, unlimited', () => {
    expect(samplingPayload('lmstudio', {}, off)).toEqual({ temperature: 0.7, top_p: 0.95, max_tokens: 16384, repeat_penalty: 1.1 })
    expect(samplingPayload('lmstudio', { temperature: 0, topP: 0, repeatPenalty: 0, maxOutputTokens: 512 }, off))
      .toEqual({ temperature: 0, top_p: 0, max_tokens: 512, repeat_penalty: 0 })
    expect(samplingPayload('lmstudio', { unlimitedOutputTokens: true, maxOutputTokens: 512 }, off)).toEqual({ temperature: 0.7, top_p: 0.95, repeat_penalty: 1.1 })
    // thinking does not change LM Studio's temperature default
    expect(samplingPayload('lmstudio', {}, on).temperature).toBe(0.7)
  })

  it('mtplx: like LM Studio without repeat_penalty', () => {
    expect(samplingPayload('mtplx', { repeatPenalty: 1.3 }, off)).toEqual({ temperature: 0.7, top_p: 0.95, max_tokens: 16384 })
    expect(samplingPayload('mtplx', { unlimitedOutputTokens: true }, on)).toEqual({ temperature: 0.7, top_p: 0.95 })
  })

  it('openrouter: thinking-dependent temperature default, cap, reasoning rule', () => {
    expect(samplingPayload('openrouter', {}, off)).toEqual({ temperature: 0.7, top_p: 0.95, max_tokens: 32768 })
    expect(samplingPayload('openrouter', {}, on)).toEqual({ temperature: 0.6, top_p: 0.95, max_tokens: 32768 })
    expect(samplingPayload('openrouter', { temperature: 0 }, on).temperature).toBe(0)
    expect(samplingPayload('openrouter', { maxOutputTokens: 100000 }, off).max_tokens).toBe(32768)
    expect(samplingPayload('openrouter', { maxOutputTokens: 2048 }, off).max_tokens).toBe(2048)
    expect(samplingPayload('openrouter', { unlimitedOutputTokens: true }, off)).not.toHaveProperty('max_tokens')
    expect(samplingPayload('openrouter', { openrouterReasoningEffort: 'high' }, on).reasoning).toEqual({ effort: 'high' })
    expect(samplingPayload('openrouter', { openrouterReasoningEffort: 'high' }, off)).not.toHaveProperty('reasoning')
    expect(samplingPayload('openrouter', { openrouterReasoningEffort: 'auto' }, on)).not.toHaveProperty('reasoning')
    expect(samplingPayload('openrouter', {}, on)).not.toHaveProperty('reasoning')
    expect(samplingPayload('openrouter', { repeatPenalty: 1.3 }, off)).not.toHaveProperty('repeat_penalty')
  })

  it('ollama: nested under options, num_predict, never repeat_penalty', () => {
    expect(samplingPayload('ollama', {}, off)).toEqual({ options: { temperature: 0.7, top_p: 0.95, num_predict: 16384 } })
    expect(samplingPayload('ollama', { temperature: 0, topP: 0, maxOutputTokens: 1, repeatPenalty: 1.3 }, on))
      .toEqual({ options: { temperature: 0, top_p: 0, num_predict: 1 } })
    expect(samplingPayload('ollama', { unlimitedOutputTokens: true }, off)).toEqual({ options: { temperature: 0.7, top_p: 0.95 } })
  })

  it('nvidia: thinking-dependent default, 8192 cap and default', () => {
    expect(samplingPayload('nvidia', {}, off)).toEqual({ temperature: 0.7, top_p: 0.95, max_tokens: 8192 })
    expect(samplingPayload('nvidia', {}, on).temperature).toBe(0.6)
    expect(samplingPayload('nvidia', { maxOutputTokens: 4000 }, off).max_tokens).toBe(4000)
    expect(samplingPayload('nvidia', { maxOutputTokens: 9000 }, off).max_tokens).toBe(8192)
    expect(samplingPayload('nvidia', { unlimitedOutputTokens: true }, off)).not.toHaveProperty('max_tokens')
  })

  it('key order is temperature, top_p, max_tokens, then the provider extra', () => {
    expect(Object.keys(samplingPayload('lmstudio', {}, off))).toEqual(['temperature', 'top_p', 'max_tokens', 'repeat_penalty'])
    expect(Object.keys(samplingPayload('openrouter', { openrouterReasoningEffort: 'low' }, on))).toEqual(['temperature', 'top_p', 'max_tokens', 'reasoning'])
    expect(Object.keys(samplingPayload('ollama', {}, off).options!)).toEqual(['temperature', 'top_p', 'num_predict'])
  })
})
