/**
 * specs/lms-load-controls.md 5 and 8 (UI): Settings → Provider's Memory and loading section by format, the
 * file-based recommendation and its Apply button, the Active model pill, the save path; the chat dock's queued
 * message, Cancel, failed load and Retry (mockup specs/designs/lms-load-controls-mockups.html). Only the preload API
 * is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within, act, renderHook } from '@testing-library/react'
import { ProviderSettingsPanel } from '../../renderer/src/components/settings/ProviderSettingsPanel'
import { ModelStoreProvider } from '../../renderer/src/store/ModelStore'
import { LmsLoadDock } from '../../renderer/src/components/chat/LmsLoadDock'
import { useQueuedSend } from '../../renderer/src/hooks/useQueuedSend'
import { COMPOSE_EVENT } from '../../renderer/src/lib/skillTestDraft'
import type { LmsLoadState } from '../../shared/lmsLoad'
import { GOLDEN_SETTINGS, GOLDEN_MODEL_CONFIG } from '../fixtures/providerSettings.golden'

const KEY = 'qwen3.6-35b-a3b'
let loadListener: ((s: LmsLoadState) => void) | null = null
const api = {
  getBackendSettings: vi.fn(),
  getModelConfig: vi.fn(),
  getAvailableModels: vi.fn(),
  getDaemonState: vi.fn(),
  retryDaemon: vi.fn(),
  onDaemonStateChange: vi.fn(() => () => {}),
  getMtplxDaemonState: vi.fn(),
  retryMtplxDaemon: vi.fn(),
  onMtplxDaemonStateChange: vi.fn(() => () => {}),
  getMtplxModels: vi.fn(),
  saveGenerationSettings: vi.fn(),
  saveBackendSettings: vi.fn(),
  reloadModel: vi.fn(),
  restartApp: vi.fn(),
  openExternal: vi.fn(),
  getLmsLoadState: vi.fn(),
  onLmsLoadStateChange: vi.fn((cb: (s: LmsLoadState) => void) => { loadListener = cb; return () => { loadListener = null } }),
  getLmsModelInfo: vi.fn(),
  saveLmsModelSettings: vi.fn(),
  ensureLmsReady: vi.fn(),
}
;(window as any).api = api

const state = (phase: LmsLoadState['phase'], over: Partial<LmsLoadState> = {}): LmsLoadState => ({ phase, model: KEY, progress: null, error: null, ...over })

async function renderPanel(info: { format: 'gguf' | 'mlx' | null; tableBytes: number | null; mtpHead?: boolean }, cfg: Record<string, unknown> = {}) {
  api.getModelConfig.mockResolvedValue({ ...GOLDEN_MODEL_CONFIG, modelId: KEY, ...cfg })
  api.getLmsModelInfo.mockResolvedValue(info)
  render(<ModelStoreProvider><ProviderSettingsPanel /></ModelStoreProvider>)
  await screen.findByRole('heading', { name: 'Provider', level: 1 })
  return screen.findByRole('region', { name: 'Memory and loading' })
}
const pressed = (group: string) => within(screen.getByRole('group', { name: group })).getAllByRole('button').find((b) => b.getAttribute('aria-pressed') === 'true')!.textContent

beforeEach(() => {
  vi.clearAllMocks()
  api.getBackendSettings.mockResolvedValue({ provider: 'lmstudio', ...GOLDEN_SETTINGS })
  api.getAvailableModels.mockResolvedValue([{ id: KEY, displayName: 'q', state: 'loaded' }, { id: 'other/mlx', displayName: 'm', state: 'not-loaded' }])
  api.getDaemonState.mockResolvedValue({ phase: 'ready', error: null, stderr: null })
  api.getMtplxDaemonState.mockResolvedValue({ phase: 'idle', error: null, stderr: null })
  api.getLmsLoadState.mockResolvedValue(state('loaded'))
  api.saveLmsModelSettings.mockResolvedValue({})
  api.reloadModel.mockResolvedValue({ success: true, confirmedCtx: 262144 })
})
afterEach(cleanup)

describe('Memory and loading: controls by format', () => {
  it('GGUF: Keep model in memory, Memory map, On-disk tables (all Default), cache types, Unload when idle Never, Warm up on', async () => {
    const sec = await renderPanel({ format: 'gguf', tableBytes: null })
    await within(sec).findByText('GGUF')
    expect(pressed('Keep model in memory')).toBe('Default')
    expect(pressed('Memory map')).toBe('Default')
    expect(pressed('On-disk tables')).toBe('Default')
    expect((screen.getByLabelText('K cache type') as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText('V cache type') as HTMLSelectElement).value).toBe('')
    expect(pressed('Flash Attention')).toBe('Default')
    expect((screen.getByLabelText('Unload when idle') as HTMLSelectElement).value).toBe('')
    expect(screen.getByRole('switch', { name: 'Warm up after loading' }).getAttribute('aria-checked')).toBe('true')
    expect(within(sec).queryByText('Recommended for this model')).toBeNull()
  })

  it('MLX: only Unload when idle and Warm up, with the GGUF-only note', async () => {
    const sec = await renderPanel({ format: 'mlx', tableBytes: null })
    await within(sec).findByText('MLX')
    expect(screen.queryByRole('group', { name: 'Keep model in memory' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Memory map' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'On-disk tables' })).toBeNull()
    expect(screen.queryByLabelText('K cache type')).toBeNull()
    expect(screen.queryByLabelText('V cache type')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Flash Attention' })).toBeNull()
    expect(screen.getByLabelText('Unload when idle')).toBeTruthy()
    expect(within(sec).getByText(/apply to GGUF models only/)).toBeTruthy()
  })

  it('saved settings show for the selected model only (per-model)', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null }, { lmsLoadSettings: { [KEY]: { keepInMemory: false, ttlSeconds: 900 }, 'other/mlx': { mmap: false } } })
    await waitFor(() => expect(pressed('Keep model in memory')).toBe('Off'))
    expect(pressed('Memory map')).toBe('Default')
    expect((screen.getByLabelText('Unload when idle') as HTMLSelectElement).value).toBe('900')
  })

  // specs/lms-load-controls.md 5, "KV cache": an 8-bit cache at a long context is what keeps a 6-bit build inside
  // 64 GB, so the control has to reach the load config and be saved per model.
  it('cache types: a saved q8_0 shows, and choosing one saves it and reloads', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null }, { lmsLoadSettings: { [KEY]: { cacheTypeK: 'q8_0' } } })
    await waitFor(() => expect((screen.getByLabelText('K cache type') as HTMLSelectElement).value).toBe('q8_0'))
    expect((screen.getByLabelText('V cache type') as HTMLSelectElement).value).toBe('')
    await act(async () => { fireEvent.change(screen.getByLabelText('V cache type'), { target: { value: 'q8_0' } }) })
    expect(within(screen.getByRole('contentinfo')).getByText('Unsaved load settings. Saving reloads the model.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and reload' })) })
    await waitFor(() => expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { cacheTypeK: 'q8_0', cacheTypeV: 'q8_0' }))
    expect(api.reloadModel).toHaveBeenCalled()
  })

  // Without Flash Attention llama.cpp ignores a V cache type, so the switch that makes it work has to be reachable.
  it('Flash Attention is a three-way load setting saved with the cache types', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null })
    await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Flash Attention' })).getAllByRole('button')[1]) })
    expect(pressed('Flash Attention')).toBe('On')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and reload' })) })
    await waitFor(() => expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { flashAttention: true }))
    expect(api.reloadModel).toHaveBeenCalled()
  })

  it('a cache type saved elsewhere and not offered here still shows, and is not dropped', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null }, { lmsLoadSettings: { [KEY]: { cacheTypeK: 'iq4_nl' } } })
    await waitFor(() => expect((screen.getByLabelText('K cache type') as HTMLSelectElement).value).toBe('iq4_nl'))
    expect(screen.getByRole('option', { name: 'iq4_nl (saved)' })).toBeTruthy()
  })
})

describe('recommendation from the file', () => {
  it('a table above 4 GiB: the card, Apply fills the form only, Save and reload saves then reloads', async () => {
    const sec = await renderPanel({ format: 'gguf', tableBytes: 14_080_315_392 })
    expect(await within(sec).findByText(/13\.1 GiB lookup table/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Apply recommended' }))
    expect(pressed('Keep model in memory')).toBe('Off')
    expect(pressed('Memory map')).toBe('On')
    expect(within(sec).queryByText('Recommended for this model')).toBeNull()
    expect(api.saveLmsModelSettings).not.toHaveBeenCalled()
    expect(within(screen.getByRole('contentinfo')).getByText('Unsaved load settings. Saving reloads the model.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(pressed('Keep model in memory')).toBe('Default')
    fireEvent.click(screen.getByRole('button', { name: 'Apply recommended' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and reload' })) })
    await waitFor(() => expect(api.reloadModel).toHaveBeenCalled())
    expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { keepInMemory: false, mmap: true })
    expect(api.saveLmsModelSettings.mock.invocationCallOrder[0]).toBeLessThan(api.reloadModel.mock.invocationCallOrder[0])
  })

  it('no table, or MLX: nothing shown', async () => {
    const sec = await renderPanel({ format: 'mlx', tableBytes: 14_080_315_392 })
    await within(sec).findByText('MLX')
    expect(within(sec).queryByText('Recommended for this model')).toBeNull()
  })

  it('Warm up alone saves without a reload', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null })
    fireEvent.click(screen.getByRole('switch', { name: 'Warm up after loading' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save settings' })) })
    await waitFor(() => expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { warmUp: false }))
    expect(api.reloadModel).not.toHaveBeenCalled()
  })
})

// specs/lms-mtp.md 4 and 5: speculative decoding with the model's own draft head; off by default.
describe('Speculative decoding (MTP)', () => {
  const MTP_TEXT = 'This file includes a draft head. Try Speculative decoding (MTP) with 1 draft token and compare.'

  it('GGUF: the row at Default, no Draft tokens row; MLX: no row at all', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null })
    await waitFor(() => expect(pressed('Speculative decoding (MTP)')).toBe('Default'))
    expect(screen.queryByLabelText('Draft tokens')).toBeNull()
    cleanup()
    const sec = await renderPanel({ format: 'mlx', tableBytes: null, mtpHead: true })
    await within(sec).findByText('MLX')
    expect(screen.queryByRole('group', { name: 'Speculative decoding (MTP)' })).toBeNull()
    expect(screen.queryByLabelText('Draft tokens')).toBeNull()
    expect(within(sec).queryByText(MTP_TEXT)).toBeNull()
  })

  it('On shows Draft tokens 1 to 3 at 1 with its note; Save and reload saves On and reloads', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null })
    await act(async () => { fireEvent.click(within(await screen.findByRole('group', { name: 'Speculative decoding (MTP)' })).getAllByRole('button')[1]) })
    const sel = screen.getByLabelText('Draft tokens') as HTMLSelectElement
    expect(sel.value).toBe('1')
    expect([...sel.options].map((o) => o.value)).toEqual(['1', '2', '3'])
    expect(screen.getByText('More draft tokens ran slower in testing. 1 was measured on Qwen 4 35B only.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and reload' })) })
    await waitFor(() => expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { speculativeMtp: true }))
    expect(api.reloadModel).toHaveBeenCalled()
  })

  it('a chosen draft count is saved; Off hides the row', async () => {
    await renderPanel({ format: 'gguf', tableBytes: null }, { lmsLoadSettings: { [KEY]: { speculativeMtp: true, draftMaxTokens: 3 } } })
    await waitFor(() => expect(pressed('Speculative decoding (MTP)')).toBe('On'))
    expect((screen.getByLabelText('Draft tokens') as HTMLSelectElement).value).toBe('3')
    await act(async () => { fireEvent.change(screen.getByLabelText('Draft tokens'), { target: { value: '2' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and reload' })) })
    await waitFor(() => expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { speculativeMtp: true, draftMaxTokens: 2 }))
    await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Speculative decoding (MTP)' })).getAllByRole('button')[2]) })
    expect(screen.queryByLabelText('Draft tokens')).toBeNull()
  })

  it('a file with a draft head: the suggestion claims no speedup; Apply fills On and 1 draft token without saving', async () => {
    const sec = await renderPanel({ format: 'gguf', tableBytes: null, mtpHead: true })
    const text = await within(sec).findByText(MTP_TEXT)
    expect(text.closest('.ps-rec')!.textContent).not.toMatch(/faster|speed|recommended/i)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply draft head suggestion' })) })
    expect(pressed('Speculative decoding (MTP)')).toBe('On')
    expect((screen.getByLabelText('Draft tokens') as HTMLSelectElement).value).toBe('1')
    expect(within(sec).queryByText(MTP_TEXT)).toBeNull()
    expect(api.saveLmsModelSettings).not.toHaveBeenCalled()
    expect(within(screen.getByRole('contentinfo')).getByText('Unsaved load settings. Saving reloads the model.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and reload' })) })
    await waitFor(() => expect(api.saveLmsModelSettings).toHaveBeenCalledWith(KEY, { speculativeMtp: true, draftMaxTokens: 1 }))
  })

  it('no draft head in the file, or already On with 1 draft token: no suggestion', async () => {
    let sec = await renderPanel({ format: 'gguf', tableBytes: null, mtpHead: false })
    await within(sec).findByText('GGUF')
    expect(within(sec).queryByText(MTP_TEXT)).toBeNull()
    cleanup()
    sec = await renderPanel({ format: 'gguf', tableBytes: null, mtpHead: true }, { lmsLoadSettings: { [KEY]: { speculativeMtp: true } } })
    await waitFor(() => expect(pressed('Speculative decoding (MTP)')).toBe('On'))
    expect(within(sec).queryByText(MTP_TEXT)).toBeNull()
  })
})

describe('Active model pill', () => {
  it.each([
    ['loading', 'Loading'], ['warming', 'Warming up'], ['loaded', 'Loaded'], ['not-loaded', 'Not loaded'], ['failed', 'Load failed'],
  ] as const)('%s → %s', async (phase, label) => {
    await renderPanel({ format: 'gguf', tableBytes: null })
    act(() => loadListener?.(state(phase)))
    expect(await screen.findByText(label, { selector: '.ps-pill' })).toBeTruthy()
  })
})

describe('chat dock: queued message, Cancel, failed load, Retry', () => {
  function harness(phase: LmsLoadState['phase'], ready: Promise<{ ok: boolean; error?: string }>) {
    const send = vi.fn()
    const ensure = { ensureLmsReady: vi.fn(() => ready) }
    const hook = renderHook(({ p }) => useQueuedSend<never, never>(p, send, false, ensure), { initialProps: { p: phase } })
    return { send, ensure, hook }
  }
  const composed: string[] = []
  const onCompose = (e: Event) => composed.push((e as CustomEvent<{ text: string }>).detail.text)
  beforeEach(() => { composed.length = 0; window.addEventListener(COMPOSE_EVENT, onCompose) })
  afterEach(() => window.removeEventListener(COMPOSE_EVENT, onCompose))

  it('loaded: sends at once', () => {
    const { send, ensure, hook } = harness('loaded', Promise.resolve({ ok: true }))
    act(() => hook.result.current.submit('hi'))
    expect(send).toHaveBeenCalledWith('hi', undefined, undefined)
    expect(ensure.ensureLmsReady).not.toHaveBeenCalled()
  })

  it('loading: queued (one), starts or joins the load, sends when ready', async () => {
    let release!: (r: { ok: boolean }) => void
    const { send, ensure, hook } = harness('loading', new Promise((r) => { release = r }))
    act(() => hook.result.current.submit('Summarise this file'))
    expect(hook.result.current.queued?.text).toBe('Summarise this file')
    expect(ensure.ensureLmsReady).toHaveBeenCalledTimes(1)
    act(() => hook.result.current.submit('second'))
    expect(composed).toEqual(['second'])
    expect(send).not.toHaveBeenCalled()
    await act(async () => release({ ok: true }))
    expect(send).toHaveBeenCalledWith('Summarise this file', undefined, undefined)
    expect(hook.result.current.queued).toBeNull()
  })

  it('Cancel: the text goes back to the composer and is never sent', async () => {
    let release!: (r: { ok: boolean }) => void
    const { send, hook } = harness('warming', new Promise((r) => { release = r }))
    act(() => hook.result.current.submit('draft'))
    act(() => hook.result.current.cancel())
    expect(composed).toEqual(['draft'])
    await act(async () => release({ ok: true }))
    expect(send).not.toHaveBeenCalled()
  })

  it('a failed load keeps the draft; Retry starts the load again', async () => {
    const { send, ensure, hook } = harness('not-loaded', Promise.resolve({ ok: false, error: 'Insufficient system resources' }))
    await act(async () => hook.result.current.submit('Summarise this file'))
    expect(send).not.toHaveBeenCalled()
    expect(composed).toEqual(['Summarise this file'])
    act(() => hook.result.current.retry())
    expect(ensure.ensureLmsReady).toHaveBeenCalledTimes(2)
  })

  it('the dock: loading progress, the queued card, warm-up, failed with Retry', () => {
    const onCancel = vi.fn()
    const onRetry = vi.fn()
    const { rerender } = render(<LmsLoadDock state={state('loading', { progress: 0.62, warmUp: true })} queued={{ text: 'Summarise this file' }} onCancel={onCancel} onRetry={onRetry} />)
    expect(screen.getByText('Loading model… 62%')).toBeTruthy()
    expect(screen.getByText('Step 1 of 2. Your message will wait.')).toBeTruthy()
    expect(screen.getByText('Queued. Sends when the model is ready.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
    rerender(<LmsLoadDock state={state('warming')} queued={{ text: 'x' }} onCancel={onCancel} onRetry={onRetry} />)
    expect(screen.getByText('Step 2 of 2. Reading the system prompt and tools.')).toBeTruthy()
    rerender(<LmsLoadDock state={state('failed', { error: 'Insufficient system resources: about 36.51 GB required.' })} queued={null} onCancel={onCancel} onRetry={onRetry} />)
    expect(screen.getByText('Model did not load')).toBeTruthy()
    expect(screen.getByText(/36\.51 GB required\. Your draft is kept\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalled()
    rerender(<LmsLoadDock state={state('loaded')} queued={null} onCancel={onCancel} onRetry={onRetry} />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
