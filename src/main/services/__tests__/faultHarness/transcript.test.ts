// H2 (specs/agent-harness-reliability.md 5.2; F6, A3): an agent turn ends with a transcript of every call it made (real
// arguments, the exact result text) and its final text; replayed on the next turn without the legacy rewrites.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, type Harness } from './harness'
import { c, type RequestScript, type Scenario } from './script'

const P = '/Users/you/project'
const FILES = { [`${P}/README.md`]: 'README text\n' + 'readme line\n'.repeat(30), [`${P}/FEATURES.md`]: 'FEATURES text\n' }
const LONG = 'The README was read and the features file too; here is a long final answer that goes past one hundred and fifty characters for sure.'
const readCall = (i: number, path: string): RequestScript => ({ steps: [{ t: 5, toolCall: { index: 0, id: `call_${i}`, name: 'fs_read', args: JSON.stringify({ path }) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' } })
const answer = (text: string): RequestScript => ({ steps: [c(text, 5), { t: 5, finish: 'stop' }], end: { kind: 'done' } })

type T = { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>; tool_call_id?: string }
const transcriptOf = (o: { end?: unknown }) => (o.end as { transcript?: T[] } | undefined)?.transcript

describe('single-chat transcript', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  const turn1: Scenario = {
    id: 'H2-1', title: 'two reads then an answer', providers: ['openrouter'], setup: { fs: FILES },
    requests: [readCall(1, `${P}/README.md`), readCall(2, `${P}/FEATURES.md`), answer(LONG)], expect: 'COMPLETE',
  }

  it('the stream end carries every call with real arguments, the results as sent and the final text', async () => {
    const o = await h.runTurn(turn1, 'openrouter')
    const t = transcriptOf(o)!
    expect(t.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant', 'tool', 'assistant'])
    expect(t[0].tool_calls![0].function).toEqual({ name: 'fs_read', arguments: JSON.stringify({ path: `${P}/README.md` }) })
    expect(t[1]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: FILES[`${P}/README.md`] })
    expect(t[3].content).toBe(FILES[`${P}/FEATURES.md`])
    expect(t[4]).toEqual({ role: 'assistant', content: LONG })
    // What was sent is what is kept: the second request's tool result is the transcript's.
    const sent = (o.requests[1].body.messages as T[]).filter((m) => m.role === 'tool')
    expect(sent[0].content).toBe(t[1].content)
  })

  it('A3: the next turn sends every earlier call with its real arguments and full results', async () => {
    const first = await h.runTurn(turn1, 'openrouter')
    const history = [{ role: 'user', content: 'update the docs' }, ...transcriptOf(first)!.map((m) => ({ ...m, fromTranscript: true }))]
    const o = await h.runTurn({ id: 'H2-2', title: 'second turn', providers: ['openrouter'], setup: { fs: FILES, history: history as never },
      requests: [answer('ok')], expect: 'COMPLETE' }, 'openrouter')
    const msgs = o.requests[0].body.messages as T[]
    const calls = msgs.flatMap((m) => m.tool_calls ?? []).map((x) => x.function)
    expect(calls).toEqual([
      { name: 'fs_read', arguments: JSON.stringify({ path: `${P}/README.md` }) },
      { name: 'fs_read', arguments: JSON.stringify({ path: `${P}/FEATURES.md` }) },
    ])
    expect(msgs.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual([FILES[`${P}/README.md`], FILES[`${P}/FEATURES.md`]])
    expect(msgs.some((m) => m.content === LONG)).toBe(true) // no 150-character cut
    expect(JSON.stringify(o.requests[0].body)).not.toContain('fromTranscript')
  })

  it('a stopped turn still carries what ran, with a result for every call', async () => {
    const o = await h.runTurn({
      id: 'H2-stop', title: 'stop while the second call streams', providers: ['openrouter'], setup: { fs: FILES },
      requests: [
        { steps: [{ t: 5, toolCall: { index: 0, id: 'call_1', name: 'fs_read', args: JSON.stringify({ path: `${P}/README.md` }) } },
          { t: 5, toolCall: { index: 1, id: 'call_2', name: 'fs_read', args: JSON.stringify({ path: `${P}/FEATURES.md` }) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' } },
        { steps: [c('partial', 5)], end: { kind: 'hang' } },
      ],
      actions: [{ at: 2_000, user: 'stop' }], expect: 'STOPPED_BY_USER',
    }, 'openrouter')
    const t = transcriptOf(o)!
    const ids = t.flatMap((m) => m.tool_calls ?? []).map((x) => x.id)
    expect(ids).toEqual(['call_1', 'call_2'])
    expect(ids.every((id) => t.some((m) => m.role === 'tool' && m.tool_call_id === id))).toBe(true)
  })

  it('a turn without file or shell tools carries no transcript (today\'s behaviour)', async () => {
    const o = await h.runTurn({ id: 'H2-off', title: 'off', providers: ['openrouter'], requests: [answer('hi')], expect: 'COMPLETE' }, 'openrouter')
    expect(transcriptOf(o)).toBeUndefined()
  })

  it('OpenRouter with a saved 32,768 context length: history is budgeted against the catalogue window', async () => {
    const big = 'earlier words '.repeat(14_000) // ~49,000 tokens, over a 32,768 budget, under 131,072
    const o = await h.runTurn({ id: 'H2-budget', title: 'budget', providers: ['openrouter'],
      setup: { settings: { contextLength: 32768 }, history: [{ role: 'user', content: 'first' }, { role: 'assistant', content: big }] },
      requests: [answer('ok')], expect: 'COMPLETE' }, 'openrouter')
    const msgs = o.requests[0].body.messages as T[]
    expect(msgs.some((m) => m.content === big.trim())).toBe(true)
  })
})
