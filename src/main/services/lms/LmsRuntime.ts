/**
 * LmsRuntime (specs/lms-load-controls.md 5, 6, 7): the LM Studio load state the chat dock and the Active model pill
 * show, the one load the app runs at a time, and the warm-up after it.
 *
 * - load(): loads the selected model with its saved settings (LMSModelLoader), then warms it up in the background.
 *   Resolves when the load ends. A call while one runs joins it; `force` (Settings reload, first launch) runs a new
 *   one after it, with the settings read then.
 * - ensureReady(): what a chat send waits for. Re-checks /api/v1/models (a model unloaded when idle is not "loaded"
 *   any more), starts or joins the load, and waits for the warm-up, so no chat request reaches LM Studio before the
 *   load ends and just-in-time loading never starts a second load.
 * - observe(): the poller's model list. Ignored while loading or warming; a failed load stays failed until a load
 *   succeeds or the model shows up loaded. An unreachable server (null) is "not loaded", never a failed model: the
 *   next load starts the server first (deps.startServer) — LM Studio can be running with its API server stopped.
 * A warm-up that fails or runs past WARM_UP_TIMEOUT_MS releases the queue.
 */
import { EventEmitter } from 'events'
import { findModel, formatOf, selectedIsLoaded, sanitizeModelLoadSettings, type LmsApiModel, type LmsLoadSettingsMap, type LmsLoadState } from '../../../shared/lmsLoad'
import type { LoadRequest } from './LMSModelLoader'

export const WARM_UP_TIMEOUT_MS = 120_000

export interface LmsRuntimeDeps {
  settings(): { backendProvider?: string; modelId?: string; contextLength?: number; gpuOffload?: boolean; lmsLoadSettings?: LmsLoadSettingsMap }
  /** GET /api/v1/models; throws when LM Studio is unreachable. */
  fetchModels(): Promise<LmsApiModel[]>
  ensureLoaded(req: LoadRequest): Promise<{ loaded: boolean }>
  /** One request built like a new chat's first to this model, max_tokens 1; ends when the signal aborts. */
  warmUp(signal: AbortSignal, modelKey: string): Promise<void>
  /** Start LM Studio's API server if it is down; throws with a clear error when it cannot. */
  startServer(): Promise<void>
}

type Result = { ok: boolean; error?: string }
/** Load arguments a caller asks for before they are saved (Settings reload, first launch). */
export type LoadOverride = { modelId?: string; contextLength?: number; gpuOffload?: boolean }

const DEFAULT_CTX = 32768

export class LmsRuntime extends EventEmitter {
  private state: LmsLoadState = { phase: 'unknown', model: null, progress: null, error: null }
  private cycle: { loaded: Promise<Result>; ready: Promise<Result> } | null = null

  constructor(private readonly deps: LmsRuntimeDeps) { super() }

  getState(): LmsLoadState { return { ...this.state } }

  private set(patch: Partial<LmsLoadState>): void {
    const next = { ...this.state, ...patch }
    if (JSON.stringify(next) === JSON.stringify(this.state)) return
    this.state = next
    this.emit('state', this.getState())
  }

  private isLms(): boolean { return (this.deps.settings().backendProvider ?? 'lmstudio') === 'lmstudio' }

  observe(models: LmsApiModel[] | null): void {
    if (this.cycle || !this.isLms()) return
    const sel = this.deps.settings().modelId ?? null
    models ??= []
    if (selectedIsLoaded(models, sel ?? undefined)) return this.set({ phase: 'loaded', model: sel, progress: null, error: null })
    if (this.state.phase === 'failed' && this.state.model === sel) return
    this.set({ phase: 'not-loaded', model: sel, progress: null, error: null })
  }

  /** Load the selected model (and warm it up). Resolves when the load ends. */
  load(opts: { force?: boolean; override?: LoadOverride; onProgress?: (p: number) => void } = {}): Promise<Result> {
    if (this.cycle && !opts.force) return this.cycle.loaded
    const prev = this.cycle?.ready ?? Promise.resolve({ ok: true })
    let model = ''
    const loaded = prev.then(() => this.runLoad(opts.override ?? {}, opts.onProgress, (m) => { model = m }))
    const ready = loaded.then((r) => (r.ok ? this.runWarmUp(model).then(() => r) : r))
    const cycle = { loaded, ready }
    this.cycle = cycle
    void ready.finally(() => { if (this.cycle === cycle) this.cycle = null })
    return loaded
  }

  /** What a chat send waits for: the selected model loaded and warmed up, or the load's error. */
  async ensureReady(): Promise<Result> {
    if (!this.isLms()) return { ok: true }
    if (this.cycle) return this.cycle.ready
    try {
      const models = await this.deps.fetchModels()
      if (this.cycle) return (this.cycle as { ready: Promise<Result> }).ready
      if (selectedIsLoaded(models, this.deps.settings().modelId)) { this.observe(models); return { ok: true } }
    } catch { /* unreachable: the load reports it */ }
    void this.load()
    return this.cycle ? (this.cycle as { ready: Promise<Result> }).ready : { ok: false, error: 'LM Studio is not available.' }
  }

  private async runLoad(override: LoadOverride, onProgress: ((p: number) => void) | undefined, started: (modelKey: string) => void): Promise<Result> {
    const s = { ...this.deps.settings(), ...Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined)) }
    const modelKey = s.modelId
    if (!modelKey) return { ok: false, error: 'No model selected.' }
    started(modelKey)
    this.set({ phase: 'loading', model: modelKey, progress: 0, error: null, warmUp: s.lmsLoadSettings?.[modelKey]?.warmUp !== false })
    try {
      const models = await this.deps.fetchModels().catch(async () => {
        await this.deps.startServer()
        return this.deps.fetchModels()
      })
      await this.deps.ensureLoaded({
        modelKey,
        contextLength: s.contextLength && s.contextLength > 0 ? s.contextLength : DEFAULT_CTX,
        gpuOffload: !!s.gpuOffload,
        format: formatOf(findModel(models, modelKey)),
        settings: sanitizeModelLoadSettings(s.lmsLoadSettings?.[modelKey]),
        onProgress: (p) => { this.set({ progress: Math.max(0, Math.min(1, p)) }); onProgress?.(p) },
      })
      return { ok: true }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      this.set({ phase: 'failed', progress: null, error })
      return { ok: false, error }
    }
  }

  private async runWarmUp(modelKey: string): Promise<Result> {
    if (this.deps.settings().lmsLoadSettings?.[modelKey]?.warmUp !== false) {
      this.set({ phase: 'warming', progress: null })
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), WARM_UP_TIMEOUT_MS)
      try {
        await Promise.race([
          this.deps.warmUp(ac.signal, modelKey),
          new Promise((_, rej) => ac.signal.addEventListener('abort', () => rej(new Error('warm-up timed out')), { once: true })),
        ])
      } catch (err) {
        console.warn('[LmsRuntime] warm-up did not finish:', err instanceof Error ? err.message : err)
      } finally {
        clearTimeout(timer)
      }
    }
    this.set({ phase: 'loaded', progress: null, error: null })
    return { ok: true }
  }
}
