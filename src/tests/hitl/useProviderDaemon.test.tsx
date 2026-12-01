/**
 * specs/provider-settings.md U9: useProviderDaemon generalises the MTPLX panel's gating
 * (`mtplxReady = activeProvider === 'mtplx' && daemon.phase === 'ready'`) to LM Studio. Each provider reads its own
 * daemon channels. The MTPLX panel now uses the hook; InferenceProviderSettingsPanel.test.tsx stays unedited.
 * Only the preload API is mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useProviderDaemon } from '../../renderer/src/hooks/useProviderDaemon'
import type { DaemonPhase, DaemonState } from '../../shared/types'

const d = (phase: DaemonPhase, error: string | null = null): DaemonState => ({ phase, error, stderr: null })

const subs: Record<string, ((s: DaemonState) => void) | null> = { lms: null, mtplx: null }
const api = {
  getDaemonState: vi.fn(),
  retryDaemon: vi.fn(),
  onDaemonStateChange: vi.fn((cb: (s: DaemonState) => void) => { subs.lms = cb; return () => { subs.lms = null } }),
  getMtplxDaemonState: vi.fn(),
  retryMtplxDaemon: vi.fn(),
  onMtplxDaemonStateChange: vi.fn((cb: (s: DaemonState) => void) => { subs.mtplx = cb; return () => { subs.mtplx = null } }),
}
;(window as any).api = api

beforeEach(() => {
  vi.clearAllMocks()
  api.getDaemonState.mockResolvedValue(d('idle'))
  api.getMtplxDaemonState.mockResolvedValue(d('idle'))
  api.retryDaemon.mockResolvedValue(d('starting-server'))
  api.retryMtplxDaemon.mockResolvedValue(d('starting-server'))
})

describe.each([
  ['lmstudio', 'getDaemonState', 'retryDaemon', 'lms'],
  ['mtplx', 'getMtplxDaemonState', 'retryMtplxDaemon', 'mtplx'],
] as const)('%s', (provider, get, retry, sub) => {
  it('ready only when it is the running provider and its daemon is ready', async () => {
    api[get].mockResolvedValue(d('ready'))
    const { result } = renderHook(() => useProviderDaemon(provider, provider))
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.daemon.phase).toBe('ready')
  })

  it('not ready while starting, and follows a live change to ready', async () => {
    api[get].mockResolvedValue(d('starting-server'))
    const { result } = renderHook(() => useProviderDaemon(provider, provider))
    await waitFor(() => expect(result.current.daemon.phase).toBe('starting-server'))
    expect(result.current.ready).toBe(false)
    act(() => subs[sub]!(d('ready')))
    expect(result.current.ready).toBe(true)
  })

  it('error: not ready, the error is exposed, retry calls its own retry channel and takes its state', async () => {
    api[get].mockResolvedValue(d('error', 'boom'))
    const { result } = renderHook(() => useProviderDaemon(provider, provider))
    await waitFor(() => expect(result.current.daemon.error).toBe('boom'))
    expect(result.current.ready).toBe(false)
    await act(async () => { result.current.retry() })
    expect(api[retry]).toHaveBeenCalledTimes(1)
    expect(result.current.daemon.phase).toBe('starting-server')
  })

  it('never ready when another provider is running, even if the daemon reports ready', async () => {
    api[get].mockResolvedValue(d('ready'))
    const other = provider === 'mtplx' ? 'lmstudio' : 'mtplx'
    const { result } = renderHook(() => useProviderDaemon(other, provider))
    await waitFor(() => expect(result.current.daemon.phase).toBe('ready'))
    expect(result.current.ready).toBe(false)
  })

  it('a change of running provider re-evaluates readiness', async () => {
    api[get].mockResolvedValue(d('ready'))
    const { result, rerender } = renderHook(({ active }) => useProviderDaemon(active, provider), { initialProps: { active: 'openrouter' as string } })
    await waitFor(() => expect(result.current.daemon.phase).toBe('ready'))
    expect(result.current.ready).toBe(false)
    rerender({ active: provider })
    expect(result.current.ready).toBe(true)
  })

  it('unsubscribes on unmount', async () => {
    const { unmount } = renderHook(() => useProviderDaemon(provider, provider))
    await waitFor(() => expect(subs[sub]).not.toBeNull())
    unmount()
    expect(subs[sub]).toBeNull()
  })
})

it('each provider reads only its own channels', async () => {
  renderHook(() => useProviderDaemon('lmstudio', 'lmstudio'))
  await waitFor(() => expect(api.getDaemonState).toHaveBeenCalled())
  expect(api.getMtplxDaemonState).not.toHaveBeenCalled()
  expect(api.onMtplxDaemonStateChange).not.toHaveBeenCalled()
})
