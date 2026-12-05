/**
 * LMSModelLoader (specs/lms-load-controls.md 4): the one place the app loads an LM Studio model, through
 * @lmstudio/sdk instead of `lms load` (which cannot send keepModelInMemory, tryMmap or lazyMode).
 *
 * - Sends buildLoadConfig's config; ttl only when set. LM Studio's own saved config files are never written.
 * - Already loaded with a matching config: no load, nothing else touched. Otherwise every loaded LLM is unloaded first, so there is
 *   never a second instance of the model (and never two big models in memory), then the model is loaded with its
 *   key as identifier (the SDK refuses a load whose identifier is in use).
 * - One load at a time: an identical request joins the running one; a different one waits for it.
 */
import { buildLoadConfig, loadConfigMatches, type LmsModelFormat, type LmsModelLoadSettings } from '../../../shared/lmsLoad'

/** The part of LMStudioClient the loader uses (a fake in tests; lmsClient.ts gives the real one). */
export interface LmsClientLike {
  llm: {
    listLoaded(): Promise<Array<{
      getModelInfo(): Promise<{ identifier: string; modelKey: string; ttlMs?: number | null }>
      getLoadConfig(): Promise<Record<string, unknown>>
      unload(): Promise<void>
    }>>
    load(modelKey: string, opts: {
      config: Record<string, unknown>
      identifier?: string
      ttl?: number
      signal?: AbortSignal
      onProgress?: (progress: number) => void
    }): Promise<{ identifier: string }>
  }
}

export interface LoadRequest {
  modelKey: string
  contextLength: number
  gpuOffload: boolean
  format: LmsModelFormat | null
  settings: LmsModelLoadSettings
  onProgress?: (progress: number) => void
  signal?: AbortSignal
  timeoutMs?: number
}

export const LOAD_TIMEOUT_MS = 180_000

export class LMSModelLoader {
  private running: { key: string; promise: Promise<{ loaded: boolean }> } | null = null
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly getClient: () => Promise<LmsClientLike>) {}

  ensureLoaded(req: LoadRequest): Promise<{ loaded: boolean }> {
    const config = buildLoadConfig(req)
    const key = JSON.stringify([req.modelKey, config, req.settings.ttlSeconds ?? null])
    if (this.running?.key === key) return this.running.promise
    const promise = this.tail.catch(() => undefined).then(() => this.run(req, config))
    const entry = { key, promise }
    this.running = entry
    this.tail = promise
    void promise.catch(() => undefined).finally(() => { if (this.running === entry) this.running = null })
    return promise
  }

  private async run(req: LoadRequest, config: Record<string, unknown>): Promise<{ loaded: boolean }> {
    const client = await this.getClient()
    const ttl = req.settings.ttlSeconds
    const instances = await Promise.all((await client.llm.listLoaded()).map(async (h) => ({ h, info: await h.getModelInfo() })))
    const mine = instances.filter(({ info }) => info.modelKey === req.modelKey || info.identifier === req.modelKey)
    if (mine.length === 1) {
      const have = { config: await mine[0].h.getLoadConfig(), ttlSeconds: mine[0].info.ttlMs ? Math.round(mine[0].info.ttlMs / 1000) : null }
      if (loadConfigMatches(config, ttl, have)) return { loaded: false }
    }
    for (const { h } of instances) await h.unload()

    const timeoutMs = req.timeoutMs ?? LOAD_TIMEOUT_MS
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout
    try {
      await client.llm.load(req.modelKey, {
        config,
        identifier: req.modelKey,
        ...(ttl === undefined ? {} : { ttl }),
        signal,
        ...(req.onProgress ? { onProgress: req.onProgress } : {}),
      })
    } catch (err) {
      if (timeout.aborted && !req.signal?.aborted) throw new Error(`Model load timed out after ${Math.round(timeoutMs / 1000)}s`)
      throw err
    }
    return { loaded: true }
  }
}
