// specs/provider-settings.md U8 (and the routing U10 relies on): the LM Studio reload receives only the load
// arguments; sampling and the system prompt are persisted without a reload; one path per field class, persist-only
// first, restart last. Only the preload API is mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { runProviderSave } from '../providerSave'
import { GOLDEN_SETTINGS } from '../../../../tests/fixtures/providerSettings.golden'

const calls: string[] = []
const api = {
  saveGenerationSettings: vi.fn(async (p: unknown) => { calls.push('generation'); return p }),
  saveBackendSettings: vi.fn(async (_p: unknown) => { calls.push('backend') }),
  reloadModel: vi.fn(async (_p: unknown) => { calls.push('reload'); return { success: true, confirmedCtx: 4096 } }),
  restartApp: vi.fn(async () => { calls.push('restart') }),
  saveLmsModelSettings: vi.fn(async (_k: string, _s: unknown) => { calls.push('lms') }),
}

const LMS = { ...GOLDEN_SETTINGS, backendProvider: 'lmstudio', contextLength: 262144, gpuOffload: true, modelId: 'qwen3.6-35b-a3b' }

beforeEach(() => { vi.clearAllMocks(); calls.length = 0 })

describe('LM Studio reload receives only the load arguments', () => {
  it.each([
    ['contextLength', 4096],
    ['gpuOffload', false],
    ['modelId', 'gemma-4-26b'],
  ] as const)('%s change: one reloadModel with exactly modelId, contextLength, gpuOffload', async (f, v) => {
    const after = { ...LMS, [f]: v }
    const r = await runProviderSave(LMS, after, api)
    expect(api.reloadModel.mock.calls).toEqual([[{ modelId: after.modelId, contextLength: after.contextLength, gpuOffload: after.gpuOffload }]])
    expect(api.saveGenerationSettings).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
    expect(r.reload).toEqual({ success: true, confirmedCtx: 4096 })
    expect(r.reloaded).toBe(true)
  })

  it.each([
    ['temperature', 0.2],
    ['topP', 0.5],
    ['repeatPenalty', 1.3],
    ['systemPrompt', 'shorter'],
    ['maxOutputTokens', 2048],
    ['unlimitedOutputTokens', false],
    ['openrouterReasoningEffort', 'high'],
  ] as const)('%s change: persisted only, no reload, no restart', async (f, v) => {
    const r = await runProviderSave(LMS, { ...LMS, [f]: v }, api)
    expect(api.saveGenerationSettings.mock.calls).toEqual([[{ [f]: v }]])
    expect(api.reloadModel).not.toHaveBeenCalled()
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
    expect(r.reloaded).toBe(false)
  })

  it('sampling plus context: persist first, then one reload with the load arguments only', async () => {
    await runProviderSave(LMS, { ...LMS, temperature: 0.2, contextLength: 4096 }, api)
    expect(calls).toEqual(['generation', 'reload'])
    expect(api.reloadModel.mock.calls[0][0]).not.toHaveProperty('temperature')
  })
})

describe('other paths', () => {
  it('nothing changed: no call at all', async () => {
    await runProviderSave(LMS, { ...LMS }, api)
    expect(calls).toEqual([])
  })

  it('context on another provider still goes to reloadModel (which only persists there) and reports no reload', async () => {
    const o = { ...LMS, backendProvider: 'ollama' }
    const r = await runProviderSave(o, { ...o, contextLength: 4096 }, api)
    expect(calls).toEqual(['reload'])
    expect(r.reloaded).toBe(false)
  })

  it('a key or slug change saves the backend without a restart; the provider key is mapped to "provider"', async () => {
    await runProviderSave(LMS, { ...LMS, openrouterModel: 'a/b', ollamaApiKey: 'k' }, api)
    expect(api.saveBackendSettings.mock.calls).toEqual([[{ ollamaApiKey: 'k', openrouterModel: 'a/b' }]])
    expect(api.restartApp).not.toHaveBeenCalled()
  })

  it('provider switch: generation, then backend with only the changed fields, then restart', async () => {
    await runProviderSave(LMS, { ...LMS, backendProvider: 'mtplx', mtplxBaseUrl: 'http://localhost:6000', topP: 0.5 }, api)
    expect(calls).toEqual(['generation', 'backend', 'restart'])
    expect(api.saveBackendSettings.mock.calls).toEqual([[{ provider: 'mtplx', mtplxBaseUrl: 'http://localhost:6000' }]])
  })

  it('a failed save stops before anything heavier: no reload, no restart', async () => {
    api.saveGenerationSettings.mockRejectedValueOnce(new Error('disk full'))
    await expect(runProviderSave(LMS, { ...LMS, backendProvider: 'mtplx', temperature: 1 }, api)).rejects.toThrow('disk full')
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
  })
})

// specs/lms-load-controls.md 5: load settings are saved for the selected model, then one reload; warm-up alone saves.
describe('LM Studio load settings', () => {
  it.each([
    ['lmsKeepInMemory', false],
    ['lmsMmap', true],
    ['lmsLazyMode', 'on'],
    ['lmsCacheTypeK', 'q8_0'],
    ['lmsCacheTypeV', 'q4_0'],
    ['lmsFlashAttention', true],
    ['lmsSpeculativeMtp', true],
    ['lmsDraftMaxTokens', 2],
    ['lmsTtlSeconds', 900],
  ] as const)('%s: saved for the selected model, then one reload with the usual three arguments', async (f, v) => {
    const r = await runProviderSave(LMS, { ...LMS, [f]: v }, api)
    expect(calls).toEqual(['lms', 'reload'])
    expect(api.saveLmsModelSettings.mock.calls[0][0]).toBe('qwen3.6-35b-a3b')
    expect(api.reloadModel.mock.calls).toEqual([[{ modelId: LMS.modelId, contextLength: LMS.contextLength, gpuOffload: LMS.gpuOffload }]])
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(r.reloaded).toBe(true)
  })

  it('the saved object is the whole model entry, Default = absent', async () => {
    await runProviderSave(LMS, { ...LMS, lmsKeepInMemory: false, lmsMmap: true, lmsCacheTypeK: 'q8_0', lmsWarmUp: false }, api)
    expect(api.saveLmsModelSettings.mock.calls).toEqual([['qwen3.6-35b-a3b', { keepInMemory: false, mmap: true, cacheTypeK: 'q8_0', warmUp: false }]])
  })

  it('warm-up alone: saved, no reload, nothing sent to the backend', async () => {
    const r = await runProviderSave(LMS, { ...LMS, lmsWarmUp: false }, api)
    expect(calls).toEqual(['lms'])
    expect(r.reloaded).toBe(false)
  })
})
