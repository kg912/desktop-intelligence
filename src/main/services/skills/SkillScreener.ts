// Orchestrates scans (SKILL_SCREENER_SPEC §02, §04). Each layer (rules, jev, later llm) stores its own skill_scans row;
// the skill's tier is always the composite of the latest result per layer for the current content hash, so re-running
// one layer never replaces another (D3). Rules always run (no network, every provider). Jev runs only when the
// modelScreener setting is on, an OpenRouter key is configured and the one-time consent was given; a Jev result is
// cached by (content hash, model, question set). Auto-scan that cannot reach Jev queues instead of failing.

import { readFileSync } from 'fs'
import { join } from 'path'
import type Database from 'better-sqlite3'
import type {
  CheckCell, LayerCoverage, LayerRun, LlmPreflight, ScanLayer, ScreenerStatus, SkillScanProgress, SkillScanView, SkillsSettings,
} from '../../../shared/skills'
import { isSelectableProvider, type BackendProvider } from '../../../shared/types'
import { providerBaseUrl, type ProviderSettings } from '../providerEndpoint'
import { classifyEndpoint, PROVIDER_LABEL } from './locality'
import { ScanModelClient } from './scanModel'
import { llmScan, planLlmScan, llmMemory, LLM_CHUNK_CHARS, LLM_PROMPT_VERSION, SYSTEM_MESSAGE, SUMMARY_MAX_CHARS, SUMMARY_SYSTEM_MESSAGE, summaryUserMessage, userMessage, type ReviewerNote } from './llmScan'
import type { SkillService } from './SkillService'
import {
  runRules, rulesTier, jevScan, layerTier, compose, newScanId, DecisionsClient, QUESTIONS_VERSION, RULES_VERSION,
  type Finding, type ModelLayerResult, type ScanFile,
} from './screener'

export type { ScreenerStatus }

export const NO_KEY_REASON = 'Jev runs on OpenRouter. Add an OpenRouter key in Settings → Provider to use it. Rule checks still run.'
export const FLAG_OFF_REASON = 'Model screening is off (Settings → Skills). Rule checks still run.'
export const NO_MODEL_REASON = 'Select a model in the chat composer first.'
export const PROVIDER_HIDDEN_REASON = 'This provider is not available. Choose another in Settings → Provider.'

/**
 * Why Scan with LLM cannot run on this provider, or undefined. A hidden provider (DISABLED_PROVIDERS) is unavailable;
 * NVIDIA and OpenRouter need a key; LM Studio, MTPLX and Ollama need none.
 */
export function llmProviderUnavailable(provider: string, keys: { openrouterApiKey?: string; nvidiaApiKey?: string }): string | undefined {
  if (!isSelectableProvider(provider)) return PROVIDER_HIDDEN_REASON
  if (provider === 'openrouter' && !keys.openrouterApiKey?.trim()) return 'OpenRouter is not configured: add a key in Settings → Provider.'
  if (provider === 'nvidia' && !keys.nvidiaApiKey?.trim()) return 'NVIDIA is not configured: add a key in Settings → Provider.'
  return undefined
}

/** Raw rows kept per skill, and the cap per stored text (§04). */
export const RAW_KEEP_SCANS = 3
export const RAW_MAX_BYTES = 256 * 1024
const TRUNCATED = '\n[truncated: longer than 256 KB]'

/** result_json of a row written since layers exist. Rows without v: 2 are legacy. */
interface StoredV2 {
  v: 2
  run: LayerRun
  cells: CheckCell[]
  findings: Finding[]
  hosts: string[]
  coverage: Record<string, LayerCoverage>
  partial?: boolean
  /** Scan with LLM's reviewer's note (UI_POLISH_AND_SKILLS_FIXES_SPEC §4); absent on older rows and other layers. */
  summary?: ReviewerNote
  /** Why the note request failed (the scan itself is kept). */
  summaryError?: string
}
interface ScanRow { id: string; content_hash: string; model: string | null; questions_version: string; status: string; layer: ScanLayer; finished_at: number | null; started_at: number; result_json: string }

const cap = (t: string): string => (Buffer.byteLength(t) <= RAW_MAX_BYTES ? t : Buffer.from(t).subarray(0, RAW_MAX_BYTES - TRUNCATED.length).toString() + TRUNCATED)

export class SkillScreener {
  constructor(private d: {
    svc: SkillService
    db: Database.Database
    settings: () => SkillsSettings & { screenerConsent?: boolean }
    apiKey: () => string | null
    /** Why Scan with LLM cannot run with this selection (provider not configured), or undefined. */
    llmUnavailable?: (sel: { provider: string; model: string }) => string | undefined
    fetch?: typeof fetch
    now?: () => number
    onProgress?: (p: SkillScanProgress) => void
    /** Base URLs and keys for Scan with LLM (read in main; never sent to the renderer). */
    providerSettings?: () => ProviderSettings
    /** The model's context window in tokens, when the app knows it. */
    contextTokens?: (provider: BackendProvider, model: string) => number | undefined
    /** A chat reply is streaming on this provider. */
    chatStreaming?: (provider: BackendProvider) => boolean
    /** Trace events: layer, model, locality, counts, status, timings. Never file text. */
    trace?: (e: Record<string, unknown>) => void
  }) {}

  /** One Scan with LLM at a time across the app (§06 Control). */
  private llmChain: Promise<unknown> = Promise.resolve()
  private llmJobs = new Map<string, AbortController>()

  private now(): number { return (this.d.now ?? Date.now)() }

  status(sel?: { provider?: string; model?: string }): ScreenerStatus {
    const s = this.d.settings()
    // The one-time Jev confirmation is also governed by "Ask before sending text off this machine" (§06 Consent).
    const consent = !!s.screenerConsent || s.askBeforeSendingOffMachine === false
    const model = s.screenerModel
    const jev = !s.modelScreener ? { available: false, reason: FLAG_OFF_REASON, consent, model }
      : !this.d.apiKey() ? { available: false, reason: NO_KEY_REASON, consent, model }
        : { available: true, consent, model }
    const llmReason = !sel?.provider || !sel.model ? NO_MODEL_REASON : this.d.llmUnavailable?.({ provider: sel.provider, model: sel.model })
    return { jev, llm: llmReason ? { available: false, reason: llmReason } : { available: true } }
  }

  /** Installed files as scan input (text decoded; binaries and archives are never read). */
  files(slug: string): ScanFile[] {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') return []
    return this.d.svc.files(s.id).map((f) => ({
      path: f.path, kind: f.kind,
      text: f.kind === 'binary' ? null : readFileSync(join(this.d.svc.folderOf(s.id), ...f.path.split('/')), 'utf8'),
    }))
  }

  private store(skillId: string, hash: string, layer: ScanLayer, model: string | null, status: string, tier: string, started: number, body: StoredV2 | null): string {
    // The model column: jev → the configured Jev model; llm → "provider/model" (its staleness key).
    const id = newScanId()
    this.d.db.prepare(`INSERT INTO skill_scans (id, skill_id, content_hash, model, questions_version, status, tier, overall_score, cost_usd, started_at, finished_at, result_json, layer)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`).run(id, skillId, hash, model, layer === 'rules' ? RULES_VERSION : QUESTIONS_VERSION, status, tier,
      body?.run.costUsd ?? null, started, status === 'queued' ? null : this.now(), JSON.stringify(body ?? {}), layer)
    return id
  }

  private storeRaw(skillId: string, scanId: string, raw: Array<{ file: string; request: string; response: string }>): void {
    const ins = this.d.db.prepare('INSERT INTO skill_scan_raw (scan_id, request_index, file, request_json, response_text, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    const at = this.now()
    this.d.db.transaction(() => {
      raw.forEach((r, i) => ins.run(scanId, i, r.file, cap(r.request), cap(r.response), at))
      // Keep the raw rows of the three newest scans of this skill.
      this.d.db.prepare(`DELETE FROM skill_scan_raw WHERE scan_id IN (SELECT id FROM skill_scans WHERE skill_id = ?)
        AND scan_id NOT IN (SELECT r.scan_id FROM skill_scan_raw r JOIN skill_scans s ON s.id = r.scan_id WHERE s.skill_id = ?
          GROUP BY r.scan_id ORDER BY MAX(r.created_at) DESC, MAX(s.rowid) DESC LIMIT ?)`).run(skillId, skillId, RAW_KEEP_SCANS)
    })()
  }

  /** The composite is the only thing that sets the tier, after any layer finishes (§04). */
  private recompose(slug: string, sel?: { provider?: string; model?: string }): SkillScanView | null {
    const v = this.view(slug, sel)
    const s = this.d.svc.get(slug)
    if (v && s && !v.legacy) this.d.svc.setTier(s.id, s.contentHash, v.tier, v.label)
    return v
  }

  /**
   * Rules only, recorded against the current hash. `override` lets the importer scan the ORIGINAL files (before the
   * pre-load lines and bypass keys were neutralised) and record the result on the installed copy.
   */
  scanRules(slug: string, override?: ScanFile[]): SkillScanView | null {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') return null
    const t0 = this.now()
    const r = runRules(override ?? this.files(slug))
    const run: LayerRun = { layer: 'rules', status: 'done', startedAt: t0, finishedAt: this.now(), requests: 0, questionsVersion: RULES_VERSION }
    this.store(s.id, s.contentHash, 'rules', null, 'done', rulesTier(r.findings), t0, { v: 2, run, cells: [], findings: r.findings, hosts: r.hosts, coverage: {} })
    return this.recompose(slug)
  }

  /** Jev. Needs the setting, a key and consent; a cached result for (hash, model, questions) is reused. */
  async scanJev(slug: string, opts: { force?: boolean } = {}): Promise<SkillScanView | null> {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') return null
    const st = this.status().jev
    if (!st.available) throw new Error(st.reason)
    if (!st.consent) throw new Error('Confirm once that skill files are sent to OpenRouter for scanning')
    const cached = this.d.db.prepare(`SELECT id FROM skill_scans WHERE skill_id = ? AND layer = 'jev' AND content_hash = ? AND model = ? AND questions_version = ? AND status IN ('done', 'partial')`)
      .get(s.id, s.contentHash, st.model, QUESTIONS_VERSION)
    if (cached && !opts.force) return this.view(slug)
    if (!this.currentRow(s.id, s.contentHash, 'rules')) this.scanRules(slug)
    const t0 = this.now()
    const files = this.files(slug)
    const client = new DecisionsClient({ apiKey: this.d.apiKey()!, model: st.model, fetch: this.d.fetch })
    try {
      const m = await jevScan(client, { slug: s.slug, description: s.description }, files, (done, total, file) => this.d.onProgress?.({ slug: s.slug, layer: 'jev', done, total, file }))
      const status = m.partial ? 'partial' : 'done'
      const run: LayerRun = {
        layer: 'jev', status, startedAt: t0, finishedAt: this.now(), requests: m.requests, model: m.model ?? st.model,
        destination: 'openrouter.ai', locality: 'remote', tokensIn: m.tokensIn, tokensOut: m.tokensOut, costUsd: m.costUsd, questionsVersion: QUESTIONS_VERSION,
      }
      this.d.db.prepare(`DELETE FROM skill_scans WHERE skill_id = ? AND status = 'queued'`).run(s.id)
      const id = this.store(s.id, s.contentHash, 'jev', st.model, status, layerTier(m.cells, m.partial), t0, { v: 2, run, cells: m.cells, findings: m.findings, hosts: [], coverage: m.coverage, partial: m.partial })
      this.storeRaw(s.id, id, m.raw)
    } catch (err) {
      // A failed run is stored and shown on the Jev card; it changes no stored result and never produces Low.
      const run: LayerRun = { layer: 'jev', status: 'failed', startedAt: t0, finishedAt: this.now(), requests: 0, model: st.model, destination: 'openrouter.ai', locality: 'remote', error: (err as Error).message, questionsVersion: QUESTIONS_VERSION }
      this.store(s.id, s.contentHash, 'jev', st.model, 'failed', 'review', t0, { v: 2, run, cells: [], findings: [], hosts: [], coverage: {} })
    }
    return this.recompose(slug)
  }

  private rows(skillId: string): ScanRow[] {
    return this.d.db.prepare(`SELECT id, content_hash, model, questions_version, status, layer, finished_at, started_at, result_json FROM skill_scans
      WHERE skill_id = ? AND status != 'queued' ORDER BY COALESCE(finished_at, started_at) DESC, rowid DESC`).all(skillId) as ScanRow[]
  }

  private currentRow(skillId: string, hash: string, layer: ScanLayer): ScanRow | undefined {
    return this.rows(skillId).find((r) => r.layer === layer && r.content_hash === hash && (r.status === 'done' || r.status === 'partial'))
  }

  private stale(r: ScanRow, hash: string, sel?: { provider?: string; model?: string }): boolean {
    if (r.content_hash !== hash) return true
    if (r.layer === 'rules') return r.questions_version !== RULES_VERSION
    if (r.layer === 'llm') {
      const run = (JSON.parse(r.result_json) as Partial<StoredV2>).run
      return r.questions_version !== QUESTIONS_VERSION || run?.promptVersion !== LLM_PROMPT_VERSION || (!!sel?.provider && !!sel.model && r.model !== `${sel.provider}/${sel.model}`)
    }
    return r.model !== this.d.settings().screenerModel || r.questions_version !== QUESTIONS_VERSION
  }

  /** The newest done or partial row per layer (§04 latestByLayer). */
  latestByLayer(slug: string): Partial<Record<ScanLayer, ScanRow>> {
    const s = this.d.svc.get(slug)
    if (!s) return {}
    const out: Partial<Record<ScanLayer, ScanRow>> = {}
    for (const r of this.rows(s.id)) if ((r.status === 'done' || r.status === 'partial') && !out[r.layer]) out[r.layer] = r
    return out
  }

  /** What skills:scan-result returns: the composite of the latest layers for the current hash, plus every layer's run. */
  view(slug: string, sel?: { provider?: string; model?: string }): SkillScanView | null {
    const s = this.d.svc.get(slug)
    if (!s) return null
    const rows = this.rows(s.id)
    const queued = !!this.d.db.prepare(`SELECT 1 FROM skill_scans WHERE skill_id = ? AND status = 'queued'`).get(s.id)
    const v2 = rows.filter((r) => (JSON.parse(r.result_json) as { v?: number }).v === 2)
    if (!v2.length) {
      if (!rows.length) return null
      // Legacy adapter: a result stored before layers existed keeps its tier and asks for a re-scan.
      const old = JSON.parse(rows[0].result_json) as { findings?: Array<Finding & { layer?: 'rule' | 'model' | 'both' }>; hosts?: string[] }
      const findings = (old.findings ?? []).map((f) => ({ ...f, layers: f.layers ?? (f.layer === 'model' ? ['jev'] : f.layer === 'both' ? ['rules', 'jev'] : ['rules']) as ScanLayer[] }))
      return { contentHash: rows[0].content_hash, tier: s.tier, label: s.scanLabel ?? 'rules', layers: {}, cells: [], files: [], findings, hosts: old.hosts ?? [], reasons: [], riskSignal: null, legacy: true, ...(queued ? { queued } : {}) }
    }
    // Card per layer: its newest run of any status (a failed run shows its error); results: newest done/partial.
    const layers: SkillScanView['layers'] = {}
    for (const r of v2) if (!layers[r.layer]) layers[r.layer] = { ...(JSON.parse(r.result_json) as StoredV2).run, stale: this.stale(r, s.contentHash, sel) }
    const current = (l: ScanLayer): StoredV2 | undefined => {
      const r = v2.find((x) => x.layer === l && x.content_hash === s.contentHash && (x.status === 'done' || x.status === 'partial'))
      return r ? JSON.parse(r.result_json) as StoredV2 : undefined
    }
    const rules = current('rules')
    const model = (l: 'jev' | 'llm'): ModelLayerResult | undefined => {
      const b = current(l)
      return b ? { cells: b.cells, findings: b.findings, coverage: b.coverage, partial: !!b.partial } : undefined
    }
    const jev = model('jev'), llm = model('llm')
    const llmRow = current('llm')
    const note = llmRow?.summary ? { summary: llmRow.summary } : llmRow?.summaryError ? { summaryError: llmRow.summaryError } : {}
    if (!rules && !jev && !llm) {
      // The skill changed since every stored result: all layers are stale and the tier is the skill's (unscanned).
      return { contentHash: s.contentHash, tier: s.tier, label: 'rules', layers, cells: [], files: [], findings: [], hosts: [], reasons: [], riskSignal: null, ...(queued ? { queued } : {}) }
    }
    const files = s.origin === 'builtin' ? [] : this.d.svc.files(s.id).map((f) => ({ path: f.path, kind: f.kind, bytes: f.bytes }))
    const c = compose({ files, rules: rules ? { findings: rules.findings, hosts: rules.hosts } : undefined, jev, llm })
    return { contentHash: s.contentHash, layers, ...c, ...note, ...(queued ? { queued } : {}) }
  }

  // ── Scan with LLM (§06) ────────────────────────────────────────────────────────────────────────────────────

  private llmTarget(sel: { provider: string; model: string }) {
    const ps = this.d.providerSettings?.() ?? {}
    const provider = sel.provider as BackendProvider
    const where = classifyEndpoint(provider, providerBaseUrl(provider, ps))
    const ctx = this.d.contextTokens?.(provider, sel.model)
    // Characters per chunk from the context window when known: room for the instructions and the reply, ~3 chars a token.
    const chunkChars = ctx ? Math.max(LLM_CHUNK_CHARS, Math.min(48_000, (ctx - 4096 - 2000) * 3)) : LLM_CHUNK_CHARS
    return { ps, provider, where, chunkChars }
  }

  private llmCheck(slug: string, sel?: { provider?: string; model?: string }) {
    const s = this.d.svc.get(slug)
    if (!s || s.origin === 'builtin') throw new Error('Built-in skills are not scanned')
    const st = this.status(sel).llm
    if (!st.available) throw new Error(st.reason)
    return s
  }

  /** What the dialog shows, before anything is sent: built by the same function that builds the requests. */
  preflight(slug: string, sel: { provider: string; model: string }): LlmPreflight {
    const s = this.llmCheck(slug, sel)
    const { provider, where, chunkChars } = this.llmTarget(sel)
    const files = this.files(slug)
    const skill = { slug: s.slug, description: s.description }
    const plan = planLlmScan(files, chunkChars)
    // The reviewer's note is one more request, estimated the same way (characters / 4); its input is the files, as sent.
    const chars = plan.jobs.reduce((n, j) => n + SYSTEM_MESSAGE.length + userMessage(j, skill, '0000000000000000').length, 0)
      + SUMMARY_SYSTEM_MESSAGE.length + summaryUserMessage(skill, files, Math.max(SUMMARY_MAX_CHARS, chunkChars), '0000000000000000').length
    const st = this.d.settings()
    return {
      provider, providerLabel: PROVIDER_LABEL[provider] ?? provider, model: sel.model, locality: where.locality, destination: where.destination,
      ...(where.host ? { host: where.host } : {}),
      textFiles: plan.textFiles, skippedFiles: plan.skipped, tokensIn: Math.round(chars / 4), requests: plan.jobs.length + 1,
      askRequired: where.locality === 'this-machine' ? !st.llmScanThisMachineConfirmed : st.askBeforeSendingOffMachine !== false,
      parsing: llmMemory.rung.get(`${provider}\0${sel.model}`) ?? 'unknown',
    }
  }

  /** Aborts the running or queued LLM scan of this skill. */
  cancel(slug: string): boolean {
    const c = this.llmJobs.get(slug)
    if (!c) return false
    c.abort(new Error('cancelled'))
    return true
  }

  /** Scan with LLM. One at a time across the app; a second skill waits ("queued"); the same skill cannot run twice. */
  async scanLlm(slug: string, sel: { provider: string; model: string }): Promise<SkillScanView | null> {
    const s = this.llmCheck(slug, sel)
    if (this.llmJobs.has(s.slug)) throw new Error('This skill is already being scanned')
    const ctrl = new AbortController()
    const busy = this.llmJobs.size > 0
    this.llmJobs.set(s.slug, ctrl)
    const { where } = this.llmTarget(sel)
    if (busy) this.d.onProgress?.({ slug: s.slug, layer: 'llm', done: 0, total: 0, file: '', state: 'queued', model: sel.model, locality: where.locality })
    const p = this.llmChain.then(() => this.runLlm(s.slug, sel, ctrl.signal))
    this.llmChain = p.catch(() => {})
    try { return await p } finally { this.llmJobs.delete(s.slug) }
  }

  private async runLlm(slug: string, sel: { provider: string; model: string }, signal: AbortSignal): Promise<SkillScanView | null> {
    if (signal.aborted) return this.view(slug, sel)
    const s = this.d.svc.get(slug)!
    const { ps, provider, where, chunkChars } = this.llmTarget(sel)
    if (!this.currentRow(s.id, s.contentHash, 'rules')) this.scanRules(slug)
    const t0 = this.now()
    const files = this.files(slug)
    const client = new ScanModelClient({ provider, model: sel.model, settings: ps, fetch: this.d.fetch })
    const base = { layer: 'llm' as const, model: sel.model, provider, destination: where.destination, locality: where.locality, questionsVersion: QUESTIONS_VERSION, promptVersion: LLM_PROMPT_VERSION }
    const key = `${provider}/${sel.model}`
    this.d.trace?.({ type: 'skill_scan', event: 'start', layer: 'llm', slug, provider, model: sel.model, locality: where.locality, ts: t0 })
    try {
      const r = await llmScan(client, { slug: s.slug, description: s.description }, files, {
        chunkChars, signal,
        onFile: (file, state, done, total, error) => this.d.onProgress?.({ slug, layer: 'llm', done, total, file, state, model: sel.model, locality: where.locality, ...(error ? { error } : {}), ...(this.d.chatStreaming?.(provider) ? { contended: true } : {}) }),
      })
      const status = r.partial ? 'partial' : 'done'
      this.d.trace?.({ type: 'skill_scan', event: r.cancelled ? 'cancelled' : 'end', layer: 'llm', slug, provider, model: sel.model, locality: where.locality, requests: r.requests, status, ms: this.now() - t0, ts: this.now() })
      if (r.cancelled && r.finished === 0) return this.view(slug, sel) // nothing finished: nothing is stored
      const run: LayerRun = { ...base, status: r.cancelled ? 'cancelled' : status, startedAt: t0, finishedAt: this.now(), requests: r.requests, ...(r.parsing ? { parsing: r.parsing } : {}), tokensIn: r.tokensIn, tokensOut: r.tokensOut, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}), ...(Object.keys(r.fileErrors).length ? { error: Object.entries(r.fileErrors).map(([f, e]) => `${f}: ${e}`).join('; ') } : {}) }
      const id = this.store(s.id, s.contentHash, 'llm', key, status, layerTier(r.cells, r.partial), t0, {
        v: 2, run, cells: r.cells, findings: r.findings, hosts: [], coverage: r.coverage, partial: r.partial,
        ...(r.summary ? 'note' in r.summary ? { summary: r.summary.note } : { summaryError: r.summary.error } : {}),
      })
      this.storeRaw(s.id, id, r.raw)
    } catch (err) {
      const msg = (err as Error).message
      this.d.trace?.({ type: 'skill_scan', event: 'failed', layer: 'llm', slug, provider, model: sel.model, locality: where.locality, ms: this.now() - t0, ts: this.now() })
      const run: LayerRun = { ...base, status: 'failed', startedAt: t0, finishedAt: this.now(), requests: 0, error: `Model unreachable: ${msg}` }
      this.store(s.id, s.contentHash, 'llm', key, 'failed', 'review', t0, { v: 2, run, cells: [], findings: [], hosts: [], coverage: {} })
    }
    return this.recompose(slug, sel)
  }

  /** The raw request/response rows of the newest scan of a layer (the raw drawer). */
  raw(slug: string, layer: ScanLayer): Array<{ index: number; file: string; request: string; response: string }> {
    const s = this.d.svc.get(slug)
    if (!s) return []
    const scan = this.rows(s.id).find((r) => r.layer === layer && this.d.db.prepare('SELECT 1 FROM skill_scan_raw WHERE scan_id = ?').get(r.id))
    if (!scan) return []
    return (this.d.db.prepare('SELECT request_index AS i, file, request_json AS q, response_text AS a FROM skill_scan_raw WHERE scan_id = ? ORDER BY request_index').all(scan.id) as Array<{ i: number; file: string; q: string; a: string }>)
      .map((r) => ({ index: r.i, file: r.file, request: r.q, response: r.a }))
  }

  /**
   * Auto-scan hook (import/update/change). Rules always run; Jev runs when the setting asks for it and it is
   * available, otherwise it is queued (the user is told on the Security tab). Scan with LLM never runs automatically.
   */
  async auto(slug: string, event: 'import' | 'change', originals?: ScanFile[]): Promise<void> {
    this.scanRules(slug, originals)
    const mode = this.d.settings().autoScan
    if (mode === 'off' || (mode === 'import' && event === 'change')) return
    const st = this.status().jev
    if (st.available && st.consent) { await this.scanJev(slug).catch(() => {}); return }
    const s = this.d.svc.get(slug)!
    if (!this.d.db.prepare(`SELECT 1 FROM skill_scans WHERE skill_id = ? AND status = 'queued'`).get(s.id)) {
      this.store(s.id, s.contentHash, 'jev', null, 'queued', s.tier, this.now(), null)
    }
  }

  /** Runs queued Jev scans once Jev is reachable (settings saved, app start). */
  async processQueue(): Promise<number> {
    const st = this.status().jev
    if (!st.available || !st.consent) return 0
    const rows = this.d.db.prepare(`SELECT DISTINCT s.slug FROM skill_scans q JOIN skills s ON s.id = q.skill_id WHERE q.status = 'queued'`).all() as Array<{ slug: string }>
    for (const r of rows) await this.scanJev(r.slug).catch(() => {})
    return rows.length
  }
}
