/**
 * Save-path characterization (specs/provider-settings.md unit U2), pinned on unmodified handlers.ts at 3.4.120.
 *
 * Covers handlers.ts: skipsLmsCli, SETTINGS_RELOAD with its reloadInFlight lock (the non-LM-Studio persist-only
 * branch, the LM Studio load, the persisted write), and SETTINGS_SAVE_BACKEND (providerToSave, definedOnly,
 * normalizeMtplxBaseUrl).
 *
 * Mocked: electron's ipcMain (handlers are captured and called directly), the settings file (an in-memory object
 * behind the real merge semantics of writeSettings), the lms binary lookup, child_process.spawn (the lms CLI) and the
 * LM Studio load runtime. NEVER edit these assertions to make a later unit pass (spec section 6.2), with one
 * exception the next spec made: specs/lms-load-controls.md 4 replaced `lms unload --all` / `lms load` / `lms ps` in
 * this handler with LmsRuntime.load (LMSModelLoader, @lmstudio/sdk). The LM Studio tests below pin the same
 * contract on the new mechanism: the requested arguments are loaded, nothing is persisted on failure, the persisted
 * write is unchanged, and the lock holds.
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
  /** LmsRuntime.load calls and their result; the context LM Studio reports after the load. */
  loads: [] as unknown[],
  loadResult: { ok: true } as { ok: boolean; error?: string },
  reportedCtx: 32768 as number | null,
  holdRuntime: null as null | (() => void),
}))

vi.mock('../../services/lms', () => ({
  lmsRuntime: Object.assign(new EventEmitter(), {
    load: async (o: unknown) => {
      h.loads.push(o)
      if (h.holdRuntime !== null) await new Promise<void>((r) => { h.holdRuntime = r })
      return h.loadResult
    },
    observe: () => {}, getState: () => ({}), ensureReady: async () => ({ ok: true }),
  }),
  fetchLmsModels: async () => [{ key: 'qwen3.6-35b-a3b', loaded_instances: h.reportedCtx === null ? [{ id: 'x', config: {} }] : [{ id: 'x', config: { context_length: h.reportedCtx } }] }],
  lmsModelInfo: async () => ({ format: null, tableBytes: null }),
  setLmsWarmUp: () => {}, setLmsServerStart: () => {},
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
  h.loads.length = 0
  h.loadResult = { ok: true }
  h.reportedCtx = 32768
  h.holdRuntime = null
})

afterEach(() => { vi.useRealTimers() })

const FULL_PAYLOAD = {
  modelId: 'qwen3.6-35b-a3b', contextLength: 32768, gpuOffload: true,
  temperature: 0.4, topP: 0.9, maxOutputTokens: 4096, repeatPenalty: 1.2, systemPrompt: 'be brief', unlimitedOutputTokens: false,
}

describe('SETTINGS_RELOAD on LM Studio (LmsRuntime.load since specs/lms-load-controls.md 4)', () => {
  it('loads the requested model, context and GPU offload through the runtime; never runs the lms CLI', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    const r = await runReload(FULL_PAYLOAD)
    expect(h.loads).toEqual([{ force: true, override: { modelId: 'qwen3.6-35b-a3b', contextLength: 32768, gpuOffload: true } }])
    expect(h.spawned).toEqual([])
    expect(r).toEqual({ success: true, confirmedCtx: 32768 })
  })

  it('without gpuOffload in the payload the saved value is used', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio', gpuOffload: false })
    await runReload({ ...FULL_PAYLOAD, gpuOffload: undefined })
    expect(h.loads).toEqual([{ force: true, override: { modelId: 'qwen3.6-35b-a3b', contextLength: 32768, gpuOffload: false } }])
  })

  it('an unset provider is LM Studio', async () => {
    await runReload(FULL_PAYLOAD)
    expect(h.loads).toHaveLength(1)
  })

  it('persists modelId, the confirmed context length and every defined payload field', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.reportedCtx = 65536
    await runReload({ ...FULL_PAYLOAD, contextLength: 32768 })
    expect(h.writes).toEqual([{
      contextLength: 65536, modelId: 'qwen3.6-35b-a3b',
      temperature: 0.4, topP: 0.9, maxOutputTokens: 4096, repeatPenalty: 1.2, systemPrompt: 'be brief', gpuOffload: true, unlimitedOutputTokens: false,
    }])
  })

  it('without a context reported by LM Studio, persists the requested context', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.reportedCtx = null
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

  it('a failed load returns LM Studio\'s error and persists nothing', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.loadResult = { ok: false, error: 'Insufficient system resources' }
    const r = await runReload(FULL_PAYLOAD)
    expect(r).toEqual({ success: false, error: 'Insufficient system resources' })
    expect(h.writes).toEqual([])
  })
})

describe('SETTINGS_RELOAD reloadInFlight lock', () => {
  it('a second reload while one is in flight is refused without loading; the lock clears after', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.holdRuntime = () => {}
    const first = reload(FULL_PAYLOAD)
    await vi.advanceTimersByTimeAsync(10)
    expect(h.loads).toHaveLength(1)
    const second = await reload(FULL_PAYLOAD)
    expect(second).toEqual({ success: false, error: 'A model reload is already in progress. Please wait.' })
    expect(h.loads).toHaveLength(1)
    const release = h.holdRuntime!
    h.holdRuntime = null
    release()
    await vi.runAllTimersAsync()
    expect((await first).success).toBe(true)
    await runReload(FULL_PAYLOAD)
    expect(h.loads).toHaveLength(2)
  })

  it('the lock clears after a failed reload', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    h.loadResult = { ok: false, error: 'boom' }
    expect((await runReload(FULL_PAYLOAD)).success).toBe(false)
    h.loadResult = { ok: true }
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
