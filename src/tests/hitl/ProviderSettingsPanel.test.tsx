/**
 * specs/provider-settings.md U10: the merged Provider panel against the approved mockup
 * (specs/designs/provider-settings-mockups.html). Every provider × running state, the pending state and exactly
 * what it locks, the Request preview from samplingPayload, the dimmed repeat-penalty row, the OpenRouter cap note,
 * Save routed per field class (spied preload calls), Discard, nothing saved before Save, and the golden fixture.
 * Only the preload API is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within, act } from '@testing-library/react'
import { ProviderSettingsPanel } from '../../renderer/src/components/settings/ProviderSettingsPanel'
import { ModelStoreProvider, useModelStore } from '../../renderer/src/store/ModelStore'
import { SAMPLING_SUPPORT, samplingPayload } from '../../shared/providerParams'
import type { BackendProvider, DaemonPhase } from '../../shared/types'
import { GOLDEN_SETTINGS, GOLDEN_MODEL_CONFIG, GOLDEN_SYSTEM_PROMPT, GOLDEN_OLLAMA_LOCAL_URL } from '../fixtures/providerSettings.golden'

const daemon = (phase: DaemonPhase, error: string | null = null) => ({ phase, error, stderr: null })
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
  onMtplxDaemonStateChange: vi.fn(() => () => {}),
  saveGenerationSettings: vi.fn(),
  saveBackendSettings: vi.fn(),
  reloadModel: vi.fn(),
  restartApp: vi.fn(),
  openExternal: vi.fn(),
}
;(window as any).api = api

const NAMES: Record<string, string> = { lmstudio: 'LM Studio', ollama: 'Ollama', mtplx: 'MTPLX', openrouter: 'OpenRouter' }
const PROVIDERS = ['lmstudio', 'ollama', 'mtplx', 'openrouter'] as const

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

let selected = ''
function SelectedModelProbe() {
  selected = useModelStore().selectedModel
  return null
}

async function renderPanel(active: BackendProvider, opts: { backend?: Record<string, unknown>; cfg?: Record<string, unknown> } = {}) {
  api.getBackendSettings.mockResolvedValue(backend(active, opts.backend))
  api.getModelConfig.mockResolvedValue({ ...GOLDEN_MODEL_CONFIG, ...opts.cfg })
  render(<ModelStoreProvider><ProviderSettingsPanel /><SelectedModelProbe /></ModelStoreProvider>)
  await screen.findByRole('heading', { name: 'Provider', level: 1 })
  await waitFor(() => expect((screen.getByLabelText('Context length') as HTMLInputElement).value).toBe(String(opts.cfg?.contextLength ?? 262144)))
}

const card = (p: string) => screen.getByRole('button', { name: new RegExp(`^${NAMES[p]}\\b`) })
const right = () => screen.getByRole('group', { name: 'Context and sampling' })
const preview = () => screen.getByRole('region', { name: 'Request preview' })
const previewRows = () => within(preview()).getAllByRole('term').map((t) => [t.textContent, t.nextElementSibling!.textContent])
const footer = () => screen.getByRole('contentinfo')
const noWrites = () => {
  for (const f of ['saveGenerationSettings', 'saveBackendSettings', 'reloadModel', 'restartApp'] as const) expect(api[f]).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  selected = ''
  api.getAvailableModels.mockResolvedValue([
    { id: 'qwen3.6-35b-a3b', displayName: 'q', state: 'loaded' },
    { id: 'gemma-4-26b', displayName: 'g', state: 'not-loaded' },
  ])
  api.getOllamaModels.mockResolvedValue({ models: [], error: null })
  api.getMtplxModels.mockResolvedValue({ models: ['mtplx-qwen3-30b-a3b'], error: null })
  api.getOpenRouterModels.mockResolvedValue({ models: [], modalities: {}, pricing: {}, error: null })
  api.getOpenRouterStats.mockResolvedValue({ credits: { total_credits: 10, total_usage: 4.03 }, activity: null, error: null })
  api.getDaemonState.mockResolvedValue(daemon('ready'))
  api.getMtplxDaemonState.mockResolvedValue(daemon('ready'))
  api.saveGenerationSettings.mockImplementation(async (p: unknown) => p)
  api.saveBackendSettings.mockResolvedValue(undefined)
  api.reloadModel.mockResolvedValue({ success: true, confirmedCtx: 4096 })
  api.restartApp.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

// ── Every provider running ───────────────────────────────────────────────────

describe.each(PROVIDERS)('%s running', (p) => {
  it('header, its card pill, no banner, Save settings disabled, no write', async () => {
    await renderPanel(p)
    expect(screen.getByText('Running now')).toBeTruthy()
    expect(card(p).getAttribute('aria-pressed')).toBe('true')
    expect(within(card(p)).getByText(p === 'openrouter' ? 'Connected' : 'Running')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    expect(right().getAttribute('aria-disabled')).toBe(null)
    expect((within(footer()).getByRole('button', { name: 'Save settings' }) as HTMLButtonElement).disabled).toBe(true)
    noWrites()
  })

  it('preview rows are exactly samplingPayload for the provider under SAMPLING_SUPPORT keys', async () => {
    await renderPanel(p)
    const sup = SAMPLING_SUPPORT[p]
    const sp = samplingPayload(p, GOLDEN_SETTINGS, { thinking: false }) as any
    const flat = p === 'ollama' ? sp.options : sp
    const rows: [string, string][] = [[sup.temperature, flat.temperature.toFixed(2)], [sup.topP, flat.top_p.toFixed(2)]]
    if (sup.repeatPenalty) rows.push([sup.repeatPenalty, flat.repeat_penalty.toFixed(2)])
    rows.push([sup.maxTokens, 'omitted · unlimited'])
    if (sup.reasoningEffort) rows.push([sup.reasoningEffort, 'omitted · auto'])
    expect(previewRows()).toEqual(rows)
  })

  it('repeat penalty is dimmed and labelled "Not sent to <provider>" exactly where it is never sent', async () => {
    await renderPanel(p)
    const row = screen.getByLabelText('Repeat penalty').closest('[data-param]')!
    if (SAMPLING_SUPPORT[p].repeatPenalty) {
      expect(row.getAttribute('data-off')).toBe(null)
      expect(screen.queryByText(/Not sent to/)).toBeNull()
    } else {
      expect(row.getAttribute('data-off')).toBe('true')
      expect(within(row as HTMLElement).getByText(`Not sent to ${NAMES[p]}`)).toBeTruthy()
    }
  })

  it('reasoning effort and the cap note only for OpenRouter', async () => {
    await renderPanel(p)
    expect(!!screen.queryByRole('radiogroup', { name: 'Reasoning effort' })).toBe(p === 'openrouter')
    expect(!!screen.queryByText('Capped at 32,768 for OpenRouter.')).toBe(p === 'openrouter')
  })
})

describe('per-provider connection and model', () => {
  it('LM Studio: daemon card, Active model select with (loaded), GPU offload, "Loaded" pill', async () => {
    await renderPanel('lmstudio')
    expect(screen.getByRole('heading', { name: 'LM Studio daemon' })).toBeTruthy()
    const sel = await screen.findByLabelText('Active model') as HTMLSelectElement
    expect(sel.value).toBe('qwen3.6-35b-a3b')
    expect(screen.getByRole('option', { name: 'qwen3.6-35b-a3b (loaded)' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'GPU offload' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('Changing it reloads the model.')).toBeTruthy()
  })

  it('LM Studio while its daemon starts: a starting message; on error the error and Retry', async () => {
    api.getDaemonState.mockResolvedValue(daemon('error', 'lms not found'))
    api.retryDaemon.mockResolvedValue(daemon('starting-server'))
    await renderPanel('lmstudio')
    expect(await screen.findByText('lms not found')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(api.retryDaemon).toHaveBeenCalled())
    expect(await screen.findByText('LM Studio is starting up…')).toBeTruthy()
  })

  it('Ollama: Cloud derived from the URL, key masked, model as text with no list', async () => {
    await renderPanel('ollama')
    expect(screen.getByRole('button', { name: 'Cloud' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://ollama.com')
    expect((screen.getByLabelText('API key') as HTMLInputElement).type).toBe('password')
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('gemma4:31b'))
    expect(screen.getByLabelText('Model').tagName).toBe('INPUT')
    expect(screen.getByText('Used to budget how much history is sent.')).toBeTruthy()
  })

  it('Ollama Local from a localhost URL; with a model list the model is a select', async () => {
    api.getOllamaModels.mockResolvedValue({ models: ['qwen3:32b', 'gemma4:31b'], error: null })
    await renderPanel('ollama', { backend: { ollamaBaseUrl: GOLDEN_OLLAMA_LOCAL_URL } })
    expect(screen.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(screen.getByLabelText('Model').tagName).toBe('SELECT'))
    expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('gemma4:31b')
  })

  it('MTPLX: base URL and server status, model select once ready, the "names it on the request" note', async () => {
    await renderPanel('mtplx')
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('http://localhost:8000')
    expect(screen.getByText('Server ready')).toBeTruthy()
    await waitFor(() => expect(screen.getByLabelText('Model').tagName).toBe('SELECT'))
    expect(screen.getByText(/configured in the MTPLX app itself/)).toBeTruthy()
  })

  it('OpenRouter: key masked until the eye, credits, slug as text, price tiles from the catalogue', async () => {
    api.getOpenRouterModels.mockResolvedValue({
      models: [GOLDEN_SETTINGS.openrouterModel], modalities: { [GOLDEN_SETTINGS.openrouterModel]: ['text', 'image'] },
      pricing: { [GOLDEN_SETTINGS.openrouterModel]: { prompt: 0.000000036, completion: 0.0000005, cacheRead: 0.00000001 } }, error: null,
    })
    await renderPanel('openrouter')
    const key = screen.getByLabelText('OpenRouter API key') as HTMLInputElement
    expect(key.type).toBe('password')
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }))
    expect(key.type).toBe('text')
    expect(await screen.findByText('$5.97')).toBeTruthy()
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe(GOLDEN_SETTINGS.openrouterModel))
    expect(screen.getByText('$0.03600')).toBeTruthy()
  })

  it('no API key text anywhere in the page by default, and never in the preview', async () => {
    for (const p of PROVIDERS) {
      await renderPanel(p)
      expect(document.body.textContent).not.toContain(GOLDEN_SETTINGS.ollamaApiKey)
      expect(document.body.textContent).not.toContain(GOLDEN_SETTINGS.openrouterApiKey)
      expect(preview().textContent).not.toMatch(/key|sk-or/i)
      cleanup()
    }
  })
})

// ── Golden fixture ───────────────────────────────────────────────────────────

describe('golden fixture loads unchanged (spec 4.6 test 1)', () => {
  it('context 262144 with 256K on, 0.70 / 0.95 / 1.10, 70144 greyed with Unlimited on, the prompt byte-for-byte', async () => {
    await renderPanel('lmstudio')
    expect(screen.getByRole('button', { name: '256K' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByRole('button', { pressed: true }).filter((b) => /K$/.test(b.textContent!)).map((b) => b.textContent)).toEqual(['256K'])
    expect(screen.getByText('≈ 256K context')).toBeTruthy()
    expect((screen.getByLabelText('Temperature') as HTMLInputElement).value).toBe('0.7')
    expect(screen.getAllByText('0.70').length).toBeGreaterThan(0)
    expect(screen.getAllByText('0.95').length).toBeGreaterThan(0)
    expect(screen.getAllByText('1.10').length).toBeGreaterThan(0)
    const max = screen.getByLabelText('Max output tokens') as HTMLInputElement
    expect([max.value, max.disabled]).toEqual(['70144', true])
    expect(screen.getByRole('switch', { name: 'Unlimited output' }).getAttribute('aria-checked')).toBe('true')
    const sp = screen.getByLabelText('System prompt') as HTMLTextAreaElement
    expect(sp.value).toBe(GOLDEN_SYSTEM_PROMPT)
    expect(screen.getByText('1398 / 6000')).toBeTruthy()
    noWrites()
  })
})

// ── Pending state ────────────────────────────────────────────────────────────

describe('pending provider switch (mockup states 5 and 6)', () => {
  it('banner, locked right column, restart card, footer Discard / Save & Restart; cards, connection and prompt stay live', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(card('mtplx'))
    expect(screen.getByRole('status').textContent).toContain('Restart required for the provider change to take effect.')
    expect(screen.getByRole('status').textContent).toContain('locked until the app restarts on MTPLX')
    expect(within(card('mtplx')).getByText('Restart')).toBeTruthy()
    expect(within(card('lmstudio')).getByText('Running')).toBeTruthy()
    expect(right().getAttribute('aria-disabled')).toBe('true')
    for (const l of ['Context length', 'Temperature', 'Top P', 'Repeat penalty']) expect((screen.getByLabelText(l) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText('Restart required to activate MTPLX. Available models appear here once it is running.')).toBeTruthy()
    expect(screen.getByText('Server stopped · starts on restart')).toBeTruthy()
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).disabled).toBe(false)
    expect((screen.getByLabelText('System prompt') as HTMLTextAreaElement).disabled).toBe(false)
    expect(footer().textContent).toContain('Switching from LM Studio to MTPLX. The app restarts to apply it.')
    expect(within(footer()).getByRole('button', { name: 'Discard' })).toBeTruthy()
    expect(within(footer()).getByRole('button', { name: 'Save & Restart' })).toBeTruthy()
    expect(api.getMtplxModels).not.toHaveBeenCalled()
    noWrites()
  })

  it('switching to LM Studio says the daemon starts on restart', async () => {
    await renderPanel('openrouter')
    fireEvent.click(card('lmstudio'))
    expect(screen.getByText('Restart required to start the LM Studio daemon. Installed models appear here once it is running.')).toBeTruthy()
    expect(screen.getByText('Stopped · starts on restart')).toBeTruthy()
  })

  it('Discard restores the loaded values exactly and writes nothing (spec 4.6 test 3)', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(card('ollama'))
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://x:1' } })
    fireEvent.click(within(footer()).getByRole('button', { name: 'Discard' }))
    expect(card('lmstudio').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(card('ollama'))
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://ollama.com')
    noWrites()
  })

  it('Save & Restart writes only the provider-section fields that changed, then restarts', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(card('openrouter'))
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save & Restart' }))
    await waitFor(() => expect(api.restartApp).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls).toEqual([[{ provider: 'openrouter' }]])
    expect(api.saveGenerationSettings).not.toHaveBeenCalled()
    expect(api.reloadModel).not.toHaveBeenCalled()
  })

  it('selecting the running provider again ends the pending state', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(card('mtplx'))
    fireEvent.click(card('lmstudio'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(right().getAttribute('aria-disabled')).toBe(null)
  })
})

// ── Save routing ─────────────────────────────────────────────────────────────

describe('Save routes each field class to its path; nothing is saved before Save', () => {
  it('temperature on LM Studio: saveGeneration only, no reload (D1)', async () => {
    await renderPanel('lmstudio')
    vi.useFakeTimers()
    fireEvent.change(screen.getByLabelText('Temperature'), { target: { value: '0.5' } })
    await act(async () => { vi.advanceTimersByTime(60) })
    vi.useRealTimers()
    noWrites()
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalledTimes(1))
    expect(api.saveGenerationSettings.mock.calls[0][0]).toEqual({ temperature: 0.5 })
    expect(api.reloadModel).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
  })

  it('a context preset on LM Studio: reloadModel with only the load arguments', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(screen.getByRole('button', { name: '32K' }))
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.reloadModel).toHaveBeenCalledTimes(1))
    expect(api.reloadModel.mock.calls[0][0]).toEqual({ modelId: 'qwen3.6-35b-a3b', contextLength: 32768, gpuOffload: true })
    expect(api.saveGenerationSettings).not.toHaveBeenCalled()
  })

  it('a new LM Studio model reloads and becomes the selected model', async () => {
    await renderPanel('lmstudio')
    fireEvent.change(await screen.findByLabelText('Active model'), { target: { value: 'gemma-4-26b' } })
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.reloadModel).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(selected).toBe('gemma-4-26b'))
  })

  it('the OpenRouter slug saves the backend without a restart and becomes the selected model (U6)', async () => {
    await renderPanel('openrouter')
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'anthropic/claude-sonnet-4' } })
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveBackendSettings).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls[0][0]).toEqual({ openrouterModel: 'anthropic/claude-sonnet-4' })
    expect(api.restartApp).not.toHaveBeenCalled()
    await waitFor(() => expect(selected).toBe('anthropic/claude-sonnet-4'))
  })

  it('reasoning effort on OpenRouter: saveGeneration; the preview shows it (thinking is on by default)', async () => {
    await renderPanel('openrouter')
    fireEvent.click(screen.getByRole('radio', { name: 'High' }))
    expect(previewRows().at(-1)).toEqual(['reasoning.effort', 'high'])
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveGenerationSettings.mock.calls).toEqual([[{ openrouterReasoningEffort: 'high' }]]))
  })

  it('the MTPLX base URL is restart-class even with MTPLX running: Save & Restart', async () => {
    await renderPanel('mtplx')
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://localhost:6000' } })
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save & Restart' }))
    await waitFor(() => expect(api.restartApp).toHaveBeenCalledTimes(1))
    expect(api.saveBackendSettings.mock.calls).toEqual([[{ mtplxBaseUrl: 'http://localhost:6000' }]])
  })

  it('saving an unrelated field leaves every other value as stored (spec 4.6 test 2)', async () => {
    await renderPanel('ollama')
    fireEvent.change(screen.getByLabelText('System prompt'), { target: { value: GOLDEN_SYSTEM_PROMPT + '!' } })
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveGenerationSettings.mock.calls).toEqual([[{ systemPrompt: GOLDEN_SYSTEM_PROMPT + '!' }]]))
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.reloadModel).not.toHaveBeenCalled()
  })

  it('after a save the button is disabled again (the saved values are the new baseline)', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(screen.getByRole('switch', { name: 'Unlimited output' }))
    const save = within(footer()).getByRole('button', { name: 'Save settings' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalled())
    await waitFor(() => expect((within(footer()).getByRole('button', { name: 'Save settings' }) as HTMLButtonElement).disabled).toBe(true))
  })
})

describe('sampling controls', () => {
  it('Unlimited off restores 70144 in the preview; OpenRouter shows the cap value', async () => {
    await renderPanel('openrouter')
    fireEvent.click(screen.getByRole('switch', { name: 'Unlimited output' }))
    expect(previewRows().find(([k]) => k === 'max_tokens')).toEqual(['max_tokens', '32768'])
  })

  it('max output tokens clamps to [512, context]; context clamps to 4096..524288', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(screen.getByRole('switch', { name: 'Unlimited output' }))
    const max = screen.getByLabelText('Max output tokens') as HTMLInputElement
    fireEvent.change(max, { target: { value: '100' } })
    expect(max.value).toBe('512')
    fireEvent.change(max, { target: { value: '999999' } })
    expect(max.value).toBe('262144')
    const ctx = screen.getByLabelText('Context length') as HTMLInputElement
    fireEvent.change(ctx, { target: { value: '1000' } })
    expect(ctx.value).toBe('4096')
  })

  it('the context slider is logarithmic: its value is log2 of the context', async () => {
    await renderPanel('lmstudio')
    const slider = screen.getByLabelText('Context length slider') as HTMLInputElement
    expect(Number(slider.value)).toBeCloseTo(18, 5)
    fireEvent.change(slider, { target: { value: '15' } })
    expect((screen.getByLabelText('Context length') as HTMLInputElement).value).toBe('32768')
  })

  it('the system prompt is capped at 6000 characters', async () => {
    await renderPanel('lmstudio')
    fireEvent.change(screen.getByLabelText('System prompt'), { target: { value: 'y'.repeat(6100) } })
    expect(screen.getByText('6000 / 6000')).toBeTruthy()
  })
})

// specs/agent-harness-reliability.md 5.6 (H5) and the mockup's Agent limits card: one value each for every provider,
// saved at once through settings:saveGeneration: no restart banner, no reload, no sampling change, enabled while a
// provider restart is pending.
describe('Agent limits card', () => {
  const limits = () => screen.getByRole('region', { name: 'Agent limits' })
  const rounds = () => within(limits()).getByLabelText('Tool rounds per turn') as HTMLInputElement
  const cap = () => within(limits()).getByLabelText('Spend cap per turn (USD)') as HTMLInputElement
  const slide = (v: number) => { fireEvent.change(rounds(), { target: { value: String(v) } }); fireEvent.mouseUp(rounds()) }

  it.each(PROVIDERS)('%s: shows the saved round limit, 100 by default', async (p) => {
    await renderPanel(p)
    expect(rounds().value).toBe('100')
    expect(within(limits()).getByText('100')).toBeTruthy()
  })

  it('agentMaxToolRounds: the far right is Unlimited, saved as null at once, with nothing else saved, reloaded or restarted', async () => {
    await renderPanel('lmstudio', { backend: { agentMaxToolRounds: 60 } })
    expect(rounds().value).toBe('60')
    slide(210)
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalledWith({ agentMaxToolRounds: null }))
    expect(within(limits()).getByText('Unlimited')).toBeTruthy()
    slide(150)
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenLastCalledWith({ agentMaxToolRounds: 150 }))
    expect(api.saveBackendSettings).not.toHaveBeenCalled()
    expect(api.reloadModel).not.toHaveBeenCalled()
    expect(api.restartApp).not.toHaveBeenCalled()
    expect(screen.queryByText('Restart required for the provider change to take effect.')).toBeNull()
    expect((screen.getByRole('button', { name: 'Save settings' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('agentTurnBudgetUsd: on OpenRouter a number is saved at once, empty saves no cap', async () => {
    await renderPanel('openrouter')
    expect(cap().placeholder).toBe('No cap')
    fireEvent.change(cap(), { target: { value: '0.5' } })
    fireEvent.blur(cap())
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalledWith({ agentTurnBudgetUsd: 0.5 }))
    fireEvent.change(cap(), { target: { value: '' } })
    fireEvent.blur(cap())
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenLastCalledWith({ agentTurnBudgetUsd: null }))
    expect(api.reloadModel).not.toHaveBeenCalled()
  })

  it.each(['lmstudio', 'ollama', 'mtplx'] as const)('%s: the spend cap is dimmed and labelled as not used', async (p) => {
    await renderPanel(p)
    expect(cap().disabled).toBe(true)
    expect(within(limits()).getByText(`Not used by ${NAMES[p]}`)).toBeTruthy()
  })

  it('stays enabled while a provider restart is pending', async () => {
    await renderPanel('lmstudio')
    fireEvent.click(card('openrouter'))
    expect(screen.getByRole('status').textContent).toContain('Restart required')
    expect(rounds().disabled).toBe(false)
    slide(40)
    await waitFor(() => expect(api.saveGenerationSettings).toHaveBeenCalledWith({ agentMaxToolRounds: 40 }))
    expect(api.restartApp).not.toHaveBeenCalled()
  })
})
