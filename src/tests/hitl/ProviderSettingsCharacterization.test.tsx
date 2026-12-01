/**
 * UI characterization (specs/provider-settings.md unit U3), pinned on the unmodified Model and Backend panels at
 * 3.4.120 with the golden fixture (spec section 4.6). These assertions are PORTED in U12 to the merged Provider panel
 * (same assertion, new selector); they are not deleted. MTPLX daemon gating and its restart prompt are pinned by
 * InferenceProviderSettingsPanel.test.tsx, which stays as is.
 *
 * Covers ModelSettingsPanel.tsx: mount load and clamp (165-222), LM Studio save payload (224-263), non-LMS save payload
 * (265-397), context input/slider/presets (455-543), max-tokens clamp and Unlimited (591-630), system prompt and
 * counter (654-685). InferenceProviderSettingsPanel.tsx: load (178-187), restart banner (198-201), Ollama Local/Cloud
 * toggle (431-477), key masking (479-505, 704-737), model control choice (507-548, 765-790), reasoning effort
 * (913-948), Save & Restart (361-367, 1021-1053).
 *
 * Only the preload API is mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import { ModelSettingsPanel } from '../../renderer/src/components/settings/ModelSettingsPanel'
import { InferenceProviderSettingsPanel } from '../../renderer/src/components/settings/InferenceProviderSettingsPanel'
import { ModelStoreProvider } from '../../renderer/src/store/ModelStore'
import type { BackendProvider } from '../../shared/types'
import {
  GOLDEN_SETTINGS, GOLDEN_MODEL_CONFIG, GOLDEN_SYSTEM_PROMPT, GOLDEN_OLLAMA_LOCAL_URL,
} from '../fixtures/providerSettings.golden'

const api = {
  getModelConfig: vi.fn(),
  getAvailableModels: vi.fn(),
  getBackendSettings: vi.fn(),
  reloadModel: vi.fn(),
  saveBackendSettings: vi.fn(),
  restartApp: vi.fn(),
  getOllamaModels: vi.fn(),
  getMtplxModels: vi.fn(),
  getOpenRouterModels: vi.fn(),
  getOpenRouterStats: vi.fn(),
  getMtplxDaemonState: vi.fn(),
  retryMtplxDaemon: vi.fn(),
  onMtplxDaemonStateChange: vi.fn(() => () => {}),
  openExternal: vi.fn(),
}
;(window as any).api = api

/** BackendSettings as SETTINGS_GET_BACKEND returns it for the golden fixture. */
function goldenBackend(provider: BackendProvider, over: Record<string, unknown> = {}) {
  return {
    provider,
    nvidiaApiKey: '', nvidiaModel: 'mistralai/mistral-medium-3.5-128b',
    ollamaApiKey: GOLDEN_SETTINGS.ollamaApiKey, ollamaModel: GOLDEN_SETTINGS.ollamaModel, ollamaBaseUrl: GOLDEN_SETTINGS.ollamaBaseUrl,
    openrouterApiKey: GOLDEN_SETTINGS.openrouterApiKey, openrouterModel: GOLDEN_SETTINGS.openrouterModel,
    openrouterReasoningEffort: GOLDEN_SETTINGS.openrouterReasoningEffort,
    mtplxBaseUrl: GOLDEN_SETTINGS.mtplxBaseUrl, mtplxModel: 'mtplx-qwen3-30b-a3b', mtplxBinaryPath: '', mtplxServeModel: '',
    ...over,
  }
}

const LMS_MODELS = [
  { id: 'qwen3.6-35b-a3b', displayName: 'Qwen3.6 35b A3b', state: 'loaded' },
  { id: 'gemma-4-26b', displayName: 'Gemma 4 26b', state: 'not-loaded' },
]

beforeEach(() => {
  vi.clearAllMocks()
  api.getModelConfig.mockResolvedValue({ ...GOLDEN_MODEL_CONFIG })
  api.getAvailableModels.mockResolvedValue(LMS_MODELS)
  api.getBackendSettings.mockResolvedValue(goldenBackend('lmstudio'))
  api.reloadModel.mockResolvedValue({ success: true, confirmedCtx: 262144 })
  api.saveBackendSettings.mockResolvedValue(undefined)
  api.restartApp.mockResolvedValue(undefined)
  api.getOllamaModels.mockResolvedValue({ models: [], error: null })
  api.getMtplxModels.mockResolvedValue({ models: [], error: null })
  api.getOpenRouterModels.mockResolvedValue({ models: [], modalities: {}, pricing: {}, error: null })
  api.getOpenRouterStats.mockResolvedValue({ credits: null, activity: null, error: null })
  api.getMtplxDaemonState.mockResolvedValue({ phase: 'ready', error: null, stderr: null })
})

afterEach(() => { cleanup(); vi.useRealTimers() })

const noWrites = () => {
  expect(api.reloadModel).not.toHaveBeenCalled()
  expect(api.saveBackendSettings).not.toHaveBeenCalled()
  expect(api.restartApp).not.toHaveBeenCalled()
}

async function renderModel(provider: BackendProvider = 'lmstudio') {
  api.getBackendSettings.mockResolvedValue(goldenBackend(provider))
  render(<ModelStoreProvider><ModelSettingsPanel /></ModelStoreProvider>)
  await waitFor(() => expect(ctxInput().value).toBe('262144'))
}

const ctxInput = () => screen.getAllByRole('spinbutton')[0] as HTMLInputElement
const maxInput = () => screen.getAllByRole('spinbutton')[1] as HTMLInputElement
const sliders = () => screen.getAllByRole('slider') as HTMLInputElement[] // [context, temperature, topP, repeatPenalty]
const sysPrompt = () => screen.getByPlaceholderText('You are a helpful assistant…') as HTMLTextAreaElement
const switchNear = (label: string) => screen.getByText(label).parentElement!.querySelector('[role="switch"]') as HTMLButtonElement
const preset = (label: string) => screen.getByRole('button', { name: label })
const isPresetOn = (label: string) => preset(label).className.includes('text-accent-400')

// ── Model panel: the golden fixture loads unchanged ─────────────────────────

describe('golden fixture loads into the Model panel with no write', () => {
  it('context 262144 with the 256K preset highlighted and "≈ 256K context"', async () => {
    await renderModel()
    expect(isPresetOn('256K')).toBe(true)
    expect(['4K', '8K', '16K', '32K', '64K', '128K', '512K'].some(isPresetOn)).toBe(false)
    expect(screen.getByText('≈ 256K context')).toBeTruthy()
    expect(sliders()[0].value).toBe('262144')
    noWrites()
  })

  it('temperature 0.70, Top P 0.95, repeat penalty 1.10', async () => {
    await renderModel()
    expect(screen.getByText('0.70')).toBeTruthy()
    expect(screen.getByText('0.95')).toBeTruthy()
    expect(screen.getByText('1.10')).toBeTruthy()
    expect(sliders().slice(1).map((s) => s.value)).toEqual(['0.7', '0.95', '1.1'])
    noWrites()
  })

  it('max output tokens 70144 kept and greyed while Unlimited is on', async () => {
    await renderModel()
    expect(maxInput().value).toBe('70144')
    expect(maxInput().disabled).toBe(true)
    expect(switchNear('Unlimited').getAttribute('aria-checked')).toBe('true')
    noWrites()
  })

  it('system prompt loads byte-for-byte with the counter "1398 / 6000"', async () => {
    await renderModel()
    expect(sysPrompt().value).toBe(GOLDEN_SYSTEM_PROMPT)
    expect(sysPrompt().value.length).toBe(1398)
    expect(screen.getByText('1398 / 6000')).toBeTruthy()
    noWrites()
  })

  it('LM Studio: GPU offload on and the model list as a select with "(loaded)"', async () => {
    await renderModel()
    expect(switchNear('GPU Offload').getAttribute('aria-checked')).toBe('true')
    const sel = screen.getByRole('combobox') as HTMLSelectElement
    expect(sel.value).toBe('qwen3.6-35b-a3b')
    expect(screen.getByRole('option', { name: 'qwen3.6-35b-a3b (loaded)' })).toBeTruthy()
    noWrites()
  })

  it('LM Studio with no model list shows the saved model as text, not a select', async () => {
    api.getAvailableModels.mockResolvedValue([])
    await renderModel()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText('qwen3.6-35b-a3b')).toBeTruthy()
  })

  it('a stored context outside 4096..524288 is clamped on display', async () => {
    api.getModelConfig.mockResolvedValue({ ...GOLDEN_MODEL_CONFIG, contextLength: 1_000_000 })
    api.getBackendSettings.mockResolvedValue(goldenBackend('lmstudio'))
    render(<ModelStoreProvider><ModelSettingsPanel /></ModelStoreProvider>)
    await waitFor(() => expect(ctxInput().value).toBe('524288'))
  })

  it('the Save button is disabled until something changes', async () => {
    await renderModel()
    expect((screen.getByRole('button', { name: /Reload Model/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

// ── Model panel: interactions ───────────────────────────────────────────────

describe('context, slider and preset interactions', () => {
  it('a preset sets the context and shows the pending-change hint', async () => {
    await renderModel()
    fireEvent.click(preset('32K'))
    expect(ctxInput().value).toBe('32768')
    expect(isPresetOn('32K')).toBe(true)
    expect(screen.getByText('Changed — reload to apply')).toBeTruthy()
  })

  it('typing a context below 4096 or above 524288 clamps', async () => {
    await renderModel()
    fireEvent.change(ctxInput(), { target: { value: '1000' } })
    expect(ctxInput().value).toBe('4096')
    fireEvent.change(ctxInput(), { target: { value: '9999999' } })
    expect(ctxInput().value).toBe('524288')
  })

  it('a slider change lands after the 50 ms debounce', async () => {
    await renderModel()
    vi.useFakeTimers()
    fireEvent.change(sliders()[1], { target: { value: '1.25' } })
    expect(sliders()[1].value).toBe('1.25') // the thumb moves at once
    expect(screen.queryByText('1.25')).toBeNull() // the value label follows the debounced draft
    await act(async () => { vi.advanceTimersByTime(60) })
    vi.useRealTimers()
    expect(screen.getByText('1.25')).toBeTruthy()
    expect(screen.getByText('Changed — reload to apply')).toBeTruthy()
  })

  it('max output tokens clamps to [512, context] once Unlimited is off', async () => {
    await renderModel()
    fireEvent.click(switchNear('Unlimited'))
    expect(maxInput().disabled).toBe(false)
    expect(maxInput().value).toBe('70144') // turning Unlimited off restores the stored value
    fireEvent.change(maxInput(), { target: { value: '100' } })
    expect(maxInput().value).toBe('512')
    fireEvent.change(maxInput(), { target: { value: '999999' } })
    expect(maxInput().value).toBe('262144')
  })

  it('the system prompt is capped at 6000 characters', async () => {
    await renderModel()
    fireEvent.change(sysPrompt(), { target: { value: 'y'.repeat(6100) } })
    expect(sysPrompt().value.length).toBe(6000)
    expect(screen.getByText('6000 / 6000')).toBeTruthy()
  })
})

// ── Model panel: what Save sends ────────────────────────────────────────────

describe('saving an unrelated field leaves every other fixture value as stored', () => {
  it('LM Studio: one reloadModel call carrying the full form, only temperature changed', async () => {
    await renderModel()
    vi.useFakeTimers()
    fireEvent.change(sliders()[1], { target: { value: '0.5' } })
    await act(async () => { vi.advanceTimersByTime(60) })
    vi.useRealTimers()
    fireEvent.click(screen.getByRole('button', { name: /Reload Model/ }))
    await waitFor(() => expect(api.reloadModel).toHaveBeenCalledTimes(1))
    expect(api.reloadModel.mock.calls[0][0]).toEqual({ ...GOLDEN_MODEL_CONFIG, temperature: 0.5 })
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
  })

  it.each([
    ['ollama', { ollamaModel: GOLDEN_SETTINGS.ollamaModel }],
    ['openrouter', { openrouterModel: GOLDEN_SETTINGS.openrouterModel }],
    ['mtplx', null],
  ] as const)('%s: saves the model through saveBackendSettings (where it does), then the params through reloadModel with gpuOffload false', async (p, backendPatch) => {
    await renderModel(p)
    fireEvent.change(sysPrompt(), { target: { value: GOLDEN_SYSTEM_PROMPT + '!' } })
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/ }))
    await waitFor(() => expect(api.reloadModel).toHaveBeenCalledTimes(1))
    if (backendPatch) expect(api.saveBackendSettings.mock.calls).toEqual([[backendPatch]])
    else expect(api.saveBackendSettings).not.toHaveBeenCalled()
    const { modelId: _m, ...rest } = api.reloadModel.mock.calls[0][0]
    expect(rest).toEqual({
      contextLength: 262144, temperature: 0.7, topP: 0.95, maxOutputTokens: 70144, repeatPenalty: 1.1,
      systemPrompt: GOLDEN_SYSTEM_PROMPT + '!', gpuOffload: false, unlimitedOutputTokens: true,
    })
    expect(api.restartApp).not.toHaveBeenCalled()
  })
})

// ── Backend panel ───────────────────────────────────────────────────────────

async function renderBackend(provider: BackendProvider, over: Record<string, unknown> = {}) {
  api.getBackendSettings.mockResolvedValue(goldenBackend(provider, over))
  render(<InferenceProviderSettingsPanel />)
  await screen.findByText('Inference Backend')
}

const providerButton = (name: string) => screen.getByRole('button', { name })
const isSegOn = (name: string) => providerButton(name).className.includes('text-red-400')

describe('golden fixture loads into the Backend panel with no write', () => {
  it('Ollama Cloud: URL, Cloud toggle derived from the URL, key masked, model kept', async () => {
    await renderBackend('ollama')
    expect((screen.getByPlaceholderText('https://ollama.com') as HTMLInputElement).value).toBe('https://ollama.com')
    expect(isSegOn('Cloud')).toBe(true)
    expect(isSegOn('Local')).toBe(false)
    const key = screen.getByPlaceholderText('ollama_…') as HTMLInputElement
    expect(key.type).toBe('password')
    expect(key.value).toBe(GOLDEN_SETTINGS.ollamaApiKey)
    // No model list: a text input holding the saved model.
    await waitFor(() => expect(api.getOllamaModels).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByPlaceholderText('e.g. qwen3:32b') as HTMLInputElement).value).toBe('gemma4:31b'))
    noWrites()
  })

  it('Ollama Local: the Local toggle is derived from the stored URL', async () => {
    await renderBackend('ollama', { ollamaBaseUrl: GOLDEN_OLLAMA_LOCAL_URL })
    expect(isSegOn('Local')).toBe(true)
    expect(isSegOn('Cloud')).toBe(false)
  })

  it('Ollama with a model list: a select holding the saved model', async () => {
    api.getOllamaModels.mockResolvedValue({ models: ['qwen3:32b', 'gemma4:31b'], error: null })
    await renderBackend('ollama')
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('gemma4:31b'))
  })

  it('a toggle click fills the URL and stays editable', async () => {
    await renderBackend('ollama')
    fireEvent.click(providerButton('Local'))
    const url = screen.getByPlaceholderText('https://ollama.com') as HTMLInputElement
    expect(url.value).toBe(GOLDEN_OLLAMA_LOCAL_URL)
    fireEvent.change(url, { target: { value: 'http://10.0.0.2:11434' } })
    expect(url.value).toBe('http://10.0.0.2:11434')
    expect(isSegOn('Local')).toBe(false)
    expect(isSegOn('Cloud')).toBe(false)
  })

  it('MTPLX: base URL http://localhost:8000', async () => {
    await renderBackend('mtplx')
    expect((screen.getByPlaceholderText('http://localhost:8000') as HTMLInputElement).value).toBe('http://localhost:8000')
    noWrites()
  })

  it('OpenRouter: key masked until the eye is clicked; slug as text with no list; reasoning Auto', async () => {
    await renderBackend('openrouter')
    const key = screen.getByPlaceholderText('sk-or-…') as HTMLInputElement
    expect(key.type).toBe('password')
    expect(key.value).toBe(GOLDEN_SETTINGS.openrouterApiKey)
    fireEvent.click(key.parentElement!.querySelector('button')!)
    expect(key.type).toBe('text')
    expect((screen.getByPlaceholderText('anthropic/claude-sonnet-4') as HTMLInputElement).value).toBe(GOLDEN_SETTINGS.openrouterModel)
    expect(providerButton('Auto').className).toContain('text-accent-300')
    noWrites()
  })

  it('OpenRouter with a model list: a select holding the saved slug', async () => {
    api.getOpenRouterModels.mockResolvedValue({ models: ['a/b', GOLDEN_SETTINGS.openrouterModel], modalities: {}, pricing: {}, error: null })
    await renderBackend('openrouter')
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe(GOLDEN_SETTINGS.openrouterModel))
  })

  it('no key is rendered as text anywhere by default', async () => {
    for (const p of ['ollama', 'openrouter'] as BackendProvider[]) {
      await renderBackend(p)
      expect(document.body.textContent).not.toContain(GOLDEN_SETTINGS.ollamaApiKey)
      expect(document.body.textContent).not.toContain(GOLDEN_SETTINGS.openrouterApiKey)
      cleanup()
    }
  })
})

describe('switching provider', () => {
  // F6: the panel keeps the boot provider in a module-level variable that an earlier mount sets. Render once with
  // LM Studio to set it (that first mount can show a stale banner), then test on a clean second mount.
  beforeEach(async () => {
    await renderBackend('lmstudio')
    cleanup()
  })

  it('shows the restart banner; switching back clears it and leaves Save disabled', async () => {
    await renderBackend('lmstudio')
    expect(screen.queryByText(/Restart required for backend change/)).toBeNull()
    fireEvent.click(providerButton('OpenRouter'))
    expect(screen.getByText('Restart required for backend change to take effect.')).toBeTruthy()
    fireEvent.click(providerButton('LM Studio'))
    expect(screen.queryByText(/Restart required for backend change/)).toBeNull()
    expect((screen.getByRole('button', { name: 'Save & Restart' }) as HTMLButtonElement).disabled).toBe(true)
    noWrites()
  })

  it('Save & Restart writes the whole backend form with the new provider, then restarts', async () => {
    await renderBackend('lmstudio')
    fireEvent.click(providerButton('OpenRouter'))
    await waitFor(() => expect(api.getOpenRouterModels).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Save & Restart' }))
    await waitFor(() => expect(api.restartApp).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls).toEqual([[goldenBackend('openrouter')]])
    expect(api.saveBackendSettings.mock.invocationCallOrder[0]).toBeLessThan(api.restartApp.mock.invocationCallOrder[0])
    expect(api.reloadModel).not.toHaveBeenCalled()
  })

  it('today any backend-field change (here the OpenRouter key) also goes through Save & Restart', async () => {
    await renderBackend('openrouter')
    fireEvent.change(screen.getByPlaceholderText('sk-or-…'), { target: { value: 'sk-or-new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Restart' }))
    await waitFor(() => expect(api.restartApp).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls[0][0].openrouterApiKey).toBe('sk-or-new')
  })
})
