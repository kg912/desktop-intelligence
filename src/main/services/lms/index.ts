/**
 * LM Studio load controls (specs/lms-load-controls.md): the process-wide loader and runtime, the real SDK client,
 * GET /api/v1/models, and the selected model's format and file-based recommendation.
 * @lmstudio/sdk is imported on first use only, so importing this module (handlers, tests) never loads it.
 */
import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { readSettings } from '../SettingsStore'
import { LMS_MODELS_URL, LMS_SDK_URL } from '../providerEndpoint'
import { findModel, formatOf, type LmsApiModel } from '../../../shared/lmsLoad'
import type { LmsModelInfo } from '../../../shared/types'
import { LMSModelLoader, type LmsClientLike } from './LMSModelLoader'
import { LmsRuntime } from './LmsRuntime'
import { ggufHasMtpHead, ggufTableBytes, recommendTableBytes, resolveGgufFiles } from './ggufTable'

type SdkClient = LmsClientLike & {
  system: { listDownloadedModels(): Promise<Array<{ modelKey: string; path: string; selectedVariant?: string }>> }
}

let client: Promise<SdkClient> | null = null

/** The one LMStudioClient (websocket to the LM Studio server). Debug logs are dropped. */
export function lmsClient(): Promise<SdkClient> {
  client ??= import('@lmstudio/sdk').then(({ LMStudioClient }) => new LMStudioClient({
    baseUrl: LMS_SDK_URL,
    logger: { info: () => {}, debug: () => {}, warn: console.warn, error: console.error },
  }) as unknown as SdkClient).catch((err) => { client = null; throw err })
  return client
}

/** GET /api/v1/models: key, format, architecture, loaded instances. Throws when LM Studio is unreachable. */
export async function fetchLmsModels(timeoutMs = 8_000): Promise<LmsApiModel[]> {
  const res = await fetch(LMS_MODELS_URL, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`LM Studio responded with error ${res.status}.`)
  const body = await res.json() as { models?: LmsApiModel[] }
  return Array.isArray(body.models) ? body.models : []
}

/** LM Studio's home (it can be moved; the pointer file says where), its models folder and hub. */
function lmsRoots(): { downloads: string; hub: string } {
  let home = join(homedir(), '.lmstudio')
  try {
    const pointer = join(homedir(), '.lmstudio-home-pointer')
    if (existsSync(pointer)) home = readFileSync(pointer, 'utf8').trim() || home
  } catch { /* default home */ }
  let downloads = join(home, 'models')
  try {
    const s = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as { downloadsFolder?: unknown }
    if (typeof s.downloadsFolder === 'string' && s.downloadsFolder) downloads = s.downloadsFolder
  } catch { /* default folder */ }
  return { downloads, hub: join(home, 'hub') }
}

/** The model's format and the file-based recommendations: the on-disk table size when above the threshold (else null),
 * and whether the file carries a draft (MTP) head. Both from the GGUF header, read once and cached. */
export async function lmsModelInfo(modelKey: string): Promise<LmsModelInfo> {
  const m = findModel(await fetchLmsModels().catch(() => []), modelKey)
  const format = formatOf(m)
  if (format !== 'gguf' || !m) return { format, tableBytes: null }
  try {
    const dl = (await (await lmsClient()).system.listDownloadedModels()).find((d) => d.modelKey === m.key)
    if (!dl) return { format, tableBytes: null }
    const files = await resolveGgufFiles({ path: dl.path, selectedVariant: dl.selectedVariant }, lmsRoots())
    return { format, tableBytes: recommendTableBytes(await ggufTableBytes(files)), mtpHead: await ggufHasMtpHead(files) }
  } catch {
    return { format, tableBytes: null }
  }
}

export const lmsModelLoader = new LMSModelLoader(lmsClient)

/** Set by index.ts once ChatService exists: the warm-up request (specs/lms-load-controls.md 7). */
let warmUpImpl: ((signal: AbortSignal, modelKey: string) => Promise<void>) | null = null
export function setLmsWarmUp(fn: (signal: AbortSignal, modelKey: string) => Promise<void>): void { warmUpImpl = fn }

/** Set by handlers.ts: LMSDaemonManager.ensureServer (it imports lmsRuntime, so it cannot be imported here). */
let serverStartImpl: (() => Promise<void>) | null = null
export function setLmsServerStart(fn: () => Promise<void>): void { serverStartImpl = fn }

export const lmsRuntime = new LmsRuntime({
  settings: readSettings,
  fetchModels: () => fetchLmsModels(),
  ensureLoaded: (req) => lmsModelLoader.ensureLoaded(req),
  warmUp: (signal, modelKey) => (warmUpImpl ? warmUpImpl(signal, modelKey) : Promise.resolve()),
  startServer: () => (serverStartImpl ? serverStartImpl() : Promise.reject(new Error('LM Studio is not reachable.'))),
})
