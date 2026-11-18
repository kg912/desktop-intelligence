// Skills IPC (specs/SKILLS_FRAMEWORK_SPEC.html §11). The renderer never reads skill files directly; every call
// goes through SkillService in main. Settings follow the agentTools pattern: main sanitises.

import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { sanitizeSkillsSettings, type SkillCommandRow, type SkillsSettings, type SkillSummary } from '../../shared/skills'
export type { SkillCommandRow }
import type { SkillService } from '../services/skills/SkillService'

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
  h(IPC_CHANNELS.SKILLS_GET_SETTINGS, () => settings())
  h(IPC_CHANNELS.SKILLS_SAVE_SETTINGS, (raw: unknown) => {
    const s = sanitizeSkillsSettings(raw)
    d.writeSettings(s)
    d.changed()
    return s
  })
}
