/**
 * Which provider-settings change needs what (specs/provider-settings.md section 4.2): an app restart, an LM Studio
 * model reload, or nothing (read per request, so saving is enough). The evidence for each row (the code that reads
 * the field) is in src/shared/__tests__/restartRequirements.test.ts. A field that cannot be shown to be read per
 * request stays 'restart' (decision D2).
 */

export type FieldClass = 'restart' | 'reload' | 'instant'

export const FIELD_CLASS = {
  backendProvider: 'restart',
  mtplxBaseUrl: 'restart',
  mtplxBinaryPath: 'restart',
  mtplxServeModel: 'restart',
  nvidiaApiKey: 'restart',
  nvidiaModel: 'restart',
  ollamaBaseUrl: 'instant',
  ollamaApiKey: 'instant',
  openrouterApiKey: 'instant',
  // Instant only because the Provider panel also sets the renderer's selected model on save.
  ollamaModel: 'instant',
  openrouterModel: 'instant',
  mtplxModel: 'instant',
  openrouterReasoningEffort: 'instant',
  temperature: 'instant',
  topP: 'instant',
  maxOutputTokens: 'instant',
  unlimitedOutputTokens: 'instant',
  repeatPenalty: 'instant',
  systemPrompt: 'instant',
  // H5 (specs/agent-harness-reliability.md 5.6): read by ChatService per turn (readSettings at send).
  agentMaxToolRounds: 'instant',
  agentTurnBudgetUsd: 'instant',
  contextLength: 'reload',
  gpuOffload: 'reload',
  modelId: 'reload',
  // specs/lms-load-controls.md 5: the selected model's load settings (lmsLoadSettings[modelId]). The four load
  // arguments are sent by LMSModelLoader on a load; warm-up is read after each load, so saving it is enough.
  lmsKeepInMemory: 'reload',
  lmsMmap: 'reload',
  lmsLazyMode: 'reload',
  // specs/lms-load-controls.md 5, "KV cache": buildLoadConfig sends these as llamaKCacheQuantizationType /
  // llamaVCacheQuantizationType / flashAttention, so a change is a load argument like the three above.
  lmsCacheTypeK: 'reload',
  lmsCacheTypeV: 'reload',
  // A V cache type is ignored by llama.cpp unless Flash Attention is on, and it is a load argument of its own.
  lmsFlashAttention: 'reload',
  // specs/lms-mtp.md 4: buildLoadConfig sends them as speculativeDraftMtp / speculativeDraftMaxTokens.
  lmsSpeculativeMtp: 'reload',
  lmsDraftMaxTokens: 'reload',
  lmsTtlSeconds: 'reload',
  lmsWarmUp: 'instant',
} as const satisfies Record<string, FieldClass>

export type ProviderField = keyof typeof FIELD_CLASS
/** The provider form as a flat bag of settings keys; unknown keys are ignored. */
export type ProviderForm = Partial<Record<ProviderField, unknown>> & Record<string, unknown>

const FIELDS = Object.keys(FIELD_CLASS) as ProviderField[]
export const RESTART_REQUIRED_FIELDS: readonly ProviderField[] = FIELDS.filter((f) => FIELD_CLASS[f] === 'restart')

/** The settings:saveGeneration payload: persisted only, read per request. */
export const GENERATION_FIELDS = [
  'temperature', 'topP', 'maxOutputTokens', 'unlimitedOutputTokens', 'repeatPenalty', 'systemPrompt', 'openrouterReasoningEffort',
  'agentMaxToolRounds', 'agentTurnBudgetUsd',
] as const satisfies readonly ProviderField[]
const GENERATION = new Set<ProviderField>(GENERATION_FIELDS)

const changed = (before: ProviderForm, after: ProviderForm): ProviderField[] => FIELDS.filter((f) => before[f] !== after[f])

const pick = (after: ProviderForm, fields: ProviderField[]): ProviderForm =>
  Object.fromEntries(fields.map((f) => [f, after[f]]))

export function requiresRestart(before: ProviderForm, after: ProviderForm): boolean {
  return changed(before, after).some((f) => FIELD_CLASS[f] === 'restart')
}

/** True when the model must be loaded again: LM Studio is running, it stays, and a load argument changed. */
export function reloadRequired(before: ProviderForm, after: ProviderForm): boolean {
  if ((before.backendProvider ?? 'lmstudio') !== 'lmstudio' || requiresRestart(before, after)) return false
  return changed(before, after).some((f) => FIELD_CLASS[f] === 'reload')
}

/** The changed generation fields: what settings:saveGeneration writes. */
export function persistOnly(before: ProviderForm, after: ProviderForm): ProviderForm {
  return pick(after, changed(before, after).filter((f) => GENERATION.has(f)))
}

export interface SavePlan {
  /** settings:saveGeneration (persist only). */
  generation: ProviderForm
  /** settings:saveBackend: the changed backend-section fields (restart-class and instant ones like keys and slugs). */
  backend: ProviderForm
  /** settings:reloadModel: the changed load arguments (persists only on providers other than LM Studio). */
  load: ProviderForm
  /** The load patch actually reloads LM Studio. */
  reloads: boolean
  /** restartApp after saving. */
  restart: boolean
}

export function savePlan(before: ProviderForm, after: ProviderForm): SavePlan {
  const diff = changed(before, after)
  return {
    generation: persistOnly(before, after),
    backend: pick(after, diff.filter((f) => !GENERATION.has(f) && FIELD_CLASS[f] !== 'reload')),
    load: pick(after, diff.filter((f) => FIELD_CLASS[f] === 'reload')),
    reloads: reloadRequired(before, after),
    restart: requiresRestart(before, after),
  }
}
