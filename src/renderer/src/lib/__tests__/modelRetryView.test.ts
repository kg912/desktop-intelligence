// H4 (specs/agent-harness-reliability.md 5.3): a model_retry event clears the failed try's partial text from the card.
import { describe, it, expect } from 'vitest'
import { applyAgentEvent, emptyRunView } from '../multiAgentRunState'
import { isAgentEvent } from '../../../../shared/agentEvents'
import type { AgentEvent } from '../../../../shared/types'

let seq = 0
const ev = (e: Record<string, unknown>): AgentEvent => ({ runId: 'r', seq: ++seq, ts: 1_000 * seq, ...e }) as AgentEvent
const steps = [{ id: '1.2', label: 'Install docs', stage: 'worker', role: 'Docs', model: 'w', phase: 1 }]
const RETRY = { type: 'model_retry', agentId: '1.2', role: 'worker', attempt: 0, toolRound: 1, try: 1, reason: 'OpenRouter error: upstream idle timeout', chargedUsd: 0.0012 }

describe('model_retry', () => {
  it('is a known, valid event', () => {
    expect(isAgentEvent(ev(RETRY))).toBe(true)
  })

  it('drops the failed try\'s streamed text, keeps earlier rounds, and counts the retry', () => {
    let v = applyAgentEvent(emptyRunView('r'), ev({ type: 'orchestrator_plan', steps }))
    v = applyAgentEvent(v, ev({ type: 'agent_start', agentId: '1.2', role: 'Docs', model: 'w', attempt: 0 }))
    v = applyAgentEvent(v, ev({ type: 'agent_token', agentId: '1.2', attempt: 0, token: 'Reading the file. ' }))
    v = applyAgentEvent(v, ev({ type: 'tool_start', agentId: '1.2', attempt: 0, callId: 'c1', tool: 'fs_read', server: 'builtin', argsPreview: '{}' }))
    v = applyAgentEvent(v, ev({ type: 'tool_done', agentId: '1.2', attempt: 0, callId: 'c1', ok: true, durationMs: 1, resultPreview: 'x', resultChars: 1 }))
    v = applyAgentEvent(v, ev({ type: 'agent_reasoning', agentId: '1.2', attempt: 0, token: 'half a thought' }))
    v = applyAgentEvent(v, ev({ type: 'agent_token', agentId: '1.2', attempt: 0, token: 'Half an ans' }))
    v = applyAgentEvent(v, ev(RETRY))
    const a = v.agents['1.2']
    expect(a.liveText).toBe('Reading the file. ')
    expect(a.timeline.map((t) => t.kind)).toEqual(['output', 'tool'])
    expect(a.modelRetries).toEqual({ count: 1, lastReason: 'OpenRouter error: upstream idle timeout' })
  })

  it('a synthesizer retry clears the partial synthesis', () => {
    let v = applyAgentEvent(emptyRunView('r'), ev({ type: 'synthesis_start' }))
    v = applyAgentEvent(v, ev({ type: 'synthesis_token', token: 'Partial summ' }))
    v = applyAgentEvent(v, ev({ ...RETRY, agentId: 'synthesis', role: 'synthesizer' }))
    expect(v.synthesis).toBe('')
  })
})
