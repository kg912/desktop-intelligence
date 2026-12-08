/**
 * specs/provider-settings.md U7: settings:saveGeneration persists the generation fields only. It never runs `lms`,
 * never takes the reloadInFlight lock, ignores unknown keys and wrong types, keeps every other stored value, and
 * returns the persisted generation values. Same harness as settingsSavePaths.test.ts (U2).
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
  /** LmsRuntime.load (specs/lms-load-controls.md 4): held until released. */
  loads: 0,
  releaseLoad: null as null | (() => void),
}))

vi.mock('../../services/lms', async () => {
  const { EventEmitter } = await import('events')
  return {
    lmsRuntime: Object.assign(new EventEmitter(), {
      load: async () => { h.loads++; await new Promise<void>((r) => { h.releaseLoad = r }); return { ok: true } },
      ensureReady: async () => ({ ok: true }), observe: () => {}, getState: () => ({}),
    }),
    fetchLmsModels: async () => [], lmsModelInfo: async () => ({ format: null, tableBytes: null }), setLmsWarmUp: () => {}, setLmsServerStart: () => {},
  }
})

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
const saveGeneration = (patch: unknown) => h.handlers.get(IPC_CHANNELS.SETTINGS_SAVE_GENERATION)!({}, patch)

beforeEach(() => {
  vi.useFakeTimers()
  for (const k of Object.keys(h.store)) delete h.store[k]
  h.writes.length = 0
  h.spawned.length = 0
  h.lmsResult = { ps: { code: 0, out: 'm   Context: 4096\n' } }
  h.holdLoad = null
})
afterEach(() => { vi.useRealTimers() })

const GEN = { temperature: 0.4, topP: 0.9, maxOutputTokens: 4096, unlimitedOutputTokens: false, repeatPenalty: 1.2, systemPrompt: 'be brief', openrouterReasoningEffort: 'high' }

describe('settings:saveGeneration', () => {
  it('is the channel settings:saveGeneration', () => {
    expect(IPC_CHANNELS.SETTINGS_SAVE_GENERATION).toBe('settings:saveGeneration')
  })

  it('persists the generation fields in one write and returns them as stored', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    const r = await saveGeneration(GEN)
    expect(h.writes).toEqual([GEN])
    expect(r).toEqual(GEN)
  })

  it('never runs lms, on LM Studio or anywhere else', async () => {
    for (const bp of ['lmstudio', 'mtplx', 'openrouter', 'ollama']) {
      Object.assign(h.store, { backendProvider: bp })
      await saveGeneration(GEN)
    }
    await vi.runAllTimersAsync()
    expect(h.spawned).toEqual([])
  })

  it('does not take the reload lock: it succeeds while a reload is in flight, and the reload still completes', async () => {
    Object.assign(h.store, { backendProvider: 'lmstudio' })
    const reloading = reload({ modelId: 'm', contextLength: 4096 })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.loads).toBe(1)
    expect(await saveGeneration({ temperature: 1.1 })).toMatchObject({ temperature: 1.1 })
    h.releaseLoad!()
    await vi.runAllTimersAsync()
    expect((await reloading).success).toBe(true)
  })

  it('ignores unknown keys and other field classes (context, model, provider, keys)', async () => {
    Object.assign(h.store, { ...GOLDEN_SETTINGS })
    await saveGeneration({ temperature: 0.3, contextLength: 4096, modelId: 'x', gpuOffload: false, backendProvider: 'mtplx', openrouterApiKey: 'stolen', junk: 1 })
    expect(h.writes).toEqual([{ temperature: 0.3 }])
  })

  it('ignores wrong types and non-finite numbers; an unknown effort is ignored', async () => {
    await saveGeneration({ temperature: '0.3', topP: NaN, maxOutputTokens: Infinity, unlimitedOutputTokens: 'yes', repeatPenalty: null, systemPrompt: 42, openrouterReasoningEffort: 'extreme' })
    expect(h.writes).toEqual([{}])
  })

  it('keeps 0, false and the empty prompt (they are values)', async () => {
    await saveGeneration({ temperature: 0, topP: 0, repeatPenalty: 0, unlimitedOutputTokens: false, systemPrompt: '' })
    expect(h.writes).toEqual([{ temperature: 0, topP: 0, repeatPenalty: 0, unlimitedOutputTokens: false, systemPrompt: '' }])
  })

  it('leaves every untouched stored value byte-identical (golden fixture)', async () => {
    Object.assign(h.store, { ...GOLDEN_SETTINGS, contextLength: 262144, modelId: 'qwen3.6-35b-a3b' })
    await saveGeneration({ temperature: 0.5 })
    expect(h.store).toEqual({ ...GOLDEN_SETTINGS, contextLength: 262144, modelId: 'qwen3.6-35b-a3b', temperature: 0.5 })
  })

  it('a non-object payload writes nothing', async () => {
    expect(await saveGeneration(null)).toEqual({})
    expect(await saveGeneration('x')).toEqual({})
    expect(h.writes).toEqual([{}, {}])
  })

  // specs/agent-harness-reliability.md 5.6 (H5): the Agent limits card saves through this path: no restart, no reload.
  it('agentMaxToolRounds: saved instantly, clamped to 10..200; null (Unlimited) is a value; never runs lms', async () => {
    expect(await saveGeneration({ agentMaxToolRounds: 150 })).toMatchObject({ agentMaxToolRounds: 150 })
    await saveGeneration({ agentMaxToolRounds: 5000 })
    await saveGeneration({ agentMaxToolRounds: null })
    await saveGeneration({ agentMaxToolRounds: 'lots' })
    expect(h.writes).toEqual([{ agentMaxToolRounds: 150 }, { agentMaxToolRounds: 200 }, { agentMaxToolRounds: null }, {}])
    expect(h.spawned).toEqual([])
  })

  it('agentTurnBudgetUsd: saved instantly; a positive number or null (no cap); never runs lms', async () => {
    expect(await saveGeneration({ agentTurnBudgetUsd: 0.5 })).toMatchObject({ agentTurnBudgetUsd: 0.5 })
    await saveGeneration({ agentTurnBudgetUsd: null })
    await saveGeneration({ agentTurnBudgetUsd: -1 })
    expect(h.writes).toEqual([{ agentTurnBudgetUsd: 0.5 }, { agentTurnBudgetUsd: null }, {}])
    expect(h.spawned).toEqual([])
  })
})
