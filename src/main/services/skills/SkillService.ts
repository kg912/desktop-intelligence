// SkillService — the skill store and every activation path (specs/SKILLS_SPEC_V2.html: /name, load_skill, pinned).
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
  type RiskTier, type ScanLabel, type SkillBlock, type SkillFileInfo, type SkillFileKind, type SkillOrigin, type SkillSummary,
  type SkillsSettings, type SkillTrigger, type TrustState,
} from '../../../shared/skills'
import { BUILTIN_PROMPT_SKILLS, SKILLS_INDEX_HEADER, monolithPrompt } from '../SystemPromptService'
import { parseSkillMd, type SkillMeta } from './skillFormat'
import { EXTRA_BUILTINS } from './extraBuiltins'

export const LOAD_SKILL_TOOL_NAME = 'load_skill'
/** Index marker on a skill that bundles text files the model may read with load_skill(name, file). */
export const SKILL_FILES_MARKER = '[files]'
/**
 * The load_skill schema. `file` is offered only when a skill in the chat's index has bundled files (withFile): a
 * model shown an optional `file` on skills that have none filled it with a placeholder ("none") and got a failure.
 */
export function loadSkillTool(withFile: boolean) {
  return {
    type: 'function' as const,
    function: {
      name: LOAD_SKILL_TOOL_NAME,
      description: 'Load the instructions of a skill listed under SKILLS in the system prompt. Call it before a task the skill covers.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The skill name exactly as listed, e.g. charts-matplotlib.' },
          ...(withFile ? { file: { type: 'string', description: `Optional, only for skills marked ${SKILL_FILES_MARKER}: one bundled file named in the loaded skill, path relative to the skill folder. Omit it to load the skill itself.` } } : {}),
        },
        required: ['name'],
      },
    },
  }
}

const EOS_RE = /<\|(?:endoftext|im_end|eot_id|end)\|>/gi
export const MAX_SKILL_FILES = 500
/** Level 3 (SKILLS_SPEC_V2 §05): a bundled file returned by load_skill(name, file) is cut at this many bytes. */
export const MAX_SKILL_FILE_BYTES = 32 * 1024
/** Cap on /name bodies loaded in one turn (was the bodyBudgetTokens setting, retired by SKILLS_SPEC_V2 §06). */
export const SLASH_BODY_BUDGET = 4000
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
  index_tokens: number; body_tokens: number; pinned: number; installed_at: number; updated_at: number
}

interface Builtin { slug: string; description: string; body: string; requiresTools?: string[]; inBase: boolean }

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

/** A relative POSIX path with no '.', '..', empty or absolute parts and no backslashes; anything else is refused. */
export const safeSkillPath = (p: string): boolean =>
  !!p && !p.startsWith('/') && !p.includes('\\') && !/^[a-zA-Z]:/.test(p) && p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')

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

  /** Only under the dev monolith switch (§10 Arm A) are built-in rules inside the base prompt instead of skills. */
  private inBase(r: Row): boolean {
    return r.origin === 'builtin' && !!this.builtins.get(r.slug)?.inBase && monolithPrompt()
  }

  private meta(r: Row): SkillMeta | null {
    if (r.origin === 'builtin') {
      const b = this.builtins.get(r.slug)
      return { promptFragment: true, requiresTools: b?.requiresTools ?? [], providerScope: ['all'] }
    }
    try {
      const p = parseSkillMd(readFileSync(join(this.folderOf(r.id), 'SKILL.md'), 'utf8'))
      return p.ok ? p.skill.meta : null
    } catch { return null }
  }

  /**
   * Why the skill will not load right now, or null when it loads. Order matters: the first reason is the one shown.
   * ctx.toolNames adds requires-tools; ctx.provider the scope.
   */
  lockReason(r: Row, ctx?: TurnContext): string | null {
    if (!this.d.settings().enabled) return 'Skills are turned off in Settings'
    if (this.inBase(r)) return 'Already part of the base prompt'
    if (!r.enabled) return 'Turned off in the Skills browser'
    if (r.trust_state === 'quarantined') return 'Quarantined'
    if (needsOverride(r.tier) && !this.hasOverride(r)) {
      return r.tier === 'review' ? 'Needs review: open the findings and decide' : `Needs override (rated ${r.tier})`
    }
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
      ...(r.pinned ? { pinned: true } : {}),
      ...(r.source_url ? { sourceUrl: r.source_url } : {}),
      ...(r.source_ref ? { sourceRef: r.source_ref } : {}),
      ...(r.scan_label ? { scanLabel: r.scan_label as ScanLabel } : {}),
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
          index_tokens, body_tokens, installed_at, updated_at)
        VALUES (@id, @slug, @description, @origin, @url, @ref, @enabled, 'ready', @tier, @label, @hash, @it, @bt, @t, @t)
        ON CONFLICT(id) DO UPDATE SET slug = @slug, description = @description, source_url = COALESCE(@url, source_url),
          source_ref = COALESCE(@ref, source_ref), tier = @tier, scan_label = @label, content_hash = @hash, index_tokens = @it,
          body_tokens = @bt, updated_at = @t, enabled = CASE WHEN content_hash = @hash THEN enabled ELSE @enabled END`).run({
        id, slug: s.name, description: s.description, origin, url: opts.sourceUrl ?? null, ref: opts.sourceRef ?? null,
        enabled: opts.enabled ? 1 : 0, tier: opts.tier ?? 'unscanned', label: opts.scanLabel ?? null, hash,
        it: this.indexTokens(s.name, s.description), bt: this.d.countTokens(wrapBody(s.name, s.body)),
        t,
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

  /** The screener's composite for the current hash: sets tier and label (overrides bound to the hash stay as recorded). */
  setTier(id: string, contentHash: string, tier: RiskTier, label: ScanLabel): void {
    const r = this.row(id)
    if (!r || r.content_hash !== contentHash || r.origin === 'builtin') return
    this.d.db.prepare('UPDATE skills SET tier = ?, scan_label = ? WHERE id = ?').run(tier, label, r.id)
    this.changed()
  }

  /** "Always include in prompt" (§04 pinned): the body is inlined after the index on every turn. Global, per skill. */
  setPinned(slugOrId: string, pinned: boolean): SkillSummary {
    const r = this.row(slugOrId)
    if (!r) throw new Error('No such skill')
    this.d.db.prepare('UPDATE skills SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, r.id)
    this.changed()
    return this.get(r.id)!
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
    // Level 3 pointer: the bundled text files the model may read next with load_skill(name, file).
    const more = files.filter((f) => f.path !== 'SKILL.md' && classifyFile(f.path, f.buf, f.mode) !== 'binary')
    const list = more.length ? `\n\nBundled files (read one with load_skill name="${r.slug}" file="<path>"): ${more.map((f) => `${f.path} (${f.buf.length.toLocaleString('en-US')} bytes)`).join(', ')}` : ''
    return { text: wrapBody(r.slug, parsed.skill.body.trimEnd() + list), tokens: r.body_tokens, contentHash: r.content_hash, files: [{ path: 'SKILL.md', tokens: r.body_tokens }] }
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
    this.d.db.prepare(`INSERT INTO chat_skills (chat_id, skill_id, slug, activation, activated_at, content_hash, status, files_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(chatId, r?.id ?? null, b.slug, b.trigger, this.now(), b.contentHash || null,
      b.phase === 'done' ? 'loaded' : b.phase === 'blocked' ? 'blocked' : 'error', JSON.stringify(b.files))
  }

  // ── Index ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Skills eligible for the index this turn, capped by indexMaxEntries / indexMaxTokens. On overflow built-ins and
   * pinned skills are kept first, then the most recently used, then alphabetical (§04). `omitted` counts the rest.
   */
  private indexSelection(ctx: TurnContext): { rows: Row[]; omitted: number } {
    const s = this.d.settings()
    if (!s.enabled) return { rows: [], omitted: 0 }
    const use = this.lastUse()
    const ok = this.rows().filter((r) => !this.lockReason(r, ctx) && this.meta(r)?.promptFragment !== false)
    const kept = (r: Row): number => Number(r.origin === 'builtin' || !!r.pinned)
    ok.sort((a, b) => kept(b) - kept(a) || (use.get(b.id)?.at ?? 0) - (use.get(a.id)?.at ?? 0) || a.slug.localeCompare(b.slug))
    const rows: Row[] = []
    let tokens = 0
    for (const r of ok) {
      if (rows.length >= s.indexMaxEntries || tokens + r.index_tokens > s.indexMaxTokens) break
      tokens += r.index_tokens
      rows.push(r)
    }
    return { rows, omitted: ok.length - rows.length }
  }

  /** Whether any skill in this turn's index bundles files (load_skill then offers `file`). */
  indexHasFiles(ctx: TurnContext): boolean {
    return this.indexSelection(ctx).rows.some((r) => this.hasFiles(r))
  }

  /** The skill bundles text files besides SKILL.md: the files its loaded body lists. Built-ins never do. */
  private hasFiles(r: Row): boolean {
    return r.origin !== 'builtin' && !!this.d.db.prepare(`SELECT 1 FROM skill_files WHERE skill_id = ? AND path != 'SKILL.md' AND kind != 'binary'`).get(r.id)
  }

  indexEntries(ctx: TurnContext): SkillSummary[] {
    const use = this.lastUse()
    return this.indexSelection(ctx).rows.map((r) => this.summary(r, use.get(r.id)))
  }

  /**
   * The SKILLS block for the system prompt: header, index, an omitted count on overflow, then the bodies of pinned
   * skills. '' when nothing is indexed (then there is no block and no load_skill tool).
   */
  buildIndex(ctx: TurnContext): string {
    const { rows, omitted } = this.indexSelection(ctx)
    if (!rows.length) { this.lastBreakdown = { ...this.lastBreakdown, index: 0, indexEntries: 0, pinned: 0 }; return '' }
    const lines = rows.map((r) => `- ${r.slug}${this.hasFiles(r) ? ` ${SKILL_FILES_MARKER}` : ''}: ${r.description}`)
    if (omitted) lines.push(`(${omitted} more skill${omitted === 1 ? '' : 's'} not listed; the user can load one with /name.)`)
    const index = `${SKILLS_INDEX_HEADER}\n${lines.join('\n')}`
    const pinned: string[] = []
    for (const r of rows.filter((x) => x.pinned)) {
      try { pinned.push(this.body(r.id).text) } catch (err) { console.warn(`[Skills] pinned ${r.slug} not inlined:`, (err as Error).message) }
    }
    const text = [index, ...pinned].join('\n\n')
    this.lastBreakdown = { ...this.lastBreakdown, index: this.d.countTokens(index), indexEntries: rows.length, pinned: pinned.length ? this.d.countTokens(pinned.join('\n\n')) : 0 }
    return text
  }

  // ── Activation: slash ─────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Resolves /skill-name commands in the user's text (§05 explicit slash; per turn only, §16 (c)).
   * Loaded commands are stripped from what the model receives; unknown names stay as plain text; locked skills stay
   * as text and produce a blocked row. Bodies are capped by SLASH_BODY_BUDGET per turn.
   */
  resolveSlash(text: string, chatId: string | undefined, ctx: TurnContext): { text: string; context: string; blocks: SkillBlock[] } {
    const s = this.d.settings()
    if (!s.enabled) return { text, context: '', blocks: [] }
    const tokens = findSlashTokens(text)
    const seen = new Set<string>()
    const strip: Array<{ start: number; end: number }> = []
    const blocks: SkillBlock[] = []
    const bodies: string[] = []
    let budget = SLASH_BODY_BUDGET
    for (const t of tokens) {
      const r = this.row(t.name)
      if (!r || this.inBase(r)) continue // unknown: plain text
      if (seen.has(r.slug)) { strip.push(t); continue } // duplicates collapse
      seen.add(r.slug)
      const lock = this.lockReason(r, ctx)
      if (lock) { blocks.push(this.block(r, 'slash', 'blocked', { reason: lock })); continue }
      if (r.body_tokens > budget) { blocks.push(this.block(r, 'slash', 'blocked', { reason: `Over this turn's skill budget (${SLASH_BODY_BUDGET.toLocaleString()} tokens)` })); continue }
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
    this.lastBreakdown = { ...this.lastBreakdown, slashBodies: SLASH_BODY_BUDGET - budget }
    return { text: out || text, context: bodies.join('\n\n'), blocks }
  }

  // ── Activation: model ─────────────────────────────────────────────────────────────────────────────────────────

  /**
   * load_skill(name): the body as a tool result, or a corrective error listing valid names (validToolNames pattern).
   * A body the model already has this turn (a /name load in `loadedThisTurn`, or a pinned skill inlined in the
   * system prompt) returns a one-line note and no row, never a second copy (§04 per-turn rules).
   */
  loadForModel(name: unknown, chatId: string | undefined, ctx: TurnContext, loadedThisTurn: ReadonlySet<string> = new Set(), file?: unknown): { content: string; block?: SkillBlock } {
    const slug = typeof name === 'string' ? name.trim().replace(/^\//, '') : ''
    const r = slug ? this.row(slug) : undefined
    const wantFile = typeof file === 'string' && file.trim() !== '' ? file.trim() : null
    if (r && !this.lockReason(r, ctx) && !wantFile) {
      if (loadedThisTurn.has(r.slug)) return { content: `The skill "${r.slug}" is already loaded this turn. Follow it as given above.` }
      if (r.pinned && this.indexSelection(ctx).rows.some((x) => x.id === r.id)) return { content: `The skill "${r.slug}" is already in the system prompt (always included). Follow it there.` }
    }
    const valid = this.indexEntries(ctx).map((e) => e.slug)
    const fail = (b: SkillBlock, content: string) => { this.record(chatId, b); return { content, block: b } }
    if (!r || this.inBase(r)) {
      const msg = `No skill named "${slug}". Valid skill names: ${valid.join(', ') || '(none)'}. Call load_skill with one of these, or answer without a skill.`
      return fail({ id: randomUUID(), type: 'skill', slug: slug || '(empty)', origin: 'imported', tier: 'unscanned', trigger: 'model', phase: 'error', contentHash: '', files: [], tokens: 0, error: msg, validNames: valid }, msg)
    }
    const lock = this.lockReason(r, ctx)
    if (lock) return fail(this.block(r, 'model', 'blocked', { reason: lock }), `The skill "${r.slug}" cannot be loaded: ${lock}. Answer without it.`)
    if (wantFile && this.hasFiles(r)) return this.loadFile(r, wantFile, chatId, loadedThisTurn)
    // A file of a skill with no files is not an error: point the model back at the body it has, or deliver it now.
    const noFiles = wantFile ? `The skill "${r.slug}" has no bundled files.` : ''
    if (wantFile && this.bodySeen(r, chatId, loadedThisTurn)) return { content: `${noFiles} Its full instructions are already in the conversation. Continue from them.` }
    try {
      const b = this.body(r.id)
      const block = this.block(r, 'model', 'done', { contentHash: b.contentHash, files: b.files, tokens: b.tokens })
      this.record(chatId, block)
      return { content: noFiles ? `${noFiles} Its full instructions follow; continue from them.\n\n${b.text}` : b.text, block }
    } catch (err) {
      return fail(this.block(r, 'model', 'error', { reason: (err as Error).message }), `The skill "${r.slug}" could not be loaded: ${(err as Error).message}. Answer without it.`)
    }
  }

  /**
   * load_skill(name, file), level 3 (§05): one bundled text file of an unlocked skill whose body the model already
   * has in the chat (this turn, an earlier turn at the same content hash, or pinned). The path must name a regular
   * file in the folder listing (readFolder skips symlinks), the folder must still match its recorded hash, binaries
   * are refused, and text over MAX_SKILL_FILE_BYTES is cut with a note. Every call writes a row.
   */
  private loadFile(r: Row, path: string, chatId: string | undefined, loadedThisTurn: ReadonlySet<string>): { content: string; block: SkillBlock } {
    // kind 'file': the skill is loaded and only this file failed. kind 'skill': the skill itself is not usable here.
    const fail = (reason: string, content: string, kind: SkillBlock['kind'] = 'file') => {
      const b = this.block(r, 'model', 'error', { kind, reason, files: [{ path, tokens: 0 }], tokens: 0 })
      this.record(chatId, b)
      return { content, block: b }
    }
    if (!this.bodySeen(r, chatId, loadedThisTurn)) return fail('File requested before the skill was loaded', `Load the skill "${r.slug}" first (load_skill with only the name), then request its files.`, 'skill')
    if (!safeSkillPath(path)) return fail('Path outside the skill folder', `"${path}" is not a valid file path. Use a path relative to the skill folder, exactly as listed.`)
    let files: FolderFile[]
    try { files = readFolder(this.folderOf(r.id)) } catch (err) { return fail((err as Error).message, `The skill "${r.slug}" could not be read: ${(err as Error).message}.`, 'skill') }
    if (folderHash(files) !== r.content_hash) {
      this.syncFolders()
      return fail('Its files changed since it was installed', `The skill "${r.slug}" changed since it was installed and must be reviewed in the Skills browser. Answer without it.`, 'skill')
    }
    const f = files.find((x) => x.path === path)
    if (!f) {
      const names = files.filter((x) => x.path !== 'SKILL.md' && classifyFile(x.path, x.buf, x.mode) !== 'binary').map((x) => x.path)
      return fail(`No file named ${path}. The model was given the list of files that exist.`, `No file "${path}" in the skill "${r.slug}". Files: ${names.join(', ') || '(none)'}.`)
    }
    if (classifyFile(f.path, f.buf, f.mode) === 'binary') return fail('Binary file', `"${path}" is a binary file and cannot be loaded as text.`)
    const cut = f.buf.length > MAX_SKILL_FILE_BYTES
    const text = f.buf.subarray(0, MAX_SKILL_FILE_BYTES).toString('utf8').replace(EOS_RE, '')
    const note = cut ? `\n[Truncated: the first ${MAX_SKILL_FILE_BYTES.toLocaleString('en-US')} of ${f.buf.length.toLocaleString('en-US')} bytes.]` : ''
    const content = `[Skill file: ${r.slug}/${path}]\n${text}${note}\n[End of skill file: ${r.slug}/${path}]`
    const tokens = this.d.countTokens(content)
    const block = this.block(r, 'model', 'done', { kind: 'file', files: [{ path, tokens }], tokens })
    this.record(chatId, block)
    return { content, block }
  }

  /** The model has this skill's body in the chat: this turn, an earlier turn at the current content hash, or pinned. */
  private bodySeen(r: Row, chatId: string | undefined, loadedThisTurn: ReadonlySet<string>): boolean {
    return loadedThisTurn.has(r.slug) || !!r.pinned || (!!chatId && !!this.d.db.prepare(`SELECT 1 FROM chat_skills
      WHERE chat_id = ? AND skill_id = ? AND content_hash = ? AND status = 'loaded'`).get(chatId, r.id, r.content_hash))
  }

  // ── Scripts (SKILLS_SPEC_V2 §09) ─────────────────────────────────────────────────────────────────────────────

  /** run_skill_script is offered only when an unlocked skill whose body the model has in the chat bundles a script. */
  hasLoadedScripts(chatId: string | undefined, ctx: TurnContext, loadedThisTurn: ReadonlySet<string>): boolean {
    return this.rows().some((r) => r.origin !== 'builtin' && !this.lockReason(r, ctx) && this.bodySeen(r, chatId, loadedThisTurn) &&
      !!this.d.db.prepare(`SELECT 1 FROM skill_files WHERE skill_id = ? AND kind = 'script'`).get(r.id))
  }

  /**
   * The script run_skill_script may start, or why not. The skill must load (lockReason), its body must be in this
   * chat, the path must name a skill_files row of kind script, and the folder and the file must still match their
   * recorded hashes (a mismatch re-records the skill, so it is unscanned and its override no longer applies).
   */
  scriptTarget(name: unknown, path: unknown, chatId: string | undefined, ctx: TurnContext, loadedThisTurn: ReadonlySet<string>):
    { ok: true; skillId: string; slug: string; tier: RiskTier; dir: string; path: string; sha256: string } | { ok: false; reason: string } {
    const slug = typeof name === 'string' ? name.trim().replace(/^\//, '') : ''
    const r = slug ? this.row(slug) : undefined
    if (!r || r.origin === 'builtin') return { ok: false, reason: `No skill named "${slug}" with scripts.` }
    const lock = this.lockReason(r, ctx)
    if (lock) return { ok: false, reason: `The skill "${r.slug}" cannot be used: ${lock}.` }
    if (!this.bodySeen(r, chatId, loadedThisTurn)) return { ok: false, reason: `Load the skill "${r.slug}" first (load_skill with only the name), then run its scripts.` }
    const p = typeof path === 'string' ? path.trim() : ''
    if (!safeSkillPath(p)) return { ok: false, reason: `"${p}" is not a valid script path. Use a path relative to the skill folder, exactly as listed.` }
    const rec = this.d.db.prepare('SELECT sha256, kind FROM skill_files WHERE skill_id = ? AND path = ?').get(r.id, p) as { sha256: string; kind: string } | undefined
    if (!rec || rec.kind !== 'script') {
      const names = (this.d.db.prepare(`SELECT path FROM skill_files WHERE skill_id = ? AND kind = 'script' ORDER BY path`).all(r.id) as Array<{ path: string }>).map((x) => x.path)
      return { ok: false, reason: `No script "${p}" in the skill "${r.slug}". Scripts: ${names.join(', ') || '(none)'}.` }
    }
    let files: FolderFile[]
    try { files = readFolder(this.folderOf(r.id)) } catch (err) { return { ok: false, reason: `The skill "${r.slug}" could not be read: ${(err as Error).message}.` } }
    const f = files.find((x) => x.path === p)
    if (folderHash(files) !== r.content_hash || !f || sha256(f.buf) !== rec.sha256) {
      this.syncFolders()
      return { ok: false, reason: `The skill "${r.slug}" changed since it was installed and must be reviewed in the Skills browser. Nothing was run.` }
    }
    return { ok: true, skillId: r.id, slug: r.slug, tier: r.tier, dir: this.folderOf(r.id), path: p, sha256: rec.sha256 }
  }

  /** A loading-phase row for the model path, emitted before the body is read. */
  loadingBlock(name: string): SkillBlock {
    const r = this.row(name)
    return r ? this.block(r, 'model', 'loading') : { id: randomUUID(), type: 'skill', slug: name, origin: 'imported', tier: 'unscanned', trigger: 'model', phase: 'loading', contentHash: '', files: [], tokens: 0 }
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
  budget(): { indexTokens: number; indexCap: number; indexEntries: number } {
    const s = this.d.settings()
    const entries = this.indexEntries({ provider: 'all' })
    return { indexTokens: entries.reduce((n, e) => n + e.indexTokens, 0), indexCap: s.indexMaxTokens, indexEntries: entries.length }
  }

  newId(): string { return randomUUID() }
}
