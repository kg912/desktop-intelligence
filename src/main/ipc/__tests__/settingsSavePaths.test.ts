/**
 * Save-path characterization (specs/provider-settings.md unit U2), pinned on unmodified handlers.ts at 3.4.120.
 *
 * Covers handlers.ts: skipsLmsCli (~213), SETTINGS_RELOAD with its reloadInFlight lock (~867-986: the non-LM-Studio
 * persist-only branch, unload --all, load with buildLmsLoadArgs, lms ps, the persisted write), and
 * SETTINGS_SAVE_BACKEND (~1126-1148: providerToSave, definedOnly, normalizeMtplxBaseUrl).
 *
 * Mocked: electron's ipcMain (handlers are captured and called directly), the settings file (an in-memory object
 * behind the real merge semantics of writeSettings), the lms binary lookup and child_process.spawn (the lms CLI).
 * NEVER edit these assertions to make a later unit pass (spec section 6.2): U8 changes what the renderer SENDS to
 * SETTINGS_RELOAD, not what the handler does with it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { IPC_CHANNELS } from '../../../shared/types'
import { GOLDEN_SETTINGS } from '../../../tests/fixtures/providerSettings.golden'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: any[]) => any>(),
  store: {} as Record<string, unknown>,
  writes: [] as Record<string, unknown>[],
  spawned: [] as string[][],
  /** Per lms sub-command: exit code and stdout. */
  lmsResult: {} as Record<string, { code: number; out?: string; err?: string }>,
  /** When set, `lms load` does not exit until this is called. */
  holdLoad: null as null | { release: () => void },
}))

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: any) => h.handlers.set(ch, fn), on: vi.fn(), removeHandler: vi.fn() },
  app: { getPath: () => '/mock/userData', getVersion: () => '0.0.0', isPackaged: false, on: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  dialog: {},
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Notification: class { static isSupported() { return false } show() {} },
  net: { fetch: vi.fn() },
  nativeImage: { createFromPath: () => ({}) },
}))

vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false }, electronApp: {}, optimizer: {} }))

vi.mock('../../services/SettingsStore', () => ({
  readSettings: () => ({ ...h.store }),
  // The real writeSettings merges the patch over the file: { ...existing, ...patch }.
  writeSettings: (patch: Record<string, unknown>) => { h.writes.push({ ...patch }); Object.assign(h.store, patch) },
}))

vi.mock('../../managers/LMSDaemonManager', () => ({
  findLmsBinary: () => '/mock/bin/lms',
  lmsDaemonManager: Object.assign(new EventEmitter(), { getState: vi.fn(), retry: vi.fn() }),
}))

vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>()
  const spawn = (bin: string, args: string[]) => {
    const proc: any = new EventEmitter()
    proc.stdout = new EventEmitter()
    proc.stderr = new EventEmitter()
    proc.kill = vi.fn()
    if (bin === '/mock/bin/lms') {
      h.spawned.push(args)
      const r = h.lmsResult[args[0]] ?? { code: 0, out: '' }
      const finish = () => {
        if (r.out) proc.stdout.emit('data', Buffer.from(r.out))
        if (r.err) proc.stderr.emit('data', Buffer.from(r.err))
        proc.emit('close', r.code)
      }
      if (args[0] === 'load' && h.holdLoad) {
        const prev = h.holdLoad
        h.holdLoad = { release: () => { prev.release?.(); finish() } }
      } else queueMicrotask(finish)
      return proc
    }
    return real.spawn(bin, args as any)
  }
  return { ...real, default: { ...real, spawn }, spawn }
})

import { registerIpcHandlers } from '../handlers'

registerIpcHandlers(() => null)

const reload = (payload: Record<string, unknown>) => h.handlers.get(IPC_CHANNELS.SETTINGS_RELOAD)!({}, payload)
const saveBackend = (patch: Record<string, unknown>) => h.handlers.get(IPC_CHANNELS.SETTINGS_SAVE_BACKEND)!({}, patch)

/** Run a reload to completion through its fixed 2.5 s and 1 s waits. */
async function runReload(payload: Record<string, unknown>): Promise<any> {
  const p = reload(payload)
  await vi.runAllTimersAsync()
  return p
}

beforeEach(() => {
  vi.useFakeTimers()
  for (const k of Object.keys(h.store)) delete h.store[k]
  h.writes.length = 0
  h.spawned.length = 0
  h.lmsResult = { ps: { code: 0, out: 'qwen3.6-35b-a3b   Context: 32768\n' } }
  h.holdLoad = null
})

afterEach(() => { vi.useRealTimers() })

const FULL_PAYLOAD = {
  modelId: 'qwen3.6-35b-a3b', contextLength: 32768, gpuOffload: true,
  temperature: 0.4, topP: 0.9, maxOutputTokens: 4096, repeatPenalty: 1.2, systemPrompt: 'be brief', unlimitedOutputTokens: false,
}

describe('SETTINGS_RELOAD on LM Studio', () => {
  it('runs unload --all, then load with buildLmsLoadArgs(modelId, gpuOffload, contextLength), then ps, in that order', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    const r = await runReload(FULL_PAYLOAD)
    expect(h.spawned).toEqual([
      ['unload', '--all'],
      ['load', 'qwen3.6-35b-a3b', '--gpu', 'max', '--context-length', '32768'],
      ['ps'],
    ])
    expect(r).toEqual({ success: true, confirmedCtx: 32768 })
  })

  it('without gpuOffload the load args carry no --gpu flag', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    await runReload({ ...FULL_PAYLOAD, gpuOffload: false })
    expect(h.spawned[1]).toEqual(['load', 'qwen3.6-35b-a3b', '--context-length', '32768'])
  })

  it('an unset provider is LM Studio', async () => {
    await runReload(FULL_PAYLOAD)
    expect(h.spawned.map((a) => a[0])).toEqual(['unload', 'load', 'ps'])
  })

  it('reloads even when only sampling fields differ (today: every save reloads; D1 changes the caller, not this)', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio', modelId: 'qwen3.6-35b-a3b', contextLength: 32768, gpuOffload: true })
    await runReload({ ...FULL_PAYLOAD, temperature: 1.5 })
    expect(h.spawned.map((a) => a[0])).toEqual(['unload', 'load', 'ps'])
  })

  it('persists modelId, the confirmed context length and every defined payload field', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.lmsResult.ps = { code: 0, out: 'qwen3.6-35b-a3b   Context: 65536\n' }
    await runReload({ ...FULL_PAYLOAD, contextLength: 32768 })
    expect(h.writes).toEqual([{
      contextLength: 65536, modelId: 'qwen3.6-35b-a3b',
      temperature: 0.4, topP: 0.9, maxOutputTokens: 4096, repeatPenalty: 1.2, systemPrompt: 'be brief', gpuOffload: true, unlimitedOutputTokens: false,
    }])
  })

  it('without a confirmed context from lms ps, persists the requested context', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.lmsResult.ps = { code: 0, out: 'nothing useful' }
    const r = await runReload(FULL_PAYLOAD)
    expect(r).toEqual({ success: true, confirmedCtx: undefined })
    expect(h.writes[0].contextLength).toBe(32768)
  })

  it('undefined payload fields never overwrite stored values (definedOnly)', async () => {
    Object.assign(h.store, { ...GOLDEN_SETTINGS })
    await runReload({ modelId: 'm', contextLength: 4096 })
    const { contextLength: _c, modelId: _m, ...rest } = h.store
    const { ...golden } = GOLDEN_SETTINGS
    expect(rest).toEqual(golden)
  })

  it('a failed unload (other than nothing loaded) aborts before load', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.lmsResult.unload = { code: 1, err: 'permission denied' }
    const r = await runReload(FULL_PAYLOAD)
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/Failed to unload current model/)
    expect(h.spawned.map((a) => a[0])).toEqual(['unload'])
    expect(h.writes).toEqual([])
  })

  it('an unload that reports nothing loaded continues to load', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.lmsResult.unload = { code: 1, err: 'No models loaded' }
    await runReload(FULL_PAYLOAD)
    expect(h.spawned.map((a) => a[0])).toEqual(['unload', 'load', 'ps'])
  })
})

describe('SETTINGS_RELOAD reloadInFlight lock', () => {
  it('a second reload while one is in flight is refused without running lms; the lock clears after', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.holdLoad = { release: () => {} }
    const first = reload(FULL_PAYLOAD)
    await vi.advanceTimersByTimeAsync(3_000) // past unload and the 2.5 s wait: load is now running
    expect(h.spawned.map((a) => a[0])).toEqual(['unload', 'load'])
    const second = await reload(FULL_PAYLOAD)
    expect(second).toEqual({ success: false, error: 'A model reload is already in progress. Please wait.' })
    expect(h.spawned.map((a) => a[0])).toEqual(['unload', 'load'])
    h.holdLoad!.release()
    h.holdLoad = null
    await vi.runAllTimersAsync()
    expect((await first).success).toBe(true)
    h.spawned.length = 0
    await runReload(FULL_PAYLOAD)
    expect(h.spawned.map((a) => a[0])).toEqual(['unload', 'load', 'ps'])
  })

  it('the lock clears after a failed reload', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.lmsResult.unload = { code: 1, err: 'permission denied' }
    expect((await runReload(FULL_PAYLOAD)).success).toBe(false)
    h.lmsResult.unload = { code: 0 }
    expect((await runReload(FULL_PAYLOAD)).success).toBe(true)
  })
})

describe('SETTINGS_RELOAD on providers that skip the lms CLI', () => {
  it.each(['mtplx', 'openrouter', 'ollama', 'nvidia'])('%s: persists only, never runs lms', async (bp) => {
    Object.assign(h.store, { backendProvider: bp })
    const r = await runReload(FULL_PAYLOAD)
    expect(h.spawned).toEqual([])
    expect(r).toEqual({ success: true, confirmedCtx: 32768 })
    // Today this branch writes contextLength but neither modelId nor gpuOffload.
    expect(h.writes).toEqual([{
      temperature: 0.4, topP: 0.9, maxOutputTokens: 4096, repeatPenalty: 1.2, systemPrompt: 'be brief', contextLength: 32768, unlimitedOutputTokens: false,
    }])
  })

  it('undefined fields are not written over the stored values', async () => {
    Object.assign(h.store, { ...GOLDEN_SETTINGS, backendProvider: 'ollama' })
    await runReload({ modelId: 'm', contextLength: 262144, temperature: 0.3 })
    expect(h.store).toEqual({ ...GOLDEN_SETTINGS, backendProvider: 'ollama', temperature: 0.3, contextLength: 262144 })
  })
})

describe('SETTINGS_SAVE_BACKEND', () => {
  it('writes the provider and the given fields only (definedOnly), never runs lms', async () => {
    Object.assign(h.store, { ...GOLDEN_SETTINGS })
    await saveBackend({ provider: 'mtplx', mtplxBaseUrl: 'http://localhost:8000' })
    expect(h.writes).toEqual([{ backendProvider: 'mtplx', mtplxBaseUrl: 'http://localhost:8000' }])
    expect(h.store).toEqual({ ...GOLDEN_SETTINGS, backendProvider: 'mtplx' })
    expect(h.spawned).toEqual([])
  })

  it('a trailing /v1 on the MTPLX base URL is stripped (normalizeMtplxBaseUrl)', async () => {
    await saveBackend({ mtplxBaseUrl: 'http://localhost:8000/v1' })
    expect(h.store.mtplxBaseUrl).toBe('http://localhost:8000')
  })

  it('a disabled provider (nvidia) is not saved as the selection; its fields are', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    await saveBackend({ provider: 'nvidia', nvidiaApiKey: 'nvapi-x' })
    expect(h.store.backendProvider).toBe('lmstudio')
    expect(h.store.nvidiaApiKey).toBe('nvapi-x')
  })

  it('writes every backend field it is given, keys and models included', async () => {
    await saveBackend({
      provider: 'openrouter', ollamaApiKey: 'k1', ollamaModel: 'gemma4:31b', ollamaBaseUrl: 'https://ollama.com',
      openrouterApiKey: 'sk-or-x', openrouterModel: 'a/b', openrouterReasoningEffort: 'high',
      mtplxModel: 'q', mtplxBinaryPath: '/bin/mtplx', mtplxServeModel: 'repo/x',
    })
    expect(h.store).toEqual({
      backendProvider: 'openrouter', ollamaApiKey: 'k1', ollamaModel: 'gemma4:31b', ollamaBaseUrl: 'https://ollama.com',
      openrouterApiKey: 'sk-or-x', openrouterModel: 'a/b', openrouterReasoningEffort: 'high',
      mtplxModel: 'q', mtplxBinaryPath: '/bin/mtplx', mtplxServeModel: 'repo/x',
    })
  })

  it('ignores sampling fields (they are not part of the backend patch)', async () => {
    await saveBackend({ provider: 'lmstudio', temperature: 2, systemPrompt: 'x' })
    expect(h.store).toEqual({ backendProvider: 'lmstudio' })
  })
})
