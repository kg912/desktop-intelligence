// specs/provider-settings.md U6: restart / reload / instant classification. Each row cites the code that reads the
// field (the evidence); the per-request rows are also proven against the real request by
// src/main/services/__tests__/ChatService.perRequest.test.ts (endpoint, keys, model, sampling) and
// src/main/ipc/__tests__/chatSendPerRequest.test.ts (system prompt, model id from the renderer).
import { describe, it, expect } from 'vitest'
import { FIELD_CLASS, RESTART_REQUIRED_FIELDS, GENERATION_FIELDS, requiresRestart, reloadRequired, persistOnly, savePlan } from '../restartRequirements'

describe('FIELD_CLASS: one row per field, with its evidence', () => {
  it.each([
    // main/index.ts ~339: the daemon and poller for the saved provider are started once, at boot.
    ['backendProvider', 'restart'],
    // MTPLXDaemonManager.ts ~310 resolveMtplxPort(readSettings().mtplxBaseUrl) when the server is started (boot);
    // the poller (ModelConnectionManager.ts ~246) reads it per poll, but the server's port is fixed at boot.
    ['mtplxBaseUrl', 'restart'],
    // MTPLXDaemonManager: the binary and the served model pack are used when the daemon starts (boot).
    ['mtplxBinaryPath', 'restart'],
    ['mtplxServeModel', 'restart'],
    // NVIDIA is hidden and unverified: D2 default.
    ['nvidiaApiKey', 'restart'],
    ['nvidiaModel', 'restart'],
    // providerEndpoint.chatEndpoint / chatHeaders with the settings ChatService.send reads per turn (ChatService ~1520).
    ['ollamaBaseUrl', 'instant'],
    ['ollamaApiKey', 'instant'],
    ['openrouterApiKey', 'instant'],
    // The request model is ChatService.send's modelId = payload.model (handlers.ts ~328) = the renderer's
    // selectedModel. Instant ONLY because the Provider panel sets selectedModel on save (U10 test).
    ['ollamaModel', 'instant'],
    ['openrouterModel', 'instant'],
    ['mtplxModel', 'instant'],
    // ChatService.send per turn: appSettings.openrouterReasoningEffort → samplingPayload.
    ['openrouterReasoningEffort', 'instant'],
    // ChatService per request: readSettings() → samplingPayload (U1 "settings are read per request").
    ['temperature', 'instant'],
    ['topP', 'instant'],
    ['maxOutputTokens', 'instant'],
    ['unlimitedOutputTokens', 'instant'],
    ['repeatPenalty', 'instant'],
    // handlers.ts CHAT_SEND ~324 readSettings() per send, ~337 prepends settings.systemPrompt.
    ['systemPrompt', 'instant'],
    // ChatService.send per turn: agentRoundLimit(appSettings.agentMaxToolRounds), agentSpendCap(appSettings.agentTurnBudgetUsd)
    // (specs/agent-harness-reliability.md 5.6; proven per turn by faultHarness/agentLimits.test.ts).
    ['agentMaxToolRounds', 'instant'],
    ['agentTurnBudgetUsd', 'instant'],
    // `lms load` arguments (handlers.ts ~934 buildLmsLoadArgs; LMSDaemonManager at boot): reload on LM Studio.
    ['contextLength', 'reload'],
    ['gpuOffload', 'reload'],
    ['modelId', 'reload'],
    // specs/lms-load-controls.md 5: LMSModelLoader.ensureLoaded sends these from lmsLoadSettings[modelId] on a load;
    // LmsRuntime reads warmUp after each load (not a load argument).
    ['lmsKeepInMemory', 'reload'],
    ['lmsMmap', 'reload'],
    ['lmsLazyMode', 'reload'],
    // specs/lms-load-controls.md 5, "KV cache": buildLoadConfig sends them as the SDK's
    // llama*CacheQuantizationType / flashAttention.
    ['lmsCacheTypeK', 'reload'],
    ['lmsCacheTypeV', 'reload'],
    ['lmsFlashAttention', 'reload'],
    // specs/lms-mtp.md 4: sent as speculativeDraftMtp / speculativeDraftMaxTokens on a load.
    ['lmsSpeculativeMtp', 'reload'],
    ['lmsDraftMaxTokens', 'reload'],
    ['lmsTtlSeconds', 'reload'],
    ['lmsWarmUp', 'instant'],
  ] as const)('%s is %s', (field, cls) => {
    expect(FIELD_CLASS[field]).toBe(cls)
  })

  it('has no other rows, and RESTART_REQUIRED_FIELDS lists exactly the restart rows', () => {
    expect(Object.keys(FIELD_CLASS)).toHaveLength(34)
    expect([...RESTART_REQUIRED_FIELDS].sort()).toEqual(['backendProvider', 'mtplxBaseUrl', 'mtplxBinaryPath', 'mtplxServeModel', 'nvidiaApiKey', 'nvidiaModel'])
  })

  it('GENERATION_FIELDS is the settings:saveGeneration payload (spec 4.3)', () => {
    expect([...GENERATION_FIELDS]).toEqual(['temperature', 'topP', 'maxOutputTokens', 'unlimitedOutputTokens', 'repeatPenalty', 'systemPrompt', 'openrouterReasoningEffort', 'agentMaxToolRounds', 'agentTurnBudgetUsd'])
  })
})

const LMS = { backendProvider: 'lmstudio', contextLength: 262144, gpuOffload: true, modelId: 'qwen', temperature: 0.7, openrouterModel: 'a/b', mtplxBaseUrl: 'http://localhost:8000' }

describe('requiresRestart', () => {
  it('false with no change, or with only instant/reload changes', () => {
    expect(requiresRestart(LMS, { ...LMS })).toBe(false)
    expect(requiresRestart(LMS, { ...LMS, temperature: 1, contextLength: 4096, openrouterModel: 'c/d' })).toBe(false)
  })
  it('true for a provider switch or a boot-read field', () => {
    expect(requiresRestart(LMS, { ...LMS, backendProvider: 'mtplx' })).toBe(true)
    expect(requiresRestart(LMS, { ...LMS, mtplxBaseUrl: 'http://localhost:6000' })).toBe(true)
  })
  it('a field absent from both sides is not a change; unknown keys are ignored', () => {
    expect(requiresRestart({}, {})).toBe(false)
    expect(requiresRestart({ junk: 1 } as any, { junk: 2 } as any)).toBe(false)
  })
})

describe('reloadRequired (LM Studio only)', () => {
  it.each(['contextLength', 'gpuOffload', 'modelId'] as const)('%s change on LM Studio reloads', (f) => {
    const after = { ...LMS, [f]: f === 'gpuOffload' ? false : f === 'contextLength' ? 4096 : 'other' }
    expect(reloadRequired(LMS, after)).toBe(true)
  })
  it.each(['temperature', 'topP', 'repeatPenalty', 'systemPrompt', 'maxOutputTokens', 'unlimitedOutputTokens'] as const)('%s change does not reload', (f) => {
    expect(reloadRequired(LMS, { ...LMS, [f]: 99 })).toBe(false)
  })
  it('an unset provider is LM Studio', () => {
    const { backendProvider: _b, ...noProvider } = LMS
    expect(reloadRequired(noProvider, { ...noProvider, contextLength: 4096 })).toBe(true)
  })
  it('never on another running provider, and never when the save restarts anyway', () => {
    expect(reloadRequired({ ...LMS, backendProvider: 'ollama' }, { ...LMS, backendProvider: 'ollama', contextLength: 4096 })).toBe(false)
    expect(reloadRequired(LMS, { ...LMS, backendProvider: 'mtplx', contextLength: 4096 })).toBe(false)
  })
})

describe('persistOnly', () => {
  it('returns the changed generation fields only, values as given (0 kept)', () => {
    expect(persistOnly(LMS, { ...LMS, temperature: 0, contextLength: 4096, openrouterModel: 'x/y', systemPrompt: 's' }))
      .toEqual({ temperature: 0, systemPrompt: 's' })
  })
  it('empty when nothing in the generation set changed', () => {
    expect(persistOnly(LMS, { ...LMS, backendProvider: 'mtplx' })).toEqual({})
  })
})

describe('savePlan: exactly one path per field class (spec 4.3)', () => {
  const none = { generation: {}, backend: {}, load: {}, reloads: false, restart: false }
  it('nothing changed: nothing to do', () => {
    expect(savePlan(LMS, { ...LMS })).toEqual(none)
  })
  it('sampling only on LM Studio: persist only, no reload', () => {
    expect(savePlan(LMS, { ...LMS, temperature: 0.2 })).toEqual({ ...none, generation: { temperature: 0.2 } })
  })
  it('context on LM Studio: the load patch, and it reloads', () => {
    expect(savePlan(LMS, { ...LMS, contextLength: 4096 })).toEqual({ ...none, load: { contextLength: 4096 }, reloads: true })
  })
  it('context on another provider: the load patch (the reload IPC only persists there), no reload', () => {
    const o = { ...LMS, backendProvider: 'ollama' }
    expect(savePlan(o, { ...o, contextLength: 4096 })).toEqual({ ...none, load: { contextLength: 4096 } })
  })
  it('a backend-section instant field saves the backend without a restart', () => {
    expect(savePlan(LMS, { ...LMS, openrouterModel: 'c/d' })).toEqual({ ...none, backend: { openrouterModel: 'c/d' } })
  })
  it('provider switch plus sampling and context: all three patches, restart, no reload', () => {
    expect(savePlan(LMS, { ...LMS, backendProvider: 'mtplx', topP: 0.5, contextLength: 4096 }))
      .toEqual({ generation: { topP: 0.5 }, backend: { backendProvider: 'mtplx' }, load: { contextLength: 4096 }, reloads: false, restart: true })
  })
})
