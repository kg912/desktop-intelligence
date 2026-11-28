// §5.4 Reasoning and content shape, §5.5 usage and accounting.
import type { ScenarioCase } from './run'
import { FAKE_TOOL, type TurnOutcome } from '../harness'
import { ALL_FLAVOURS as ALL, answer, c, r, fin, use, tc, DONE, EOF, HANG, http, type RequestScript } from '../script'

const echo = { tools: { [FAKE_TOOL]: 'echo' as const } }
const chunkIndex = (o: TurnOutcome, needle: string) => o.events.findIndex((e) => e.channel === 'chat:streamChunk' && String(e.data).includes(needle))
const toolStartIndex = (o: TurnOutcome) => o.events.findIndex((e) => e.channel === 'chat:streamToolStart')
const CODE = '```js\nfunction f() {\n  if (a) {\n    if (b) {\n      g()\n    }\n  }\n}\n}\n}\n```\n| a | b |\n|---|---|\n| 1 | 1 |\n| 1 | 1 |\n| 1 | 1 |\n| 1 | 1 |\n\n- item\n- item\n- item\n- item\n\nEND'

export const REASONING: ScenarioCase[] = [
  {
    id: 'R01', title: 'reasoning in every wire variant renders the same', providers: ALL,
    requests: [{ steps: [r('Reasoning here.'), c('Answer here.'), fin('stop')], end: DONE }], expect: 'COMPLETE',
    check: (o) => (o.text === '<think>Reasoning here.</think>Answer here.' ? [] : [`rendered ${JSON.stringify(o.text)}`]),
  },
  {
    id: 'R02', title: '<think> opens and never closes, then EOF', providers: ALL,
    requests: [{ steps: [r('Unclosed reasoning')], end: EOF }], expect: 'INCOMPLETE_SURFACED',
    check: (o) => [...(o.text.includes('Unclosed reasoning') ? [] : ['reasoning not kept']), ...(o.answer.trim() ? ['an answer was invented'] : [])],
  },
  { id: 'R03', title: '<think> opens, closes, then answer', providers: ALL, requests: [{ steps: [r('Plan.'), c('Answer.'), fin('stop')], end: DONE }], expect: 'COMPLETE' },
  {
    id: 'R04', title: 'reasoning interleaved with tool calls across iterations', providers: ALL, setup: echo,
    requests: [
      { steps: [r('plan A'), tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"a"}' }), fin('tool_calls')], end: DONE },
      { steps: [r('plan B'), c('Done.'), fin('stop')], end: DONE },
    ],
    expect: 'COMPLETE',
    check: (o) => {
      const a = chunkIndex(o, 'plan A'), t = toolStartIndex(o), b = chunkIndex(o, 'plan B')
      return a !== -1 && t > a && b > t ? [] : [`order: planA=${a} toolStart=${t} planB=${b}`]
    },
  },
  {
    id: 'R05', title: 'EOS tokens leak into content and tool args', providers: ALL, setup: echo,
    requests: [
      { steps: [c('Checking<|im_end|>'), tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"a<|endoftext|>"}' }), fin('tool_calls')], end: DONE },
      answer('Hello<|im_end|> world<|endoftext|>.'),
    ],
    expect: 'COMPLETE',
    check: (o) => {
      const shown = o.text + o.events.filter((e) => e.channel.startsWith('chat:streamTool')).map((e) => JSON.stringify(e.data)).join('')
      return /<\|(im_end|endoftext)\|>/.test(shown) ? ['EOS token shown to the user'] : []
    },
  },
  {
    id: 'R06', title: 'legitimate repeated structure is not cut', providers: ALL,
    requests: [{ steps: [...CODE.match(/[\s\S]{1,12}/g)!.map((p) => c(p)), fin('stop')], end: DONE }], expect: 'COMPLETE',
    check: (o) => (o.text.endsWith('END') ? [] : ['repeated structure was cut by the repetition detector']),
  },
  {
    id: 'R07', title: 'genuine degenerate loop', providers: ALL,
    requests: [{ steps: Array.from({ length: 40 }, () => c('I hope this helps!\n', 50)), end: HANG }], expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.end?.notice ? [] : ['loop cut without a notice']),
  },
  {
    id: 'R08', title: 'very long reasoning with a live stream', providers: ALL,
    requests: [{ steps: [...Array.from({ length: 90 }, () => r('x'.repeat(2_000), 10_000)), c('Answer after long thought.'), fin('stop')], end: DONE }],
    expect: 'COMPLETE',
  },
]

const usageTurn = (i: number): RequestScript => ({
  steps: [tc(0, { id: `call_${i}`, name: FAKE_TOOL, args: JSON.stringify({ q: `n${i}` }) }), fin('tool_calls'), use({ prompt_tokens: 1000 + i * 100, completion_tokens: 10 })],
  end: DONE,
})

export const USAGE: ScenarioCase[] = [
  {
    id: 'U01', title: 'usage absent for the whole turn', providers: ALL, requests: [answer()], expect: 'COMPLETE',
    check: (o) => (o.end?.usageEstimated === true && (o.end.promptTokens ?? 0) > 0 ? [] : ['fallback estimate not marked as an estimate']),
  },
  {
    id: 'U02', title: 'usage only on the final chunk with empty choices', providers: ALL,
    requests: [{ steps: [c('Ans.'), fin('stop'), use({ prompt_tokens: 120, completion_tokens: 5 })], end: DONE }], expect: 'COMPLETE',
    check: (o) => (o.end?.promptTokens === 120 && o.end.totalTokens === 5 && !o.end.usageEstimated ? [] : [`usage ${JSON.stringify(o.end)}`]),
  },
  {
    id: 'U03', title: 'usage once per request across 12 requests', providers: ALL, setup: echo,
    requests: [...Array.from({ length: 11 }, (_, i) => usageTurn(i)), { steps: [c('Done.'), fin('stop'), use({ prompt_tokens: 2200, completion_tokens: 20 })], end: DONE }],
    expect: 'COMPLETE', // I9 is checked generically: promptTokens 2200, totalTokens 11×10+20
  },
  {
    id: 'U04-completion-only', title: 'usage with completion_tokens only', providers: ALL,
    requests: [{ steps: [c('Ans.'), fin('stop'), use({ completion_tokens: 9 })], end: DONE }], expect: 'COMPLETE',
    check: (o) => (o.end?.totalTokens === 9 && Number.isFinite(o.end.promptTokens) && (o.end.promptTokens ?? 0) > 0 ? [] : [`usage ${JSON.stringify(o.end)}`]),
  },
  {
    id: 'U04-prompt-only', title: 'usage with prompt_tokens only', providers: ALL,
    requests: [{ steps: [c('A longer answer with several tokens.'), fin('stop'), use({ prompt_tokens: 50 })], end: DONE }], expect: 'COMPLETE',
    check: (o) => (o.end?.promptTokens === 50 && (o.end.totalTokens ?? 0) > 0 ? [] : [`usage ${JSON.stringify(o.end)}`]),
  },
  {
    id: 'U05', title: 'tokens per second over a turn with a long tool wait', providers: ALL, setup: { tools: { [FAKE_TOOL]: 'slow' } },
    requests: [
      { steps: [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"a"}' }), fin('tool_calls'), use({ prompt_tokens: 100, completion_tokens: 10 })], end: DONE },
      { steps: [...Array.from({ length: 10 }, () => c('word ', 100)), fin('stop'), use({ prompt_tokens: 200, completion_tokens: 50 })], end: DONE },
    ],
    expect: 'COMPLETE',
    // 60 tokens over about 1 s of generation; dividing by the ~6 s turn would give ~10.
    check: (o) => ((o.end?.tokensPerSec ?? 0) >= 25 ? [] : [`tokensPerSec ${o.end?.tokensPerSec} uses turn wall time`]),
  },
  {
    id: 'U06', title: 'stream_options.include_usage rejected with HTTP 400', providers: ['openrouter', 'mtplx', 'nvidia'],
    requests: [{ steps: [], end: http(400, { error: { message: 'Unrecognized request argument supplied: stream_options' } }) }, answer()],
    expect: 'COMPLETE',
    check: (o) => (o.requests.length === 2 && 'stream_options' in o.requests[0].body && !('stream_options' in o.requests[1].body) ? [] : ['not retried once without stream_options']),
  },
]
