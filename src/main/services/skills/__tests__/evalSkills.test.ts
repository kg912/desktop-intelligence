// SKILLS_SPEC_V2 §11 Phase 4: the evaluation harness (scripts/eval-skills.ts) — prompt assembly per arm, the tool loop
// against a fake model, the SSE parser and the §10 measures. No network.
import { describe, it, expect } from 'vitest'
import {
  APPENDIX_A, appTools, initialMessages, parseSse, runPrompt, summarise, systemPrompt, table, type Send, type Step,
} from '../../../../../scripts/eval-skills'
import { BASE_SYSTEM_PROMPT, CORE_SYSTEM_PROMPT, SKILLS_INDEX_HEADER } from '../../SystemPromptService'

const step = (over: Partial<Step> = {}): Step => ({ content: '', toolCalls: [], ttftMs: 100, totalMs: 200, ...over })
const load = (name: string, id = 'c1'): Step => step({ toolCalls: [{ id, name: 'load_skill', args: JSON.stringify({ name }) }] })
/** A fake model that plays the given steps in order, recording what it was sent. */
function fake(steps: Step[]): Send & { seen: Array<Array<{ role: string; content: string | null }>> } {
  const seen: Array<Array<{ role: string; content: string | null }>> = []
  const f: Send = async (messages) => { seen.push(messages.map((m) => ({ role: m.role, content: m.content }))); return steps.shift() ?? step({ content: 'done' }) }
  return Object.assign(f, { seen })
}

describe('eval-skills harness', () => {
  it('Arm B is CORE + all six built-ins in the index; Arm A is BASE with only skill-builder', () => {
    const b = systemPrompt('B')
    expect(b.startsWith(CORE_SYSTEM_PROMPT)).toBe(true)
    expect(b).toContain(SKILLS_INDEX_HEADER)
    for (const s of ['charts-echarts', 'charts-matplotlib', 'diagrams-mermaid', 'graphics-svg', 'skill-builder', 'stock-tools']) expect(b).toContain(`- ${s}: `)
    expect(b).toContain('Web search is currently disabled')
    const a = systemPrompt('A')
    expect(a.startsWith(BASE_SYSTEM_PROMPT)).toBe(true)
    expect(a).toContain('- skill-builder: ')
    expect(a).not.toContain('- charts-matplotlib: ')
  })

  it('offers the app tool schemas read from ChatService, plus load_skill', () => {
    expect(appTools().map((t) => t.function.name)).toEqual(['get_ticker_price', 'get_stock_chart', 'load_skill'])
  })

  it('a slash prompt gets the body before the user turn under Arm B, and stays plain text under Arm A', () => {
    const p = APPENDIX_A.find((x) => x.slash)!
    const b = initialMessages(p, 'B')
    expect(b.map((m) => m.role)).toEqual(['system', 'system', 'user'])
    expect(b[1].content).toContain('[Skill: charts-matplotlib]')
    expect(b[2].content).toBe('plot a sine wave')
    const a = initialMessages(p, 'A')
    expect(a.map((m) => m.role)).toEqual(['system', 'user'])
    expect(a[1].content).toBe('/charts-matplotlib plot a sine wave')
  })

  it('answers load_skill with the body, other tools with a refusal, and records the loads', async () => {
    const p = APPENDIX_A.find((x) => x.id === '9')!
    const send = fake([load('stock-tools'), step({ toolCalls: [{ id: 'c2', name: 'get_ticker_price', args: '{"symbol":"NVDA"}' }] }), step({ content: 'NVDA is up.' })])
    const r = await runPrompt(p, 'B', 0, send, 100)
    expect(r.loads).toEqual(['stock-tools'])
    expect(r.answer).toBe('NVDA is up.')
    expect(send.seen[1].at(-1)!.content).toContain('[Skill: stock-tools]')
    expect(send.seen[2].at(-1)!.content).toContain('not available in this evaluation')
  })

  it('a second load of the slash skill gets the "already loaded" note', async () => {
    const p = APPENDIX_A.find((x) => x.slash)!
    const send = fake([load('charts-matplotlib'), step({ content: 'ok' })])
    const r = await runPrompt(p, 'B', 0, send, 100)
    expect(r.loads).toEqual(['charts-matplotlib'])
    expect(send.seen[1].at(-1)!.content).toContain('already loaded this turn')
  })

  it('under Arm A a built-in in the base prompt is not loadable', async () => {
    const send = fake([load('charts-matplotlib'), step({ content: 'ok' })])
    await runPrompt(APPENDIX_A[0], 'A', 0, send, 100)
    expect(send.seen[1].at(-1)!.content).toContain('No skill named "charts-matplotlib"')
  })

  it('parses SSE content, tool-call deltas by index, and the first-delta time', () => {
    const chunks = [
      'data: {"choices":[{"delta":{"role":"assistant"}}]}',
      'data: {"choices":[{"delta":{"content":"Let me "}}]}\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","function":{"name":"load_","arguments":"{\\"na"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"skill","arguments":"me\\":\\"a\\"}"}}]}}]}\ndata: [DONE]',
    ]
    const s = parseSse(chunks, 1000, [1050, 1100, 1300])
    expect(s.ttftMs).toBe(100)
    expect(s.content).toBe('Let me ')
    expect(s.toolCalls).toEqual([{ id: 'x', name: 'load_skill', args: '{"name":"a"}' }])
    expect(s.totalMs).toBe(300)
  })

  it('summarises load rate as the median over runs, needless loads, slash second loads and errors', () => {
    const ps = APPENDIX_A.filter((p) => ['1', '5', '14', '15', '17'].includes(p.id))
    const res = (id: string, run: number, loads: string[], error?: string) => ({ promptId: id, run, loads, answer: '', ttftMs: 100 * (run + 1), steps: 1, ...(error ? { error } : {}) })
    const results = [
      res('1', 0, ['charts-matplotlib']), res('5', 0, ['charts-echarts']), res('14', 0, []), res('15', 0, []), res('17', 0, []),
      res('1', 1, []), res('5', 1, ['charts-echarts']), res('14', 1, ['stock-tools']), res('15', 1, []), res('17', 1, ['charts-matplotlib']),
      res('1', 2, ['charts-matplotlib']), res('5', 2, [], 'HTTP 500'), res('14', 2, []), res('15', 2, []), res('17', 2, []),
    ]
    const s = summarise(ps, results, 3)
    expect(s.loadRatePerRun).toEqual([1, 0.5, 1])
    expect(s.loadRateMedian).toBe(1)
    expect(s.needlessPerRun).toEqual([0, 0.5, 0])
    expect(s.needlessRate).toBeCloseTo(1 / 6)
    expect(s.slashSecondLoads).toBe(1)
    expect(s.errors).toBe(1)
    const md = table({ provider: 'openrouter', model: 'm', arm: 'B', runs: 3, date: '2026-01-01' }, ps, results)
    expect(md).toContain('Load rate (median of runs): **100%**')
    expect(md).toContain('gate ≤ 1 in 6: pass')
    expect(md).toContain('error (HTTP 500)')
  })
})
