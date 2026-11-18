// The app's SkillService, created on first use (never at import, so modules that import this stay testable).

import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { getDB } from '../DatabaseService'
import { readSettings } from '../SettingsStore'
import { countTokens } from '../tokenUtils'
import { IPC_CHANNELS } from '../../../shared/types'
import { sanitizeSkillsSettings } from '../../../shared/skills'
import { SkillService } from './SkillService'
import { applySkillsMigration } from './skillsSchema'
import { SkillImporter } from './SkillImporter'
import { SkillScreener } from './SkillScreener'
import { SkillDrafts } from './SkillDrafts'
import { embed, isEmbedderReady } from '../EmbeddingService'
import type { SkillBlock } from '../../../shared/skills'
import type { TurnContext } from './SkillService'

let svc: SkillService | null = null

export function broadcastSkillsChanged(): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(IPC_CHANNELS.SKILLS_CHANGED)
}

export function skillService(): SkillService {
  if (!svc) {
    const db = getDB()
    applySkillsMigration(db)
    svc = new SkillService({
      db,
      dir: join(app.getPath('userData'), 'skills'),
      settings: () => sanitizeSkillsSettings(readSettings().skills),
      countTokens,
      onChanged: broadcastSkillsChanged,
    })
  }
  return svc
}

let drafts: SkillDrafts | null = null
export function skillDrafts(): SkillDrafts {
  if (!drafts) drafts = new SkillDrafts({ dir: join(app.getPath('userData'), 'skills-drafts'), svc: skillService(), countTokens })
  return drafts
}

let screener: SkillScreener | null = null
export function skillScreener(): SkillScreener {
  if (!screener) {
    screener = new SkillScreener({
      svc: skillService(),
      db: getDB(),
      settings: () => sanitizeSkillsSettings(readSettings().skills),
      // The key is read here, in main; it never reaches the renderer.
      apiKey: () => readSettings().openrouterApiKey?.trim() || null,
      onProgress: (slug, done, total, file) => {
        for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(IPC_CHANNELS.SKILLS_SCAN_PROGRESS, { slug, done, total, file })
      },
    })
  }
  return screener
}

let importer: SkillImporter | null = null
export function skillImporter(): SkillImporter {
  if (!importer) {
    importer = new SkillImporter({
      svc: skillService(),
      stagingDir: join(app.getPath('userData'), 'skills-staging'),
      originalsDir: join(app.getPath('userData'), 'skills-originals'),
      onInstalled: (slug, originals) => { void skillScreener().auto(slug, 'import', originals).catch((e) => console.warn('[Skills] auto-scan failed:', e)) },
    })
  }
  return importer
}

/** Runs fn against the service; any failure (no DB in a test, a broken folder) degrades to `fallback`, never to a failed turn. */
export function withSkills<T>(fallback: T, fn: (s: SkillService) => T): T {
  try { return fn(skillService()) } catch (err) {
    console.warn('[Skills] degraded to no skills:', (err as Error).message)
    return fallback
  }
}

let warming = false
/**
 * Auto-select for one turn (§05). Never blocks a turn on the embedding model: until it is loaded, the first call only
 * starts loading it in the background and returns nothing. Any failure degrades to "no auto skills".
 */
export async function autoSkillsForTurn(text: string, chatId: string | undefined, ctx: TurnContext, exclude: Set<string>, budget: number): Promise<{ context: string; blocks: SkillBlock[] } | null> {
  try {
    const svc = skillService()
    if (!text.trim() || budget <= 0) return null
    if (!isEmbedderReady()) {
      if (!warming) { warming = true; void embed('warm up').catch(() => {}).finally(() => { warming = false }) }
      return null
    }
    await svc.refreshEmbeddings(embed)
    return svc.autoSelect(await embed(text), chatId, ctx, { exclude, budget })
  } catch (err) {
    console.warn('[Skills] auto-select skipped:', (err as Error).message)
    return null
  }
}
