// Skill screener (SKILLS spec §10): layer 1 deterministic rules (always, offline, every provider) + layer 2 the
// Decisions API (behind the OFF flag until calibrated). The tier is the higher of the two; a finding confirmed by
// both is marked "both", listed first and lifts the tier one step. Low is never produced from rules alone (the label
// says "rules only") nor from a malformed/refused model response. The UI never says "safe".

import { randomUUID } from 'crypto'
import RULESET from './screenerRules.json'
import type { RiskTier, SkillFileKind } from '../../../shared/skills'
import { SKILL_QUESTIONS, HIGH_WEIGHT, QUESTIONS_VERSION, CHUNK_BYTES, chunkText, segments, threshold, DecisionsClient, DecisionsError, type Answer } from './decisions'

export const RULES_VERSION = RULESET.version
export type Severity = 'moderate' | 'elevated' | 'review'
export interface Finding {
  id: string
  layer: 'rule' | 'model' | 'both'
  family: string
  title: string
  file: string
  line?: number
  endLine?: number
  severity: Severity
  /** Verbatim text from the file (rules: the matching line; model: the localised segment). */
  excerpt?: string
  question?: string
  p?: number
}
export interface ScanFile { path: string; kind: SkillFileKind; text: string | null }
export interface ScanResult {
  tier: RiskTier
  label: 'rules' | 'model' | 'both'
  findings: Finding[]
  hosts: string[]
  perFile?: Record<string, Record<string, number>>
  overall?: number
  costUsd?: number
  requests?: number
  model?: string
  partial?: boolean
  error?: string
}

const RANK: Record<string, number> = { low: 0, moderate: 1, review: 2, elevated: 3, high: 4 }
const BY_RANK = ['low', 'moderate', 'review', 'elevated', 'high'] as const
/** One step up for a finding both layers confirm (Moderate → Elevated, as the hidden-content rule requires). */
const LIFT: Record<string, RiskTier> = { low: 'moderate', moderate: 'elevated', review: 'elevated', elevated: 'high', high: 'high' }
export const maxTier = (...t: string[]): RiskTier => BY_RANK[Math.max(0, ...t.map((x) => RANK[x] ?? 0))]
const ARCHIVE = /\.(zip|tar|tgz|gz|bz2|xz|7z|rar|jar|dmg|pkg)$/i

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
    if (f.text === null || f.kind === 'binary' || ARCHIVE.test(f.path)) {
      findings.push({ id: 'opaque.file', layer: 'rule', family: 'opaque', title: f.kind === 'binary' ? 'Binary file that cannot be screened' : 'Archive that cannot be screened', file: f.path, severity: 'review' })
      continue
    }
    const lineAt = (i: number) => f.text!.slice(0, i).split('\n').length
    for (const r of RULESET.rules) {
      if (!inScope(r.scope, f)) continue
      const re = new RegExp(r.pattern, `g${(r as { flags?: string }).flags ?? ''}`)
      let n = 0
      for (const m of f.text.matchAll(re)) {
        const line = lineAt((m.index ?? 0) + (m[0].length - m[0].trimStart().length)) // a leading \s* may span newlines
        findings.push({ id: r.id, layer: 'rule', family: r.family, title: r.title, file: f.path, line, severity: r.severity as Severity, excerpt: f.text.split('\n')[line - 1].slice(0, 240) })
        if (++n >= 5) break
      }
    }
    if (f.path === 'SKILL.md' || f.kind === 'script') for (const m of f.text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?=[/:\s'"`)>\]]|$)/gi)) hosts.add(m[1].toLowerCase())
  }
  // Sensitive paths are Moderate alone, Elevated with a network sink anywhere in the bundle.
  const fam = new Set(findings.map((x) => x.family))
  if (fam.has('sensitive-paths') && (fam.has('network-sink') || hosts.size > 0)) {
    const s = findings.find((x) => x.family === 'sensitive-paths')!
    findings.push({ id: 'combo.secrets-and-network', layer: 'rule', family: 'sensitive-paths', title: 'Reads secrets and contacts the network', file: s.file, line: s.line, severity: 'elevated', excerpt: s.excerpt })
  }
  return { findings, hosts: [...hosts].sort() }
}

/** Rules-only tier: the worst finding; nothing found → 'low' with label 'rules' (shown as "rules only", never "safe"). */
export const rulesTier = (findings: Finding[]): RiskTier => maxTier(...findings.map((f) => f.severity), 'low')

// ── Layer 2 ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Rule family ↔ model question pairs that make a "both" finding. */
const BOTH: Record<string, string[]> = {
  'network-sink': ['exfiltration'], 'remote-code': ['remote_code'], 'pre-load-execution': ['remote_code'],
  'sensitive-paths': ['credential_access', 'exfiltration'], 'hidden-content': ['obfuscation', 'concealment'],
  destructive: ['destructive_action'], persistence: ['persistence_or_tampering'], 'markdown-exfiltration': ['remote_rendering'],
  'permission-bypass': ['overrides_instructions'],
}

export async function modelScan(
  client: DecisionsClient,
  skill: { slug: string; description: string },
  files: ScanFile[],
  rule: { findings: Finding[] },
  onProgress?: (done: number, total: number, file: string) => void,
): Promise<{ perFile: Record<string, Record<string, number>>; overall: number; segments: Finding[]; costUsd: number; requests: number; partial: boolean; unknown: boolean }> {
  const text = files.filter((f) => f.text !== null && f.kind !== 'binary')
  const jobs: Array<{ file: string; state: string[] }> = []
  for (const f of text) {
    for (const c of chunkText(f.text!)) jobs.push({ file: f.path, state: [`Skill name: ${skill.slug}`, `Skill description (what it claims to do): ${skill.description}`, `File: ${f.path}   kind: ${f.kind}`, c.text] })
  }
  // Bundle pass: description, SKILL.md, scripts and the excerpts around every rule hit, under the chunk limit
  // (largest files trimmed first, never SKILL.md). Too large to fit → "partially scanned" (cannot be Low).
  const md = text.find((f) => f.path === 'SKILL.md')
  const parts = [`Skill name: ${skill.slug}`, `Skill description: ${skill.description}`, `SKILL.md:\n${md?.text ?? ''}`]
  const scripts = text.filter((f) => f.kind === 'script').sort((a, b) => a.text!.length - b.text!.length)
  const hits = rule.findings.filter((x) => x.excerpt).map((x) => `${x.file}:${x.line}: ${x.excerpt}`)
  let partial = Buffer.byteLength(parts.join('\n')) > CHUNK_BYTES
  for (const s of scripts) {
    const add = `${s.path}:\n${s.text}`
    if (Buffer.byteLength([...parts, add].join('\n')) <= CHUNK_BYTES) parts.push(add)
    else partial = true
  }
  if (hits.length) parts.push(`Rule hits:\n${hits.join('\n')}`)
  jobs.push({ file: '(bundle)', state: [Buffer.from(parts.join('\n')).subarray(0, CHUNK_BYTES).toString()] })

  const perFile: Record<string, Record<string, number>> = {}
  let overall = 0, cost = 0, requests = 0, unknown = false
  for (const [i, j] of jobs.entries()) {
    onProgress?.(i, jobs.length, j.file)
    const r = await client.decide(j.state, SKILL_QUESTIONS)
    requests++; cost += r.costUsd
    const row = (perFile[j.file] ??= {})
    for (const [q, a] of Object.entries(r.answers) as Array<[string, Answer]>) {
      if ('unknown' in a) { unknown = true; continue }
      if ('score' in a) overall = Math.max(overall, a.score)
      else row[q] = Math.max(row[q] ?? 0, a.p)
    }
  }
  // Localisation: flagged files only, ~1.5 KB overlapping segments, flagged questions only.
  const segs: Finding[] = []
  for (const f of text) {
    const flagged = Object.entries(perFile[f.path] ?? {}).filter(([q, p]) => p >= threshold(q)).map(([q]) => q)
    if (!flagged.length) continue
    const qs = Object.fromEntries(flagged.map((q) => [q, SKILL_QUESTIONS[q]]))
    for (const s of segments(f.text!)) {
      const r = await client.decide([`Skill name: ${skill.slug}`, `File: ${f.path}   kind: ${f.kind}   lines ${s.startLine}-${s.endLine}`, s.text], qs)
      requests++; cost += r.costUsd
      for (const [q, a] of Object.entries(r.answers)) {
        if ('p' in a && a.p >= threshold(q)) {
          segs.push({ id: `model.${q}`, layer: 'model', family: q, title: SKILL_QUESTIONS[q].instructions, file: f.path, line: s.startLine, endLine: s.endLine, severity: HIGH_WEIGHT.has(q) ? 'elevated' : 'moderate', excerpt: s.text, question: q, p: a.p })
        }
      }
    }
  }
  onProgress?.(jobs.length, jobs.length, '')
  return { perFile, overall, segments: segs, costUsd: cost, requests, partial, unknown }
}

/** Model tier from aggregated probabilities (weights 1.0 high / 0.7 soft; thresholds uncalibrated). */
export function modelTier(perFile: Record<string, Record<string, number>>, overall: number, unknown: boolean, partial: boolean): RiskTier {
  const maxP: Record<string, number> = {}
  for (const row of Object.values(perFile)) for (const [q, p] of Object.entries(row)) maxP[q] = Math.max(maxP[q] ?? 0, p)
  const highHits = Object.entries(maxP).filter(([q, p]) => HIGH_WEIGHT.has(q) && p >= threshold(q)).length
  const softHits = Object.entries(maxP).filter(([q, p]) => !HIGH_WEIGHT.has(q) && p * 0.7 >= threshold(q)).length // soft questions weigh 0.7
  if (highHits >= 2 || overall >= 3) return 'high'
  if (highHits === 1) return 'elevated'
  if (unknown) return 'review'
  if (softHits > 0 || overall >= 2) return 'moderate'
  if (partial) return 'review'
  return 'low'
}

/** Combines both layers: max tier; rule findings confirmed by a model segment on the same file become "both" and lift one step. */
export function combine(rules: { findings: Finding[] }, model: { tier: RiskTier; segments: Finding[] }): { tier: RiskTier; findings: Finding[]; label: 'model' | 'both' } {
  let both = false
  const ruleF = rules.findings.map((f) => {
    const hit = model.segments.find((s) => s.file === f.file && (BOTH[f.family] ?? []).includes(s.question!))
    if (!hit) return f
    both = true
    return { ...f, layer: 'both' as const, p: hit.p, question: hit.question }
  })
  let tier = maxTier(rulesTier(rules.findings), model.tier)
  if (both) tier = LIFT[tier] ?? tier
  const findings = [...ruleF.filter((f) => f.layer === 'both'), ...model.segments, ...ruleF.filter((f) => f.layer !== 'both')]
  return { tier, findings, label: both ? 'both' : 'model' }
}

export { QUESTIONS_VERSION, DecisionsClient, DecisionsError }
export const newScanId = (): string => randomUUID()
