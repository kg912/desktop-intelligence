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
import { SkillScreener, llmProviderUnavailable } from './SkillScreener'
import { SkillDrafts } from './SkillDrafts'
import { chatService } from '../ChatService'
import { observabilityService } from '../ObservabilityService'
import { mcpServerManager } from '../McpServerManager'
import { sandboxService } from '../sandbox/sandboxServiceInstance'
import { SkillScriptRunner, dialogAsk } from './SkillScriptRunner'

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
      // Keys are checked here, in main; providers without a key setting (LM Studio, MTPLX, Ollama) need none.
      llmUnavailable: ({ provider }) => llmProviderUnavailable(provider, readSettings()),
      onProgress: (p) => {
        for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(IPC_CHANNELS.SKILLS_SCAN_PROGRESS, p)
      },
      providerSettings: () => readSettings(),
      // LM Studio's loaded context length is the only window the app knows; elsewhere the default chunk size is used.
      contextTokens: (provider, model) => { const st = readSettings(); return provider === 'lmstudio' && st.modelId === model && st.contextLength ? st.contextLength : undefined },
      chatStreaming: (provider) => chatService.isStreaming() && (readSettings().backendProvider ?? 'lmstudio') === provider,
      trace: (e) => observabilityService.emitSkillScan(e),
    })
  }
  return screener
}

let scripts: SkillScriptRunner | null = null
export function skillScripts(): SkillScriptRunner {
  if (!scripts) {
    scripts = new SkillScriptRunner({
      db: getDB(),
      svc: skillService(),
      settings: () => sanitizeSkillsSettings(readSettings().skills),
      sandbox: sandboxService,
      ask: dialogAsk(mcpServerManager),
    })
  }
  return scripts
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
