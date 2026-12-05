/**
 * specs/provider-settings.md U12: the tests of the removed Model and Backend panels, ported to the merged Provider
 * panel. Same assertions, new selectors. Sources:
 *   [C]  ProviderSettingsCharacterization.test.tsx (U3, golden fixture)
 *   [M]  the removed Model tab panel's tests
 *   [B]  the removed Backend tab panel's tests (MTPLX gating and the empty-install block)
 * Where the spec deliberately changes behaviour the test says so with "D1:", "4.3:" or "U6:" and asserts the new
 * behaviour; the full mapping is in specs/research/provider-settings-goal-state.md (U12).
 * Only the preload API is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act, within } from '@testing-library/react'
import { ProviderSettingsPanel } from '../../renderer/src/components/settings/ProviderSettingsPanel'
import { ModelStoreProvider } from '../../renderer/src/store/ModelStore'
import type { BackendProvider, DaemonPhase, DaemonState } from '../../shared/types'
import { GOLDEN_SETTINGS, GOLDEN_MODEL_CONFIG, GOLDEN_SYSTEM_PROMPT, GOLDEN_OLLAMA_LOCAL_URL } from '../fixtures/providerSettings.golden'

const daemon = (phase: DaemonPhase, error: string | null = null): DaemonState => ({ phase, error, stderr: null })
let mtplxSub: ((s: DaemonState) => void) | null = null
const api = {
  getBackendSettings: vi.fn(),
  getModelConfig: vi.fn(),
  getAvailableModels: vi.fn(),
  getOllamaModels: vi.fn(),
  getMtplxModels: vi.fn(),
  getOpenRouterModels: vi.fn(),
  getOpenRouterStats: vi.fn(),
  getDaemonState: vi.fn(),
  retryDaemon: vi.fn(),
  onDaemonStateChange: vi.fn(() => () => {}),
  getMtplxDaemonState: vi.fn(),
  retryMtplxDaemon: vi.fn(),
  onMtplxDaemonStateChange: vi.fn((cb: (s: DaemonState) => void) => { mtplxSub = cb; return () => { mtplxSub = null } }),
  saveGenerationSettings: vi.fn(),
  saveBackendSettings: vi.fn(),
  reloadModel: vi.fn(),
  restartApp: vi.fn(),
  openExternal: vi.fn(),
}
;(window as any).api = api

function backend(provider: BackendProvider, over: Record<string, unknown> = {}) {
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

const NAMES: Record<string, string> = { lmstudio: 'LM Studio', ollama: 'Ollama', mtplx: 'MTPLX', openrouter: 'OpenRouter' }

async function renderPanel(active: BackendProvider, opts: { backend?: Record<string, unknown>; cfg?: Record<string, unknown>; select?: BackendProvider } = {}) {
  api.getBackendSettings.mockResolvedValue(backend(active, opts.backend))
  api.getModelConfig.mockResolvedValue({ ...GOLDEN_MODEL_CONFIG, ...opts.cfg })
  render(<ModelStoreProvider><ProviderSettingsPanel /></ModelStoreProvider>)
  await screen.findByRole('heading', { name: 'Provider', level: 1 })
  await waitFor(() => expect(ctxInput().value).not.toBe(''))
  if (opts.select) fireEvent.click(card(opts.select))
}

const card = (p: string) => screen.getByRole('button', { name: new RegExp(`^${NAMES[p]}\\b`) })
const ctxInput = () => screen.getByLabelText('Context length') as HTMLInputElement
const maxInput = () => screen.getByLabelText('Max output tokens') as HTMLInputElement
const slider = (l: string) => screen.getByLabelText(l) as HTMLInputElement
const sysPrompt = () => screen.getByLabelText('System prompt') as HTMLTextAreaElement
const preset = (l: string) => screen.getByRole('button', { name: l })
const isPresetOn = (l: string) => preset(l).getAttribute('aria-pressed') === 'true'
const saveSettings = () => screen.getByRole('button', { name: 'Save settings' }) as HTMLButtonElement
const saveRestart = () => screen.getByRole('button', { name: /Save & Restart/ }) as HTMLButtonElement
const noWrites = () => {
  for (const f of ['saveGenerationSettings', 'saveBackendSettings', 'reloadModel', 'restartApp'] as const) expect(api[f]).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  mtplxSub = null
  api.getAvailableModels.mockResolvedValue([
    { id: 'qwen3.6-35b-a3b', displayName: 'q', state: 'loaded' },
    { id: 'gemma-4-26b', displayName: 'g', state: 'not-loaded' },
  ])
  api.getOllamaModels.mockResolvedValue({ models: [], error: null })
  api.getMtplxModels.mockResolvedValue({ models: [], error: null })
  api.getOpenRouterModels.mockResolvedValue({ models: [], modalities: {}, pricing: {}, error: null })
  api.getOpenRouterStats.mockResolvedValue({ credits: null, activity: null, error: null })
  api.getDaemonState.mockResolvedValue(daemon('ready'))
  api.getMtplxDaemonState.mockResolvedValue(daemon('ready'))
  api.saveGenerationSettings.mockImplementation(async (p: unknown) => p)
  api.saveBackendSettings.mockResolvedValue(undefined)
  api.reloadModel.mockResolvedValue({ success: true, confirmedCtx: 262144 })
  api.restartApp.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

// ── [C] golden fixture loads with no write ──────────────────────────────────

describe('[C] golden fixture loads with no write', () => {
  it('context 262144 with the 256K preset highlighted and "≈ 256K context"', async () => {
    await renderPanel('lmstudio')
    expect(ctxInput().value).toBe('262144')
    expect(isPresetOn('256K')).toBe(true)
    expect(['4K', '8K', '16K', '32K', '64K', '128K', '512K'].some(isPresetOn)).toBe(false)
    expect(screen.getByText('≈ 256K context')).toBeTruthy()
    expect(Number(slider('Context length slider').value)).toBeCloseTo(Math.log2(262144), 5) // slider is log2 now
    noWrites()
  })

  it('temperature 0.70, Top P 0.95, repeat penalty 1.10', async () => {
    await renderPanel('lmstudio')
    expect(screen.getAllByText('0.70').length).toBeGreaterThan(0)
    expect(screen.getAllByText('0.95').length).toBeGreaterThan(0)
    expect(screen.getAllByText('1.10').length).toBeGreaterThan(0)
    expect(['Temperature', 'Top P', 'Repeat penalty'].map((l) => slider(l).value)).toEqual(['0.7', '0.95', '1.1'])
    noWrites()
  })

  it('max output tokens 70144 kept and greyed while Unlimited is on', async () => {
    await renderPanel('lmstudio')
    expect(maxInput().value).toBe('70144')
    expect(maxInput().disabled).toBe(true)
    expect(screen.getByRole('switch', { name: 'Unlimited output' }).getAttribute('aria-checked')).toBe('true')
    noWrites()
  })

  it('system prompt loads byte-for-byte with the counter "1398 / 6000"', async () => {
    await renderPanel('lmstudio')
    expect(sysPrompt().value).toBe(GOLDEN_SYSTEM_PROMPT)
    expect(sysPrompt().value.length).toBe(1398)
    expect(screen.getByText('1398 / 6000')).toBeTruthy()
    noWrites()
  })

  it('LM Studio: GPU offload on and the model list as a select with "(loaded)"', async () => {
    await renderPanel('lmstudio')
    expect(screen.getByRole('switch', { name: 'GPU offload' }).getAttribute('aria-checked')).toBe('true')
    const sel = await screen.findByLabelText('Active model') as HTMLSelectElement
    expect(sel.value).toBe('qwen3.6-35b-a3b')
    expect(screen.getByRole('option', { name: 'qwen3.6-35b-a3b (loaded)' })).toBeTruthy()
    noWrites()
  })

  it('LM Studio with no model list shows the saved model as text, not a select', async () => {
    api.getAvailableModels.mockResolvedValue([])
    await renderPanel('lmstudio')
    expect(screen.queryByRole('combobox', { name: 'Active model' })).toBeNull()
    expect(screen.getByText('qwen3.6-35b-a3b')).toBeTruthy()
  })

  it('a stored context outside 4096..524288 is clamped on display', async () => {
    await renderPanel('lmstudio', { cfg: { contextLength: 1_000_000 } })
    expect(ctxInput().value).toBe('524288')
  })

  it('the Save button is disabled until something changes', async () => {
    await renderPanel('lmstudio')
    expect(saveSettings().disabled).toBe(true)
  })
})

// ── [C] interactions ─────────────────────────────────────────────────────────

describe('[C] context, slider and preset interactions', () => {
  it('a preset sets the context and shows a pending change (the hint is now the enabled Save)', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(preset('32K'))
    expect(ctxInput().value).toBe('32768')
    expect(isPresetOn('32K')).toBe(true)
    expect(saveSettings().disabled).toBe(false)
  })

  it('typing a context below 4096 or above 524288 clamps', async () => {
    await renderPanel('lmstudio')
    fireEvent.change(ctxInput(), { target: { value: '1000' } })
    expect(ctxInput().value).toBe('4096')
    fireEvent.change(ctxInput(), { target: { value: '9999999' } })
    expect(ctxInput().value).toBe('524288')
  })

  it('a slider change lands after the 50 ms debounce', async () => {
    await renderPanel('lmstudio')
    vi.useFakeTimers()
    fireEvent.change(slider('Temperature'), { target: { value: '1.25' } })
    expect(slider('Temperature').value).toBe('1.25') // the thumb moves at once
    expect(screen.queryByText('1.25')).toBeNull() // the value label follows the debounced draft
    await act(async () => { vi.advanceTimersByTime(60) })
    vi.useRealTimers()
    expect(screen.getAllByText('1.25').length).toBeGreaterThan(0)
    expect(saveSettings().disabled).toBe(false)
  })

  it('max output tokens clamps to [512, context] once Unlimited is off', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(screen.getByRole('switch', { name: 'Unlimited output' }))
    expect(maxInput().disabled).toBe(false)
    expect(maxInput().value).toBe('70144')
    fireEvent.change(maxInput(), { target: { value: '100' } })
    expect(maxInput().value).toBe('512')
    fireEvent.change(maxInput(), { target: { value: '999999' } })
    expect(maxInput().value).toBe('262144')
  })

  it('the system prompt is capped at 6000 characters', async () => {
    await renderPanel('lmstudio')
    fireEvent.change(sysPrompt(), { target: { value: 'y'.repeat(6100) } })
    expect(sysPrompt().value.length).toBe(6000)
    expect(screen.getByText('6000 / 6000')).toBeTruthy()
  })
})

// ── [C] what Save sends ──────────────────────────────────────────────────────

describe('[C] saving an unrelated field leaves every other fixture value as stored', () => {
  it('LM Studio, temperature only. D1: persisted alone (was: one reloadModel with the full form); no reload, no backend save, no restart', async () => {
    await renderPanel('lmstudio')
    vi.useFakeTimers()
    fireEvent.change(slider('Temperature'), { target: { value: '0.5' } })
    await act(async () => { vi.advanceTimersByTime(60) })
    vi.useRealTimers()
    fireEvent.click(saveSettings())
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalledTimes(1))
    expect(api.saveGenerationSettings.mock.calls[0][0]).toEqual({ temperature: 0.5 })
    expect(api.reloadModel).not.toHaveBeenCalled()
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
  })

  it.each(['ollama', 'openrouter', 'mtplx'] as const)('%s, system prompt only. 4.3: persisted alone (was: the unchanged model via saveBackendSettings plus every param via reloadModel)', async (p) => {
    await renderPanel(p)
    fireEvent.change(sysPrompt(), { target: { value: GOLDEN_SYSTEM_PROMPT + '!' } })
    fireEvent.click(saveSettings())
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalledTimes(1))
    expect(api.saveGenerationSettings.mock.calls[0][0]).toEqual({ systemPrompt: GOLDEN_SYSTEM_PROMPT + '!' })
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.reloadModel).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
  })
})

// ── [C] connection fields ────────────────────────────────────────────────────

describe('[C] golden fixture in the connection fields, no write', () => {
  it('Ollama Cloud: URL, Cloud toggle derived from the URL, key masked, model kept', async () => {
    await renderPanel('ollama')
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://ollama.com')
    expect(screen.getByRole('button', { name: 'Cloud' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('false')
    const key = screen.getByLabelText('API key') as HTMLInputElement
    expect(key.type).toBe('password')
    expect(key.value).toBe(GOLDEN_SETTINGS.ollamaApiKey)
    await waitFor(() => expect(api.getOllamaModels).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('gemma4:31b'))
    expect(screen.getByLabelText('Model').tagName).toBe('INPUT')
    noWrites()
  })

  it('Ollama Local: the Local toggle is derived from the stored URL', async () => {
    await renderPanel('ollama', { backend: { ollamaBaseUrl: GOLDEN_OLLAMA_LOCAL_URL } })
    expect(screen.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Cloud' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('Ollama with a model list: a select holding the saved model', async () => {
    api.getOllamaModels.mockResolvedValue({ models: ['qwen3:32b', 'gemma4:31b'], error: null })
    await renderPanel('ollama')
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('gemma4:31b'))
    expect(screen.getByLabelText('Model').tagName).toBe('SELECT')
  })

  it('a toggle click fills the URL and stays editable', async () => {
    await renderPanel('ollama')
    fireEvent.click(screen.getByRole('button', { name: 'Local' }))
    const url = screen.getByLabelText('Base URL') as HTMLInputElement
    expect(url.value).toBe(GOLDEN_OLLAMA_LOCAL_URL)
    fireEvent.change(url, { target: { value: 'http://10.0.0.2:11434' } })
    expect(url.value).toBe('http://10.0.0.2:11434')
    expect(screen.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('button', { name: 'Cloud' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('MTPLX: base URL http://localhost:8000', async () => {
    await renderPanel('mtplx')
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('http://localhost:8000')
    noWrites()
  })

  it('OpenRouter: key masked until the eye is clicked; slug as text with no list; reasoning Auto', async () => {
    await renderPanel('openrouter')
    const key = screen.getByLabelText('OpenRouter API key') as HTMLInputElement
    expect(key.type).toBe('password')
    expect(key.value).toBe(GOLDEN_SETTINGS.openrouterApiKey)
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }))
    expect(key.type).toBe('text')
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe(GOLDEN_SETTINGS.openrouterModel)
    expect(screen.getByRole('radio', { name: 'Auto' }).getAttribute('aria-checked')).toBe('true')
    noWrites()
  })

  it('OpenRouter with a model list: a select holding the saved slug', async () => {
    api.getOpenRouterModels.mockResolvedValue({ models: ['a/b', GOLDEN_SETTINGS.openrouterModel], modalities: {}, pricing: {}, error: null })
    await renderPanel('openrouter')
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe(GOLDEN_SETTINGS.openrouterModel))
  })

  it('no key is rendered as text anywhere by default', async () => {
    for (const p of ['ollama', 'openrouter'] as BackendProvider[]) {
      await renderPanel(p)
      expect(document.body.textContent).not.toContain(GOLDEN_SETTINGS.ollamaApiKey)
      expect(document.body.textContent).not.toContain(GOLDEN_SETTINGS.openrouterApiKey)
      cleanup()
    }
  })
})

// ── [C] switching provider ───────────────────────────────────────────────────

describe('[C] switching provider', () => {
  it('shows the restart banner; switching back clears it and leaves Save disabled', async () => {
    await renderPanel('lmstudio')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(card('openrouter'))
    expect(screen.getByRole('status').textContent).toContain('Restart required for the provider change to take effect.')
    fireEvent.click(card('lmstudio'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(saveSettings().disabled).toBe(true)
    noWrites()
  })

  it('Save & Restart writes, then restarts. 4.3: only the changed provider-section fields (was: the whole backend form)', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(card('openrouter'))
    fireEvent.click(saveRestart())
    await waitFor(() => expect(api.restartApp).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls).toEqual([[{ provider: 'openrouter' }]])
    expect(api.saveBackendSettings.mock.invocationCallOrder[0]).toBeLessThan(api.restartApp.mock.invocationCallOrder[0])
    expect(api.reloadModel).not.toHaveBeenCalled()
  })

  it('U6: a backend-field change (the OpenRouter key) saves without a restart (was: Save & Restart)', async () => {
    await renderPanel('openrouter')
    fireEvent.change(screen.getByLabelText('OpenRouter API key'), { target: { value: 'sk-or-new' } })
    fireEvent.click(saveSettings())
    await waitFor(() => expect(api.saveBackendSettings).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls[0][0]).toEqual({ openrouterApiKey: 'sk-or-new' })
    expect(api.restartApp).not.toHaveBeenCalled()
  })
})

// ── [M] LM-Studio-only sections ──────────────────────────────────────────────

describe('[M] LM Studio layout', () => {
  it('shows Active model, GPU offload and the reload note', async () => {
    await renderPanel('lmstudio')
    expect(await screen.findByLabelText('Active model')).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'GPU offload' })).toBeTruthy()
    // specs/lms-load-controls.md mockup footer: load settings reload too.
    expect(screen.getByText(/GPU offload or load settings reloads the model/)).toBeTruthy()
  })
})

describe('[M] LM-Studio-specific sections are hidden for other providers', () => {
  for (const p of ['ollama', 'mtplx', 'openrouter', 'nvidia'] as BackendProvider[]) {
    it(`"${p}": no Active model, no "—" empty state, no GPU offload, no reload note, Save settings offered`, async () => {
      await renderPanel(p)
      expect(screen.queryByLabelText('Active model')).toBeNull()
      expect(screen.queryByText('—')).toBeNull()
      expect(screen.queryByRole('switch', { name: 'GPU offload' })).toBeNull()
      expect(screen.queryByText(/reloads the model/)).toBeNull()
      expect(saveSettings()).toBeTruthy()
    })
  }
})

describe('[M] the generation parameters stay for every provider', () => {
  for (const p of ['lmstudio', 'ollama', 'mtplx', 'openrouter', 'nvidia'] as BackendProvider[]) {
    it(`keeps all six parameter controls for "${p}"`, async () => {
      await renderPanel(p)
      for (const l of ['Context length', 'Temperature', 'Top P', 'Max output tokens', 'Repeat penalty', 'System prompt']) expect(screen.getByLabelText(l)).toBeTruthy()
    })
  }
})

describe('[M] MTPLX model selection is in this tab now (was: a pointer to Backend Settings)', () => {
  it('MTPLX shows its Model control and the note on where the loaded model is set', async () => {
    api.getMtplxModels.mockResolvedValue({ models: ['mtplx-qwen3-30b-a3b'], error: null })
    await renderPanel('mtplx')
    await waitFor(() => expect(screen.getByLabelText('Model')).toBeTruthy())
    expect(screen.getByText(/configured in the MTPLX app itself/)).toBeTruthy()
  })

  it('no other provider shows that note', async () => {
    for (const p of ['lmstudio', 'ollama', 'openrouter'] as BackendProvider[]) {
      await renderPanel(p)
      expect(screen.queryByText(/configured in the MTPLX app itself/)).toBeNull()
      cleanup()
    }
  })
})

// ── [B] MTPLX gating ─────────────────────────────────────────────────────────

describe('[B] MTPLX model fetch gating', () => {
  it('does not fetch models when MTPLX is only the pending form selection', async () => {
    await renderPanel('lmstudio', { select: 'mtplx' })
    await screen.findByText(/Restart required to activate MTPLX\./)
    expect(api.getMtplxModels).not.toHaveBeenCalled()
  })

  it.each(['starting-server', 'preflight'] as DaemonPhase[])('does not fetch models while the daemon is in %s', async (phase) => {
    api.getMtplxDaemonState.mockResolvedValue(daemon(phase))
    await renderPanel('mtplx')
    await screen.findByText('MTPLX is starting up…')
    expect(api.getMtplxModels).not.toHaveBeenCalled()
  })

  it('does not fetch models when the daemon errored', async () => {
    api.getMtplxDaemonState.mockResolvedValue(daemon('error', 'mtplx serve exited with code 1.'))
    await renderPanel('mtplx')
    await screen.findByText('mtplx serve exited with code 1.')
    expect(api.getMtplxModels).not.toHaveBeenCalled()
  })

  it('fetches once MTPLX is the active backend and the daemon is ready', async () => {
    api.getMtplxModels.mockResolvedValue({ models: ['Qwen3-30B-A3B-MLX-4bit'], error: null })
    await renderPanel('mtplx')
    await waitFor(() => expect(api.getMtplxModels).toHaveBeenCalledWith('http://localhost:8000'))
  })

  it('never shows the old "Could not fetch models" dead-end before the daemon is ready', async () => {
    api.getMtplxDaemonState.mockResolvedValue(daemon('starting-server'))
    api.getMtplxModels.mockResolvedValue({ models: [], error: 'fetch failed' })
    await renderPanel('mtplx')
    await screen.findByText('MTPLX is starting up…')
    expect(screen.queryByText(/Could not fetch models/)).toBeNull()
  })
})

describe('[B] MTPLX Model field states', () => {
  it('shows the restart prompt when the provider is selected but not yet active; no model input', async () => {
    await renderPanel('lmstudio', { select: 'mtplx' })
    await screen.findByText(/Restart required to activate MTPLX\./)
    expect(screen.queryByPlaceholderText(/Qwen3-30B/)).toBeNull()
  })

  it('shows a starting-up message with no error text during a cold boot', async () => {
    api.getMtplxDaemonState.mockResolvedValue(daemon('preflight'))
    await renderPanel('mtplx')
    await screen.findByText('MTPLX is starting up…')
    expect(screen.queryByText(/Could not fetch/)).toBeNull()
  })

  it('shows the real daemon error and a Retry button when the daemon failed', async () => {
    api.getMtplxDaemonState.mockResolvedValue(daemon('error', 'MTPLX server did not become reachable after `mtplx serve`.'))
    await renderPanel('mtplx')
    await screen.findByText('MTPLX server did not become reachable after `mtplx serve`.')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('Retry wires to retryMtplxDaemon()', async () => {
    api.getMtplxDaemonState.mockResolvedValue(daemon('error', 'boom'))
    api.retryMtplxDaemon.mockResolvedValue(daemon('starting-server'))
    await renderPanel('mtplx')
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(api.retryMtplxDaemon).toHaveBeenCalled())
  })

  it('follows a live daemon transition from starting-server to ready', async () => {
    api.getMtplxDaemonState.mockResolvedValue(daemon('starting-server'))
    api.getMtplxModels.mockResolvedValue({ models: ['Qwen3-30B-A3B-MLX-4bit'], error: null })
    await renderPanel('mtplx')
    await screen.findByText('MTPLX is starting up…')
    expect(mtplxSub).toBeTruthy()
    act(() => mtplxSub!(daemon('ready')))
    await waitFor(() => expect(api.getMtplxModels).toHaveBeenCalled())
    expect(screen.queryByText('MTPLX is starting up…')).toBeNull()
  })

  it('subscribes to daemon state changes on mount', async () => {
    await renderPanel('mtplx')
    expect(api.onMtplxDaemonStateChange).toHaveBeenCalled()
  })
})

describe('[B] Save blocking on an empty MTPLX install', () => {
  it('blocks when a successful fetch returns zero models', async () => {
    await renderPanel('mtplx', { select: 'lmstudio' })
    fireEvent.click(card('mtplx'))
    await waitFor(() => expect(api.getMtplxModels).toHaveBeenCalled())
    await waitFor(() => expect(screen.getAllByText(/MTPLX has no models installed/).length).toBeGreaterThan(0))
  })

  it('does NOT block on a fetch failure: unverified is not the same as empty', async () => {
    api.getMtplxModels.mockResolvedValue({ models: [], error: 'fetch failed' })
    await renderPanel('mtplx', { select: 'lmstudio' })
    fireEvent.click(card('mtplx'))
    await waitFor(() => expect(api.getMtplxModels).toHaveBeenCalled())
    expect(screen.queryByText(/MTPLX has no models installed/)).toBeNull()
  })

  it('leaves Save enabled for a non-MTPLX provider even if MTPLX is empty', async () => {
    await renderPanel('mtplx', { select: 'openrouter' })
    await waitFor(() => expect(saveRestart().disabled).toBe(false))
  })

  it('keeps Save disabled when nothing has changed', async () => {
    api.getMtplxModels.mockResolvedValue({ models: ['m1'], error: null })
    await renderPanel('mtplx', { backend: { mtplxModel: 'm1' } })
    await waitFor(() => expect(api.getMtplxModels).toHaveBeenCalled())
    expect(saveSettings().disabled).toBe(true)
  })

  it('auto-selecting a model does enable Save: no saved model means a pending change', async () => {
    api.getMtplxModels.mockResolvedValue({ models: ['m1'], error: null })
    await renderPanel('mtplx', { backend: { mtplxModel: '' } })
    await waitFor(() => expect(saveSettings().disabled).toBe(false))
  })
})

describe('[B] auto-select first model', () => {
  it('selects the first returned model when none is saved', async () => {
    api.getMtplxModels.mockResolvedValue({ models: ['Qwen3-30B-A3B-MLX-4bit', 'Qwen3-8B-MLX-8bit'], error: null })
    await renderPanel('mtplx', { backend: { mtplxModel: '' } })
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('Qwen3-30B-A3B-MLX-4bit'))
  })

  it('does not override an already-saved model', async () => {
    api.getMtplxModels.mockResolvedValue({ models: ['Qwen3-30B-A3B-MLX-4bit', 'Qwen3-8B-MLX-8bit'], error: null })
    await renderPanel('mtplx', { backend: { mtplxModel: 'Qwen3-8B-MLX-8bit' } })
    await waitFor(() => expect(api.getMtplxModels).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByLabelText('Model').tagName).toBe('SELECT'))
    expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('Qwen3-8B-MLX-8bit')
  })
})

describe('[B] provider list', () => {
  it('offers only the selectable providers; NVIDIA Build appears nowhere, not even in the help text', async () => {
    await renderPanel('lmstudio')
    for (const p of ['lmstudio', 'ollama', 'mtplx', 'openrouter']) expect(card(p)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /NVIDIA/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/nvidia/i)
  })

  it('a stored hidden provider (an old settings file) shows no NVIDIA fields, only a pointer to pick another', async () => {
    await renderPanel('nvidia')
    expect(screen.getByText('NVIDIA Build is no longer available. Choose another provider above.')).toBeTruthy()
    expect(screen.queryByLabelText(/^(API key|OpenRouter API key)$/)).toBeNull()
    expect(within(screen.getByRole('contentinfo')).getByRole('button', { name: 'Save settings' })).toBeTruthy()
  })
})
