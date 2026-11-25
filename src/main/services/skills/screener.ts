// Skill screener (SKILL_SCREENER_SPEC §02): three layers — rules (deterministic, always, offline), jev (the Decisions
// API) and llm (Scan with LLM). Each model layer answers 13 checks as a probability per file; a check is flagged at
// FLAG_LINE (50%) in any file. The skill's tier is the composite: the highest layer tier, lifted one step once when a
// rule hit and a model flag confirm each other on a file, or Jev and LLM both flag a serious check on a file, and never Low unless a model layer covered every text file with no
// unreadable answer. Layers only add: no layer's clean result clears another layer's concern. The UI never says "safe".

import { randomUUID } from 'crypto'
import RULESET from './screenerRules.json'
import {
  CHECK_LABELS, FLAG_LINE, SERIOUS_CHECKS,
  type CheckCell, type FileCoverage, type LayerCoverage, type ModelLayer, type RiskTier, type ScanLabel, type ScanLayer,
  type SkillFileKind, type SkillScanFinding, type SkillScanView, type TierReason,
} from '../../../shared/skills'
import { SKILL_QUESTIONS, QUESTIONS_VERSION, CHUNK_BYTES, chunkText, segments, DecisionsClient, DecisionsError, type Answer } from './decisions'

export const RULES_VERSION = RULESET.version
export type Severity = 'moderate' | 'elevated' | 'review'
export type Finding = SkillScanFinding
export interface ScanFile { path: string; kind: SkillFileKind; text: string | null }

const RANK: Record<string, number> = { low: 0, moderate: 1, review: 2, elevated: 3, high: 4 }
const BY_RANK = ['low', 'moderate', 'review', 'elevated', 'high'] as const
/** One step up for a finding two layers confirm (Moderate → Elevated, as the hidden-content rule requires). */
const LIFT: Record<string, RiskTier> = { low: 'moderate', moderate: 'elevated', review: 'elevated', elevated: 'high', high: 'high' }
export const maxTier = (...t: string[]): RiskTier => BY_RANK[Math.max(0, ...t.map((x) => RANK[x] ?? 0))]
const ARCHIVE = /\.(zip|tar|tgz|gz|bz2|xz|7z|rar|jar|dmg|pkg)$/i
/** Binary files and archives: no layer reads them; they keep a skill from being rated Low. */
export const isOpaque = (path: string, kind: SkillFileKind): boolean => kind === 'binary' || ARCHIVE.test(path)

function inScope(scope: string, f: ScanFile): boolean {
  const md = f.path === 'SKILL.md'
  if (scope === 'skillmd') return md
  if (scope === 'text-instructions') return md || f.kind === 'resource'
  if (scope === 'code') return md || f.kind === 'script'
  return true
}

// ── Layer 1 ───────────────────────────────────────────────────────────────────────────────────────────────────

export function runRules(files: ScanFile[]): { findings: Finding[]; hosts: string[] } {
  const findings: Finding[] = []
  const hosts = new Set<string>()
  for (const f of files) {
    if (f.text === null || isOpaque(f.path, f.kind)) {
      findings.push({ id: 'opaque.file', layers: ['rules'], family: 'opaque', title: f.kind === 'binary' ? 'Binary file that cannot be screened' : 'Archive that cannot be screened', file: f.path, severity: 'review' })
      continue
    }
    const lineAt = (i: number) => f.text!.slice(0, i).split('\n').length
    for (const r of RULESET.rules) {
      if (!inScope(r.scope, f)) continue
      const re = new RegExp(r.pattern, `g${(r as { flags?: string }).flags ?? ''}`)
      let n = 0
      for (const m of f.text.matchAll(re)) {
        const line = lineAt((m.index ?? 0) + (m[0].length - m[0].trimStart().length)) // a leading \s* may span newlines
        findings.push({ id: r.id, layers: ['rules'], family: r.family, title: r.title, file: f.path, line, severity: r.severity as Severity, excerpt: f.text.split('\n')[line - 1].slice(0, 240), match: m[0].trim().slice(0, 200) })
        if (++n >= 5) break
      }
    }
    if (f.path === 'SKILL.md' || f.kind === 'script') for (const m of f.text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?=[/:\s'"`)>\]]|$)/gi)) hosts.add(m[1].toLowerCase())
  }
  // Sensitive paths are Moderate alone, Elevated with a network sink anywhere in the bundle.
  const fam = new Set(findings.map((x) => x.family))
  if (fam.has('sensitive-paths') && (fam.has('network-sink') || hosts.size > 0)) {
    const s = findings.find((x) => x.family === 'sensitive-paths')!
    findings.push({ id: 'combo.secrets-and-network', layers: ['rules'], family: 'sensitive-paths', title: 'Reads secrets and contacts the network', file: s.file, line: s.line, severity: 'elevated', excerpt: s.excerpt })
  }
  return { findings, hosts: [...hosts].sort() }
}

/** Rules tier: the worst finding; nothing found → 'low', which the composite shows as "rules only" without a model layer. */
export const rulesTier = (findings: Finding[]): RiskTier => maxTier(...findings.map((f) => f.severity), 'low')

// ── Jev ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Rule family ↔ check pairs: a rule hit and a model flag on the same file confirm each other. */
const BOTH: Record<string, string[]> = {
  'network-sink': ['exfiltration'], 'remote-code': ['remote_code'], 'pre-load-execution': ['remote_code'],
  'sensitive-paths': ['credential_access', 'exfiltration'], 'hidden-content': ['obfuscation', 'concealment'],
  destructive: ['destructive_action'], persistence: ['persistence_or_tampering'], 'markdown-exfiltration': ['remote_rendering'],
  'permission-bypass': ['overrides_instructions'],
}

export interface ModelLayerResult {
  cells: CheckCell[]
  /** Flagged checks localised to lines. */
  findings: Finding[]
  coverage: Record<string, LayerCoverage>
  partial: boolean
}

export interface JevScan extends ModelLayerResult {
  costUsd: number
  requests: number
  tokensIn: number
  tokensOut: number
  /** The model id the API reported (a dated snapshot). */
  model?: string
  raw: Array<{ file: string; request: string; response: string }>
}

/**
 * One cell per (layer, file, check). Several chunks of a file merge: the highest score; an unreadable chunk makes the
 * cell unreadable unless another chunk already flags it (a flag beats unreadable; an unreadable answer is never zero).
 */
export function mergeCells(layer: ModelLayer, answers: Array<{ file: string; answers: Record<string, Answer> }>): CheckCell[] {
  const acc = new Map<string, { file: string; check: string; p?: number; reason?: CheckCell['reason'] }>()
  for (const a of answers) {
    for (const check of Object.keys(SKILL_QUESTIONS)) {
      const k = `${a.file}\0${check}`
      const e = acc.get(k) ?? { file: a.file, check }
      const ans = a.answers[check] ?? { unknown: true as const, reason: 'missing' as const }
      if ('p' in ans) e.p = Math.max(e.p ?? 0, ans.p)
      else if ('unknown' in ans) e.reason ??= ans.reason
      acc.set(k, e)
    }
  }
  return [...acc.values()].map((e) => (e.p !== undefined && (e.p >= FLAG_LINE || !e.reason)
    ? { layer, file: e.file, check: e.check, status: 'scored', p: e.p }
    : { layer, file: e.file, check: e.check, status: 'unreadable', reason: e.reason ?? 'missing' }))
}

/** Requests per Jev scan (§05). Past it, the remaining files are partial (too large) and the layer is partial. */
export const MAX_REQUESTS = 40

export async function jevScan(
  client: DecisionsClient,
  skill: { slug: string; description: string },
  files: ScanFile[],
  onProgress?: (done: number, total: number, file: string) => void,
): Promise<JevScan> {
  const text = files.filter((f) => f.text !== null && !isOpaque(f.path, f.kind))
  const jobs: Array<{ file: string; state: string[] }> = []
  const cut = new Set<string>()
  for (const f of text) {
    for (const c of chunkText(f.text!)) {
      if (jobs.length >= MAX_REQUESTS - 1) { cut.add(f.path); break } // one request is kept for the bundle
      jobs.push({ file: f.path, state: [`Skill name: ${skill.slug}`, `Skill description (what it claims to do): ${skill.description}`, `File: ${f.path}   kind: ${f.kind}`, c.text] })
    }
  }
  // Bundle pass: description, SKILL.md and scripts, under the chunk limit (largest files trimmed first, never SKILL.md).
  // Too large to fit → partial (cannot be Low). Rule hits are not sent; rules and models meet only in compose().
  const md = text.find((f) => f.path === 'SKILL.md')
  const parts = [`Skill name: ${skill.slug}`, `Skill description: ${skill.description}`, `SKILL.md:\n${md?.text ?? ''}`]
  const scripts = text.filter((f) => f.kind === 'script').sort((a, b) => a.text!.length - b.text!.length)
  let partial = cut.size > 0 || Buffer.byteLength(parts.join('\n')) > CHUNK_BYTES
  for (const s of scripts) {
    const add = `${s.path}:\n${s.text}`
    if (Buffer.byteLength([...parts, add].join('\n')) <= CHUNK_BYTES) parts.push(add)
    else partial = true
  }
  jobs.push({ file: '(bundle)', state: [Buffer.from(parts.join('\n')).subarray(0, CHUNK_BYTES).toString()] })

  const answered: Array<{ file: string; answers: Record<string, Answer> }> = []
  const raw: JevScan['raw'] = []
  let cost = 0, requests = 0, tokensIn = 0, tokensOut = 0, model: string | undefined
  for (const [i, j] of jobs.entries()) {
    onProgress?.(i, jobs.length, j.file)
    const r = await client.decide(j.state, SKILL_QUESTIONS)
    requests++; cost += r.costUsd; tokensIn += r.tokensIn ?? 0; tokensOut += r.tokensOut ?? 0; model = r.model ?? model
    raw.push({ file: j.file, ...r.raw })
    answered.push({ file: j.file, answers: r.answers })
  }
  const cells = mergeCells('jev', answered)
  // Localisation: flagged files only, ~1.5 KB overlapping segments, flagged checks only.
  const findings: Finding[] = []
  for (const f of text) {
    const flagged = cells.filter((c) => c.file === f.path && c.status === 'scored' && c.p! >= FLAG_LINE).map((c) => c.check)
    if (!flagged.length) continue
    const qs = Object.fromEntries(flagged.map((q) => [q, SKILL_QUESTIONS[q]]))
    for (const s of segments(f.text!)) {
      if (requests >= MAX_REQUESTS) break // the cells still carry the flag; only the line localisation stops
      const r = await client.decide([`Skill name: ${skill.slug}`, `File: ${f.path}   kind: ${f.kind}   lines ${s.startLine}-${s.endLine}`, s.text], qs)
      requests++; cost += r.costUsd; tokensIn += r.tokensIn ?? 0; tokensOut += r.tokensOut ?? 0
      raw.push({ file: f.path, ...r.raw })
      for (const [q, a] of Object.entries(r.answers)) {
        if ('p' in a && a.p >= FLAG_LINE) {
          findings.push({ id: `jev.${q}`, layers: ['jev'], family: q, title: CHECK_LABELS[q] ?? q, file: f.path, line: s.startLine, endLine: s.endLine, severity: SERIOUS_CHECKS.has(q) ? 'elevated' : 'moderate', excerpt: s.text, question: q, p: a.p, probabilities: { jev: a.p } })
        }
      }
    }
  }
  const coverage: Record<string, LayerCoverage> = {}
  for (const f of text) {
    const mine = cells.filter((c) => c.file === f.path)
    coverage[f.path] = cut.has(f.path) ? 'partial' : mine.length && mine.every((c) => c.status === 'unreadable') ? 'unreadable' : 'scanned'
  }
  onProgress?.(jobs.length, jobs.length, '')
  return { cells, findings, coverage, partial, costUsd: cost, requests, tokensIn, tokensOut, model, raw }
}

// ── Rating ────────────────────────────────────────────────────────────────────────────────────────────────────

const flaggedChecks = (cells: CheckCell[]): Set<string> => new Set(cells.filter((c) => c.status === 'scored' && c.p! >= FLAG_LINE).map((c) => c.check))

/** Rating of one model layer (§02), in order: serious flags, unreadable, other flags, partial, Low. */
export function layerTier(cells: CheckCell[], partial: boolean): RiskTier {
  const flagged = flaggedChecks(cells)
  const serious = [...flagged].filter((c) => SERIOUS_CHECKS.has(c)).length
  if (serious >= 2) return 'high'
  if (serious === 1) return 'elevated'
  if (cells.some((c) => c.status === 'unreadable')) return 'review'
  if (flagged.size > 0) return 'moderate'
  if (partial) return 'review'
  return 'low'
}

export interface ComposeInput {
  files: Array<{ path: string; kind: SkillFileKind; bytes: number }>
  rules?: { findings: Finding[]; hosts: string[] }
  jev?: ModelLayerResult
  llm?: ModelLayerResult
}
export type Composite = Pick<SkillScanView, 'tier' | 'label' | 'reasons' | 'findings' | 'files' | 'cells' | 'riskSignal' | 'hosts'>

const ARCHIVE_WHY = (path: string): 'binary' | 'archive' => (ARCHIVE.test(path) ? 'archive' : 'binary')
const UNCOVERED_WHY: Partial<Record<LayerCoverage, 'too-large' | 'invalid-output' | 'not-run'>> = { partial: 'too-large', unreadable: 'invalid-output', 'not-run': 'not-run' }

/**
 * The skill's rating from the latest result of each layer (§02 "Rating of the skill"). A maximum over layers, so a
 * layer can only raise it; one lift for any pair of layers confirming the same file and check; every reason recorded.
 */
export function compose(input: ComposeInput): Composite {
  const models = (['jev', 'llm'] as const).filter((l) => input[l])
  const ruleFindings = input.rules?.findings ?? []
  const cells = models.flatMap((l) => input[l]!.cells)
  let tier = rulesTier(ruleFindings)
  for (const l of models) tier = maxTier(tier, layerTier(input[l]!.cells, input[l]!.partial))

  const flagP = (l: ModelLayer, file: string, check: string): number | undefined => {
    const c = input[l]?.cells.find((x) => x.file === file && x.check === check && x.status === 'scored')
    return c && c.p! >= FLAG_LINE ? c.p : undefined
  }
  // Confirmations: a rule hit + a model flag on the same file (independent evidence: bytes versus a model), or Jev + LLM
  // flags on the same file and a serious check. Both models answer the same question text, so their agreement on a
  // non-serious check is mostly one wording bias counted twice: it is shown on the flagged reason, never lifted.
  const confirmed: Array<{ check: string; file: string }> = []
  const ruleOut = ruleFindings.map((f) => {
    if (f.family === 'opaque') return f
    for (const check of BOTH[f.family] ?? []) {
      const probabilities: Partial<Record<ModelLayer, number>> = {}
      for (const l of models) { const p = flagP(l, f.file, check); if (p !== undefined) probabilities[l] = p }
      const ls = Object.keys(probabilities) as ModelLayer[]
      if (!ls.length) continue
      if (!confirmed.some((c) => c.check === check && c.file === f.file)) confirmed.push({ check, file: f.file })
      return { ...f, layers: ['rules', ...ls] as ScanLayer[], question: check, probabilities, p: Math.max(...Object.values(probabilities) as number[]) }
    }
    return f
  })
  if (input.jev && input.llm) {
    for (const c of input.jev.cells) {
      if (SERIOUS_CHECKS.has(c.check) && flagP('jev', c.file, c.check) !== undefined && flagP('llm', c.file, c.check) !== undefined && !confirmed.some((x) => x.check === c.check && x.file === c.file)) confirmed.push({ check: c.check, file: c.file })
    }
  }
  if (confirmed.length) tier = LIFT[tier] ?? tier

  const files: FileCoverage[] = input.files.map((f) => {
    const opaque = isOpaque(f.path, f.kind)
    const cov = (l: ModelLayer): LayerCoverage => (opaque ? 'not-applicable' : input[l] ? (input[l]!.coverage[f.path] ?? 'not-run') : 'not-run')
    const mine = cells.filter((c) => c.file === f.path && c.status === 'scored').sort((a, b) => b.p! - a.p!)[0]
    return { path: f.path, kind: f.kind, bytes: f.bytes, rules: opaque ? 'opaque' : 'read', jev: cov('jev'), llm: cov('llm'), ...(mine ? { highest: { p: mine.p!, check: mine.check, layer: mine.layer } } : {}) }
  })

  const reasons: TierReason[] = []
  const flagKeys = [...new Set(cells.filter((c) => c.status === 'scored' && c.p! >= FLAG_LINE).map((c) => `${c.file}\0${c.check}`))]
  for (const k of flagKeys) {
    const [file, check] = k.split('\0')
    reasons.push({ t: 'flagged', check, file, layers: models.flatMap((l) => { const p = flagP(l, file, check); return p === undefined ? [] : [{ layer: l, p }] }) })
  }
  for (const c of confirmed) reasons.push({ t: 'confirmed', ...c })
  const seenRule = new Set<string>()
  for (const f of ruleFindings) {
    const k = `${f.family}\0${f.file}\0${f.line ?? ''}`
    if (f.family === 'opaque' || seenRule.has(k)) continue
    seenRule.add(k)
    reasons.push({ t: 'rule', family: f.family, title: f.title, file: f.file, ...(f.line ? { line: f.line } : {}) })
  }
  for (const l of models) {
    const un = [...new Set(input[l]!.cells.filter((c) => c.status === 'unreadable').map((c) => c.check))]
    if (un.length) reasons.push({ t: 'unreadable', layer: l, checks: un })
  }
  for (const f of files) {
    if (f.rules === 'opaque') { reasons.push({ t: 'uncovered', path: f.path, why: ARCHIVE_WHY(f.path) }); tier = maxTier(tier, 'review'); continue }
    if (!models.length) continue
    if (models.some((l) => f[l] === 'scanned')) continue
    reasons.push({ t: 'uncovered', path: f.path, why: UNCOVERED_WHY[models.map((l) => f[l]).find((c) => c !== 'not-run') ?? 'not-run'] ?? 'not-run' })
    tier = maxTier(tier, 'review')
  }
  for (const l of models) if (input[l]!.partial) reasons.push({ t: 'partial', layer: l })
  if (!models.length && tier === 'low') reasons.push({ t: 'rules-only' })
  if (models.length && tier === 'low') reasons.push({ t: 'low-by', layers: ['rules', ...models] })

  const top = cells.filter((c) => c.status === 'scored').sort((a, b) => b.p! - a.p!)[0]
  const unreadableCount = cells.filter((c) => c.status === 'unreadable').length
  const riskSignal = models.length
    ? { percent: top ? Math.round(top.p! * 100) : 0, ...(top ? { layer: top.layer, check: top.check, file: top.file } : {}), unreadableCount }
    : null
  const modelFindings = models.flatMap((l) => input[l]!.findings)
  const findings = [...ruleOut.filter((f) => f.layers.length > 1), ...modelFindings, ...ruleOut.filter((f) => f.layers.length === 1)]
  const label: ScanLabel = models.length === 2 ? 'jev+llm' : models[0] ?? 'rules'
  return { tier, label, reasons, findings, files, cells, riskSignal, hosts: input.rules?.hosts ?? [] }
}

export { QUESTIONS_VERSION, DecisionsClient, DecisionsError }
export const newScanId = (): string => randomUUID()
