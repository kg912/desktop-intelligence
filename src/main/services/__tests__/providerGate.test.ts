// The provider gate: NVIDIA Build is hidden through DISABLED_PROVIDERS. The selectable list leaves it out, a stored
// 'nvidia' selection reads and migrates as "no provider configured" (the app's lmstudio fallback) with its key kept,
// a save cannot select it, and Scan with LLM reports it unavailable.
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const USER_DATA = mkdtempSync(join(tmpdir(), 'di-provider-gate-'))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA }, shell: {} }))

import { readSettings, migrateDisabledProvider, withSelectableProvider } from '../SettingsStore'
import { ALL_PROVIDERS, DISABLED_PROVIDERS, FALLBACK_PROVIDER, SELECTABLE_PROVIDERS, isSelectableProvider } from '../../../shared/types'

const FILE = join(USER_DATA, 'app-settings.json')
const write = (o: object) => writeFileSync(FILE, JSON.stringify(o), 'utf8')
const onDisk = () => JSON.parse(readFileSync(FILE, 'utf8'))

beforeEach(() => write({}))

describe('selectable providers', () => {
  it('exclude NVIDIA and keep every other provider in order', () => {
    expect(SELECTABLE_PROVIDERS).toEqual(['lmstudio', 'ollama', 'mtplx', 'openrouter'])
    expect(SELECTABLE_PROVIDERS).not.toContain('nvidia')
    expect(isSelectableProvider('nvidia')).toBe(false)
    expect(ALL_PROVIDERS).toContain('nvidia') // the adapter is still known; only the gate hides it
    expect([...DISABLED_PROVIDERS]).toEqual(['nvidia'])
    expect(FALLBACK_PROVIDER).toBe('lmstudio')
  })
})

describe('a stored nvidia selection', () => {
  it('reads as no provider configured (the lmstudio fallback); the key and model stay', () => {
    write({ backendProvider: 'nvidia', nvidiaApiKey: 'nvapi-keep', nvidiaModel: 'm', temperature: 0.4 })
    const s = readSettings()
    expect(s.backendProvider).toBeUndefined()
    expect(s.backendProvider ?? 'lmstudio').toBe(FALLBACK_PROVIDER)
    expect([s.nvidiaApiKey, s.nvidiaModel, s.temperature]).toEqual(['nvapi-keep', 'm', 0.4])
  })

  it('is migrated on disk at startup, once, keeping every other field', () => {
    write({ backendProvider: 'nvidia', nvidiaApiKey: 'nvapi-keep', modelId: 'qwen' })
    expect(migrateDisabledProvider()).toBe('nvidia')
    expect(onDisk()).toEqual({ nvidiaApiKey: 'nvapi-keep', modelId: 'qwen' })
    expect(migrateDisabledProvider()).toBeNull()
  })

  it('selectable providers are never touched', () => {
    for (const p of SELECTABLE_PROVIDERS) {
      write({ backendProvider: p })
      expect(migrateDisabledProvider()).toBeNull()
      expect(readSettings().backendProvider).toBe(p)
      expect(withSelectableProvider({ backendProvider: p })).toEqual({ backendProvider: p })
    }
  })
})

describe('the two gate decisions as pure functions', () => {
  it('providerToSave: a selectable provider is saved; a hidden or unknown one is rejected; absent stays absent', async () => {
    const { providerToSave } = await import('../../../shared/types')
    expect(providerToSave('ollama')).toEqual({ save: 'ollama', rejected: false })
    expect(providerToSave('nvidia')).toEqual({ rejected: true })
    expect(providerToSave('not-a-provider')).toEqual({ rejected: true })
    expect(providerToSave(undefined)).toEqual({ rejected: false })
  })

  it('llmProviderUnavailable: hidden provider first (even with its key), then missing keys, else available', async () => {
    const { llmProviderUnavailable, PROVIDER_HIDDEN_REASON } = await import('../skills/SkillScreener')
    expect(llmProviderUnavailable('nvidia', { nvidiaApiKey: 'nvapi-x' })).toBe(PROVIDER_HIDDEN_REASON)
    expect(llmProviderUnavailable('openrouter', {})).toBe('OpenRouter is not configured: add a key in Settings → Provider.')
    expect(llmProviderUnavailable('openrouter', { openrouterApiKey: '  ' })).toBe('OpenRouter is not configured: add a key in Settings → Provider.')
    expect(llmProviderUnavailable('openrouter', { openrouterApiKey: 'sk-or-x' })).toBeUndefined()
    for (const p of ['lmstudio', 'mtplx', 'ollama']) expect(llmProviderUnavailable(p, {})).toBeUndefined()
  })
})
