/**
 * LM Studio load controls, readiness and warm-up (specs/lms-load-controls.md): the per-model load settings, their
 * sanitiser, the load config sent through @lmstudio/sdk, and what "ready" means for LM Studio.
 * Pure: shared by the main process (loader, poller, IPC) and the renderer (Settings → Provider, chat dock).
 */

/**
 * A llama.cpp KV cache element type (LLMLoadModelConfig's LLMLlamaCacheQuantizationType). Only a subset is offered
 * in the UI; all are accepted from saved settings so a value set elsewhere is never dropped.
 */
export const LMS_CACHE_TYPES = ['f32', 'f16', 'q8_0', 'q5_1', 'q5_0', 'q4_1', 'q4_0', 'iq4_nl'] as const
export type LmsCacheType = (typeof LMS_CACHE_TYPES)[number]

/** The cache types the Settings control offers: the runtime default, 8-bit, and 4-bit. */
export const CACHE_TYPE_CHOICES = [
  { type: 'f16', label: 'Default' },
  { type: 'q8_0', label: '8-bit (q8_0)' },
  { type: 'q4_0', label: '4-bit (q4_0)' },
] as const satisfies ReadonlyArray<{ type: LmsCacheType; label: string }>

/**
 * Bytes stored per cache value, from ggml's own block sizes (the same table ggufTable.ts reads a file with):
 * q8_0 is 34 bytes per 32 values, q4_0 and iq4_nl 18 per 32. Used only to show the saving a choice makes.
 */
const CACHE_TYPE_BYTES: Record<LmsCacheType, number> = {
  f32: 4, f16: 2, q8_0: 34 / 32, q5_1: 24 / 32, q5_0: 22 / 32, q4_1: 20 / 32, q4_0: 18 / 32, iq4_nl: 18 / 32,
}

/** A cache type's size as a fraction of an f16 cache (1 = no saving). "Default" (undefined) counts as no saving. */
export const cacheTypeRatio = (t: LmsCacheType | undefined): number =>
  t === undefined || t === 'f16' ? 1 : CACHE_TYPE_BYTES[t] / CACHE_TYPE_BYTES.f16

/** One model's load settings. Absent = "LM Studio default": the field is not sent (D2). */
export interface LmsModelLoadSettings {
  keepInMemory?: boolean
  mmap?: boolean
  lazyMode?: 'on' | 'off'
  /** KV cache element types. GGUF only; absent = LM Studio's own default. */
  cacheTypeK?: LmsCacheType
  cacheTypeV?: LmsCacheType
  /** Flash Attention. Required for V cache quantisation to take effect. Absent = LM Studio's own default. */
  flashAttention?: boolean
  /** Speculative decoding with the model's own draft (MTP) head (specs/lms-mtp.md). GGUF only; absent = off. */
  speculativeMtp?: boolean
  /** Draft tokens per step with MTP on, 1 to 3. Absent = 1 (LM Studio's own 3 measured slower than MTP off). */
  draftMaxTokens?: number
  /** Unload when idle, in seconds. Absent = never. */
  ttlSeconds?: number
  /** Warm up after loading. Absent = on (D4). Not a load argument. */
  warmUp?: boolean
}

/** Saved per model key (D1). */
export type LmsLoadSettingsMap = Record<string, LmsModelLoadSettings>

/** Draft tokens the control offers (specs/lms-mtp.md 4); 1 when none is saved. */
export const DRAFT_TOKEN_CHOICES = [1, 2, 3] as const
export const DEFAULT_DRAFT_TOKENS = 1

export const TTL_CHOICES = [
  { seconds: undefined, label: 'Never' },
  { seconds: 900, label: 'After 15 minutes' },
  { seconds: 3600, label: 'After 1 hour' },
] as const

const MAX_TTL_SECONDS = 7 * 24 * 3600

const isCacheType = (v: unknown): v is LmsCacheType => typeof v === 'string' && (LMS_CACHE_TYPES as readonly string[]).includes(v)

/** One model's settings from untrusted input: unknown keys and wrong types are dropped. */
export function sanitizeModelLoadSettings(raw: unknown): LmsModelLoadSettings {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: LmsModelLoadSettings = {}
  if (typeof p.keepInMemory === 'boolean') out.keepInMemory = p.keepInMemory
  if (typeof p.mmap === 'boolean') out.mmap = p.mmap
  if (p.lazyMode === 'on' || p.lazyMode === 'off') out.lazyMode = p.lazyMode
  if (isCacheType(p.cacheTypeK)) out.cacheTypeK = p.cacheTypeK
  if (isCacheType(p.cacheTypeV)) out.cacheTypeV = p.cacheTypeV
  if (typeof p.flashAttention === 'boolean') out.flashAttention = p.flashAttention
  if (typeof p.speculativeMtp === 'boolean') out.speculativeMtp = p.speculativeMtp
  if ((DRAFT_TOKEN_CHOICES as readonly unknown[]).includes(p.draftMaxTokens)) out.draftMaxTokens = p.draftMaxTokens as number
  if (typeof p.ttlSeconds === 'number' && Number.isInteger(p.ttlSeconds) && p.ttlSeconds > 0 && p.ttlSeconds <= MAX_TTL_SECONDS) out.ttlSeconds = p.ttlSeconds
  if (typeof p.warmUp === 'boolean') out.warmUp = p.warmUp
  return out
}

/** The whole map from untrusted input: string keys only, each value sanitised, empty entries dropped. */
export function sanitizeLmsLoadSettings(raw: unknown): LmsLoadSettingsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: LmsLoadSettingsMap = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k.trim() || k.length > 512) continue
    const s = sanitizeModelLoadSettings(v)
    if (Object.keys(s).length) out[k] = s
  }
  return out
}

export type LmsModelFormat = 'gguf' | 'mlx'

/** An entry of LM Studio's GET /api/v1/models (the fields the app reads). */
export interface LmsApiModel {
  type?: string
  key: string
  publisher?: string
  format?: string
  architecture?: string
  loaded_instances?: Array<{ id: string; config?: Record<string, unknown> }>
}

export const formatOf = (m: LmsApiModel | undefined): LmsModelFormat | null =>
  m?.format === 'gguf' ? 'gguf' : m?.format === 'mlx' ? 'mlx' : null

/** The selected model's entry. The stored modelId is the key (P0); a loaded instance id or a variant also matches. */
export function findModel(models: LmsApiModel[], selected: string | undefined): LmsApiModel | undefined {
  if (!selected) return undefined
  return models.find((m) => m.key === selected)
    ?? models.find((m) => (m.loaded_instances ?? []).some((i) => i.id === selected))
}

/** Ready for LM Studio: the SELECTED model has a loaded instance (never "any model is listed"). */
export const selectedIsLoaded = (models: LmsApiModel[], selected: string | undefined): boolean =>
  (findModel(models, selected)?.loaded_instances ?? []).length > 0

/**
 * The `config` sent to client.llm.load (spec 4): contextLength always; gpu only with GPU offload on; the llama.cpp
 * fields only when set and never for MLX. ttl is a load option, not config (see loadOptions).
 * The KV cache types are llama.cpp's own `-ctk` / `-ctv` (spec 5, "KV cache"): at a long context the cache is the
 * largest thing on top of the weights, and an 8-bit cache stores the same window in a little over half the room.
 */
export function buildLoadConfig(a: { contextLength: number; gpuOffload: boolean; format: LmsModelFormat | null; settings: LmsModelLoadSettings }): Record<string, unknown> {
  const cfg: Record<string, unknown> = { contextLength: a.contextLength }
  if (a.gpuOffload) cfg.gpu = { ratio: 'max' }
  if (a.format !== 'mlx') {
    if (a.settings.keepInMemory !== undefined) cfg.keepModelInMemory = a.settings.keepInMemory
    if (a.settings.mmap !== undefined) cfg.tryMmap = a.settings.mmap
    if (a.settings.lazyMode !== undefined) cfg.lazyMode = a.settings.lazyMode
    if (a.settings.cacheTypeK !== undefined) cfg.llamaKCacheQuantizationType = a.settings.cacheTypeK
    if (a.settings.cacheTypeV !== undefined) cfg.llamaVCacheQuantizationType = a.settings.cacheTypeV
    if (a.settings.flashAttention !== undefined) cfg.flashAttention = a.settings.flashAttention
  }
  // specs/lms-mtp.md 4: GGUF only (an MLX build has no draft head; an unknown format is not assumed to be GGUF).
  // On always names its draft count: LM Studio's own default of 3 measured slower than MTP off.
  if (a.format === 'gguf' && a.settings.speculativeMtp !== undefined) {
    cfg.speculativeDraftMtp = a.settings.speculativeMtp
    if (a.settings.speculativeMtp) cfg.speculativeDraftMaxTokens = a.settings.draftMaxTokens ?? DEFAULT_DRAFT_TOKENS
  }
  return cfg
}

/**
 * True when a loaded instance already has what buildLoadConfig asks for. Fields not sent are not compared (LM Studio
 * decides them). `loaded` is the instance's getLoadConfig() and its ttl in seconds (null = none).
 */
export function loadConfigMatches(wanted: Record<string, unknown>, ttlSeconds: number | undefined, loaded: { config: Record<string, unknown>; ttlSeconds: number | null }): boolean {
  for (const [k, v] of Object.entries(wanted)) {
    const have = loaded.config[k]
    if (k === 'gpu') {
      if ((have as { ratio?: unknown } | undefined)?.ratio !== 'max') return false
    } else if (have !== v) return false
  }
  return (ttlSeconds ?? null) === loaded.ttlSeconds
}

/** The chat dock and the Active model pill (spec 5, Status). */
export type LmsLoadPhase = 'unknown' | 'not-loaded' | 'loading' | 'warming' | 'loaded' | 'failed'

export interface LmsLoadState {
  phase: LmsLoadPhase
  /** The model key the state is about. */
  model: string | null
  /** 0..1 while loading; null otherwise (the warm-up bar is indeterminate). */
  progress: number | null
  /** The load error, while failed. */
  error: string | null
  /** A warm-up follows this load (the dock's "Step 1 of 2"). */
  warmUp?: boolean
}

export const PILL_LABEL: Record<LmsLoadPhase, string | null> = {
  unknown: null, 'not-loaded': 'Not loaded', loading: 'Loading', warming: 'Warming up', loaded: 'Loaded', failed: 'Load failed',
}

/** A GGUF lookup table above this is read on demand by llama.cpp's `auto` lazy mode: recommend keeping it on disk. */
export const TABLE_RECOMMEND_BYTES = 4 * 1024 ** 3

/** "13.1 GiB" */
export const fmtGiB = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GiB`

/** Settings → Provider's flat form fields for the selected model's load settings, and the settings key of each. */
export const LMS_FORM_KEYS = {
  lmsKeepInMemory: 'keepInMemory',
  lmsMmap: 'mmap',
  lmsLazyMode: 'lazyMode',
  lmsCacheTypeK: 'cacheTypeK',
  lmsCacheTypeV: 'cacheTypeV',
  lmsFlashAttention: 'flashAttention',
  lmsSpeculativeMtp: 'speculativeMtp',
  lmsDraftMaxTokens: 'draftMaxTokens',
  lmsTtlSeconds: 'ttlSeconds',
  lmsWarmUp: 'warmUp',
} as const satisfies Record<string, keyof LmsModelLoadSettings>
export type LmsFormField = keyof typeof LMS_FORM_KEYS

/** One model's saved settings as form fields (absent stays undefined = Default). */
export function lmsFormFields(s: LmsModelLoadSettings | undefined): Record<LmsFormField, unknown> {
  return Object.fromEntries(Object.entries(LMS_FORM_KEYS).map(([f, k]) => [f, s?.[k]])) as Record<LmsFormField, unknown>
}

/** The form's fields back to one model's settings (sanitised; Default = absent). */
export function lmsSettingsFromForm(form: Record<string, unknown>): LmsModelLoadSettings {
  return sanitizeModelLoadSettings(Object.fromEntries(Object.entries(LMS_FORM_KEYS).map(([f, k]) => [k, form[f]])))
}
