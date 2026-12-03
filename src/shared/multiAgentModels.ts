// OpenRouter model catalogue filtering and pre-flight cost estimation for
// Multi-Agent mode (MULTI_AGENT_SPEC.html §06). Pure functions — shared by the
// renderer (settings dropdowns, pre-flight screen) and the main process.

import { DEFAULT_MULTI_AGENT_CONFIG } from './types'
import type { AgentStep, MultiAgentConfig, ReasoningEffort } from './types'

export interface OpenRouterModelInfo {
  id: string
  name: string
  contextLength: number
  /** USD per token; null when OpenRouter publishes no price. */
  promptPrice: number | null
  completionPrice: number | null
  supportsTools: boolean
  /** Catalogue lists `reasoning` in supported_parameters. Absent = unknown. */
  supportsReasoning?: boolean
}

export interface CatalogueFilter {
  requireTools: boolean
  minContext: number
  /** Ascending price (prompt + completion); otherwise by id. */
  sortByPrice: boolean
}

export const DEFAULT_CATALOGUE_FILTER: CatalogueFilter = {
  requireTools: true,
  minContext: 32_000,
  sortByPrice: true,
}

const blendedPrice = (m: OpenRouterModelInfo): number =>
  (m.promptPrice ?? Number.POSITIVE_INFINITY) + (m.completionPrice ?? 0)

export function filterModelCatalogue(
  models: OpenRouterModelInfo[],
  filter: CatalogueFilter
): OpenRouterModelInfo[] {
  const kept = models.filter(
    (m) => (!filter.requireTools || m.supportsTools) && m.contextLength >= filter.minContext
  )
  return kept.sort((a, b) =>
    filter.sortByPrice ? blendedPrice(a) - blendedPrice(b) || a.id.localeCompare(b.id) : a.id.localeCompare(b.id)
  )
}

/** "$0.15 / $0.60 per 1M" — prompt / completion. */
export function formatPricePerMillion(m: OpenRouterModelInfo): string {
  if (m.promptPrice === null || m.completionPrice === null) return 'price n/a'
  const fmt = (perToken: number): string => {
    const perM = perToken * 1_000_000
    return perM === 0 ? '$0' : `$${perM < 1 ? perM.toFixed(3) : perM.toFixed(2)}`
  }
  return `${fmt(m.promptPrice)} / ${fmt(m.completionPrice)} per 1M`
}

// ── Role model resolution ─────────────────────────────────────────────────────
// One rule for what a run will use, shared by the run start (main) and the
// settings summary (renderer) so the two can never disagree.

export const MODEL_ROLES = ['orchestrator', 'worker', 'reflection', 'synthesizer'] as const
export type ModelRole = (typeof MODEL_ROLES)[number]
/** saved = user's choice; default = shipped default; active = blank, follows the active OpenRouter model; missing = not in the catalogue (the run will not start). */
export type ModelSource = 'saved' | 'default' | 'active' | 'missing'
export interface ResolvedRoleModel {
  model: string
  source: ModelSource
}

/** `catalogue` null = could not be fetched: configured ids are used as-is. */
export function resolveRoleModels(
  models: MultiAgentConfig['models'],
  activeModel: string,
  catalogue: ReadonlySet<string> | null
): Record<ModelRole, ResolvedRoleModel> {
  const resolve = (role: ModelRole): ResolvedRoleModel => {
    const configured = models[role].trim()
    if (!configured) return { model: activeModel, source: 'active' }
    if (catalogue && !catalogue.has(configured)) return { model: configured, source: 'missing' }
    return { model: configured, source: configured === DEFAULT_MULTI_AGENT_CONFIG.models[role] ? 'default' : 'saved' }
  }
  return Object.fromEntries(MODEL_ROLES.map((role) => [role, resolve(role)])) as Record<ModelRole, ResolvedRoleModel>
}

// ── Pre-flight cost estimate ──────────────────────────────────────────────────
// Rough by design (spec §06: "token counts for tool calls are unknown
// pre-execution"). The range spans a best case (one attempt, no tool calls,
// short answers) and a worst case (every retry used, every tool round used,
// long answers, growing context). Mirrors the sidecar's limits.

export const ESTIMATE = {
  workerSystemTokens: 250,
  workerOutMin: 500,
  workerOutMax: 1_500,
  /** Rounds assumed when maxToolRounds is unlimited; the estimate is then labelled nominal. */
  nominalToolRounds: 20,
  toolCallOutTokens: 120,
  toolResultTokens: 800,
  reflectionPromptOverhead: 150,
  reflectionOut: 120,
  synthesisPromptOverhead: 250,
  synthesisOutMin: 400,
  synthesisOutMax: 1_500,
} as const

export interface ModelPricing {
  prompt: number
  completion: number
  /** Model context window in tokens (0 = unknown). Caps max_tokens in the sidecar. */
  contextLength?: number
}

export interface CostEstimate {
  minUsd: number
  maxUsd: number
  /** Models with no published price — counted as $0, so the range is a lower bound. */
  unpricedModels: string[]
  /** maxToolRounds is unlimited: the worst case assumes ESTIMATE.nominalToolRounds rounds. */
  nominal?: boolean
  /** Spec B Phase 3: steps with a condition, each counted at 50% (they may be skipped). */
  conditionalSteps?: number
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

/**
 * D10 (specs/agent-shell-and-parity.md): with the shell offered, the workers' round limit defaults to 30 (was 12) and
 * may go to 100 (was 50). The setting holds the user's value; while it is still the default 12 it means 30.
 */
export function shellToolRounds(configured: number | null | undefined): number | null {
  // H5 (specs/agent-harness-reliability.md 5.6): the saved value as is (10..200, default 100); no "12 means 30" mapping.
  if (configured === null) return null
  return clampInt(configured ?? DEFAULT_MULTI_AGENT_CONFIG.maxToolRounds, MA_ROUNDS_MIN, MA_ROUNDS_MAX, DEFAULT_MULTI_AGENT_CONFIG.maxToolRounds as number)
}

export const MA_ROUNDS_MIN = 10
export const MA_ROUNDS_MAX = 200

/** H5: settings saved before 3.4.155 with the old default 12 move to the new default once; any other value stays. */
export function migrateMultiAgentRounds(s: { multiAgentConfig?: Partial<MultiAgentConfig>; multiAgentRoundsMigrated?: boolean }):
  { multiAgentConfig?: Partial<MultiAgentConfig>; multiAgentRoundsMigrated: true } | null {
  if (s.multiAgentRoundsMigrated) return null
  return s.multiAgentConfig?.maxToolRounds === 12
    ? { multiAgentConfig: { ...s.multiAgentConfig, maxToolRounds: DEFAULT_MULTI_AGENT_CONFIG.maxToolRounds }, multiAgentRoundsMigrated: true }
    : { multiAgentRoundsMigrated: true }
}

export function estimateRunCost(input: {
  task: string
  steps: AgentStep[]
  config: MultiAgentConfig
  pricing: Record<string, ModelPricing | undefined>
  /** The run offers the shell: the D10 round limit applies. */
  shell?: boolean
}): CostEstimate {
  const { task, steps, config, pricing } = input
  const unpriced = new Set<string>()
  const cost = (model: string, promptTokens: number, completionTokens: number): number => {
    const p = pricing[model]
    if (!p) {
      if (model) unpriced.add(model)
      return 0
    }
    return promptTokens * p.prompt + completionTokens * p.completion
  }

  const taskTokens = estimateTokens(task)
  // A step's prompt carries its dependencies' outputs. Pre-graph traces have no
  // dependsOn; there a step saw every earlier phase's output.
  const priorCount = (step: AgentStep): number =>
    step.dependsOn ? step.dependsOn.length : steps.filter((s) => s.phase < step.phase).length
  let min = 0
  let max = 0
  const attemptsMax = config.maxRetriesPerAgent + 1
  // Configs saved before the setting existed have no maxToolRounds: the default applies, as in the sidecar.
  const rounds = input.shell ? shellToolRounds(config.maxToolRounds) : config.maxToolRounds
  const toolRounds = rounds === null ? ESTIMATE.nominalToolRounds : (rounds ?? DEFAULT_MULTI_AGENT_CONFIG.maxToolRounds ?? 1)

  for (const step of steps) {
    // A conditional step may be skipped: it counts at 50% in both bounds (spec B Phase 3), and the pre-flight says so.
    const share = step.condition ? 0.5 : 1
    const stepMin = min
    const stepMax = max
    const base = ESTIMATE.workerSystemTokens + taskTokens + estimateTokens(step.label)
    const priorOutMin = priorCount(step) * ESTIMATE.workerOutMin
    const priorOutMax = priorCount(step) * ESTIMATE.workerOutMax

    // Best case: one attempt, one round, short answer, one reflection.
    min += cost(step.model, base + priorOutMin, ESTIMATE.workerOutMin)
    min += cost(
      config.models.reflection,
      ESTIMATE.reflectionPromptOverhead + taskTokens + ESTIMATE.workerOutMin,
      ESTIMATE.reflectionOut
    )

    // Worst case: every attempt runs every tool round with growing context.
    for (let attempt = 0; attempt < attemptsMax; attempt++) {
      for (let round = 0; round < toolRounds; round++) {
        const prompt =
          base + priorOutMax + round * (ESTIMATE.toolCallOutTokens + ESTIMATE.toolResultTokens)
        const last = round === toolRounds - 1
        max += cost(step.model, prompt, last ? ESTIMATE.workerOutMax : ESTIMATE.toolCallOutTokens)
      }
      max += cost(
        config.models.reflection,
        ESTIMATE.reflectionPromptOverhead + taskTokens + ESTIMATE.workerOutMax,
        ESTIMATE.reflectionOut
      )
    }
    min = stepMin + (min - stepMin) * share
    max = stepMax + (max - stepMax) * share
  }
  const allOutMin = steps.length * ESTIMATE.workerOutMin
  const allOutMax = steps.length * ESTIMATE.workerOutMax

  min += cost(config.models.synthesizer, ESTIMATE.synthesisPromptOverhead + allOutMin, ESTIMATE.synthesisOutMin)
  max += cost(config.models.synthesizer, ESTIMATE.synthesisPromptOverhead + allOutMax, ESTIMATE.synthesisOutMax)

  return { minUsd: min, maxUsd: max, unpricedModels: [...unpriced].sort(), nominal: config.maxToolRounds === null,
    conditionalSteps: steps.filter((s) => s.condition).length }
}

/** "$0.04 – $0.18" with sensible precision for sub-cent values. */
export function formatUsd(usd: number): string {
  if (usd === 0) return '$0'
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

// ── Config validation ─────────────────────────────────────────────────────────

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.trunc(Number(value))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/**
 * Merge a partial/untrusted config over the defaults and clamp every field to
 * the spec's ranges (§08 Settings): 1–8 agents, 1–50 tool rounds or null (unlimited), threshold 1–5, 0–5 retries,
 * a non-negative budget, and a HITL timeout between 10 s and 1 h.
 */
const ROLE_KEYS = ['planner', 'worker', 'judge', 'synthesizer'] as const

/** Config-file only per-role overrides (spec A Phase 8): kept when well-formed, dropped otherwise. */
function roleOverrides(c: Partial<MultiAgentConfig>): Pick<MultiAgentConfig, 'maxTokensByRole' | 'reasoningByRole' | 'providerPrefs'> {
  const pick = <T>(obj: unknown, keys: readonly string[], ok: (v: unknown) => v is T): Record<string, T> | undefined => {
    if (!obj || typeof obj !== 'object') return undefined
    const out = Object.fromEntries(keys.flatMap((k) => (ok((obj as Record<string, unknown>)[k]) ? [[k, (obj as Record<string, T>)[k]]] : [])))
    return Object.keys(out).length ? out : undefined
  }
  const tokens = pick(c.maxTokensByRole, ROLE_KEYS, (v): v is number => Number.isInteger(v) && (v as number) >= 16)
  const effort = pick(c.reasoningByRole, ['planner', 'judge', 'synthesizer'], (v): v is ReasoningEffort => (['off', 'low', 'medium', 'high'] as unknown[]).includes(v))
  const prefs = pick(c.providerPrefs, ROLE_KEYS, (v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v))
  return { ...(tokens && { maxTokensByRole: tokens }), ...(effort && { reasoningByRole: effort }), ...(prefs && { providerPrefs: prefs }) }
}

export function sanitizeMultiAgentConfig(input: Partial<MultiAgentConfig> | null | undefined): MultiAgentConfig {
  const d = DEFAULT_MULTI_AGENT_CONFIG
  const c = input ?? {}
  const model = (value: unknown, fallback: string): string => (typeof value === 'string' ? value.trim() : fallback)
  const budget = Number(c.budgetCapUsd)
  return {
    maxAgents: clampInt(c.maxAgents, 1, 8, d.maxAgents),
    maxToolRounds: c.maxToolRounds === null ? null : clampInt(c.maxToolRounds ?? d.maxToolRounds, MA_ROUNDS_MIN, MA_ROUNDS_MAX, d.maxToolRounds as number),
    budgetCapUsd: Number.isFinite(budget) && budget >= 0 ? budget : d.budgetCapUsd,
    models: {
      orchestrator: model(c.models?.orchestrator, d.models.orchestrator),
      worker: model(c.models?.worker, d.models.worker),
      reflection: model(c.models?.reflection, d.models.reflection),
      synthesizer: model(c.models?.synthesizer, d.models.synthesizer),
      ...(typeof c.models?.escalation === 'string' && c.models.escalation.trim() ? { escalation: c.models.escalation.trim() } : {}),
      ...(typeof c.models?.assess === 'string' && c.models.assess.trim() ? { assess: c.models.assess.trim() } : {}),
    },
    reflectionPassThreshold: clampInt(c.reflectionPassThreshold, 1, 5, d.reflectionPassThreshold),
    maxRetriesPerAgent: clampInt(c.maxRetriesPerAgent, 0, 5, d.maxRetriesPerAgent),
    hitlTimeoutMs: clampInt(c.hitlTimeoutMs, 10_000, 3_600_000, d.hitlTimeoutMs),
    requirePermissions: typeof c.requirePermissions === 'boolean' ? c.requirePermissions : d.requirePermissions,
    reasoningEffort: (['off', 'low', 'medium', 'high'] as const).includes(c.reasoningEffort as ReasoningEffort)
      ? (c.reasoningEffort as ReasoningEffort)
      : d.reasoningEffort,
    onRetryExhausted: c.onRetryExhausted === 'fail' || c.onRetryExhausted === 'degrade' ? c.onRetryExhausted : d.onRetryExhausted,
    claimFormat: c.claimFormat === 'legacy' || c.claimFormat === 'snippet' ? c.claimFormat : d.claimFormat,
    judgeEvidenceMode: c.judgeEvidenceMode === 'full' || c.judgeEvidenceMode === 'excerpts' ? c.judgeEvidenceMode : d.judgeEvidenceMode,
    dataCollection: c.dataCollection === 'deny' || c.dataCollection === 'allow' ? c.dataCollection : d.dataCollection,
    // Spec B 7f: 1–3 waves; the auto-run limit is non-negative and never above the run's budget cap.
    maxWaves: clampInt(c.maxWaves, 1, 3, d.maxWaves ?? 2),
    notifyNeedsYou: typeof c.notifyNeedsYou === 'boolean' ? c.notifyNeedsYou : d.notifyNeedsYou ?? true,
    followUpAutoUsd: Math.min(
      Number.isFinite(Number(c.followUpAutoUsd)) && c.followUpAutoUsd !== null && Number(c.followUpAutoUsd) >= 0 ? Number(c.followUpAutoUsd) : d.followUpAutoUsd ?? 0.15,
      Number.isFinite(budget) && budget >= 0 ? budget : d.budgetCapUsd),
    ...roleOverrides(c),
  }
}
