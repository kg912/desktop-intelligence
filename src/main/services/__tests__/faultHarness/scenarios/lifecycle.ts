// §5.6 Context pressure, §5.7 user actions and lifecycle (main-process side; L07/L08 are renderer tests).
import type { ScenarioCase } from './run'
import { FAKE_TOOL, type TurnOutcome } from '../harness'
import { ALL_FLAVOURS as ALL, answer, c, r, fin, use, tc, toolTurn, DONE, HANG, http } from '../script'

const echo = { tools: { [FAKE_TOOL]: 'echo' as const } }
const big = (n: number) => 'Background paragraph about the topic. '.repeat(n)
const said = (o: TurnOutcome) => [...o.errors, o.end?.notice ?? ''].join(' ')

const overflowBody: Record<string, unknown> = {
  openrouter: { error: { message: "This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens.", code: 400 } },
  lmstudio: { error: 'The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length.' },
  ollama: { error: 'prompt too long; exceeded max context length by 1200 tokens' },
}

export const CONTEXT: ScenarioCase[] = [
  ...(['openrouter', 'lmstudio', 'ollama'] as const).map((f): ScenarioCase => ({
    id: 'C01', title: 'context length exceeded after two tool iterations', providers: [f], setup: echo,
    requests: [toolTurn(FAKE_TOOL, { q: 'a' }), toolTurn(FAKE_TOOL, { q: 'b' }, 'call_2'), { steps: [], end: http(400, overflowBody[f]) }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.end?.endReason === 'context' && /context/i.test(said(o)) ? [] : [`not recognised as context overflow (endReason ${o.end?.endReason})`]),
  })),
  {
    id: 'C02', title: 'two large answers, a long tool chain, unlimited output, third turn', providers: ALL,
    setup: {
      ...echo,
      settings: { unlimitedOutputTokens: true },
      history: [
        { role: 'user', content: 'First question' }, { role: 'assistant', content: big(400) },
        { role: 'user', content: 'Second question' }, { role: 'assistant', content: big(400) },
      ],
    },
    requests: [...Array.from({ length: 6 }, (_, i) => toolTurn(FAKE_TOOL, { q: `n${i}` }, `call_${i}`)), answer('Third answer.')],
    expect: 'COMPLETE',
  },
  {
    id: 'C03', title: 'backend silently truncates the prompt', providers: ALL,
    setup: { history: [{ role: 'user', content: 'Earlier' }, { role: 'assistant', content: big(800) }] },
    requests: [{ steps: [c('Answer.'), fin('stop'), use({ prompt_tokens: 40, completion_tokens: 2 })], end: DONE }],
    expect: 'COMPLETE',
    check: (o) => (o.obs.some((e) => e.type === 'usage_mismatch') ? [] : ['prompt truncation not detected from usage']),
  },
  { id: 'C04-set', title: 'max_tokens set', providers: ALL, requests: [answer()], expect: 'COMPLETE' },
  { id: 'C04-unlimited', title: 'max_tokens absent when unlimited', providers: ALL, setup: { settings: { unlimitedOutputTokens: true } }, requests: [answer()], expect: 'COMPLETE' },
]

const stopIn = (id: string, title: string, steps: ScenarioCase['requests'][number]['steps'], at: number, extra: Partial<ScenarioCase> = {}): ScenarioCase => ({
  id, title, providers: ALL, requests: [{ steps, end: HANG }], actions: [{ at, user: 'stop' }], expect: 'STOPPED_BY_USER', ...extra,
})

export const LIFECYCLE: ScenarioCase[] = [
  stopIn('L01-first-byte', 'Stop before the first byte', [c('late', 60_000)], 1_000),
  stopIn('L01-reasoning', 'Stop mid-reasoning', [r('step one'), r(' step two', 60_000)], 1_000),
  stopIn('L01-answer', 'Stop mid-answer', [r('t'), c('Half an'), c(' answer', 60_000)], 1_000),
  stopIn('L01-args', 'Stop mid-tool-call arguments', [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":' }), tc(0, { args: '"a"}' }, 60_000)], 1_000, { setup: echo }),
  {
    id: 'L01-tool', title: 'Stop during tool execution', providers: ALL, setup: { tools: { [FAKE_TOOL]: 'slow' } },
    requests: [toolTurn(FAKE_TOOL, { q: 'a' }), answer()], actions: [{ at: 1_000, user: 'stop' }], expect: 'STOPPED_BY_USER',
  },
  {
    id: 'L01-between', title: 'Stop between iterations', providers: ALL, setup: echo,
    requests: [toolTurn(FAKE_TOOL, { q: 'a' }), { steps: [c('late', 60_000)], end: HANG }], actions: [{ at: 100, user: 'stop' }], expect: 'STOPPED_BY_USER',
  },
  stopIn('L02-double', 'double Stop', [c('Half an'), c(' answer', 60_000)], 1_000, { actions: [{ at: 1_000, user: 'stop' }, { at: 1_001, user: 'stop' }] }),
  { id: 'L02-after-end', title: 'Stop after the turn ended', providers: ALL, requests: [answer()], actions: [{ at: 60_000, user: 'stop' }], expect: 'COMPLETE' },
  {
    id: 'L06', title: 'send() throws after partial content (tool registry error)', providers: ALL,
    setup: { tools: { [FAKE_TOOL]: 'echo', fake__registry: 'registry' } },
    requests: [{ steps: [c('Partial text before the tool. '), tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"a"}' }), fin('tool_calls')], end: DONE }, answer()],
    expect: 'INCOMPLETE_SURFACED',
  },
]
