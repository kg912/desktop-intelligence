// specs/lms-load-controls.md 5 (Status), 6 (Readiness), 7 (Warm-up) and 8: the load state, one load, the warm-up gate.
import { describe, it, expect, vi } from 'vitest'
import { LmsRuntime, WARM_UP_TIMEOUT_MS, type LmsRuntimeDeps } from '../LmsRuntime'
import type { LmsApiModel } from '../../../../shared/lmsLoad'

const model = (key: string, loaded: boolean): LmsApiModel => ({ key, format: 'gguf', loaded_instances: loaded ? [{ id: key }] : [] })

function deps(over: Partial<LmsRuntimeDeps> = {}) {
  let loaded = false
  const d: LmsRuntimeDeps & { loads: number; warmUps: number } = {
    loads: 0, warmUps: 0,
    settings: () => ({ backendProvider: 'lmstudio', modelId: 'sel', contextLength: 8192, gpuOffload: true, lmsLoadSettings: {} }),
    fetchModels: async () => [model('sel', loaded), model('other', false)],
    ensureLoaded: vi.fn(async (r) => { d.loads++; r.onProgress?.(0.62); await new Promise((res) => setTimeout(res, 5)); loaded = true; return { loaded: true } }),
    warmUp: vi.fn(async () => { d.warmUps++ }),
    startServer: vi.fn(async () => {}),
    ...over,
  }
  return d
}

describe('LmsRuntime', () => {
  it('a load: loading with real progress, then warming, then loaded', async () => {
    const d = deps({ warmUp: vi.fn(async () => { await new Promise((r) => setTimeout(r, 5)) }) })
    const rt = new LmsRuntime(d)
    const phases: string[] = []
    rt.on('state', (s) => phases.push(s.phase + (s.progress === null ? '' : `:${s.progress}`)))
    expect(await rt.ensureReady()).toEqual({ ok: true })
    expect(phases).toEqual(['loading:0', 'loading:0.62', 'warming', 'loaded'])
    expect(d.ensureLoaded).toHaveBeenCalledWith(expect.objectContaining({ modelKey: 'sel', contextLength: 8192, gpuOffload: true, format: 'gguf' }))
    expect(d.startServer).not.toHaveBeenCalled()
  })

  it('server unreachable: the load starts LM Studio\'s server first, then loads', async () => {
    let up = false
    const d = deps({
      fetchModels: async () => { if (!up) throw new Error('fetch failed'); return [model('sel', false)] },
      startServer: vi.fn(async () => { up = true }),
    })
    const rt = new LmsRuntime(d)
    expect(await rt.ensureReady()).toEqual({ ok: true })
    expect(d.startServer).toHaveBeenCalledTimes(1)
    expect(d.ensureLoaded).toHaveBeenCalledWith(expect.objectContaining({ modelKey: 'sel', format: 'gguf' }))
    expect(rt.getState().phase).toBe('loaded')
  })

  it('server unreachable and cannot be started: failed with the start error, nothing loaded', async () => {
    const d = deps({
      fetchModels: async () => { throw new Error('fetch failed') },
      startServer: vi.fn(async () => { throw new Error('LM Studio\'s server is not running.') }),
    })
    const rt = new LmsRuntime(d)
    expect(await rt.ensureReady()).toEqual({ ok: false, error: 'LM Studio\'s server is not running.' })
    expect(d.ensureLoaded).not.toHaveBeenCalled()
    expect(rt.getState()).toMatchObject({ phase: 'failed', error: 'LM Studio\'s server is not running.' })
  })

  it('already loaded: ensureReady sends nothing and loads nothing', async () => {
    const d = deps({ fetchModels: async () => [model('sel', true)] })
    expect(await new LmsRuntime(d).ensureReady()).toEqual({ ok: true })
    expect(d.ensureLoaded).not.toHaveBeenCalled()
  })

  it('sends while loading join the one load (idle unload covered: a stale "loaded" is re-checked)', async () => {
    const d = deps()
    const rt = new LmsRuntime(d)
    rt.observe([model('sel', true)])
    expect(rt.getState().phase).toBe('loaded')
    const r = await Promise.all([rt.ensureReady(), rt.ensureReady(), rt.ensureReady()])
    expect(r.every((x) => x.ok)).toBe(true)
    expect(d.loads).toBe(1)
    expect(d.warmUps).toBe(1)
  })

  it('a send during warm-up waits for it to finish', async () => {
    let release!: () => void
    const d = deps({ warmUp: vi.fn(() => new Promise<void>((r) => { release = r })) })
    const rt = new LmsRuntime(d)
    void rt.load()
    await vi.waitFor(() => expect(rt.getState().phase).toBe('warming'))
    let sent = false
    const p = rt.ensureReady().then(() => { sent = true })
    await new Promise((r) => setTimeout(r, 10))
    expect(sent).toBe(false)
    release()
    await p
    expect(sent).toBe(true)
  })

  it('a failed warm-up releases the queue', async () => {
    const d = deps({ warmUp: vi.fn(async () => { throw new Error('boom') }) })
    expect(await new LmsRuntime(d).ensureReady()).toEqual({ ok: true })
  })

  it('a warm-up over 120 s is aborted and releases the queue', async () => {
    vi.useFakeTimers()
    try {
      let aborted = false
      const d = deps({ warmUp: vi.fn((signal: AbortSignal) => new Promise<void>((_, rej) => signal.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')) }))) })
      const rt = new LmsRuntime(d)
      const p = rt.ensureReady()
      await vi.advanceTimersByTimeAsync(10)
      expect(rt.getState().phase).toBe('warming')
      await vi.advanceTimersByTimeAsync(WARM_UP_TIMEOUT_MS)
      expect(await p).toEqual({ ok: true })
      expect(aborted).toBe(true)
      expect(rt.getState().phase).toBe('loaded')
    } finally { vi.useRealTimers() }
  })

  it('warm-up off for this model: no warm-up', async () => {
    const d = deps({ settings: () => ({ backendProvider: 'lmstudio', modelId: 'sel', contextLength: 8192, lmsLoadSettings: { sel: { warmUp: false } } }) })
    await new LmsRuntime(d).ensureReady()
    expect(d.warmUp).not.toHaveBeenCalled()
  })

  it('a failed load: failed with the error; polls keep it until a load succeeds; Retry loads again', async () => {
    let fail = true
    const d = deps({ ensureLoaded: vi.fn(async () => { if (fail) throw new Error('Insufficient system resources'); return { loaded: true } }) })
    const rt = new LmsRuntime(d)
    expect(await rt.ensureReady()).toEqual({ ok: false, error: 'Insufficient system resources' })
    expect(rt.getState()).toMatchObject({ phase: 'failed', error: 'Insufficient system resources' })
    rt.observe([model('sel', false)])
    expect(rt.getState().phase).toBe('failed')
    fail = false
    expect(await rt.ensureReady()).toEqual({ ok: true })
  })

  it('readiness from polls: selected loaded, only another loaded, none, unreachable (not loaded, not failed)', () => {
    const rt = new LmsRuntime(deps())
    rt.observe([model('sel', true)]); expect(rt.getState().phase).toBe('loaded')
    rt.observe([model('sel', false), model('other', true)]); expect(rt.getState().phase).toBe('not-loaded')
    rt.observe([]); expect(rt.getState().phase).toBe('not-loaded')
    rt.observe(null); expect(rt.getState().phase).toBe('not-loaded')
  })

  it('another provider: ensureReady is a no-op', async () => {
    const d = deps({ settings: () => ({ backendProvider: 'openrouter' }) })
    expect(await new LmsRuntime(d).ensureReady()).toEqual({ ok: true })
    expect(d.ensureLoaded).not.toHaveBeenCalled()
  })

  it('a forced load (Settings reload) runs after the current one, with the settings read then', async () => {
    const d = deps()
    const rt = new LmsRuntime(d)
    const a = rt.load()
    const b = rt.load({ force: true })
    expect((await a).ok && (await b).ok).toBe(true)
    expect(d.loads).toBe(2)
  })
})

describe('LmsRuntime override (Settings reload before saving)', () => {
  it('loads the requested model and context, and warms that model', async () => {
    const d = deps()
    await new LmsRuntime(d).load({ force: true, override: { modelId: 'other', contextLength: 4096, gpuOffload: false } })
    await vi.waitFor(() => expect(d.warmUp).toHaveBeenCalled())
    expect(d.ensureLoaded).toHaveBeenCalledWith(expect.objectContaining({ modelKey: 'other', contextLength: 4096, gpuOffload: false }))
    expect(d.warmUp).toHaveBeenCalledWith(expect.any(AbortSignal), 'other')
  })
})
