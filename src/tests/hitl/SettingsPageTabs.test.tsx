/**
 * specs/provider-settings.md U11: one "Provider" tab replaces Model and Backend. Old tab ids resolve to it, it is
 * first, the nav list is vertically centred, every call site opens it, and no copy points at the old tabs.
 * Only the preload API is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { SettingsPage, resolveSettingsTab } from '../../renderer/src/components/settings/SettingsPage'
import { ModelStoreProvider } from '../../renderer/src/store/ModelStore'
import { GOLDEN_MODEL_CONFIG } from '../fixtures/providerSettings.golden'

const daemon = { phase: 'ready', error: null, stderr: null }
;(window as any).api = {
  getBackendSettings: vi.fn().mockResolvedValue({ provider: 'lmstudio', ollamaBaseUrl: 'https://ollama.com', ollamaApiKey: '', ollamaModel: '', openrouterApiKey: '', openrouterModel: '', openrouterReasoningEffort: 'auto', mtplxBaseUrl: 'http://localhost:8000', mtplxModel: '', nvidiaApiKey: '', nvidiaModel: '' }),
  getModelConfig: vi.fn().mockResolvedValue({ ...GOLDEN_MODEL_CONFIG }),
  getAvailableModels: vi.fn().mockResolvedValue([]),
  getDaemonState: vi.fn().mockResolvedValue(daemon),
  onDaemonStateChange: vi.fn(() => () => {}),
  retryDaemon: vi.fn(),
  getMtplxDaemonState: vi.fn().mockResolvedValue(daemon),
  onMtplxDaemonStateChange: vi.fn(() => () => {}),
  retryMtplxDaemon: vi.fn(),
  getOllamaModels: vi.fn().mockResolvedValue({ models: [], error: null }),
  getMtplxModels: vi.fn().mockResolvedValue({ models: [], error: null }),
  getOpenRouterModels: vi.fn().mockResolvedValue({ models: [], error: null }),
  getOpenRouterStats: vi.fn().mockResolvedValue({ credits: null, error: null }),
}

const renderPage = (initialTab?: any) =>
  render(<ModelStoreProvider><SettingsPage onClose={() => {}} initialTab={initialTab} /></ModelStoreProvider>)

const NAV = ['Provider', 'Web Search', 'MCP Servers', 'File System Access', 'Shell Tooling', 'Skills', 'RAG', 'Multi-Agent', 'Debug', 'About']

beforeEach(() => vi.clearAllMocks())
afterEach(() => cleanup())

describe('resolveSettingsTab (the only place the old ids survive)', () => {
  it('maps model and backend to provider', () => {
    expect(resolveSettingsTab('model')).toBe('provider')
    expect(resolveSettingsTab('backend')).toBe('provider')
  })
  it('keeps every current id', () => {
    for (const t of ['provider', 'websearch', 'tools', 'files', 'shell', 'skills', 'rag', 'agents', 'debug', 'about']) expect(resolveSettingsTab(t)).toBe(t)
  })
  it('anything else opens provider', () => {
    expect(resolveSettingsTab(undefined)).toBe('provider')
    expect(resolveSettingsTab('nope')).toBe('provider')
    expect(resolveSettingsTab(3)).toBe('provider')
  })
})

describe('SettingsPage', () => {
  it('nav order: Provider first, no Model or Backend entry', () => {
    renderPage()
    const labels = screen.getAllByRole('button').map((b) => b.textContent).filter((t) => NAV.includes(t!) || t === 'Model' || t === 'Backend')
    expect(labels).toEqual(NAV)
  })

  it('the nav list is vertically centred in the space under the header', () => {
    renderPage()
    const nav = screen.getByRole('navigation')
    expect(nav.style.flex).toMatch(/^1/)
    expect(nav.style.justifyContent).toBe('center')
  })

  it('opens on Provider by default', async () => {
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Provider', level: 1 })).toBeTruthy()
  })

  it.each(['model', 'backend'])('a deep link to the old "%s" tab opens Provider', async (old) => {
    renderPage(old)
    expect(await screen.findByRole('heading', { name: 'Provider', level: 1 })).toBeTruthy()
  })
})

describe('source sweep', () => {
  const root = join(__dirname, '..', '..')
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) { if (n !== 'node_modules' && n !== '__tests__' && n !== 'tests') walk(p); continue }
      if (/\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n)) files.push(p)
    }
  }
  walk(root)

  it('no call site opens the old tab ids', () => {
    const hits = files.filter((f) => /setSettingsTab\(\s*['"](model|backend)['"]|initialTab=\s*["'](model|backend)["']/.test(readFileSync(f, 'utf8')))
    expect(hits).toEqual([])
  })

  it('no copy points at the old Backend or Model tab', () => {
    const hits = files.filter((f) => /Settings → (Backend|Model)\b/.test(readFileSync(f, 'utf8')))
    expect(hits).toEqual([])
  })
})
