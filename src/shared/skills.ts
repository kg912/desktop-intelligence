// Agent Skills framework — shared types and settings (specs/SKILLS_FRAMEWORK_SPEC.html §05, §11, §12, §16).
// Pure: no Electron, no fs. Imported by main, preload and renderer.

export type SkillOrigin = 'builtin' | 'created' | 'imported'
/** Tier names follow the shipped input-box seam (src/renderer/src/lib/skillIndex.ts): 'review', not 'needs-review' (§16). */
export type RiskTier = 'builtin' | 'low' | 'moderate' | 'elevated' | 'high' | 'review' | 'unscanned'
export type TrustState = 'quarantined' | 'ready' | 'override'
export type SkillTrigger = 'slash' | 'auto' | 'model'

/** Name grammar shared with the composer's slash tokens: [a-z0-9][a-z0-9-]{0,63}. */
export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
export const MAX_DESCRIPTION = 1024

/** One row of the browser list and the composer's command list. */
export interface SkillSummary {
  id:          string
  slug:        string
  description: string
  origin:      SkillOrigin
  enabled:     boolean
  tier:        RiskTier
  trustState:  TrustState
  indexTokens: number
  bodyTokens:  number
  contentHash: string
  /** Why the skill will not load (disabled, needs override, quarantined), or undefined when it loads. */
  lockReason?: string
  /** Built-in skill whose rules are still inside the base prompt (the prompt split flag is off). */
  inBasePrompt?: boolean
  /** Imported or created skills only: true when the files changed since the last recorded hash. */
  modified?:   boolean
  sourceUrl?:  string
  sourceRef?:  string
  installedAt: number
  updatedAt:   number
  /** Extra phrases for auto-select (metadata.desktop-intelligence.triggers). */
  triggers?:   string[]
  /** Skill never auto-loads (set from the chat row's "Never auto-load this skill"). */
  noAuto?:     boolean
  /** Rule-layer or model-layer label of the last scan ('rules' = rules only). */
  scanLabel?:  'rules' | 'model' | 'both'
  lastUsedAt?: number
  useCount?:   number
}

/** One row of the composer's command list (the input box seam's SkillCommandInfo, plus ranking hints). */
export interface SkillCommandRow {
  slug: string
  description: string
  tier: RiskTier
  bodyTokens: number
  locked: boolean
  lockReason?: string
  origin: SkillOrigin
  lastUsedAt?: number
}

/** Import review (§07). */
export interface SkillImportCandidate {
  /** Folder of the skill inside the import ('' = the root). */
  dir: string
  name: string
  description: string
  files: Array<{ path: string; bytes: number; kind: SkillFileKind }>
  errors: string[]
  warnings: string[]
  /** An installed skill already has this name (offer replace / keep both / skip). */
  collision: boolean
  /** The installed one is built-in: it can only be kept both (renamed). */
  collisionBuiltin: boolean
  /** Rule-layer rating of the files as imported (§07 step 5: the user sees files + rating). */
  ruleTier?: RiskTier
  ruleFindings?: Array<{ title: string; file: string; line?: number; severity: string }>
  /** Pre-load commands and permission-bypass keys that will be stripped from the stored copy (§10). */
  neutralised?: string[]
}

export interface SkillImportPreview {
  importId: string
  source: { kind: 'folder' | 'zip' | 'paste' | 'github'; url?: string; ref?: string; label: string }
  skills: SkillImportCandidate[]
}

export type SkillImportChoice = 'install' | 'replace' | 'rename' | 'skip'

/** A stored screener result as the renderer sees it (§10 Security tab). */
export interface SkillScanFinding {
  id: string; layer: 'rule' | 'model' | 'both'; family: string; title: string; file: string
  line?: number; endLine?: number; severity: 'moderate' | 'elevated' | 'review'; excerpt?: string; question?: string; p?: number
}
export interface SkillScan {
  scanId: string; contentHash: string; finishedAt: number; questionsVersion: string; stale: boolean; queued?: boolean
  tier: RiskTier; label: 'rules' | 'model' | 'both'; findings: SkillScanFinding[]; hosts: string[]
  perFile?: Record<string, Record<string, number>>; overall?: number; costUsd?: number; requests?: number; model?: string; partial?: boolean; error?: string
}

/** A builder draft (§08): never loadable until a person publishes it. */
export interface SkillDraft {
  id: string
  name: string
  description: string
  body: string
  /** Set when editing an installed created/imported skill (publish updates it in place). */
  fromSlug?: string
  /** Who wrote the last version: the editor, or the model through save_skill_draft. */
  author: 'user' | 'model'
  updatedAt: number
}

export interface SkillFileInfo { path: string; tokens: number; bytes: number; kind: SkillFileKind }
export type SkillFileKind = 'instructions' | 'resource' | 'script' | 'binary'

/** The persisted `skill` MessageBlock (append-only; old messages without it render as before). */
export interface SkillBlock {
  id:          string
  type:        'skill'
  slug:        string
  origin:      SkillOrigin
  tier:        RiskTier
  trigger:     SkillTrigger
  /** Auto-select only: cosine similarity. */
  score?:      number
  phase:       'loading' | 'done' | 'blocked' | 'error'
  /** blocked / error: the reason in words. */
  reason?:     string
  contentHash: string
  files:       Array<{ path: string; tokens: number }>
  tokens:      number
  description?: string
  /** Model path, unknown name: the corrective error the model received. */
  error?:      string
  /** Unknown name: the valid names listed to the model. */
  validNames?: string[]
  /** Builder test: an unpublished draft forced active for the turn. */
  draft?: boolean
}

export interface SkillsSettings {
  /** Master switch: off = no index, no load_skill, slash ignored. */
  enabled:          boolean
  /** Built-in skill extraction (§04): use CORE_SYSTEM_PROMPT + built-in skills. OFF until the A/B eval passes. */
  promptSplit:      boolean
  autoSelect:       boolean
  /** Cosine similarity threshold for auto-select. */
  autoThreshold:    number
  indexMaxEntries:  number
  indexMaxTokens:   number
  bodyBudgetTokens: number
  autoScan:         'off' | 'import' | 'change'
  /** Model screener layer (Decisions API). OFF until calibrated with the user (§16). */
  modelScreener:    boolean
  screenerModel:    string
  /** One-time confirmation that skill files may be sent to OpenRouter for scanning (§10 privacy). */
  screenerConsent:  boolean
}

export const defaultSkillsSettings = (): SkillsSettings => ({
  enabled: true,
  promptSplit: false,
  autoSelect: true,
  autoThreshold: 0.4, // from scripts/eval-skill-autoselect.ts (row 505): 0 false positives, best recall without a second wrong pick
  indexMaxEntries: 40,
  indexMaxTokens: 1500,
  bodyBudgetTokens: 4000,
  autoScan: 'off',
  modelScreener: false,
  screenerModel: 'typesafe/jev-1.14',
  screenerConsent: false,
})

const num = (v: unknown, lo: number, hi: number, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d

/** Fill defaults and clamp; anything malformed falls back to the default. */
export function sanitizeSkillsSettings(raw: unknown): SkillsSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = defaultSkillsSettings()
  return {
    enabled: r.enabled !== false,
    promptSplit: r.promptSplit === true,
    autoSelect: r.autoSelect !== false,
    autoThreshold: num(r.autoThreshold, 0.3, 0.95, d.autoThreshold),
    indexMaxEntries: Math.round(num(r.indexMaxEntries, 0, 200, d.indexMaxEntries)),
    indexMaxTokens: Math.round(num(r.indexMaxTokens, 100, 10000, d.indexMaxTokens)),
    bodyBudgetTokens: Math.round(num(r.bodyBudgetTokens, 500, 32000, d.bodyBudgetTokens)),
    autoScan: r.autoScan === 'import' || r.autoScan === 'change' ? r.autoScan : 'off',
    modelScreener: r.modelScreener === true,
    screenerModel: typeof r.screenerModel === 'string' && r.screenerModel.trim() ? r.screenerModel.trim() : d.screenerModel,
    screenerConsent: r.screenerConsent === true,
  }
}

/** Tier dot colour class: no green anywhere (§16). Grey for built-in/Low, amber for unscanned/Moderate/review, red for Elevated+. */
export function tierTone(tier: RiskTier): 'grey' | 'amber' | 'red' {
  if (tier === 'builtin' || tier === 'low') return 'grey'
  if (tier === 'elevated' || tier === 'high') return 'red'
  return 'amber'
}

export function tierLabel(tier: RiskTier): string {
  return tier === 'review' ? 'needs review' : tier === 'builtin' ? 'built-in' : tier
}

/** "1.4k" style token count used on rows and chips. */
export function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}
