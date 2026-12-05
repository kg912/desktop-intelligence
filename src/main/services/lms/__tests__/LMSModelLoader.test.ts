// specs/lms-load-controls.md 4 and 8 (Loader): one module loads through @lmstudio/sdk, with a fake client here.
import { describe, it, expect, vi } from 'vitest'
import { LMSModelLoader, type LmsClientLike, type LoadRequest } from '../LMSModelLoader'

interface Inst { identifier: string; modelKey: string; config: Record<string, unknown>; ttlMs: number | null; unloaded?: boolean }

function fakeClient(loaded: Inst[] = [], opts: { fail?: string; delayMs?: number } = {}) {
  const calls: Array<{ key: string; opts: Record<string, unknown> }> = []
  const handle = (i: Inst) => ({
    getModelInfo: async () => ({ identifier: i.identifier, modelKey: i.modelKey, ttlMs: i.ttlMs }),
    getLoadConfig: async () => i.config,
    unload: vi.fn(async () => { i.unloaded = true; loaded.splice(loaded.indexOf(i), 1) }),
  })
  const client: LmsClientLike = {
    llm: {
      listLoaded: async () => loaded.map(handle),
      load: async (key, o) => {
        calls.push({ key, opts: o as Record<string, unknown> })
        o.onProgress?.(0.5)
        if (opts.delayMs) await new Promise<void>((res, rej) => {
          const t = setTimeout(res, opts.delayMs)
          o.signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')) })
        })
        if (opts.fail) throw new Error(opts.fail)
        o.onProgress?.(1)
        const inst = { identifier: o.identifier ?? key, modelKey: key, config: o.config, ttlMs: o.ttl ? o.ttl * 1000 : null }
        loaded.push(inst)
        return { identifier: inst.identifier }
      },
    },
  }
  return { client, calls, loaded }
}

const req = (over: Partial<LoadRequest> = {}): LoadRequest => ({ modelKey: 'qwen/q', contextLength: 8192, gpuOffload: true, format: 'gguf', settings: {}, ...over })

describe('LMSModelLoader', () => {
  it('loads with the exact config, the model key as identifier, progress reported', async () => {
    const f = fakeClient()
    const progress: number[] = []
    const r = await new LMSModelLoader(async () => f.client).ensureLoaded(req({ settings: { keepInMemory: false, mmap: true, ttlSeconds: 900 }, onProgress: (p) => progress.push(p) }))
    expect(r).toEqual({ loaded: true })
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].key).toBe('qwen/q')
    expect(f.calls[0].opts).toMatchObject({ identifier: 'qwen/q', ttl: 900, config: { contextLength: 8192, gpu: { ratio: 'max' }, keepModelInMemory: false, tryMmap: true } })
    expect(Object.keys(f.calls[0].opts.config as object).sort()).toEqual(['contextLength', 'gpu', 'keepModelInMemory', 'tryMmap'])
    expect(progress).toEqual([0.5, 1])
  })

  it('no ttl option when Unload when idle is Never; MLX drops the llama.cpp fields', async () => {
    const f = fakeClient()
    await new LMSModelLoader(async () => f.client).ensureLoaded(req({ format: 'mlx', gpuOffload: false, settings: { keepInMemory: false, lazyMode: 'off' } }))
    expect('ttl' in f.calls[0].opts).toBe(false)
    expect(f.calls[0].opts.config).toEqual({ contextLength: 8192 })
  })

  it('already loaded with a matching config: no load', async () => {
    const f = fakeClient([{ identifier: 'qwen/q', modelKey: 'qwen/q', config: { contextLength: 8192, gpu: { ratio: 'max' }, keepModelInMemory: true }, ttlMs: null }])
    expect(await new LMSModelLoader(async () => f.client).ensureLoaded(req())).toEqual({ loaded: false })
    expect(f.calls).toHaveLength(0)
  })

  it('loaded with a different config: that instance is unloaded first, never a second instance', async () => {
    const f = fakeClient([{ identifier: 'qwen/q', modelKey: 'qwen/q', config: { contextLength: 4096, gpu: { ratio: 'max' } }, ttlMs: null }])
    await new LMSModelLoader(async () => f.client).ensureLoaded(req())
    expect(f.calls).toHaveLength(1)
    expect(f.loaded.map((i) => i.config.contextLength)).toEqual([8192])
  })

  it('another model loaded: it is unloaded before the load (one model in memory)', async () => {
    const f = fakeClient([{ identifier: 'other', modelKey: 'other', config: { contextLength: 4096 }, ttlMs: null }])
    await new LMSModelLoader(async () => f.client).ensureLoaded(req())
    expect(f.loaded.map((i) => i.modelKey)).toEqual(['qwen/q'])
  })

  it('a failure rejects with LM Studio\'s message', async () => {
    const f = fakeClient([], { fail: 'Insufficient system resources: about 36.51 GB required' })
    await expect(new LMSModelLoader(async () => f.client).ensureLoaded(req())).rejects.toThrow('Insufficient system resources')
  })

  it('abort: the signal reaches the SDK load and the call rejects', async () => {
    const f = fakeClient([], { delayMs: 10_000 })
    const ac = new AbortController()
    const p = new LMSModelLoader(async () => f.client).ensureLoaded(req({ signal: ac.signal }))
    await vi.waitFor(() => expect(f.calls).toHaveLength(1))
    ac.abort()
    await expect(p).rejects.toThrow()
  })

  it('timeout rejects with a clear message', async () => {
    const f = fakeClient([], { delayMs: 10_000 })
    await expect(new LMSModelLoader(async () => f.client).ensureLoaded(req({ timeoutMs: 20 }))).rejects.toThrow(/timed out after/)
  })

  it('concurrent calls load once', async () => {
    const f = fakeClient([], { delayMs: 20 })
    const loader = new LMSModelLoader(async () => f.client)
    const [a, b] = await Promise.all([loader.ensureLoaded(req()), loader.ensureLoaded(req())])
    expect(f.calls).toHaveLength(1)
    expect(a).toEqual({ loaded: true })
    expect(b).toEqual({ loaded: true })
  })

  it('a different request while one runs waits for it (one load at a time)', async () => {
    const f = fakeClient([], { delayMs: 20 })
    const loader = new LMSModelLoader(async () => f.client)
    await Promise.all([loader.ensureLoaded(req()), loader.ensureLoaded(req({ contextLength: 4096 }))])
    expect(f.calls.map((c) => (c.opts.config as { contextLength: number }).contextLength)).toEqual([8192, 4096])
    expect(f.loaded).toHaveLength(1)
  })
})
