/**
 * Saves a Settings → Provider change by the one path each field class needs (specs/provider-settings.md 4.3):
 * generation fields persist only (settings:saveGeneration), backend fields through settings:saveBackend, load
 * arguments through settings:reloadModel (which reloads LM Studio and only persists elsewhere), and a restart only
 * when a restart-class field changed. Persist-only runs first; a failure stops before anything heavier.
 */
import { savePlan, type ProviderForm, type SavePlan } from '../../../shared/restartRequirements'
import type { BackendSettings, GenerationSettings, ReloadModelPayload, ReloadResult } from '../../../shared/types'
import { LMS_FORM_KEYS, lmsSettingsFromForm, type LmsModelLoadSettings } from '../../../shared/lmsLoad'

export interface ProviderSaveApi {
  saveGenerationSettings(patch: GenerationSettings): Promise<unknown>
  saveBackendSettings(patch: Partial<BackendSettings>): Promise<void>
  reloadModel(payload: ReloadModelPayload): Promise<ReloadResult>
  restartApp(): Promise<void>
  /** Persist one model's LM Studio load settings (specs/lms-load-controls.md 5); a reload, if any, follows. */
  saveLmsModelSettings(modelKey: string, settings: LmsModelLoadSettings): Promise<unknown>
}

export interface ProviderSaveResult {
  plan: SavePlan
  /** The reloadModel result, when the load arguments changed. */
  reload?: ReloadResult
  /** LM Studio actually reloaded the model. */
  reloaded: boolean
}

const isEmpty = (o: object) => Object.keys(o).length === 0

export async function runProviderSave(before: ProviderForm, after: ProviderForm, api: ProviderSaveApi): Promise<ProviderSaveResult> {
  const plan = savePlan(before, after)
  if (!isEmpty(plan.generation)) await api.saveGenerationSettings(plan.generation as GenerationSettings)
  // The selected model's load settings are saved per model key, before the reload that applies them.
  const lmsChanged = Object.keys(LMS_FORM_KEYS).some((f) => before[f] !== after[f])
  if (lmsChanged) await api.saveLmsModelSettings(String(after.modelId ?? ''), lmsSettingsFromForm(after))
  const backend = Object.fromEntries(Object.entries(plan.backend).filter(([k]) => !(k in LMS_FORM_KEYS)))
  if (!isEmpty(backend)) {
    // The backend IPC names the provider `provider`; every other key is the settings key.
    const { backendProvider, ...rest } = backend
    await api.saveBackendSettings({ ...rest, ...(backendProvider === undefined ? {} : { provider: backendProvider }) } as Partial<BackendSettings>)
  }
  let reload: ReloadResult | undefined
  if (!isEmpty(plan.load)) {
    // Only the load arguments: the handler persists exactly what it is given.
    reload = await api.reloadModel({
      modelId: String(after.modelId ?? ''),
      contextLength: Number(after.contextLength),
      gpuOffload: after.gpuOffload as boolean | undefined,
    })
  }
  if (plan.restart) await api.restartApp()
  return { plan, reload, reloaded: plan.reloads && !!reload?.success }
}
