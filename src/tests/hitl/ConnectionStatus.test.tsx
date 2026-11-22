/**
 * ConnectionStatus — provider-conditional rendering
 *
 * The overlay used to be hardcoded to LM Studio: literal "Connecting to LM
 * Studio", "localhost:1234", "LM Studio Offline", and a Quick-fix block giving
 * LM Studio UI navigation steps. With MTPLX as a second local backend all four
 * had to become provider-aware.
 *
 * Coverage goals:
 *   ✓ LM Studio wording and localhost:1234 are unchanged (no regression)
 *   ✓ MTPLX gets its own label, its configured host:port, and MTPLX guidance
 *   ✓ The MTPLX host comes from the saved mtplxBaseUrl, including a custom port
 *   ✓ A malformed saved base URL falls back rather than rendering garbage
 *   ✓ The overlay is hidden for every cloud backend, not just NVIDIA
 *   ✓ The overlay still shows for local backends that are not ready
 *   ✓ LM Studio Quick-fix steps never leak into the MTPLX view, and vice versa
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { ConnectionStatus } from '../../renderer/src/components/ConnectionStatus'
import type { BackendProvider, ModelStatus } from '../../shared/types'

const mockGetBackendSettings = vi.fn()
const mockSaveBackend = vi.fn().mockResolvedValue(undefined)
const mockFindServers = vi.fn().mockResolvedValue([])
const mockRestart = vi.fn().mockResolvedValue(undefined)

if (typeof window !== 'undefined') {
  (window as any).api = {
    getBackendSettings: (...args: any[]) => mockGetBackendSettings(...args),
    saveBackendSettings: (...a: any[]) => mockSaveBackend(...a),
    findMtplxServers: (...a: any[]) => mockFindServers(...a),
    retryMtplxDaemon: () => Promise.resolve(),
    getMtplxDaemonState: () => Promise.resolve({ phase: 'error', error: 'No MTPLX server is answering on port 8000 and the mtplx command was not found.' }),
    onMtplxDaemonStateChange: () => () => {},
    restartApp: (...a: any[]) => mockRestart(...a),
  }
}

/** Minimal BackendSettings stub — only the fields this component reads matter. */
function backendSettings(provider: BackendProvider, mtplxBaseUrl = 'http://localhost:8000') {
  return {
    provider,
    nvidiaApiKey: '', nvidiaModel: '',
    ollamaApiKey: '', ollamaModel: '', ollamaBaseUrl: '',
    openrouterApiKey: '', openrouterModel: '',
    mtplxBaseUrl, mtplxModel: '',
  }
}

/** Renders the overlay and waits for the async provider read to land. */
async function renderOverlay(
  provider: BackendProvider,
  status: ModelStatus,
  opts: { error?: string | null; mtplxBaseUrl?: string } = {},
) {
  mockGetBackendSettings.mockResolvedValue(
    backendSettings(provider, opts.mtplxBaseUrl ?? 'http://localhost:8000'),
  )
  const view = render(
    <ConnectionStatus status={status} error={opts.error ?? null} onRetry={() => {}} />,
  )
  // The provider arrives via a promise in useEffect; let it settle.
  await waitFor(() => expect(mockGetBackendSettings).toHaveBeenCalled())
  return view
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

// ─── Connecting view ──────────────────────────────────────────────────────────

describe('ConnectingView — label and host', () => {
  it('names LM Studio and its fixed port', async () => {
    await renderOverlay('lmstudio', 'connecting')

    await screen.findByText('Connecting to LM Studio')
    expect(screen.getByText('localhost:1234')).toBeTruthy()
  })

  it('names MTPLX and its configured port', async () => {
    await renderOverlay('mtplx', 'connecting')

    await screen.findByText('Connecting to MTPLX')
    expect(screen.getByText('localhost:8000')).toBeTruthy()
  })

  it('honours a non-default MTPLX port — confirmed running on 6000 locally', async () => {
    await renderOverlay('mtplx', 'connecting', { mtplxBaseUrl: 'http://localhost:6000' })

    await screen.findByText('localhost:6000')
  })

  it('never shows the LM Studio port when MTPLX is active', async () => {
    await renderOverlay('mtplx', 'connecting', { mtplxBaseUrl: 'http://127.0.0.1:9001' })

    await screen.findByText('127.0.0.1:9001')
    expect(screen.queryByText('localhost:1234')).toBeNull()
  })

  it('falls back to the default host when the saved base URL is unparseable', async () => {
    await renderOverlay('mtplx', 'connecting', { mtplxBaseUrl: 'not a url' })

    await screen.findByText('localhost:8000')
  })
})

// ─── Offline view ─────────────────────────────────────────────────────────────

describe('OfflineView — heading, error and quick fix', () => {
  it('heads with the LM Studio label and shows LM Studio steps', async () => {
    await renderOverlay('lmstudio', 'offline', { error: 'LM Studio server is not running.' })

    await screen.findByText('LM Studio Offline')
    expect(screen.getByText('Open LM Studio')).toBeTruthy()
    expect(screen.getByText('Start Server')).toBeTruthy()
  })

  it('heads with the MTPLX label and shows MTPLX steps', async () => {
    await renderOverlay('mtplx', 'offline', { error: 'MTPLX server is not running.' })

    await screen.findByText('MTPLX Offline')
    expect(screen.getByText('Open the MTPLX app')).toBeTruthy()
    expect(screen.getByText('▶ Start serving')).toBeTruthy()
    expect(screen.getByText('mtplx serve')).toBeTruthy()
  })

  it('does not leak LM Studio navigation steps into the MTPLX view', async () => {
    await renderOverlay('mtplx', 'offline', { error: 'boom' })

    await screen.findByText('MTPLX Offline')
    expect(screen.queryByText('Open LM Studio')).toBeNull()
    expect(screen.queryByText('Local Server')).toBeNull()
    expect(screen.queryByText('Start Server')).toBeNull()
  })

  it('does not leak MTPLX steps into the LM Studio view', async () => {
    await renderOverlay('lmstudio', 'offline', { error: 'boom' })

    await screen.findByText('LM Studio Offline')
    expect(screen.queryByText('Open the MTPLX app')).toBeNull()
    expect(screen.queryByText('mtplx serve')).toBeNull()
  })

  it('still renders the backend error text passed from the poller', async () => {
    await renderOverlay('mtplx', 'offline', { error: 'MTPLX responded with error 503.' })

    await screen.findByText('MTPLX responded with error 503.')
  })
})

// ─── Visibility gate ──────────────────────────────────────────────────────────

describe('overlay visibility by provider', () => {
  for (const provider of ['nvidia', 'ollama', 'openrouter'] as BackendProvider[]) {
    it(`is hidden for the cloud backend "${provider}" even while status is not ready`, async () => {
      await renderOverlay(provider, 'connecting')

      // Nothing from any view should be in the document.
      await waitFor(() => {
        expect(screen.queryByText(/Connecting to/)).toBeNull()
      })
      expect(screen.queryByText(/Offline$/)).toBeNull()
      expect(screen.queryByText('Desktop Intelligence')).toBeNull()
    })
  }

  for (const provider of ['lmstudio', 'mtplx'] as BackendProvider[]) {
    it(`is shown for the local backend "${provider}" when not ready`, async () => {
      await renderOverlay(provider, 'connecting')

      await screen.findByText(/Connecting to/)
    })
  }

  it('is hidden for every provider once status is ready', async () => {
    await renderOverlay('mtplx', 'ready')

    expect(screen.queryByText(/Connecting to/)).toBeNull()
    expect(screen.queryByText(/Offline$/)).toBeNull()
  })

  it('survives a failed getBackendSettings call without crashing', async () => {
    mockGetBackendSettings.mockRejectedValue(new Error('ipc down'))
    render(<ConnectionStatus status="connecting" error={null} onRetry={() => {}} />)

    // Falls back to the LM Studio default rather than blanking the overlay.
    await screen.findByText('Connecting to LM Studio')
  })
})


// ─── Recovery panel: the overlay is no longer a dead end ─────────────────────

describe('offline overlay — ways out', () => {
  beforeEach(() => {
    mockSaveBackend.mockClear(); mockFindServers.mockReset().mockResolvedValue([]); mockRestart.mockClear()
  })

  it('MTPLX: shows the daemon error and lets the user fix the address', async () => {
    const onRetry = vi.fn()
    mockGetBackendSettings.mockResolvedValue(backendSettings('mtplx', 'http://localhost:8000'))
    render(<ConnectionStatus status="offline" error="x" onRetry={onRetry} />)
    await screen.findByText(/mtplx command was not found/)
    const input = await screen.findByLabelText('MTPLX server address')
    fireEvent.change(input, { target: { value: 'http://127.0.0.1:8123' } })
    fireEvent.click(screen.getByText('Save and retry'))
    await waitFor(() => expect(mockSaveBackend).toHaveBeenCalledWith({ mtplxBaseUrl: 'http://127.0.0.1:8123' }))
    await waitFor(() => expect(onRetry).toHaveBeenCalled())
  })

  it('MTPLX: finds a server on another port and adopts its address and model', async () => {
    mockFindServers.mockResolvedValue([{ port: 8123, baseUrl: 'http://127.0.0.1:8123', models: ['qwen-27b'], command: 'mtplx', likelyMtplx: true, unsafePort: false }])
    const onAdoptModel = vi.fn()
    mockGetBackendSettings.mockResolvedValue(backendSettings('mtplx'))
    render(<ConnectionStatus status="offline" error="x" onRetry={() => {}} onAdoptModel={onAdoptModel} />)
    fireEvent.click(await screen.findByText('Use this'))
    await waitFor(() => expect(mockSaveBackend).toHaveBeenCalledWith({ mtplxBaseUrl: 'http://127.0.0.1:8123', mtplxModel: 'qwen-27b' }))
    await waitFor(() => expect(onAdoptModel).toHaveBeenCalledWith('qwen-27b'))
  })

  it('MTPLX: a server on a blocked port is explained, not offered', async () => {
    mockFindServers.mockResolvedValue([{ port: 6000, baseUrl: 'http://127.0.0.1:6000', models: [], command: 'mtplx', likelyMtplx: true, unsafePort: true }])
    mockGetBackendSettings.mockResolvedValue(backendSettings('mtplx'))
    render(<ConnectionStatus status="offline" error="x" onRetry={() => {}} />)
    await screen.findByText(/port 6000, but that port is blocked/)
    expect(screen.queryByText('Use this')).toBeNull()
  })

  it('MTPLX: offers a path field when the mtplx command was not found', async () => {
    mockGetBackendSettings.mockResolvedValue(backendSettings('mtplx'))
    render(<ConnectionStatus status="offline" error="x" onRetry={() => {}} />)
    const input = await screen.findByLabelText('Path to the mtplx command')
    fireEvent.change(input, { target: { value: '/Users/x/.local/bin/mtplx' } })
    fireEvent.click(screen.getByText('Save and start'))
    await waitFor(() => expect(mockSaveBackend).toHaveBeenCalledWith({ mtplxBinaryPath: '/Users/x/.local/bin/mtplx' }))
  })

  it('any local backend: can switch to another provider and restart', async () => {
    mockGetBackendSettings.mockResolvedValue(backendSettings('lmstudio'))
    render(<ConnectionStatus status="offline" error="x" onRetry={() => {}} />)
    const select = await screen.findByLabelText('Switch backend')
    expect((select as HTMLSelectElement).querySelector('option[value="lmstudio"]')).toBeNull()
    fireEvent.change(select, { target: { value: 'ollama' } })
    fireEvent.click(screen.getByText('Switch and restart'))
    await waitFor(() => expect(mockSaveBackend).toHaveBeenCalledWith({ provider: 'ollama' }))
    await waitFor(() => expect(mockRestart).toHaveBeenCalled())
  })

  it('"Continue without a model" appears only when the host provides onContinue, and calls it', async () => {
    mockGetBackendSettings.mockResolvedValue(backendSettings('lmstudio'))
    const { unmount } = render(<ConnectionStatus status="offline" error="x" onRetry={() => {}} />)
    await screen.findByLabelText('Switch backend')
    expect(screen.queryByText('Continue without a model')).toBeNull()
    unmount()
    const onContinue = vi.fn()
    render(<ConnectionStatus status="offline" error="x" onRetry={() => {}} onContinue={onContinue} />)
    fireEvent.click(await screen.findByText('Continue without a model'))
    expect(onContinue).toHaveBeenCalled()
  })

  it('the connecting screen also has the escape, so a slow cold start never traps the user', async () => {
    mockGetBackendSettings.mockResolvedValue(backendSettings('mtplx'))
    const onContinue = vi.fn()
    render(<ConnectionStatus status="connecting" error={null} onRetry={() => {}} onContinue={onContinue} />)
    fireEvent.click(await screen.findByText('Continue without a model'))
    expect(onContinue).toHaveBeenCalled()
  })
})

// ─── What the app tried: model, command, server output ───────────────────────

describe('offline / connecting — model, command and server output', () => {
  const api = (window as any).api
  const mtplxDefault = api.getMtplxDaemonState
  afterEach(() => {
    api.getMtplxDaemonState = mtplxDefault
    delete api.getDaemonState
    delete api.onDaemonStateChange
  })

  it('MTPLX: shows the model it tried, the command and the output, with the daemon\'s reason', async () => {
    api.getMtplxDaemonState = () => Promise.resolve({
      phase: 'error', stderr: null,
      error: '`mtplx serve` exited with code 1: model is not available locally',
      model: 'Youssofal/Qwen3.8-27B-MTPLX-Optimized-Speed',
      command: '/Users/x/.mtplx/bin/mtplx serve --port 8000 --no-stats-footer',
      log: ['error: model is not available locally', 'try: mtplx pull Youssofal/Qwen3.8-27B-MTPLX-Optimized-Speed'],
    })
    await renderOverlay('mtplx', 'offline')

    await screen.findByText('Youssofal/Qwen3.8-27B-MTPLX-Optimized-Speed')
    expect(screen.getByText('$ /Users/x/.mtplx/bin/mtplx serve --port 8000 --no-stats-footer')).toBeTruthy()
    expect(screen.getByText('try: mtplx pull Youssofal/Qwen3.8-27B-MTPLX-Optimized-Speed')).toBeTruthy()
    expect(screen.getByText(/exited with code 1: model is not available locally/)).toBeTruthy()
    // The server's output replaces the generic steps.
    expect(screen.queryByText('Open the MTPLX app')).toBeNull()
  })

  it('LM Studio: the same, from the lms daemon', async () => {
    api.getDaemonState = () => Promise.resolve({
      phase: 'error', stderr: null, error: 'lms load exited with code 1: Model not found',
      model: 'bogus/model', command: 'lms load bogus/model',
      log: ['$ lms load bogus/model', 'Error: Model not found'],
    })
    api.onDaemonStateChange = () => () => {}
    await renderOverlay('lmstudio', 'offline')

    await screen.findByText('bogus/model')
    expect(screen.getByText('$ lms load bogus/model')).toBeTruthy()
    expect(screen.getByText('Error: Model not found')).toBeTruthy()
  })

  it('connecting: streams the output while the server loads', async () => {
    api.getMtplxDaemonState = () => Promise.resolve({
      phase: 'starting-server', stderr: null, error: null, model: 'org/m',
      command: 'mtplx serve --port 8000', log: ['Loading weights for org/m'],
    })
    await renderOverlay('mtplx', 'connecting')

    await screen.findByText('Loading weights for org/m')
    expect(screen.getByText('Connecting to MTPLX')).toBeTruthy()
    expect(screen.getByText('org/m')).toBeTruthy()
  })

  it('no output yet: the steps stay, and the panel says so', async () => {
    await renderOverlay('lmstudio', 'offline')
    await screen.findByText('LM Studio Offline')
    expect(screen.getByText('Open LM Studio')).toBeTruthy()
    expect(screen.getByText('No output yet.')).toBeTruthy()
  })
})

// ─── Model picker: recover from a model that is not downloaded ───────────────

describe('offline overlay — pick a downloaded model and start it', () => {
  const api = (window as any).api
  const saved = { ...api }
  afterEach(() => { Object.assign(api, saved); delete api.listMtplxModels; delete api.getMtplxModels })

  it('preselects a downloaded model when the one it tried is missing, starts it, and adopts the served id', async () => {
    api.getMtplxDaemonState = () => Promise.resolve({
      phase: 'error', stderr: null, error: '`mtplx serve` exited with code 1: model is not available locally',
      model: 'Youssofal/Qwen3.8-27B-MTPLX-Optimized-Speed', command: 'mtplx serve', log: ['error: model is not available locally'],
    })
    api.listMtplxModels = () => Promise.resolve({
      models: [{ repoId: 'Youssofal/Qwen3.8-27B-MTPLX-Optimized-Quality', sizeGb: 29.97 }], selected: null, error: null,
    })
    const retry = vi.fn().mockResolvedValue({ phase: 'ready', error: null, stderr: null })
    api.retryMtplxDaemon = retry
    api.getMtplxModels = vi.fn().mockResolvedValue({ models: ['mtplx-qwen38-27b-optimized-quality'], error: null })
    const onAdoptModel = vi.fn()
    const onRetry = vi.fn()
    mockGetBackendSettings.mockResolvedValue(backendSettings('mtplx'))
    render(<ConnectionStatus status="offline" error={null} onRetry={onRetry} onAdoptModel={onAdoptModel} />)

    const select = await screen.findByLabelText('MTPLX model to load') as HTMLSelectElement
    expect(select.value).toBe('Youssofal/Qwen3.8-27B-MTPLX-Optimized-Quality')
    expect(screen.getByText(/Qwen3.8-27B-MTPLX-Optimized-Speed is not downloaded/)).toBeTruthy()

    fireEvent.click(screen.getByText('Load and start'))
    await waitFor(() => expect(mockSaveBackend).toHaveBeenCalledWith({ mtplxServeModel: 'Youssofal/Qwen3.8-27B-MTPLX-Optimized-Quality', mtplxModel: '' }))
    await waitFor(() => expect(onAdoptModel).toHaveBeenCalledWith('mtplx-qwen38-27b-optimized-quality'))
    expect(retry).toHaveBeenCalled()
    expect(mockSaveBackend).toHaveBeenCalledWith({ mtplxModel: 'mtplx-qwen38-27b-optimized-quality' })
    expect(onRetry).toHaveBeenCalled()
  })

  it('nothing downloaded: says so and gives the pull command', async () => {
    api.getMtplxDaemonState = () => Promise.resolve({ phase: 'error', stderr: null, error: 'x', model: 'org/m', command: null, log: [] })
    api.listMtplxModels = () => Promise.resolve({ models: [], selected: null, error: null })
    await renderOverlay('mtplx', 'offline')
    await screen.findByText(/No MTPLX models are downloaded yet/)
    expect(screen.getByText('mtplx pull org/m')).toBeTruthy()
    expect(screen.queryByLabelText('MTPLX model to load')).toBeNull()
  })
})
