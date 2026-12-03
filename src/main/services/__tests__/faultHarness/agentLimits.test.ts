// H5, H6 (specs/agent-harness-reliability.md 5.6; A9 first half): the agent round limit is a setting, and at the limit,
// on no progress or at the spend cap the turn pauses with no extra request and no forced answer; Continue goes on.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, FAKE_TOOL, type Harness } from './harness'
import { c, use, type RequestScript } from './script'
import { CONTINUE_MESSAGE } from '../../../../shared/agentLimits'

const P = '/Users/you/project'
const FILES = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${P}/doc${i}.md`, `doc ${i}\n`]))
const read = (i: number, cost?: number): RequestScript => ({ steps: [
  { t: 5, toolCall: { index: 0, id: `call_${i}`, name: 'fs_read', args: JSON.stringify({ path: `${P}/doc${i}.md` }) } }, { t: 5, finish: 'tool_calls' },
  ...(cost !== undefined ? [use({ prompt_tokens: 10, completion_tokens: 5, cost })] : [])], end: { kind: 'done' } })
const answer = (text: string): RequestScript => ({ steps: [c(text, 5), { t: 5, finish: 'stop' }], end: { kind: 'done' } })
const reads = (n: number, cost?: number) => Array.from({ length: n }, (_, i) => read(i, cost))
const errorsOf = (o: { events: Array<{ channel: string }> }) => o.events.filter((e) => e.channel === 'chat:error')

describe('agent limits (single chat)', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('A9: limit 10 pauses after the 10th tool round with no 11th request; Continue finishes the work', async () => {
    const o = await h.runTurn({ id: 'H5-10', title: 'limit 10', providers: ['openrouter'], setup: { fs: FILES, settings: { agentMaxToolRounds: 10 } },
      requests: [...reads(12), answer('never')], expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(o.requests).toHaveLength(10)
    expect(o.end?.endReason).toBe('step_limit')
    expect(o.end?.notice).toBe('Paused after 10 tool rounds. Nothing was lost.')
    expect(errorsOf(o)).toHaveLength(0)
    expect(JSON.stringify(o.requests.map((r) => r.body))).not.toContain('Do NOT emit any tool calls')
    const transcript = (o.end as { transcript?: unknown[] }).transcript!
    const history = [{ role: 'user', content: 'read every doc' }, ...transcript.map((m) => ({ ...(m as object), fromTranscript: true })), { role: 'user', content: CONTINUE_MESSAGE }]
    const next = await h.runTurn({ id: 'H5-cont', title: 'continue', providers: ['openrouter'], setup: { fs: FILES, settings: { agentMaxToolRounds: 10 }, history: history as never },
      requests: [read(10), read(11), answer('All twelve docs read.')], expect: 'COMPLETE' }, 'openrouter')
    expect(next.answer).toContain('All twelve docs read.')
    expect((next.requests[0].body.messages as Array<{ role: string }>).filter((m) => m.role === 'tool')).toHaveLength(10)
  })

  it('the default for agent turns is 100, not 30', async () => {
    const o = await h.runTurn({ id: 'H5-def', title: 'default', providers: ['openrouter'], setup: { fs: FILES },
      requests: [...reads(35), answer('done')], expect: 'COMPLETE' }, 'openrouter')
    expect(o.requests).toHaveLength(36)
  })

  it('Unlimited (null) is not capped by a round count', async () => {
    const o = await h.runTurn({ id: 'H5-inf', title: 'unlimited', providers: ['openrouter'], setup: { fs: FILES, settings: { agentMaxToolRounds: null } },
      requests: [...reads(45), answer('done')], expect: 'COMPLETE' }, 'openrouter')
    expect(o.requests).toHaveLength(46)
  })

  it('the spend cap pauses on reported OpenRouter cost, before the next request', async () => {
    const o = await h.runTurn({ id: 'H5-usd', title: 'spend cap', providers: ['openrouter'], setup: { fs: FILES, settings: { agentTurnBudgetUsd: 0.5 } },
      requests: [...reads(6, 0.2), answer('never')], expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(o.requests).toHaveLength(3)
    expect(o.end?.endReason).toBe('spend_cap')
    expect(o.end?.notice).toBe('Paused: this turn reached its $0.50 spend cap.')
  })

  it('a tools-off turn keeps 30 and its forced answer, worded for tool results', async () => {
    const tool = (i: number): RequestScript => ({ steps: [{ t: 5, toolCall: { index: 0, id: `m_${i}`, name: FAKE_TOOL, args: JSON.stringify({ q: i }) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' } })
    const o = await h.runTurn({ id: 'H5-off', title: 'tools off', providers: ['openrouter'], setup: { tools: { [FAKE_TOOL]: 'echo' } },
      requests: [...Array.from({ length: 30 }, (_, i) => tool(i)), answer('final')], expect: 'COMPLETE' }, 'openrouter')
    const last = JSON.stringify(o.requests.at(-1)!.body)
    expect(last).toContain('using only the tool results already provided above')
    expect(o.end?.endReason).toBe('step_limit')
  })
})
