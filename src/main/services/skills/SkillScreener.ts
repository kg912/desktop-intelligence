// Orchestrates scans (SKILLS spec §10 "Gating and states", "Automatic scanning and caching").
// Rules always run (no network, every provider). The model layer runs only when the modelScreener flag is on, an
// OpenRouter key is configured (the user's default (b), §16) and the one-time consent was given. Results are cached by
// (content hash, model id, question-set version); a newer model or question set shows the old result as stale.
// Auto-scan that cannot reach the model queues instead of failing.

import { readFileSync } from 'fs'
import { join } from 'path'
import type Database from 'better-sqlite3'
import type { RiskTier, SkillsSettings } from '../../../shared/skills'
import type { SkillService } from './SkillService'
import {
  runRules, rulesTier, modelScan, modelTier, combine, newScanId, DecisionsClient, QUESTIONS_VERSION, RULES_VERSION,
  type ScanFile, type ScanResult,
} from './screener'

export interface ScreenerStatus {
  modelAvailable: boolean
  /** Tooltip text when the model layer is unavailable. */
  reason?: string
  consent: boolean
  model: string
}

export interface StoredScan extends ScanResult {
  scanId: string
  contentHash: string
  finishedAt: number
  questionsVersion: string
  /** The skill changed, or the model/question set moved on, since this scan. */
  stale: boolean
  queued?: boolean
}

export const NO_KEY_REASON = 'Skill screening uses a decision model on OpenRouter. Add an OpenRouter key in Settings → Backend to scan. Skills can still be used unscanned.'
export const FLAG_OFF_REASON = 'Model screening is off until it is calibrated (Settings → Skills). Rule checks still run.'

export class SkillScreener {
  constructor(private d: {
    svc: SkillService
    db: Database.Database
    settings: () => SkillsSettings & { screenerConsent?: boolean }
    apiKey: () => string | null
    fetch?: typeof fetch
    now?: () => number
    onProgress?: (slug: string, done: number, total: number, file: string) => void
  }) {}

  private now(): number { return (this.d.now ?? Date.now)() }

  status(): ScreenerStatus {
    const s = this.d.settings()
    const model = s.screenerModel
    if (!s.modelScreener) return { modelAvailable: false, reason: FLAG_OFF_REASON, consent: !!s.screenerConsent, model }
    if (!this.d.apiKey()) return { modelAvailable: false, reason: NO_KEY_REASON, consent: !!s.screenerConsent, model }
    return { modelAvailable: true, consent: !!s.screenerConsent, model }
  }

  /** Installed files as scan input (text decoded; binaries null). */
  files(slug: string): ScanFile[] {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') return []
    return this.d.svc.files(s.id).map((f) => ({
      path: f.path, kind: f.kind,
      text: f.kind === 'binary' ? null : readFileSync(join(this.d.svc.folderOf(s.id), ...f.path.split('/')), 'utf8'),
    }))
  }

  private store(skillId: string, hash: string, model: string | null, r: ScanResult, status: 'done' | 'failed' | 'queued', started: number): string {
    const id = newScanId()
    this.d.db.prepare(`INSERT INTO skill_scans (id, skill_id, content_hash, model, questions_version, status, tier, overall_score, cost_usd, started_at, finished_at, result_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, skillId, hash, model, model ? QUESTIONS_VERSION : RULES_VERSION, status, r.tier,
      r.overall ?? null, r.costUsd ?? null, started, status === 'queued' ? null : this.now(), JSON.stringify(r))
    return id
  }

  /**
   * Rules only, recorded against the given hash. `override` lets the importer scan the ORIGINAL files (before the
   * pre-load lines and bypass keys were neutralised) and record the result on the installed copy.
   */
  scanRules(slug: string, override?: ScanFile[]): StoredScan | null {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') return null
    const t0 = this.now()
    const r = runRules(override ?? this.files(slug))
    const result: ScanResult = { tier: rulesTier(r.findings), label: 'rules', findings: r.findings, hosts: r.hosts }
    this.store(s.id, s.contentHash, null, result, 'done', t0)
    this.d.svc.setTier(s.id, s.contentHash, result.tier, 'rules')
    return this.latest(slug)
  }

  /** Rules + model. Needs the flag, a key and consent; a cached result for (hash, model, questions) is reused. */
  async scan(slug: string, opts: { force?: boolean } = {}): Promise<StoredScan | null> {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') return null
    const st = this.status()
    if (!st.modelAvailable) throw new Error(st.reason)
    if (!st.consent) throw new Error('Confirm once that skill files are sent to OpenRouter for scanning')
    const cached = this.d.db.prepare(`SELECT id FROM skill_scans WHERE skill_id = ? AND content_hash = ? AND model = ? AND questions_version = ? AND status = 'done'`)
      .get(s.id, s.contentHash, st.model, QUESTIONS_VERSION)
    if (cached && !opts.force) return this.latest(slug)
    const t0 = this.now()
    const files = this.files(slug)
    const rules = runRules(files)
    const client = new DecisionsClient({ apiKey: this.d.apiKey()!, model: st.model, fetch: this.d.fetch })
    let result: ScanResult
    try {
      const m = await modelScan(client, { slug: s.slug, description: s.description }, files, rules, (dn, tot, f) => this.d.onProgress?.(s.slug, dn, tot, f))
      const mt = modelTier(m.perFile, m.overall, m.unknown, m.partial)
      const c = combine(rules, { tier: mt, segments: m.segments })
      result = { tier: c.tier, label: c.label, findings: c.findings, hosts: rules.hosts, perFile: m.perFile, overall: m.overall, costUsd: m.costUsd, requests: m.requests, model: st.model, partial: m.partial }
    } catch (err) {
      // Never a silent Low: an error leaves at least "review", plus whatever the rules found.
      result = { tier: maxRuleOrReview(rules.findings), label: 'rules', findings: rules.findings, hosts: rules.hosts, model: st.model, error: (err as Error).message }
      this.store(s.id, s.contentHash, st.model, result, 'failed', t0)
      this.d.svc.setTier(s.id, s.contentHash, result.tier, 'rules')
      return this.latest(slug)
    }
    this.d.db.prepare(`DELETE FROM skill_scans WHERE skill_id = ? AND status = 'queued'`).run(s.id)
    this.store(s.id, s.contentHash, st.model, result, 'done', t0)
    this.d.svc.setTier(s.id, s.contentHash, result.tier, result.label)
    return this.latest(slug)
  }

  /** Latest scan for the skill, marked stale when the hash, model or question set moved on. */
  latest(slug: string): StoredScan | null {
    const s = this.d.svc.get(slug)
    if (!s) return null
    const row = this.d.db.prepare(`SELECT id, content_hash, model, questions_version, status, finished_at, result_json FROM skill_scans
      WHERE skill_id = ? AND status != 'queued' ORDER BY COALESCE(finished_at, started_at) DESC, rowid DESC LIMIT 1`).get(s.id) as
      { id: string; content_hash: string; model: string | null; questions_version: string; status: string; finished_at: number; result_json: string } | undefined
    if (!row) return null
    const r = JSON.parse(row.result_json) as ScanResult
    const st = this.status()
    const stale = row.content_hash !== s.contentHash
      || (row.model !== null && (row.model !== st.model || row.questions_version !== QUESTIONS_VERSION))
      || (row.model === null && row.questions_version !== RULES_VERSION)
    const queued = !!this.d.db.prepare(`SELECT 1 FROM skill_scans WHERE skill_id = ? AND status = 'queued'`).get(s.id)
    return { ...r, scanId: row.id, contentHash: row.content_hash, finishedAt: row.finished_at, questionsVersion: row.questions_version, stale, ...(queued ? { queued } : {}) }
  }

  /**
   * Auto-scan hook (import/update/change). Rules always run; the model layer runs when the setting asks for it and
   * it is available, otherwise the scan is queued (the user is told on the Security tab).
   */
  async auto(slug: string, event: 'import' | 'change', originals?: ScanFile[]): Promise<void> {
    this.scanRules(slug, originals)
    const mode = this.d.settings().autoScan
    if (mode === 'off' || (mode === 'import' && event === 'change')) return
    const st = this.status()
    if (st.modelAvailable && st.consent) { await this.scan(slug).catch(() => {}); return }
    const s = this.d.svc.get(slug)!
    if (!this.d.db.prepare(`SELECT 1 FROM skill_scans WHERE skill_id = ? AND status = 'queued'`).get(s.id)) {
      this.store(s.id, s.contentHash, null, { tier: s.tier, label: 'rules', findings: [], hosts: [] }, 'queued', this.now())
    }
  }

  /** Runs queued model scans once the model layer is reachable (settings saved, app start). */
  async processQueue(): Promise<number> {
    const st = this.status()
    if (!st.modelAvailable || !st.consent) return 0
    const rows = this.d.db.prepare(`SELECT DISTINCT s.slug FROM skill_scans q JOIN skills s ON s.id = q.skill_id WHERE q.status = 'queued'`).all() as Array<{ slug: string }>
    for (const r of rows) await this.scan(r.slug).catch(() => {})
    return rows.length
  }
}

function maxRuleOrReview(findings: ScanResult['findings']): RiskTier {
  const t = rulesTier(findings)
  return t === 'low' || t === 'moderate' ? 'review' : t
}
