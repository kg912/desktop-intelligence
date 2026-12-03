import { describe, it, expect } from 'vitest'
import {
  resolveRoleModels,
  estimateRunCost,
  filterModelCatalogue,
  formatPricePerMillion,
  formatUsd,
  sanitizeMultiAgentConfig,
  type OpenRouterModelInfo,
} from '../multiAgentModels'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../types'
import type { AgentStep, MultiAgentConfig } from '../types'

const m = (id: string, over: Partial<OpenRouterModelInfo> = {}): OpenRouterModelInfo => ({
  id, name: id, contextLength: 128_000, promptPrice: 1e-6, completionPrice: 2e-6, supportsTools: true, ...over,
})

describe('filterModelCatalogue (spec §06 filters)', () => {
  const models = [
    m('b/cheap', { promptPrice: 1e-7, completionPrice: 1e-7 }),
    m('a/pricey', { promptPrice: 1e-5, completionPrice: 3e-5 }),
    m('c/no-tools', { supportsTools: false }),
    m('d/short', { contextLength: 8_000 }),
    m('e/unpriced', { promptPrice: null, completionPrice: null }),
  ]

  it('keeps tool-capable, long-enough models sorted by ascending price, unpriced last', () => {
    expect(filterModelCatalogue(models, { requireTools: true, minContext: 32_000, sortByPrice: true }).map((x) => x.id))
      .toEqual(['b/cheap', 'a/pricey', 'e/unpriced'])
  })

  it('can relax every filter and sort alphabetically', () => {
    expect(filterModelCatalogue(models, { requireTools: false, minContext: 0, sortByPrice: false }).map((x) => x.id))
      .toEqual(['a/pricey', 'b/cheap', 'c/no-tools', 'd/short', 'e/unpriced'])
  })
})

describe('formatting', () => {
  it('shows per-1M prompt / completion prices', () => {
    expect(formatPricePerMillion(m('x', { promptPrice: 1.5e-7, completionPrice: 6e-7 }))).toBe('$0.150 / $0.600 per 1M')
    expect(formatPricePerMillion(m('x', { promptPrice: 3e-6, completionPrice: 1.5e-5 }))).toBe('$3.00 / $15.00 per 1M')
    expect(formatPricePerMillion(m('x', { promptPrice: 0, completionPrice: 0 }))).toBe('$0 / $0 per 1M')
    expect(formatPricePerMillion(m('x', { promptPrice: null }))).toBe('price n/a')
  })
  it('formats USD with sub-cent precision', () => {
    expect(formatUsd(0)).toBe('$0')
    expect(formatUsd(0.0042)).toBe('$0.0042')
    expect(formatUsd(0.184)).toBe('$0.18')
  })
})

describe('estimateRunCost (pre-flight range)', () => {
  const steps: AgentStep[] = [
    { id: '1.1', label: 'Research', stage: 'worker', role: 'Researcher', model: 'w', phase: 1 },
    { id: '1.2', label: 'Analyze', stage: 'worker', role: 'Analyzer', model: 'w', phase: 1 },
    { id: '2.1', label: 'Review', stage: 'worker', role: 'Reviewer', model: 'w', phase: 2 },
  ]
  const config: MultiAgentConfig = { ...DEFAULT_MULTI_AGENT_CONFIG, models: { orchestrator: 'o', worker: 'w', reflection: 'r', synthesizer: 's' } }
  const pricing = { w: { prompt: 1e-6, completion: 4e-6 }, r: { prompt: 1e-7, completion: 1e-7 }, s: { prompt: 2e-6, completion: 8e-6 } }

  it('returns a positive range with worst case above best case', () => {
    const est = estimateRunCost({ task: 'Analyze the repo', steps, config, pricing })
    expect(est.minUsd).toBeGreaterThan(0)
    expect(est.maxUsd).toBeGreaterThan(est.minUsd * 5)
    expect(est.unpricedModels).toEqual([])
  })

  it('grows with retries and agents', () => {
    const base = estimateRunCost({ task: 't', steps, config, pricing })
    const moreRetries = estimateRunCost({ task: 't', steps, config: { ...config, maxRetriesPerAgent: 4 }, pricing })
    const fewerAgents = estimateRunCost({ task: 't', steps: steps.slice(0, 1), config, pricing })
    expect(moreRetries.maxUsd).toBeGreaterThan(base.maxUsd)
    expect(moreRetries.minUsd).toBe(base.minUsd)
    expect(fewerAgents.maxUsd).toBeLessThan(base.maxUsd)
  })

  it('sizes a dependant\'s prompt from its dependencies only; pre-graph steps keep the phase rule', () => {
    const legacy = estimateRunCost({ task: 't', steps, config, pricing })
    const sameAsLegacy = estimateRunCost({ task: 't', steps: steps.map((s) => ({ ...s, dependsOn: s.phase === 2 ? ['1.1', '1.2'] : [] })), config, pricing })
    const narrower = estimateRunCost({ task: 't', steps: steps.map((s) => ({ ...s, dependsOn: s.phase === 2 ? ['1.1'] : [] })), config, pricing })
    expect(sameAsLegacy).toEqual(legacy)
    expect(narrower.minUsd).toBeLessThan(legacy.minUsd)
    expect(narrower.maxUsd).toBeLessThan(legacy.maxUsd)
  })

  it('lists models without a price instead of silently pricing them', () => {
    const est = estimateRunCost({ task: 't', steps, config, pricing: { w: pricing.w } })
    expect(est.unpricedModels).toEqual(['r', 's'])
  })
})

describe('sanitizeMultiAgentConfig', () => {
  it('fills defaults for missing input', () => {
    expect(sanitizeMultiAgentConfig(undefined)).toEqual(DEFAULT_MULTI_AGENT_CONFIG)
  })
  it('claimFormat keeps snippet or legacy, anything else falls back to snippet (spec A Phase 2)', () => {
    expect(sanitizeMultiAgentConfig({ claimFormat: 'legacy' }).claimFormat).toBe('legacy')
    expect(sanitizeMultiAgentConfig({ claimFormat: 'quotes' as never }).claimFormat).toBe('snippet')
    expect(sanitizeMultiAgentConfig({}).claimFormat).toBe('snippet')
  })
  it('dataCollection and the config-file role overrides are kept when well-formed (spec A Phase 8)', () => {
    expect(sanitizeMultiAgentConfig({}).dataCollection).toBe('allow')
    expect(sanitizeMultiAgentConfig({}).reasoningEffort).toBe('low')
    expect(sanitizeMultiAgentConfig({ dataCollection: 'deny' }).dataCollection).toBe('deny')
    const c = sanitizeMultiAgentConfig({
      maxTokensByRole: { worker: 9000, judge: 3.5, planner: 4 } as never,
      reasoningByRole: { planner: 'off', judge: 'extreme', worker: 'high' } as never,
      providerPrefs: { judge: { sort: 'latency' }, worker: 'fast' } as never,
    })
    expect(c.maxTokensByRole).toEqual({ worker: 9000 })
    expect(c.reasoningByRole).toEqual({ planner: 'off' })
    expect(c.providerPrefs).toEqual({ judge: { sort: 'latency' } })
    expect('maxTokensByRole' in sanitizeMultiAgentConfig({})).toBe(false)
  })
  it('models.escalation is kept trimmed when set and left out when blank (spec A Phase 5)', () => {
    const models = DEFAULT_MULTI_AGENT_CONFIG.models
    expect(sanitizeMultiAgentConfig({ models: { ...models, escalation: ' e/strong ' } }).models.escalation).toBe('e/strong')
    expect('escalation' in sanitizeMultiAgentConfig({ models: { ...models, escalation: '  ' } }).models).toBe(false)
  })
  it('judgeEvidenceMode keeps excerpts or full, anything else falls back to excerpts (spec A Phase 3)', () => {
    expect(sanitizeMultiAgentConfig({ judgeEvidenceMode: 'full' }).judgeEvidenceMode).toBe('full')
    expect(sanitizeMultiAgentConfig({ judgeEvidenceMode: 'all' as never }).judgeEvidenceMode).toBe('excerpts')
    expect(sanitizeMultiAgentConfig({}).judgeEvidenceMode).toBe('excerpts')
  })
  it('clamps every numeric field to the spec ranges', () => {
    const c = sanitizeMultiAgentConfig({
      maxAgents: 99, budgetCapUsd: -1, reflectionPassThreshold: 0, maxRetriesPerAgent: 12, hitlTimeoutMs: 5,
    } as Partial<MultiAgentConfig>)
    expect(c).toMatchObject({ maxAgents: 8, budgetCapUsd: 0.5, reflectionPassThreshold: 1, maxRetriesPerAgent: 5, hitlTimeoutMs: 10_000 })
  })
  it('accepts the four reasoning efforts and falls back to the default (low since spec A Phase 8) otherwise', () => {
    for (const effort of ['off', 'low', 'medium', 'high'] as const) expect(sanitizeMultiAgentConfig({ reasoningEffort: effort }).reasoningEffort).toBe(effort)
    expect(sanitizeMultiAgentConfig({ reasoningEffort: 'max' as never }).reasoningEffort).toBe('low')
  })

  it('rejects garbage types and trims model ids', () => {
    const c = sanitizeMultiAgentConfig({
      maxAgents: 'lots' as unknown as number, requirePermissions: 'yes' as unknown as boolean,
      models: { orchestrator: '  x/y  ', worker: 42 as unknown as string, reflection: '', synthesizer: 's' },
    })
    expect(c.maxAgents).toBe(4)
    expect(c.requirePermissions).toBe(true)
    expect(c.models).toEqual({ orchestrator: 'x/y', worker: '', reflection: '', synthesizer: 's' })
  })
})

describe('resolveRoleModels', () => {
  const models = { orchestrator: DEFAULT_MULTI_AGENT_CONFIG.models.orchestrator, worker: '', reflection: 'my/judge', synthesizer: 'gone/model' }
  it('labels default, saved, active (blank) and missing slots', () => {
    expect(resolveRoleModels(models, 'active/m', new Set([DEFAULT_MULTI_AGENT_CONFIG.models.orchestrator, 'my/judge']))).toEqual({
      orchestrator: { model: DEFAULT_MULTI_AGENT_CONFIG.models.orchestrator, source: 'default' },
      worker: { model: 'active/m', source: 'active' },
      reflection: { model: 'my/judge', source: 'saved' },
      synthesizer: { model: 'gone/model', source: 'missing' },
    })
  })
  it('uses configured ids unverified when the catalogue is unavailable', () => {
    expect(resolveRoleModels(models, 'active/m', null).synthesizer).toEqual({ model: 'gone/model', source: 'saved' })
  })
})

// specs/agent-shell-and-parity.md D10: with the shell offered the round limit defaults to 30 and may go to 100.
import { shellToolRounds } from '../multiAgentModels'

describe('shellToolRounds (D10)', () => {
  it('the default 12 becomes 30; another value is kept, at most 100; unlimited stays unlimited', () => {
    // H5 (specs/agent-harness-reliability.md 5.6): no "12 means 30" mapping; the saved value is used, 10..200, default 100.
    expect([shellToolRounds(12), shellToolRounds(undefined), shellToolRounds(20), shellToolRounds(150), shellToolRounds(500), shellToolRounds(null)]).toEqual([12, 100, 20, 150, 200, null])
  })
})

import { migrateMultiAgentRounds } from '../multiAgentModels'

describe('migrateMultiAgentRounds (H5): a saved 12 becomes the new default once; any other value stays', () => {
  it('12 → 100 with the marker, once', () => {
    expect(migrateMultiAgentRounds({ multiAgentConfig: { maxToolRounds: 12 } })).toEqual({ multiAgentConfig: { maxToolRounds: 100 }, multiAgentRoundsMigrated: true })
    expect(migrateMultiAgentRounds({ multiAgentConfig: { maxToolRounds: 12 }, multiAgentRoundsMigrated: true })).toBeNull()
  })
  it('other values and Unlimited are kept (only the marker is written)', () => {
    expect(migrateMultiAgentRounds({ multiAgentConfig: { maxToolRounds: 20 } })).toEqual({ multiAgentRoundsMigrated: true })
    expect(migrateMultiAgentRounds({ multiAgentConfig: { maxToolRounds: null } })).toEqual({ multiAgentRoundsMigrated: true })
    expect(migrateMultiAgentRounds({})).toEqual({ multiAgentRoundsMigrated: true })
  })
})
