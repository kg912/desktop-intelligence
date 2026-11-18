// SkillService — the skill store and every activation path (specs/SKILLS_FRAMEWORK_SPEC.html §03–§05, §11, §16).
//
// Built-in skills live in code (SystemPromptService.BUILTIN_PROMPT_SKILLS + EXTRA_BUILTINS); created and imported
// skills live in <skillsDir>/<id>/ with SKILL.md. The DB row holds state (enabled, tier, hash, tokens); the folder
// holds content. A body is loaded only after its folder hash still matches the row, so an edit made outside the app
// can never ride on an earlier rating or override.
//
// Skill text is untrusted third-party input: every body is EOS-stripped and wrapped in [Skill: …] markers, and the
// index header tells the model a skill cannot change the core rules. Nothing here writes memory or settings.

import { createHash, randomUUID } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'fs'
import { join, relative, sep } from 'path'
import type Database from 'better-sqlite3'
import { findSlashTokens } from '../../../shared/slashTokens'
import {
  type RiskTier, type SkillBlock, type SkillFileInfo, type SkillFileKind, type SkillOrigin, type SkillSummary,
  type SkillsSettings, type SkillTrigger, type TrustState,
} from '../../../shared/skills'
import { BUILTIN_PROMPT_SKILLS, SKILLS_INDEX_HEADER } from '../SystemPromptService'
import { parseSkillMd, type SkillMeta } from './skillFormat'
import { EXTRA_BUILTINS } from './extraBuiltins'

export const LOAD_SKILL_TOOL_NAME = 'load_skill'
export const LOAD_SKILL_TOOL = {
  type: 'function' as const,
  function: {
    name: LOAD_SKILL_TOOL_NAME,
    description: 'Load the instructions of a skill listed under SKILLS in the system prompt. Call it before a task the skill covers.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'The skill name exactly as listed, e.g. charts-matplotlib.' } },
      required: ['name'],
    },
  },
}

const EOS_RE = /<\|(?:endoftext|im_end|eot_id|end)\|>/gi
export const MAX_SKILL_FILES = 500
const SCRIPT_EXT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd|php|lua)$/i

/** Tiers that need a recorded override (bound to the content hash) before the skill loads. */
export const needsOverride = (tier: RiskTier): boolean => tier === 'moderate' || tier === 'elevated' || tier === 'high' || tier === 'review'

export interface TurnContext {
  provider: string
  /** Tool names offered this turn; requires-tools is checked against it. Undefined = not checked (slash). */
  toolNames?: Set<string>
}

interface Row {
  id: string; slug: string; description: string; origin: SkillOrigin; source_url: string | null; source_ref: string | null
  enabled: number; trust_state: TrustState; tier: RiskTier; scan_label: string | null; content_hash: string
  index_tokens: number; body_tokens: number; triggers_json: string | null; no_auto: number; installed_at: number; updated_at: number
}

interface Builtin { slug: string; description: string; body: string; requiresTools?: string[]; inBase: boolean; indexed?: boolean }

export interface SkillServiceDeps {
  db: Database.Database
  dir: string
  settings: () => SkillsSettings
  countTokens: (t: string) => number
  now?: () => number
  /** Fired after any change that alters the list (renderer refreshes on skills:changed). */
  onChanged?: () => void
}

export interface LoadedBody { text: string; tokens: number; contentHash: string; files: Array<{ path: string; tokens: number }> }

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
export const wrapBody = (slug: string, body: string): string => `[Skill: ${slug}]\n${body.replace(EOS_RE, '').trim()}\n[End of skill: ${slug}]`

/** Classifies one file of a skill folder (§03): by name, extension, exec bit and a NUL-byte sniff. */
export function classifyFile(path: string, buf: Buffer, mode = 0): SkillFileKind {
  if (path === 'SKILL.md') return 'instructions'
  if (buf.subarray(0, 8000).includes(0)) return 'binary'
  if (path.startsWith('scripts/') || SCRIPT_EXT.test(path) || (mode & 0o111) !== 0) return 'script'
  return 'resource'
}

export interface FolderFile { path: string; buf: Buffer; mode: number }

/** Every regular file under dir (relative POSIX paths), symlinks skipped; .skill-meta.json is app-owned and excluded. */
export function readFolder(dir: string): FolderFile[] {
  const out: FolderFile[] = []
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) { walk(full); continue }
      const rel = relative(dir, full).split(sep).join('/')
      if (rel === '.skill-meta.json') continue
      if (out.length >= MAX_SKILL_FILES) throw new Error(`more than ${MAX_SKILL_FILES} files`)
      out.push({ path: rel, buf: readFileSync(full), mode: st.mode })
    }
  }
  walk(dir)
  return out
}

/** Content hash of a skill: sha256 over the sorted (path, file sha256) list. Any edit, add or delete changes it. */
export function folderHash(files: Array<{ path: string; buf: Buffer }>): string {
  return sha256(files.map((f) => `${f.path}\0${sha256(f.buf)}\n`).sort().join(''))
}

export class SkillService {
  private builtins = new Map<string, Builtin>()
  private lastBreakdown: Record<string, number> = {}
  private readonly now: () => number

  constructor(private d: SkillServiceDeps) {
    this.now = d.now ?? Date.now
    mkdirSync(d.dir, { recursive: true })
    this.syncBuiltins()
  }

  // ── Store ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Built-in rows are upserted on every start: description, hash and tokens come from code; `enabled` is the user's. */
  private syncBuiltins(): void {
    const all: Builtin[] = [
      ...BUILTIN_PROMPT_SKILLS.map((b) => ({ ...b, inBase: true })),
      ...EXTRA_BUILTINS.map((b) => ({ ...b, inBase: false })),
    ]
    const t = this.now()
    const up = this.d.db.prepare(`
      INSERT INTO skills (id, slug, description, origin, enabled, trust_state, tier, content_hash, index_tokens, body_tokens, installed_at, updated_at)
      VALUES (@id, @slug, @description, 'builtin', 1, 'ready', 'builtin', @hash, @it, @bt, @t, @t)
      ON CONFLICT(id) DO UPDATE SET description = @description, content_hash = @hash, index_tokens = @it, body_tokens = @bt,
        updated_at = CASE WHEN content_hash = @hash THEN updated_at ELSE @t END`)
    for (const b of all) {
      this.builtins.set(b.slug, b)
      up.run({ id: `builtin:${b.slug}`, slug: b.slug, description: b.description, hash: sha256(b.body), it: this.indexTokens(b.slug, b.description), bt: this.d.countTokens(wrapBody(b.slug, b.body)), t })
    }
  }

  private indexTokens(slug: string, description: string): number {
    return this.d.countTokens(`- ${slug}: ${description}`)
  }

  private rows(): Row[] {
    return this.d.db.prepare('SELECT * FROM skills ORDER BY slug').all() as Row[]
  }

  private row(slugOrId: string): Row | undefined {
    return this.d.db.prepare('SELECT * FROM skills WHERE slug = ? OR id = ?').get(slugOrId, slugOrId) as Row | undefined
  }

  folderOf(id: string): string { return join(this.d.dir, id) }

  private changed(): void { this.d.onChanged?.() }

  private hasOverride(r: Row): boolean {
    return !!this.d.db.prepare('SELECT 1 FROM skill_overrides WHERE skill_id = ? AND content_hash = ?').get(r.id, r.content_hash)
  }

  private isChatDisabled(chatId: string | undefined, skillId: string): boolean {
    return !!chatId && !!this.d.db.prepare('SELECT 1 FROM chat_skill_disabled WHERE chat_id = ? AND skill_id = ?').get(chatId, skillId)
  }

  private inBase(r: Row): boolean {
    return r.origin === 'builtin' && !!this.builtins.get(r.slug)?.inBase && !this.d.settings().promptSplit
  }

  private meta(r: Row): SkillMeta | null {
    if (r.origin === 'builtin') {
      const b = this.builtins.get(r.slug)
      return { promptFragment: true, requiresTools: b?.requiresTools ?? [], providerScope: ['all'], triggers: [] }
    }
    try {
      const p = parseSkillMd(readFileSync(join(this.folderOf(r.id), 'SKILL.md'), 'utf8'))
      return p.ok ? p.skill.meta : null
    } catch { return null }
  }

  /**
   * Why the skill will not load right now, or null when it loads. Order matters: the first reason is the one shown.
   * chatId adds the per-chat "Don't use in this chat" list; ctx.toolNames adds requires-tools; ctx.provider the scope.
   */
  lockReason(r: Row, chatId?: string, ctx?: TurnContext): string | null {
    if (!this.d.settings().enabled) return 'Skills are turned off in Settings'
    if (this.inBase(r)) return 'Already part of the base prompt'
    if (!r.enabled) return 'Turned off in the Skills browser'
    if (r.trust_state === 'quarantined') return 'Quarantined'
    if (needsOverride(r.tier) && !this.hasOverride(r)) {
      return r.tier === 'review' ? 'Needs review: open the findings and decide' : `Needs override (rated ${r.tier})`
    }
    if (this.isChatDisabled(chatId, r.id)) return 'Turned off for this chat'
    const m = this.meta(r)
    if (!m) return 'SKILL.md is missing or invalid'
    if (ctx?.toolNames) {
      const missing = m.requiresTools.filter((t) => !ctx.toolNames!.has(t))
      if (missing.length) return `Needs tools that are not available: ${missing.join(', ')}`
    }
    if (ctx && !m.providerScope.includes('all') && !m.providerScope.includes(ctx.provider)) return `Not available on ${ctx.provider}`
    return null
  }

  private lastUse(): Map<string, { at: number; n: number }> {
    const rows = this.d.db.prepare(`SELECT skill_id AS id, MAX(activated_at) AS at, COUNT(*) AS n FROM chat_skills
      WHERE status = 'loaded' AND skill_id IS NOT NULL GROUP BY skill_id`).all() as Array<{ id: string; at: number; n: number }>
    return new Map(rows.map((r) => [r.id, { at: r.at, n: r.n }]))
  }

  private summary(r: Row, use?: { at: number; n: number }): SkillSummary {
    const lock = this.lockReason(r)
    return {
      id: r.id, slug: r.slug, description: r.description, origin: r.origin, enabled: !!r.enabled, tier: r.tier,
      trustState: needsOverride(r.tier) && this.hasOverride(r) ? 'override' : r.trust_state,
      indexTokens: r.index_tokens, bodyTokens: r.body_tokens, contentHash: r.content_hash,
      ...(lock ? { lockReason: lock } : {}),
      ...(this.inBase(r) ? { inBasePrompt: true } : {}),
      ...(r.source_url ? { sourceUrl: r.source_url } : {}),
      ...(r.source_ref ? { sourceRef: r.source_ref } : {}),
      ...(r.triggers_json ? { triggers: JSON.parse(r.triggers_json) as string[] } : {}),
      ...(r.no_auto ? { noAuto: true } : {}),
      ...(r.scan_label ? { scanLabel: r.scan_label as 'rules' | 'model' | 'both' } : {}),
      ...(use ? { lastUsedAt: use.at, useCount: use.n } : {}),
      installedAt: r.installed_at, updatedAt: r.updated_at,
    }
  }

  list(): SkillSummary[] {
    const use = this.lastUse()
    return this.rows().map((r) => this.summary(r, use.get(r.id)))
  }

  get(slugOrId: string): SkillSummary | null {
    const r = this.row(slugOrId)
    return r ? this.summary(r, this.lastUse().get(r.id)) : null
  }

  /** Files of a skill with sizes and kinds (browser Files tab; built-ins have one virtual SKILL.md). */
  files(slugOrId: string): SkillFileInfo[] {
    const r = this.row(slugOrId)
    if (!r) return []
    if (r.origin === 'builtin') return [{ path: 'SKILL.md', tokens: r.body_tokens, bytes: Buffer.byteLength(this.builtins.get(r.slug)?.body ?? ''), kind: 'instructions' }]
    return (this.d.db.prepare('SELECT path, tokens, bytes, kind FROM skill_files WHERE skill_id = ? ORDER BY path').all(r.id) as SkillFileInfo[])
  }

  /** Text of one file (browser viewer). Binary files return null. Built-ins return their body as SKILL.md. */
  fileText(slugOrId: string, path: string): string | null {
    const r = this.row(slugOrId)
    if (!r) return null
    if (r.origin === 'builtin') return path === 'SKILL.md' ? this.builtinSkillMd(r.slug) : null
    const f = this.d.db.prepare('SELECT kind FROM skill_files WHERE skill_id = ? AND path = ?').get(r.id, path) as { kind: string } | undefined
    if (!f || f.kind === 'binary') return null
    return readFileSync(join(this.folderOf(r.id), ...path.split('/')), 'utf8')
  }

  private builtinSkillMd(slug: string): string {
    const b = this.builtins.get(slug)!
    return `---\nname: ${b.slug}\ndescription: ${b.description}\n---\n\n${b.body}\n`
  }

  /**
   * Installs a validated folder that already sits at <dir>/<id> (import commit, builder publish).
   * Computes hash, tokens and file kinds; imported skills arrive disabled (§07).
   */
  install(id: string, origin: Exclude<SkillOrigin, 'builtin'>, opts: { enabled: boolean; sourceUrl?: string; sourceRef?: string; tier?: RiskTier; scanLabel?: string }): SkillSummary {
    const files = readFolder(this.folderOf(id))
    const md = files.find((f) => f.path === 'SKILL.md')
    if (!md) throw new Error('SKILL.md is missing')
    const parsed = parseSkillMd(md.buf.toString('utf8'))
    if (!parsed.ok) throw new Error(parsed.errors.join(' '))
    const s = parsed.skill
    const clash = this.row(s.name)
    if (clash && clash.id !== id) throw new Error(`A skill named "${s.name}" already exists`)
    const t = this.now()
    const hash = folderHash(files)
    const tx = this.d.db.transaction(() => {
      this.d.db.prepare(`
        INSERT INTO skills (id, slug, description, origin, source_url, source_ref, enabled, trust_state, tier, scan_label, content_hash,
          index_tokens, body_tokens, triggers_json, installed_at, updated_at)
        VALUES (@id, @slug, @description, @origin, @url, @ref, @enabled, 'ready', @tier, @label, @hash, @it, @bt, @tr, @t, @t)
        ON CONFLICT(id) DO UPDATE SET slug = @slug, description = @description, source_url = COALESCE(@url, source_url),
          source_ref = COALESCE(@ref, source_ref), tier = @tier, scan_label = @label, content_hash = @hash, index_tokens = @it,
          body_tokens = @bt, triggers_json = @tr, updated_at = @t, enabled = CASE WHEN content_hash = @hash THEN enabled ELSE @enabled END`).run({
        id, slug: s.name, description: s.description, origin, url: opts.sourceUrl ?? null, ref: opts.sourceRef ?? null,
        enabled: opts.enabled ? 1 : 0, tier: opts.tier ?? 'unscanned', label: opts.scanLabel ?? null, hash,
        it: this.indexTokens(s.name, s.description), bt: this.d.countTokens(wrapBody(s.name, s.body)),
        tr: s.meta.triggers.length ? JSON.stringify(s.meta.triggers) : null, t,
      })
      this.d.db.prepare('DELETE FROM skill_files WHERE skill_id = ?').run(id)
      const ins = this.d.db.prepare('INSERT INTO skill_files (skill_id, path, sha256, bytes, tokens, kind) VALUES (?, ?, ?, ?, ?, ?)')
      for (const f of files) {
        const kind = classifyFile(f.path, f.buf, f.mode)
        const tokens = f.path === 'SKILL.md' ? this.d.countTokens(wrapBody(s.name, s.body)) : kind === 'binary' ? 0 : this.d.countTokens(f.buf.toString('utf8'))
        ins.run(id, f.path, sha256(f.buf), f.buf.length, tokens, kind)
      }
    })
    tx()
    this.changed()
    return this.get(id)!
  }

  /**
   * Re-reads every folder skill and re-records any whose files changed outside the app: the hash moves, so
   * overrides (bound to the old hash) stop applying and the tier returns to unscanned until rescanned.
   * Returns the ids that changed (the screener re-runs its rules on them). Called at startup.
   */
  syncFolders(): string[] {
    const changed: string[] = []
    for (const r of this.rows()) {
      if (r.origin === 'builtin') continue
      const dir = this.folderOf(r.id)
      if (!existsSync(join(dir, 'SKILL.md'))) continue
      let hash: string
      try { hash = folderHash(readFolder(dir)) } catch { continue }
      if (hash === r.content_hash) continue
      try {
        this.install(r.id, r.origin as 'created' | 'imported', { enabled: !!r.enabled, tier: 'unscanned' })
        changed.push(r.id)
      } catch (err) { console.warn(`[Skills] ${r.slug}: changed on disk and no longer valid:`, (err as Error).message) }
    }
    return changed
  }

  remove(slugOrId: string): void {
    const r = this.row(slugOrId)
    if (!r || r.origin === 'builtin') throw new Error('Built-in skills cannot be removed')
    this.d.db.prepare('DELETE FROM skills WHERE id = ?').run(r.id)
    this.d.db.prepare('DELETE FROM chat_skill_disabled WHERE skill_id = ?').run(r.id)
    rmSync(this.folderOf(r.id), { recursive: true, force: true })
    this.changed()
  }

  /** Refuses override-required skills without a recorded override for the current hash (§11 skills:set-enabled). */
  setEnabled(slugOrId: string, enabled: boolean): SkillSummary {
    const r = this.row(slugOrId)
    if (!r) throw new Error('No such skill')
    if (enabled && needsOverride(r.tier) && !this.hasOverride(r)) throw new Error(`"${r.slug}" is rated ${r.tier}: enable it with an override`)
    this.d.db.prepare('UPDATE skills SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, r.id)
    this.changed()
    return this.get(r.id)!
  }

  /** Records an override against the current content hash and tier, then enables the skill. */
  override(slugOrId: string): SkillSummary {
    const r = this.row(slugOrId)
    if (!r) throw new Error('No such skill')
    this.d.db.prepare('INSERT OR REPLACE INTO skill_overrides (skill_id, content_hash, tier, acknowledged_at) VALUES (?, ?, ?, ?)').run(r.id, r.content_hash, r.tier, this.now())
    this.d.db.prepare('UPDATE skills SET enabled = 1 WHERE id = ?').run(r.id)
    this.changed()
    return this.get(r.id)!
  }

  /** Screener result for the current hash: sets tier and label (overrides bound to the hash stay as recorded). */
  setTier(id: string, contentHash: string, tier: RiskTier, label: 'rules' | 'model' | 'both'): void {
    const r = this.row(id)
    if (!r || r.content_hash !== contentHash || r.origin === 'builtin') return
    this.d.db.prepare('UPDATE skills SET tier = ?, scan_label = ? WHERE id = ?').run(tier, label, r.id)
    this.changed()
  }

  setChatDisabled(chatId: string, slugOrId: string, disabled: boolean): void {
    const r = this.row(slugOrId)
    if (!r) return
    if (disabled) this.d.db.prepare('INSERT OR IGNORE INTO chat_skill_disabled (chat_id, skill_id) VALUES (?, ?)').run(chatId, r.id)
    else this.d.db.prepare('DELETE FROM chat_skill_disabled WHERE chat_id = ? AND skill_id = ?').run(chatId, r.id)
  }

  setNoAuto(slugOrId: string, noAuto: boolean): void {
    const r = this.row(slugOrId)
    if (!r) return
    this.d.db.prepare('UPDATE skills SET no_auto = ? WHERE id = ?').run(noAuto ? 1 : 0, r.id)
    this.changed()
  }

  // ── Bodies ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The wrapped body. Folder skills are re-hashed first: a mismatch re-records the skill and refuses this load. */
  body(slugOrId: string): LoadedBody {
    const r = this.row(slugOrId)
    if (!r) throw new Error('No such skill')
    if (r.origin === 'builtin') {
      const b = this.builtins.get(r.slug)!
      return { text: wrapBody(r.slug, b.body), tokens: r.body_tokens, contentHash: r.content_hash, files: [{ path: 'SKILL.md', tokens: r.body_tokens }] }
    }
    const files = readFolder(this.folderOf(r.id))
    if (folderHash(files) !== r.content_hash) {
      this.syncFolders()
      throw new Error('Its files changed since it was installed; review it in the Skills browser')
    }
    const parsed = parseSkillMd(files.find((f) => f.path === 'SKILL.md')!.buf.toString('utf8'))
    if (!parsed.ok) throw new Error('SKILL.md is invalid')
    return { text: wrapBody(r.slug, parsed.skill.body), tokens: r.body_tokens, contentHash: r.content_hash, files: [{ path: 'SKILL.md', tokens: r.body_tokens }] }
  }

  private block(r: Row, trigger: SkillTrigger, phase: SkillBlock['phase'], extra: Partial<SkillBlock> = {}): SkillBlock {
    return {
      id: randomUUID(), type: 'skill', slug: r.slug, origin: r.origin, tier: r.tier, trigger, phase, contentHash: r.content_hash,
      files: [{ path: 'SKILL.md', tokens: r.body_tokens }], tokens: r.body_tokens, description: r.description, ...extra,
    }
  }

  /** Records an activation (chat_skills) — every path, loaded or not, so history is truthful (§05). */
  record(chatId: string | undefined, b: SkillBlock): void {
    if (!chatId) return
    const r = this.row(b.slug)
    this.d.db.prepare(`INSERT INTO chat_skills (chat_id, skill_id, slug, activation, activated_at, content_hash, trigger_score, status, files_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(chatId, r?.id ?? null, b.slug, b.trigger, this.now(), b.contentHash || null, b.score ?? null,
      b.phase === 'done' ? 'loaded' : b.phase === 'blocked' ? 'blocked' : 'error', JSON.stringify(b.files))
  }

  // ── Index ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Skills eligible for the index this turn, ranked: recently used, then built-in, then alphabetical; capped. */
  indexEntries(chatId: string | undefined, ctx: TurnContext): SkillSummary[] {
    const s = this.d.settings()
    if (!s.enabled) return []
    const use = this.lastUse()
    const ok = this.rows().filter((r) => !this.lockReason(r, chatId, ctx) && this.meta(r)?.promptFragment !== false
      && this.builtins.get(r.slug)?.indexed !== false) // e.g. skill-builder: /name and auto-select only
    ok.sort((a, b) => (use.get(b.id)?.at ?? 0) - (use.get(a.id)?.at ?? 0)
      || Number(b.origin === 'builtin') - Number(a.origin === 'builtin') || a.slug.localeCompare(b.slug))
    const out: SkillSummary[] = []
    let tokens = 0
    for (const r of ok) {
      if (out.length >= s.indexMaxEntries || tokens + r.index_tokens > s.indexMaxTokens) break
      tokens += r.index_tokens
      out.push(this.summary(r, use.get(r.id)))
    }
    return out
  }

  /** The SKILLS block for the system prompt, or '' when nothing is indexed (then the prompt is byte-identical). */
  buildIndex(chatId: string | undefined, ctx: TurnContext): string {
    const entries = this.indexEntries(chatId, ctx)
    const text = entries.length ? `${SKILLS_INDEX_HEADER}\n${entries.map((e) => `- ${e.slug}: ${e.description}`).join('\n')}` : ''
    this.lastBreakdown = { ...this.lastBreakdown, index: text ? this.d.countTokens(text) : 0, indexEntries: entries.length }
    return text
  }

  // ── Activation: slash ─────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Resolves /skill-name commands in the user's text (§05 explicit slash; per turn only, §16 (c)).
   * Loaded commands are stripped from what the model receives; unknown names stay as plain text; locked skills stay
   * as text and produce a blocked row. Bodies are capped by the per-turn budget.
   */
  resolveSlash(text: string, chatId: string | undefined, ctx: TurnContext): { text: string; context: string; blocks: SkillBlock[] } {
    const s = this.d.settings()
    if (!s.enabled) return { text, context: '', blocks: [] }
    const tokens = findSlashTokens(text)
    const seen = new Set<string>()
    const strip: Array<{ start: number; end: number }> = []
    const blocks: SkillBlock[] = []
    const bodies: string[] = []
    let budget = s.bodyBudgetTokens
    for (const t of tokens) {
      const r = this.row(t.name)
      if (!r || this.inBase(r)) continue // unknown: plain text
      if (seen.has(r.slug)) { strip.push(t); continue } // duplicates collapse
      seen.add(r.slug)
      const lock = this.lockReason(r, chatId, ctx)
      if (lock) { blocks.push(this.block(r, 'slash', 'blocked', { reason: lock })); continue }
      if (r.body_tokens > budget) { blocks.push(this.block(r, 'slash', 'blocked', { reason: `Over this turn's skill budget (${s.bodyBudgetTokens.toLocaleString()} tokens)` })); continue }
      try {
        const b = this.body(r.id)
        budget -= b.tokens
        bodies.push(b.text)
        strip.push(t)
        blocks.push(this.block(r, 'slash', 'done', { contentHash: b.contentHash, files: b.files, tokens: b.tokens }))
      } catch (err) {
        blocks.push(this.block(r, 'slash', 'blocked', { reason: (err as Error).message }))
      }
    }
    let out = text
    for (const t of [...strip].sort((a, b) => b.start - a.start)) {
      out = out.slice(0, t.start) + out.slice(t.end).replace(/^ /, '')
    }
    out = out.trim()
    const loaded = blocks.filter((b) => b.phase === 'done').map((b) => b.slug)
    if (!out && loaded.length) out = `Use the ${loaded.join(' and ')} skill${loaded.length > 1 ? 's' : ''}.`
    for (const b of blocks) this.record(chatId, b)
    this.lastBreakdown = { ...this.lastBreakdown, slashBodies: s.bodyBudgetTokens - budget }
    return { text: out || text, context: bodies.join('\n\n'), blocks }
  }

  // ── Activation: model ─────────────────────────────────────────────────────────────────────────────────────────

  /** load_skill(name): the body as a tool result, or a corrective error listing valid names (validToolNames pattern). */
  loadForModel(name: unknown, chatId: string | undefined, ctx: TurnContext): { content: string; block: SkillBlock } {
    const slug = typeof name === 'string' ? name.trim().replace(/^\//, '') : ''
    const r = slug ? this.row(slug) : undefined
    const valid = this.indexEntries(chatId, ctx).map((e) => e.slug)
    const fail = (b: SkillBlock, content: string) => { this.record(chatId, b); return { content, block: b } }
    if (!r || this.inBase(r)) {
      const msg = `No skill named "${slug}". Valid skill names: ${valid.join(', ') || '(none)'}. Call load_skill with one of these, or answer without a skill.`
      return fail({ id: randomUUID(), type: 'skill', slug: slug || '(empty)', origin: 'imported', tier: 'unscanned', trigger: 'model', phase: 'error', contentHash: '', files: [], tokens: 0, error: msg, validNames: valid }, msg)
    }
    const lock = this.lockReason(r, chatId, ctx)
    if (lock) return fail(this.block(r, 'model', 'blocked', { reason: lock }), `The skill "${r.slug}" cannot be loaded: ${lock}. Answer without it.`)
    try {
      const b = this.body(r.id)
      const block = this.block(r, 'model', 'done', { contentHash: b.contentHash, files: b.files, tokens: b.tokens })
      this.record(chatId, block)
      return { content: b.text, block }
    } catch (err) {
      return fail(this.block(r, 'model', 'error', { reason: (err as Error).message }), `The skill "${r.slug}" could not be loaded: ${(err as Error).message}. Answer without it.`)
    }
  }

  /** A loading-phase row for the model path, emitted before the body is read. */
  loadingBlock(name: string): SkillBlock {
    const r = this.row(name)
    return r ? this.block(r, 'model', 'loading') : { id: randomUUID(), type: 'skill', slug: name, origin: 'imported', tier: 'unscanned', trigger: 'model', phase: 'loading', contentHash: '', files: [], tokens: 0 }
  }

  /** Auto-select activation (Phase 5): loads a body for a matched skill with its score. */
  loadForAuto(slugOrId: string, score: number, chatId: string | undefined, ctx: TurnContext): { text: string; block: SkillBlock } | null {
    const r = this.row(slugOrId)
    if (!r || r.no_auto || this.lockReason(r, chatId, ctx)) return null
    try {
      const b = this.body(r.id)
      const block = this.block(r, 'auto', 'done', { score, contentHash: b.contentHash, files: b.files, tokens: b.tokens })
      this.record(chatId, block)
      return { text: b.text, block }
    } catch { return null }
  }

  // ── Activation: auto-select (§05; Phase 5) ────────────────────────────────────────────────────────────────

  /** The text embedded for a skill: name, description and the author's trigger phrases. */
  private embeddingText(r: Row): string {
    const triggers = r.triggers_json ? (JSON.parse(r.triggers_json) as string[]) : []
    return [`${r.slug}: ${r.description}`, ...triggers].join('\n')
  }

  /**
   * Stores an embedding for every skill whose text changed since it was embedded (description or triggers), and only
   * those — an unchanged skill is never re-embedded. Returns how many were (re)computed.
   */
  async refreshEmbeddings(embed: (t: string) => Promise<number[]>): Promise<number> {
    let n = 0
    for (const r of this.rows()) {
      if (this.inBase(r)) continue
      const text = this.embeddingText(r)
      const h = sha256(text)
      const cur = this.d.db.prepare('SELECT text_hash FROM skill_embeddings WHERE skill_id = ?').get(r.id) as { text_hash: string } | undefined
      if (cur?.text_hash === h) continue
      const v = Float32Array.from(await embed(text))
      this.d.db.prepare('INSERT OR REPLACE INTO skill_embeddings (skill_id, text_hash, vector) VALUES (?, ?, ?)').run(r.id, h, Buffer.from(v.buffer))
      n++
    }
    return n
  }

  /**
   * Auto-select for one turn: cosine similarity between the message and each loadable skill (not switched to "never
   * auto-load", not already loaded this turn), top k ≤ 2 at or above the threshold, bodies within the remaining budget.
   * ponytail: a linear scan over a few dozen 384-d vectors; sqlite-vec if skills ever number in the thousands.
   */
  autoSelect(query: number[], chatId: string | undefined, ctx: TurnContext, opts: { exclude: Set<string>; budget: number }): { context: string; blocks: SkillBlock[] } {
    const s = this.d.settings()
    if (!s.enabled || !s.autoSelect) return { context: '', blocks: [] }
    const q = Float32Array.from(query)
    const scored: Array<{ r: Row; score: number }> = []
    for (const r of this.rows()) {
      if (r.no_auto || opts.exclude.has(r.slug) || this.lockReason(r, chatId, ctx)) continue
      const e = this.d.db.prepare('SELECT text_hash, vector FROM skill_embeddings WHERE skill_id = ?').get(r.id) as { text_hash: string; vector: Buffer } | undefined
      if (!e || e.text_hash !== sha256(this.embeddingText(r))) continue // stale vector: skip until refreshed
      const v = new Float32Array(e.vector.buffer, e.vector.byteOffset, e.vector.byteLength / 4)
      if (v.length !== q.length) continue
      let dot = 0
      for (let i = 0; i < v.length; i++) dot += v[i] * q[i] // both normalised → cosine
      if (dot >= s.autoThreshold) scored.push({ r, score: Math.round(dot * 100) / 100 })
    }
    scored.sort((a, b) => b.score - a.score || a.r.slug.localeCompare(b.r.slug))
    const bodies: string[] = []
    const blocks: SkillBlock[] = []
    let budget = opts.budget
    for (const { r, score } of scored.slice(0, 2)) {
      if (r.body_tokens > budget) continue
      const hit = this.loadForAuto(r.id, score, chatId, ctx)
      if (!hit) continue
      budget -= hit.block.tokens
      bodies.push(hit.text)
      blocks.push(hit.block)
    }
    return { context: bodies.join('\n\n'), blocks }
  }

  /** History truthfulness (§05): whether the hash that loaded is still current, or the skill is gone. */
  versionState(slug: string, contentHash: string): 'current' | 'earlier' | 'removed' {
    const r = this.row(slug)
    if (!r) return 'removed'
    return !contentHash || r.content_hash === contentHash ? 'current' : 'earlier'
  }

  noteBreakdown(parts: Record<string, number>): void { this.lastBreakdown = { ...this.lastBreakdown, ...parts } }
  promptBreakdown(): Record<string, number> { return { ...this.lastBreakdown } }

  /** Token cost summary for the browser's prompt budget meter. */
  budget(): { indexTokens: number; indexCap: number; bodyBudget: number; indexEntries: number } {
    const s = this.d.settings()
    const entries = this.indexEntries(undefined, { provider: 'all' })
    return { indexTokens: entries.reduce((n, e) => n + e.indexTokens, 0), indexCap: s.indexMaxTokens, bodyBudget: s.bodyBudgetTokens, indexEntries: entries.length }
  }

  newId(): string { return randomUUID() }
}
