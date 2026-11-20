// Skills IPC (specs/SKILLS_FRAMEWORK_SPEC.html §11). The renderer never reads skill files directly; every call
// goes through SkillService in main. Settings follow the agentTools pattern: main sanitises.

import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { sanitizeSkillsSettings, type SkillCommandRow, type SkillsSettings, type SkillSummary } from '../../shared/skills'
export type { SkillCommandRow }
import type { SkillService } from '../services/skills/SkillService'
import type { ImportChoice, ImportSource, SkillImporter } from '../services/skills/SkillImporter'
import type { SkillScreener } from '../services/skills/SkillScreener'
import type { SkillDrafts } from '../services/skills/SkillDrafts'
import { runRules, rulesTier } from '../services/skills/screener'

/**
 * The composer list (§05 "What it lists"): enabled skills, plus enabled-but-locked ones (dimmed, with the reason).
 * Skills switched off in the browser are omitted; master switch off → [].
 */
export function commandRows(list: SkillSummary[], settings: SkillsSettings): SkillCommandRow[] {
  if (!settings.enabled) return []
  return list
    .filter((s) => s.enabled)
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
  drafts: () => SkillDrafts
  /** Native save dialog for an export; null when cancelled. */
  saveAs: (defaultName: string) => Promise<string | null>
  writeFile: (path: string, data: Buffer) => void
  /** Native picker for folder / .zip imports; null when cancelled. */
  pick: (kind: 'folder' | 'zip') => Promise<string | null>
  readSettings: () => unknown
  writeSettings: (s: SkillsSettings) => void
  /** Broadcast skills:changed (settings change the list: master switch, index limits). */
  changed: () => void
}): void {
  const settings = (): SkillsSettings => sanitizeSkillsSettings(d.readSettings())
  const h = (ch: string, fn: (...a: never[]) => unknown): void => { ipcMain.handle(ch, (_e, ...args) => fn(...(args as never[]))) }
  h(IPC_CHANNELS.SKILLS_LIST, () => d.svc().list())
  h(IPC_CHANNELS.SKILLS_GET, (slug: string) => d.svc().get(slug))
  h(IPC_CHANNELS.SKILLS_FILES, (slug: string) => d.svc().files(slug))
  h(IPC_CHANNELS.SKILLS_FILE_TEXT, (slug: string, path: string) => d.svc().fileText(slug, path))
  h(IPC_CHANNELS.SKILLS_SET_ENABLED, (slug: string, on: boolean) => d.svc().setEnabled(slug, on === true))
  h(IPC_CHANNELS.SKILLS_SET_PINNED, (slug: string, on: boolean) => d.svc().setPinned(slug, on === true))
  h(IPC_CHANNELS.SKILLS_OVERRIDE, (slug: string) => d.svc().override(slug))
  h(IPC_CHANNELS.SKILLS_REMOVE, (slug: string) => d.svc().remove(slug))
  h(IPC_CHANNELS.SKILLS_RESOLVE_COMMAND, () => commandRows(d.svc().list(), settings()))
  h(IPC_CHANNELS.SKILLS_PROMPT_BREAKDOWN, () => d.svc().promptBreakdown())
  h(IPC_CHANNELS.SKILLS_BUDGET, () => d.svc().budget())
  h(IPC_CHANNELS.SKILLS_CHAT_DISABLE, (chatId: string, slug: string, disabled: boolean) => d.svc().setChatDisabled(chatId, slug, disabled !== false))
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
  // Screener (SKILL_SCREENER_SPEC §09). Rules run on demand anywhere; Jev is gated in SkillScreener.status().
  h(IPC_CHANNELS.SKILLS_SCREENER_STATUS, (sel?: { provider?: string; model?: string }) => d.screener().status(sel ? { provider: String(sel.provider ?? ''), model: String(sel.model ?? '') } : undefined))
  const sel = (o?: { provider?: unknown; model?: unknown }) => ({ provider: String(o?.provider ?? ''), model: String(o?.model ?? '') })
  h(IPC_CHANNELS.SKILLS_SCAN, (slug: string, mode: 'rules' | 'jev' | 'llm', opts?: { provider?: string; model?: string; rememberThisMachine?: boolean }) => {
    if (mode === 'jev') return d.screener().scanJev(String(slug), { force: true })
    if (mode === 'rules') return d.screener().scanRules(String(slug))
    if (mode === 'llm') {
      // "Don't ask again for models on this machine" (§06 Consent), only ever set from the this-machine dialog.
      if (opts?.rememberThisMachine === true) d.writeSettings({ ...settings(), llmScanThisMachineConfirmed: true })
      return d.screener().scanLlm(String(slug), sel(opts))
    }
    throw new Error('Unknown scan mode')
  })
  h(IPC_CHANNELS.SKILLS_SCAN_RESULT, (slug: string, o?: { provider?: string; model?: string }) => d.screener().view(String(slug), o ? sel(o) : undefined))
  h(IPC_CHANNELS.SKILLS_SCAN_CANCEL, (slug: string) => d.screener().cancel(String(slug)))
  h(IPC_CHANNELS.SKILLS_LLM_PREFLIGHT, (slug: string, o: { provider?: string; model?: string }) => d.screener().preflight(String(slug), sel(o)))
  h(IPC_CHANNELS.SKILLS_SCAN_RAW, (slug: string, layer: string) => d.screener().raw(String(slug), layer === 'llm' ? 'llm' : 'jev'))
  h(IPC_CHANNELS.SKILLS_SCREENER_CONSENT, () => {
    const s = { ...settings(), screenerConsent: true }
    d.writeSettings(s)
    void d.screener().processQueue()
    return d.screener().status()
  })
  // Builder (§08). Drafts are the only thing the model can write; publishing is this explicit call from the editor.
  h(IPC_CHANNELS.SKILLS_DRAFTS, () => d.drafts().list())
  h(IPC_CHANNELS.SKILLS_SAVE_DRAFT, (x: { id?: string; name: string; description: string; body: string; fromSlug?: string }) => {
    const r = d.drafts().save({ ...x, author: 'user' })
    d.changed()
    return r
  })
  h(IPC_CHANNELS.SKILLS_CHECK_DRAFT, (x: { name: string; description: string; body: string; fromSlug?: string }) => d.drafts().check(x))
  h(IPC_CHANNELS.SKILLS_DELETE_DRAFT, (id: string) => { d.drafts().remove(String(id)); d.changed() })
  h(IPC_CHANNELS.SKILLS_PUBLISH_DRAFT, async (id: string) => {
    const r = d.drafts().publish(String(id))
    const slug = d.svc().get(r.skillId)!.slug
    await d.screener().auto(slug, 'change') // rules always; the model per the auto-scan setting
    d.changed()
    return d.svc().get(r.skillId)
  })
  h(IPC_CHANNELS.SKILLS_DRAFT_FROM, (slug: string, mode: 'edit' | 'duplicate') => { const r = d.drafts().fromSkill(String(slug), mode === 'edit' ? 'edit' : 'duplicate'); d.changed(); return r })
  h(IPC_CHANNELS.SKILLS_DRAFT_RULES, (x: { name: string; description: string; body: string }) => {
    const r = runRules([{ path: 'SKILL.md', kind: 'instructions', text: d.drafts().skillMd(x) }])
    return { tier: rulesTier(r.findings), findings: r.findings, hosts: r.hosts }
  })
  h(IPC_CHANNELS.SKILLS_EXPORT, async (slug: string) => {
    const { name, zip } = d.drafts().exportZip(String(slug))
    const path = await d.saveAs(name)
    if (!path) return null
    d.writeFile(path, zip)
    return path.split(/[\\/]/).pop()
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
