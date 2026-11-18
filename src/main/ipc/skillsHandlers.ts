// Skills IPC (specs/SKILLS_FRAMEWORK_SPEC.html §11). The renderer never reads skill files directly; every call
// goes through SkillService in main. Settings follow the agentTools pattern: main sanitises.

import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { sanitizeSkillsSettings, type SkillCommandRow, type SkillsSettings, type SkillSummary } from '../../shared/skills'
export type { SkillCommandRow }
import type { SkillService } from '../services/skills/SkillService'
import type { ImportChoice, ImportSource, SkillImporter } from '../services/skills/SkillImporter'
import type { SkillScreener } from '../services/skills/SkillScreener'

/**
 * The composer list (§05 "What it lists"): enabled skills, plus enabled-but-locked ones (dimmed, with the reason).
 * Skills switched off in the browser and built-ins still inside the base prompt are omitted; master switch off → [].
 */
export function commandRows(list: SkillSummary[], settings: SkillsSettings): SkillCommandRow[] {
  if (!settings.enabled) return []
  return list
    .filter((s) => s.enabled && !s.inBasePrompt)
    .map((s) => ({
      slug: s.slug, description: s.description, tier: s.tier, bodyTokens: s.bodyTokens, origin: s.origin,
      locked: !!s.lockReason, ...(s.lockReason ? { lockReason: s.lockReason } : {}),
      ...(s.lastUsedAt ? { lastUsedAt: s.lastUsedAt } : {}),
    }))
}

export function registerSkillsHandlers(d: {
  svc: () => SkillService
  importer: () => SkillImporter
  screener: () => SkillScreener
  /** Native picker for folder / .zip imports; null when cancelled. */
  pick: (kind: 'folder' | 'zip') => Promise<string | null>
  readSettings: () => unknown
  writeSettings: (s: SkillsSettings) => void
  /** Broadcast skills:changed (settings change the list: master switch, prompt split). */
  changed: () => void
}): void {
  const settings = (): SkillsSettings => sanitizeSkillsSettings(d.readSettings())
  const h = (ch: string, fn: (...a: never[]) => unknown): void => { ipcMain.handle(ch, (_e, ...args) => fn(...(args as never[]))) }
  h(IPC_CHANNELS.SKILLS_LIST, () => d.svc().list())
  h(IPC_CHANNELS.SKILLS_GET, (slug: string) => d.svc().get(slug))
  h(IPC_CHANNELS.SKILLS_FILES, (slug: string) => d.svc().files(slug))
  h(IPC_CHANNELS.SKILLS_FILE_TEXT, (slug: string, path: string) => d.svc().fileText(slug, path))
  h(IPC_CHANNELS.SKILLS_SET_ENABLED, (slug: string, on: boolean) => d.svc().setEnabled(slug, on === true))
  h(IPC_CHANNELS.SKILLS_OVERRIDE, (slug: string) => d.svc().override(slug))
  h(IPC_CHANNELS.SKILLS_REMOVE, (slug: string) => d.svc().remove(slug))
  h(IPC_CHANNELS.SKILLS_RESOLVE_COMMAND, () => commandRows(d.svc().list(), settings()))
  h(IPC_CHANNELS.SKILLS_PROMPT_BREAKDOWN, () => d.svc().promptBreakdown())
  h(IPC_CHANNELS.SKILLS_BUDGET, () => d.svc().budget())
  h(IPC_CHANNELS.SKILLS_CHAT_DISABLE, (chatId: string, slug: string, disabled: boolean) => d.svc().setChatDisabled(chatId, slug, disabled !== false))
  h(IPC_CHANNELS.SKILLS_NO_AUTO, (slug: string, noAuto: boolean) => d.svc().setNoAuto(slug, noAuto !== false))
  h(IPC_CHANNELS.SKILLS_VERSION_STATE, (items: Array<{ slug: string; contentHash: string }>) =>
    (Array.isArray(items) ? items : []).map((i) => d.svc().versionState(String(i.slug), String(i.contentHash ?? ''))))
  // Import (§07): folder and zip paths come only from the native picker in main, never from the renderer.
  h(IPC_CHANNELS.SKILLS_IMPORT_PREVIEW, async (src: { kind: ImportSource['kind']; text?: string; url?: string }) => {
    if (src?.kind === 'folder' || src?.kind === 'zip') {
      const path = await d.pick(src.kind)
      return path ? d.importer().preview({ kind: src.kind, path }) : null
    }
    if (src?.kind === 'paste') return d.importer().preview({ kind: 'paste', text: String(src.text ?? '') })
    if (src?.kind === 'github') return d.importer().preview({ kind: 'github', url: String(src.url ?? '') })
    throw new Error('Unknown import source')
  })
  h(IPC_CHANNELS.SKILLS_IMPORT_COMMIT, (importId: string, choices: Record<string, ImportChoice>) => d.importer().commit(String(importId), choices ?? {}))
  h(IPC_CHANNELS.SKILLS_IMPORT_CANCEL, (importId: string) => d.importer().cancel(String(importId)))
  h(IPC_CHANNELS.SKILLS_CHECK_UPDATE, (slug: string) => d.importer().checkUpdate(String(slug)))
  // Screener (§10). Rules run on demand anywhere; the model layer is gated in SkillScreener.status().
  h(IPC_CHANNELS.SKILLS_SCREENER_STATUS, () => d.screener().status())
  h(IPC_CHANNELS.SKILLS_SCAN, (slug: string, mode: 'rules' | 'model') => (mode === 'model' ? d.screener().scan(String(slug), { force: true }) : d.screener().scanRules(String(slug))))
  h(IPC_CHANNELS.SKILLS_SCAN_RESULT, (slug: string) => d.screener().latest(String(slug)))
  h(IPC_CHANNELS.SKILLS_SCREENER_CONSENT, () => {
    const s = { ...settings(), screenerConsent: true }
    d.writeSettings(s)
    void d.screener().processQueue()
    return d.screener().status()
  })
  h(IPC_CHANNELS.SKILLS_GET_SETTINGS, () => settings())
  h(IPC_CHANNELS.SKILLS_SAVE_SETTINGS, (raw: unknown) => {
    const s = sanitizeSkillsSettings(raw)
    d.writeSettings(s)
    d.changed()
    void d.screener().processQueue() // a queued auto-scan runs once the model layer is reachable
    return s
  })
}
