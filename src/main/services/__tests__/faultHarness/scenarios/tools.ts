// §5.3 Tool calls.
import type { ScenarioCase } from './run'
import type { TurnOutcome } from '../harness'
import { FAKE_TOOL } from '../harness'
import { ALL_FLAVOURS as ALL, SSE_FLAVOURS as SSE, answer, c, r, fin, tc, raw, toolTurn, DONE, EOF, type RequestScript } from '../script'

const echo = { tools: { [FAKE_TOOL]: 'echo' as const } }
/** Tool messages the loop sent back to the model in request `i`. */
const toolMsgs = (o: TurnOutcome, i: number) =>
  ((o.requests[i]?.body.messages ?? []) as Array<{ role: string; content: unknown }>).filter((m) => m.role === 'tool').map((m) => String(m.content))
const executedQs = (o: TurnOutcome) => o.toolCalls.map((t) => t.args.q)
const FB = '｜'
const dsml = (q: string) => `<${FB}DSML${FB}tool_calls>\n<${FB}DSML${FB}invoke name="${FAKE_TOOL}">\n<${FB}DSML${FB}parameter name="q" string="true">${q}</${FB}DSML${FB}parameter>\n</${FB}DSML${FB}invoke>\n</${FB}DSML${FB}tool_calls>`
const glm = (q: string) => `<tool_call>${FAKE_TOOL}<arg_key>q</arg_key><arg_value>${q}</arg_value></tool_call>`
const xml = (q: string) => `<tool_call>\n<function=${FAKE_TOOL}>\n<parameter=q>\n${q}\n</parameter>\n</function>\n</tool_call>`
const textTurn = (text: string, end = DONE): RequestScript => ({ steps: [c(text), fin('stop')], end })
const onceWith = (q: string) => (o: TurnOutcome) => (JSON.stringify(executedQs(o)) === JSON.stringify([q]) ? [] : [`executed ${JSON.stringify(executedQs(o))}`])

export const TOOLS: ScenarioCase[] = [
  {
    id: 'T01', title: 'arguments and name split across many chunks', providers: SSE, setup: echo,
    requests: [{
      steps: [tc(0, { id: 'call_1', name: 'fake_' }), tc(0, { name: '_echo' }), ...['{"q"', ':"hel', 'lo wo', 'rld"', '}'].map((a) => tc(0, { args: a })), fin('tool_calls')],
      end: DONE,
    }, answer()],
    expect: 'COMPLETE', check: onceWith('hello world'),
  },
  {
    id: 'T02', title: 'two parallel calls, index gap, id only on first delta', providers: ALL, setup: echo,
    requests: [{
      steps: [tc(0, { id: 'call_a', name: FAKE_TOOL, args: '{"q":' }), tc(2, { id: 'call_b', name: FAKE_TOOL, args: '{"q":"b"}' }), tc(0, { args: '"a"}' }), fin('tool_calls')],
      end: DONE,
    }, answer()],
    expect: 'COMPLETE',
    check: (o) => (JSON.stringify(executedQs(o).sort()) === '["a","b"]' ? [] : [`executed ${JSON.stringify(executedQs(o))}`]),
  },
  {
    id: 'T03', title: 'empty tool_calls arrays on every frame', providers: ['lmstudio', 'lmstudio-think'], setup: echo,
    requests: [{
      steps: [raw('data: {"choices":[{"index":0,"delta":{"content":"Let me look.","tool_calls":[]}}]}\n\n'), tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"a"}' }), raw('data: {"choices":[{"index":0,"delta":{"tool_calls":[]},"finish_reason":"tool_calls"}]}\n\n')],
      end: DONE,
    }, answer()],
    expect: 'COMPLETE', check: onceWith('a'),
  },
  {
    id: 'T04-invalid', title: 'tool arguments are invalid JSON', providers: SSE, setup: echo,
    requests: [{ steps: [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q": oops' }), fin('tool_calls')], end: DONE }, answer()],
    expect: 'COMPLETE',
    check: (o) => [
      ...(o.toolCalls.length === 0 ? [] : ['executed with unparseable arguments']),
      ...(toolMsgs(o, 1).some((m) => /JSON|argument/i.test(m)) ? [] : ['the model was not told its arguments were invalid']),
    ],
  },
  {
    id: 'T04-empty', title: 'tool arguments empty', providers: SSE, setup: echo,
    requests: [{ steps: [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '' }), fin('tool_calls')], end: DONE }, answer()],
    expect: 'COMPLETE', check: (o) => (o.toolCalls.length === 1 ? [] : ['empty arguments not treated as {}']),
  },
  {
    id: 'T04-eof', title: 'tool arguments truncated by EOF', providers: SSE, setup: echo,
    requests: [{ steps: [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"tru' })], end: EOF }],
    expect: 'INCOMPLETE_SURFACED', check: (o) => (o.toolCalls.length ? ['a truncated tool call was executed'] : []),
  },
  {
    id: 'T05', title: 'unknown tool name', providers: ALL, setup: echo,
    requests: [toolTurn('nonexistent_tool', { q: 'a' }), answer()], expect: 'COMPLETE',
    check: (o) => (toolMsgs(o, 1).some((m) => m.includes(FAKE_TOOL)) ? [] : ['error result does not name the valid tools']),
  },
  {
    id: 'T05-repeat', title: 'unknown tool name on every request', providers: ALL, setup: echo, repeatLast: true,
    requests: [toolTurn('nonexistent_tool', { q: 'a' })], expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.requests.length <= 4 ? [] : [`${o.requests.length} requests`]),
  },
  ...(['throw', 'timeout', 'deny'] as const).map((b): ScenarioCase => ({
    id: `T06-${b}`, title: `tool ${b === 'throw' ? 'throws' : b === 'timeout' ? 'times out' : 'is denied'}`, providers: ALL,
    setup: { tools: { [FAKE_TOOL]: b } },
    requests: [toolTurn(FAKE_TOOL, { q: 'a' }), answer()], expect: 'COMPLETE',
    check: (o) => (toolMsgs(o, 1).some((m) => /fail|timed out|denied/i.test(m)) ? [] : ['failure not returned to the model']),
  })),
  ...(['openrouter', 'lmstudio', 'ollama'] as const).map((f): ScenarioCase => ({
    id: 'T07', title: 'very large tool result', providers: [f], setup: { tools: { [FAKE_TOOL]: 'huge' } },
    requests: [toolTurn(FAKE_TOOL, { q: 'a' }), answer()], expect: 'COMPLETE',
    check: (o) => {
      const len = toolMsgs(o, 1)[0]?.length ?? 0
      return f === 'lmstudio' ? (len >= 200_000 ? [] : [`local result cut to ${len}`]) : (len < 200_000 ? [] : ['cloud result not truncated'])
    },
  })),
  {
    id: 'T08', title: 'same tool with identical arguments on every request', providers: ALL, setup: echo, repeatLast: true,
    requests: [toolTurn(FAKE_TOOL, { q: 'same' })], expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.toolCalls.length <= 3 ? [] : [`${o.toolCalls.length} identical executions`]),
  },
  {
    id: 'T09', title: 'a tool call on every request, without end', providers: ALL, setup: echo,
    requests: Array.from({ length: 60 }, (_, i) => toolTurn(FAKE_TOOL, { q: `step ${i}` }, `call_${i}`)),
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (/step|limit|cap/i.test([...o.errors, o.end?.notice ?? ''].join(' ')) && o.end?.endReason === 'step_limit' ? [] : [`no step-cap notice (endReason ${o.end?.endReason})`]),
  },
  {
    id: 'T10', title: '12 sequential calls interleaved with reasoning', providers: ALL, setup: echo,
    requests: [
      ...Array.from({ length: 12 }, (_, i): RequestScript => ({ steps: [r(`thinking ${i}`), tc(0, { id: `call_${i}`, name: FAKE_TOOL, args: JSON.stringify({ q: `n${i}` }) }), fin('tool_calls')], end: DONE })),
      answer(),
    ],
    expect: 'COMPLETE',
    check: (o) => {
      const sizes = o.requests.map((q) => ((q.body.messages as unknown[]) ?? []).length)
      return [
        ...(o.toolCalls.length === 12 ? [] : [`${o.toolCalls.length} executions`]),
        ...(sizes.every((n, i) => i === 0 || n === sizes[i - 1] + 2) ? [] : [`request growth ${sizes.join(',')}`]),
      ]
    },
  },
  {
    id: 'T11', title: 'tool-call JSON inside reasoning', providers: ALL, setup: echo,
    requests: [{ steps: [r(`I could call <tool_call>{"name":"${FAKE_TOOL}","arguments":{"q":"x"}}</tool_call> but I will not.`), c('Final answer without tools.'), fin('stop')], end: DONE }],
    expect: 'COMPLETE',
    check: (o) => [...(o.toolCalls.length ? ['text inside reasoning was executed (I7)'] : []), ...(o.requests.length === 1 ? [] : ['reasoning text aborted the stream (I7)'])],
  },
  ...([['xml', xml], ['glm', glm], ['dsml', dsml]] as const).map(([fmt, enc]): ScenarioCase => ({
    id: `T12-${fmt}`, title: `complete ${fmt} text tool call`, providers: ['openrouter', 'lmstudio'], setup: echo,
    requests: [textTurn(enc('a')), answer()], expect: 'COMPLETE', check: onceWith('a'),
  })),
  {
    id: 'T12-truncated', title: 'text tool call truncated mid-tag', providers: ['openrouter', 'lmstudio'], setup: echo,
    requests: [{ steps: [c(`<tool_call>\n<function=${FAKE_TOOL}>\n<parameter=q`)], end: EOF }], expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.toolCalls.length ? ['a truncated text call was executed'] : []),
  },
  {
    id: 'T12-duplicated', title: 'the same text tool call twice in one reply', providers: ['openrouter', 'lmstudio'], setup: echo,
    requests: [textTurn(glm('a') + glm('a')), answer()], expect: 'COMPLETE', check: onceWith('a'),
  },
  {
    id: 'T12-after-content', title: 'text tool call after normal content', providers: ['openrouter', 'lmstudio'], setup: echo,
    requests: [textTurn('Let me look that up. ' + xml('a')), answer()], expect: 'COMPLETE', check: onceWith('a'),
  },
  {
    id: 'T13', title: 'tool-call-looking text in the forced final answer', providers: ALL, setup: { ...echo, settings: { maxSearchLoops: 0 } },
    requests: [textTurn(`Here is how the format looks: <tool_call>{"name":"${FAKE_TOOL}","arguments":{"q":"x"}}</tool_call> END_OF_ANSWER`)],
    expect: 'COMPLETE',
    check: (o) => (o.text.includes('END_OF_ANSWER') ? [] : ['the final answer was cut at the tool-call text']),
  },
  {
    id: 'T14', title: 'load_tools mid-turn', providers: ALL,
    setup: { tools: { [FAKE_TOOL]: 'echo', fake__other: 'echo' }, settings: { mcpToolDeferral: 'on' } },
    requests: [toolTurn('load_tools', { names: [FAKE_TOOL] }), toolTurn(FAKE_TOOL, { q: 'a' }, 'call_2'), answer()],
    expect: 'COMPLETE',
    check: (o) => {
      const names = (i: number) => ((o.requests[i]?.body.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name)
      return [
        ...(names(0).includes(FAKE_TOOL) ? ['offered before load_tools'] : []),
        ...(names(1).includes(FAKE_TOOL) ? [] : ['not offered after load_tools']),
        ...(names(1).includes('fake__other') ? ['an unrequested tool was offered'] : []),
        ...(o.toolCalls.length === 1 ? [] : [`${o.toolCalls.length} executions`]),
      ]
    },
  },
]
