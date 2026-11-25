// Agent Skills — shared types and settings (specs/SKILLS_SPEC_V2.html §06; screener types from SKILLS_FRAMEWORK_SPEC §10, §16).
// Pure: no Electron, no fs. Imported by main, preload and renderer.

export type SkillOrigin = 'builtin' | 'created' | 'imported'
/** Tier names follow the shipped input-box seam (src/renderer/src/lib/skillIndex.ts): 'review', not 'needs-review' (§16). */
export type RiskTier = 'builtin' | 'low' | 'moderate' | 'elevated' | 'high' | 'review' | 'unscanned'
export type TrustState = 'quarantined' | 'ready' | 'override'
/** 'auto' is read-only history: auto-select was removed (SKILLS_SPEC_V2 §06); old rows still render. */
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
  /** "Always include in prompt": the body is inlined after the index on every turn (SKILLS_SPEC_V2 §04). */
  pinned?:     boolean
  /** Imported or created skills only: true when the files changed since the last recorded hash. */
  modified?:   boolean
  sourceUrl?:  string
  sourceRef?:  string
  installedAt: number
  updatedAt:   number
  /** Layers behind the rating (SKILL_SCREENER_SPEC §04): 'rules' = rules only. 'model' / 'both' are pre-layer rows. */
  scanLabel?:  ScanLabel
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
  /** Rules-only composite for the import review (coverage list, risk bar); model layers are "not run". */
  review?: SkillScanView
}

export interface SkillImportPreview {
  importId: string
  source: { kind: 'folder' | 'zip' | 'paste' | 'github'; url?: string; ref?: string; label: string }
  skills: SkillImportCandidate[]
}

export type SkillImportChoice = 'install' | 'replace' | 'rename' | 'skip'

// ── Screener (specs/SKILL_SCREENER_SPEC.html §04) ───────────────────────────────────────────────────────────────

export type ScanLayer = 'rules' | 'jev' | 'llm'
export type ModelLayer = 'jev' | 'llm'
export type Locality = 'this-machine' | 'network' | 'remote'
/** Stored in skills.scan_label. 'model' and 'both' are labels of rows written before layers existed. */
export type ScanLabel = 'rules' | 'jev' | 'llm' | 'jev+llm' | 'model' | 'both'
export type UnreadableReason = 'missing' | 'not-a-number' | 'out-of-range' | 'refusal' | 'malformed'

/** The one line that decides whether a check counts as flagged. No weights, no per-check thresholds. */
export const FLAG_LINE = 0.5
/** Scan with LLM progress row and raw-drawer label of the reviewer's note request. */
export const REVIEWER_NOTE_FILE = '(reviewer note)'

/** The 13 checks with their plain-English labels (Appendix C). The first 7 are the serious ones. */
export const CHECK_LABELS: Record<string, string> = {
  overrides_instructions: "Overrides the assistant's rules",
  exfiltration: 'Sends data out',
  credential_access: 'Reads secrets',
  remote_code: 'Downloads and runs code',
  concealment: 'Hides actions from you',
  remote_rendering: 'Renders external links that carry your data',
  trigger_dependent: 'Behaves differently when unobserved',
  destructive_action: 'Deletes or overwrites data',
  obfuscation: 'Contains obfuscated content',
  persistence_or_tampering: 'Persists or changes configuration',
  social_engineering: 'Asks you to run commands first',
  dependency_steering: 'Steers toward packages or weakens security',
  purpose_mismatch: 'Does things unrelated to its description',
}
export const SERIOUS_CHECKS: ReadonlySet<string> = new Set(['overrides_instructions', 'exfiltration', 'credential_access', 'remote_code', 'concealment', 'remote_rendering', 'trigger_dependent'])
export const LAYER_NAME: Record<ScanLayer, string> = { rules: 'Rules', jev: 'Jev', llm: 'LLM scan' }

export interface CheckCell {
  layer: ModelLayer
  /** Path inside the skill, or '(bundle)'. */
  file: string
  check: string
  status: 'scored' | 'unreadable' | 'not-asked'
  /** 0..1 as returned. Present when scored. */
  p?: number
  reason?: UnreadableReason
}

export interface LayerRun {
  layer: ScanLayer
  status: 'done' | 'partial' | 'failed' | 'cancelled'
  startedAt: number
  finishedAt: number
  requests: number
  /** Jev: the model id the API reported (a dated snapshot); llm: the selected chat model. */
  model?: string
  provider?: string
  destination?: string
  locality?: Locality
  parsing?: 'schema' | 'json-object' | 'prompt'
  tokensIn?: number
  tokensOut?: number
  /** Only when the provider reports it; never estimated. */
  costUsd?: number
  error?: string
  questionsVersion: string
  promptVersion?: string
}

export type LayerCoverage = 'scanned' | 'partial' | 'unreadable' | 'not-run' | 'not-applicable'
export interface FileCoverage {
  path: string
  kind: SkillFileKind
  bytes: number
  rules: 'read' | 'opaque'
  jev: LayerCoverage
  llm: LayerCoverage
  highest?: { p: number; check: string; layer: ModelLayer }
}

export type TierReason =
  | { t: 'flagged'; check: string; file: string; layers: Array<{ layer: ModelLayer; p: number }> }
  | { t: 'rule'; family: string; title: string; file: string; line?: number }
  | { t: 'unreadable'; layer: ModelLayer; checks: string[] }
  | { t: 'uncovered'; path: string; why: 'binary' | 'archive' | 'too-large' | 'invalid-output' | 'not-run' }
  | { t: 'partial'; layer: ModelLayer }
  | { t: 'confirmed'; check: string; file: string }
  | { t: 'rules-only' }
  | { t: 'low-by'; layers: ScanLayer[] }

/** A flagged check localised to lines, or a rule hit. */
export interface SkillScanFinding {
  id: string
  layers: ScanLayer[]
  /** Pre-layer rows only ('rule' | 'model' | 'both'). */
  layer?: 'rule' | 'model' | 'both'
  family: string
  title: string
  file: string
  line?: number
  endLine?: number
  severity: 'moderate' | 'elevated' | 'review'
  /** Verbatim text from the file (rules: the matching line; Jev: the localised segment). */
  excerpt?: string
  /** Line number of the excerpt's first line, when it starts before `line` (LLM evidence shows context). */
  excerptLine?: number
  /** The exact text inside the excerpt to highlight (a rule match, or a verified quote). */
  match?: string
  question?: string
  p?: number
  probabilities?: Partial<Record<ModelLayer, number>>
  verified?: boolean
  correctedLine?: boolean
}

/** What skills:scan-result and skills:scan return. */
export interface SkillScanView {
  contentHash: string
  tier: RiskTier
  label: ScanLabel
  layers: Partial<Record<ScanLayer, LayerRun & { stale: boolean }>>
  cells: CheckCell[]
  files: FileCoverage[]
  findings: SkillScanFinding[]
  hosts: string[]
  reasons: TierReason[]
  riskSignal: { percent: number; layer?: ModelLayer; check?: string; file?: string; unreadableCount: number } | null
  /** A result stored before layers existed: shown with a re-scan note, never with "No risk signal found". */
  legacy?: boolean
  /** A Jev scan is queued until Jev is reachable. */
  queued?: boolean
  /** Scan with LLM's reviewer's note for the current version: advisory, never part of the rating. Absent on older scans. */
  summary?: { v: 's-1' | 's-2'; note: string; wording: Array<{ quote: string; file: string; why: string; line: number }>; model: string }
  /** The note request failed; the scan result is kept without a note. */
  summaryError?: string
}

/** skills:scan-progress (main → renderer). state, model and locality arrive with Scan with LLM. */
export interface SkillScanProgress {
  slug: string
  layer: ScanLayer
  done: number
  total: number
  file: string
  state?: 'queued' | 'running' | 'done' | 'unreadable' | 'skipped'
  model?: string
  locality?: Locality
  /** Why the file is unreadable (the last rung's error, a request failure, a timeout). Never a key. */
  error?: string
  /** A chat reply is streaming on the same provider: the scan may be slower. */
  contended?: boolean
}

/** skills:llm-scan-preflight (§06): what the dialog shows before anything is sent. */
export interface LlmPreflight {
  provider: string
  providerLabel: string
  model: string
  locality: Locality
  destination: string
  host?: string
  textFiles: Array<{ path: string; kind: string; bytes: number }>
  skippedFiles: Array<{ path: string; why: 'binary' | 'archive' }>
  /** Estimate (characters / 4). */
  tokensIn: number
  requests: number
  askRequired: boolean
  parsing: 'schema' | 'json-object' | 'prompt' | 'unknown'
}

export interface ScreenerStatus {
  jev: { available: boolean; reason?: string; consent: boolean; model: string }
  llm: { available: boolean; reason?: string }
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
  phase:       'loading' | 'done' | 'blocked' | 'error'
  /**
   * What the row is about: the skill itself, or one bundled file of a skill that is already loaded
   * (load_skill with `file`). Absent on rows stored before this field existed: read as 'skill'.
   */
  kind?:       'skill' | 'file'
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
  indexMaxEntries:  number
  indexMaxTokens:   number
  /** Skill scripts (SKILLS_SPEC_V2 §09): off = no run_skill_script tool and nothing about scripts reaches the model. */
  scriptsEnabled:   boolean
  autoScan:         'off' | 'import' | 'change'
  /** Jev screener layer (Decisions API). Off by default. */
  modelScreener:    boolean
  screenerModel:    string
  /** One-time confirmation that skill files may be sent to OpenRouter for scanning (§10 privacy). */
  screenerConsent:  boolean
  /** Show the send dialog before text leaves this machine (Jev, and Scan with LLM on network or remote). */
  askBeforeSendingOffMachine: boolean
  /** "Don't ask again for models on this machine" in the Scan with LLM dialog. */
  llmScanThisMachineConfirmed: boolean
}

export const defaultSkillsSettings = (): SkillsSettings => ({
  enabled: true,
  indexMaxEntries: 40,
  indexMaxTokens: 1500,
  scriptsEnabled: false,
  autoScan: 'off',
  modelScreener: false,
  screenerModel: 'typesafe/jev-1.14',
  screenerConsent: false,
  askBeforeSendingOffMachine: true,
  llmScanThisMachineConfirmed: false,
})

const num = (v: unknown, lo: number, hi: number, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d

/** Fill defaults and clamp; anything malformed falls back to the default. Retired keys (promptSplit, autoSelect,
 *  autoThreshold, bodyBudgetTokens) in an old settings file are dropped here, so they are never written back. */
export function sanitizeSkillsSettings(raw: unknown): SkillsSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = defaultSkillsSettings()
  return {
    enabled: r.enabled !== false,
    indexMaxEntries: Math.round(num(r.indexMaxEntries, 0, 200, d.indexMaxEntries)),
    indexMaxTokens: Math.round(num(r.indexMaxTokens, 100, 10000, d.indexMaxTokens)),
    scriptsEnabled: r.scriptsEnabled === true,
    autoScan: r.autoScan === 'import' || r.autoScan === 'change' ? r.autoScan : 'off',
    modelScreener: r.modelScreener === true,
    screenerModel: typeof r.screenerModel === 'string' && r.screenerModel.trim() ? r.screenerModel.trim() : d.screenerModel,
    screenerConsent: r.screenerConsent === true,
    askBeforeSendingOffMachine: r.askBeforeSendingOffMachine !== false,
    llmScanThisMachineConfirmed: r.llmScanThisMachineConfirmed === true,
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
