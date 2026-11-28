// §5.1 Transport and stream termination, §5.2 finish reasons.
import type { ScenarioCase } from './run'
import { ALL_FLAVOURS as ALL, SSE_FLAVOURS as SSE, answer, c, r, fin, use, err, ka, raw, tc, toolTurn, DONE, EOF, RESET, HANG, http } from '../script'
import { FAKE_TOOL } from '../harness'

const said = (o: { errors: string[]; end?: { notice?: string } }) => [...o.errors, o.end?.notice ?? ''].join(' ')
const sseFrame = (content: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`
const ndjsonFrame = (content: string) => JSON.stringify({ message: { role: 'assistant', content }, done: false }) + '\n'
/** Qwen XML text tool call: intercepted mid-stream by detectMidStreamToolCall, which aborts request 1 mid-line. */
const TEXT_CALL = `<tool_call>\n<function=${FAKE_TOOL}>\n<parameter=q>\nx\n</parameter>\n</function>\n</tool_call>`
/** First-byte stall bound in main (ChatService STALL_FIRST_BYTE_MS); scenarios wait past it. */
const PAST_FIRST_BYTE = 6 * 60_000

const httpCase = (status: number, retryAfter?: number): ScenarioCase => ({
  id: `F03-${status}${retryAfter === undefined ? '' : '-retry-after'}`,
  title: `HTTP ${status}${retryAfter === undefined ? '' : ` with Retry-After ${retryAfter}`}`,
  providers: ALL,
  requests: [{ steps: [], end: http(status, { error: { message: `upstream said ${status}` } }, retryAfter) }, answer()],
  expect: status === 401 || status === 404 ? 'INCOMPLETE_SURFACED' : 'COMPLETE',
  check: (o) => {
    const v: string[] = []
    if (status === 401 || status === 404) {
      if (o.requests.length !== 1) v.push(`${status} was retried`)
      const want = status === 401 ? /key|auth/i : /model|not found/i
      if (!want.test(said(o))) v.push(`no clear message for ${status}: ${said(o)}`)
    } else if (o.requests.length === 2) {
      const gap = o.requests[1].t - o.requests[0].t
      if (retryAfter !== undefined && gap < retryAfter * 1000) v.push(`retried after ${gap} ms, Retry-After was ${retryAfter}s`)
      if (gap <= 0) v.push('retried without backoff')
    }
    return v
  },
})

export const TRANSPORT: ScenarioCase[] = [
  {
    id: 'F01', title: 'in-band error chunk after content', providers: ALL,
    requests: [{ steps: [c('Partial answer. '), err({ message: 'Upstream error', code: 502 }), c('AFTER_ERROR'), fin('stop')], end: DONE }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (/Upstream error/.test(said(o)) ? [] : ['error text not shown']),
  },
  {
    id: 'F02', title: 'in-band error before any content, then success on retry', providers: ALL,
    requests: [{ steps: [err({ message: 'Provider overloaded', code: 503 })], end: DONE }, answer()],
    expect: 'COMPLETE',
    check: (o) => (o.requests.length === 2 && o.requests[1].t > o.requests[0].t ? [] : ['not retried with backoff']),
  },
  {
    id: 'F02-exhausted', title: 'in-band error before content on every attempt', providers: ALL, repeatLast: true,
    requests: [{ steps: [err({ message: 'Provider overloaded', code: 503 })], end: DONE }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.requests.length >= 2 && o.requests.length <= 5 ? [] : [`${o.requests.length} attempts`]),
  },
  httpCase(429, 3), httpCase(429), httpCase(500), httpCase(502), httpCase(503, 1), httpCase(401), httpCase(404),
  {
    id: 'F04', title: 'EOF mid-reasoning, no [DONE], no finish reason', providers: ALL,
    requests: [{ steps: [r('Let me think about'), r(' this carefully')], end: EOF }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.text.includes('carefully') ? [] : ['reasoning not kept']),
  },
  {
    id: 'F05', title: 'EOF after some answer text', providers: ALL,
    requests: [{ steps: [r('ok'), c('The partial ans')], end: EOF }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (o.text.includes('The partial ans') ? [] : ['partial answer not kept']),
  },
  { id: 'F06-reasoning', title: 'connection reset mid-reasoning', providers: ALL, requests: [{ steps: [r('Thinking hard')], end: RESET }], expect: 'INCOMPLETE_SURFACED' },
  { id: 'F06-answer', title: 'connection reset mid-answer', providers: ALL, requests: [{ steps: [c('Half of it')], end: RESET }], expect: 'INCOMPLETE_SURFACED' },
  {
    id: 'F07-first-byte', title: 'stall before the first byte, then success on retry', providers: ALL,
    requests: [{ steps: [], end: HANG }, answer()],
    expect: 'COMPLETE',
    check: (o) => (o.requests.length === 2 ? [] : ['not retried after the stall']),
  },
  ...(['reasoning', 'answer', 'tool-args'] as const).map((phase): ScenarioCase => ({
    id: `F07-${phase}`, title: `stall mid-${phase}`, providers: ALL,
    setup: { tools: { [FAKE_TOOL]: 'echo' } },
    requests: [{
      steps: phase === 'reasoning' ? [r('thinking...')] : phase === 'answer' ? [r('t'), c('Half an ans')] : [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":' })],
      end: HANG,
    }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => [
      ...(o.requests.length === 1 ? [] : ['retried after content had started']),
      ...(o.end?.endReason === 'stall' ? [] : [`endReason ${o.end?.endReason}`]),
      ...(o.toolCalls.length ? ['a half-streamed tool call was executed'] : []),
    ],
  })),
  {
    id: 'F08-within', title: 'keep-alives inside the idle bound, then content', providers: SSE,
    requests: [{ steps: [ka(0), ka(30_000), ka(30_000), c('Answer after a wait.', 30_000), fin('stop')], end: DONE }],
    expect: 'COMPLETE',
  },
  {
    id: 'F08-past', title: 'only keep-alives past the idle bound', providers: SSE,
    requests: [{ steps: Array.from({ length: PAST_FIRST_BYTE / 30_000 }, () => ka(30_000)), end: HANG }, answer()],
    expect: 'COMPLETE',
    check: (o) => (o.requests.length === 2 ? [] : ['keep-alives alone were not treated as a stall']),
  },
  {
    id: 'F10', title: 'request 1 aborted mid-line; request 2 parses clean', providers: SSE,
    setup: { tools: { [FAKE_TOOL]: 'echo' } },
    requests: [
      { steps: [raw(sseFrame(TEXT_CALL) + 'data: {"choices":[{"index":0,"delta":{"content":"LEAKED')], end: HANG },
      answer('FIRST_FRAME is intact.'),
    ],
    expect: 'COMPLETE',
    check: (o) => [...(o.text.includes('FIRST_FRAME') ? [] : ['request 2 first frame lost to request 1 leftovers (I6)']), ...(o.text.includes('LEAKED') ? ['I6: leaked partial line'] : [])],
  },
  {
    id: 'F10', title: 'request 1 aborted mid-line; request 2 parses clean', providers: ['ollama'],
    setup: { tools: { [FAKE_TOOL]: 'echo' } },
    requests: [{ steps: [raw(ndjsonFrame(TEXT_CALL) + '{"message":{"role":"assistant","content":"LEAKED')], end: HANG }, answer('FIRST_FRAME is intact.')],
    expect: 'COMPLETE',
    check: (o) => [...(o.text.includes('FIRST_FRAME') ? [] : ['request 2 first frame lost to request 1 leftovers (I6)']), ...(o.text.includes('LEAKED') ? ['I6: leaked partial line'] : [])],
  },
  {
    id: 'F11', title: 'malformed, non-JSON and empty frames; CRLF; blank lines', providers: SSE,
    requests: [{ steps: [raw('data: {not json}\n\n'), raw('data: hello\n\n'), raw('data:\n\n'), raw(sseFrame('Crlf ok').replace(/\n/g, '\r\n')), raw('\n\n\n'), c(' and more.'), fin('stop')], end: DONE }],
    expect: 'COMPLETE',
    check: (o) => [
      ...(o.text.includes('Crlf ok and more.') ? [] : ['frames after a bad one were lost']),
      ...(o.obs.some((e) => e.type === 'stream_diagnostics' && Number(e.payload.badFrames) >= 2) ? [] : ['bad frames not counted in diagnostics']),
    ],
  },
  {
    id: 'F11', title: 'malformed NDJSON lines and CRLF', providers: ['ollama'],
    requests: [{ steps: [raw('{not json}\n'), raw('hello\n'), raw(ndjsonFrame('Crlf ok').replace('\n', '\r\n')), raw('\n\n'), c(' and more.'), fin('stop')], end: DONE }],
    expect: 'COMPLETE',
    check: (o) => [
      ...(o.text.includes('Crlf ok and more.') ? [] : ['lines after a bad one were lost']),
      ...(o.obs.some((e) => e.type === 'stream_diagnostics' && Number(e.payload.badFrames) >= 2) ? [] : ['bad frames not counted in diagnostics']),
    ],
  },
  {
    id: 'F12', title: 'frame after [DONE]', providers: SSE, clean: [true],
    requests: [{ steps: [c('Final.'), fin('stop'), raw('data: [DONE]\n\n'), c('AFTER_DONE', 10)], end: EOF }],
    expect: 'COMPLETE',
    check: (o) => (o.text.includes('AFTER_DONE') ? ['a frame after [DONE] was appended'] : []),
  },
]

export const FINISH: ScenarioCase[] = [
  { id: 'F20', title: 'finish stop with a normal answer', providers: ALL, requests: [answer()], expect: 'COMPLETE' },
  {
    id: 'F21', title: 'finish length with a partial answer', providers: ALL,
    requests: [{ steps: [c('First half '), fin('length')], end: DONE }, { steps: [c('second half '), fin('length')], end: DONE }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => [
      ...(o.requests.length === 2 ? [] : [`${o.requests.length} requests, expected one continuation`]),
      ...(o.text.includes('First half') && o.text.includes('second half') ? [] : ['partial answer not kept']),
      ...(o.end?.endReason === 'length' ? [] : [`endReason ${o.end?.endReason}`]),
    ],
  },
  {
    id: 'F21-continued', title: 'finish length, then the continuation finishes', providers: ALL,
    requests: [{ steps: [c('First half '), fin('length')], end: DONE }, answer('and the rest.')],
    expect: 'COMPLETE',
    check: (o) => (o.text.includes('First half') && o.text.includes('and the rest.') ? [] : ['continuation not joined']),
  },
  {
    id: 'F22', title: 'finish length with reasoning only', providers: ALL,
    requests: [{ steps: [r('Long thinking'), fin('length')], end: DONE }, { steps: [r(' more thinking'), fin('length')], end: DONE }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (/think|reason/i.test(said(o)) ? [] : [`notice does not say the model ran out while thinking: ${said(o)}`]),
  },
  ...(['content_filter', 'weird_reason'] as const).map((reason): ScenarioCase => ({
    id: reason === 'content_filter' ? 'F23' : 'F23-unknown', title: `finish ${reason}`, providers: SSE,
    requests: [{ steps: [c('Some text'), fin(reason)], end: DONE }],
    expect: 'INCOMPLETE_SURFACED',
    check: (o) => (said(o).includes(reason) || (reason === 'content_filter' && /filter/i.test(said(o))) ? [] : ['notice does not name the reason']),
  })),
  {
    id: 'F24', title: 'finish tool_calls with valid calls', providers: ALL, setup: { tools: { [FAKE_TOOL]: 'echo' } },
    requests: [toolTurn(FAKE_TOOL, { q: 'a' }), answer()], expect: 'COMPLETE',
    check: (o) => (o.toolCalls.length === 1 ? [] : [`${o.toolCalls.length} tool executions`]),
  },
  {
    id: 'F25', title: 'finish stop but tool_calls present', providers: SSE, setup: { tools: { [FAKE_TOOL]: 'echo' } },
    requests: [{ steps: [tc(0, { id: 'call_1', name: FAKE_TOOL, args: '{"q":"a"}' }), fin('stop')], end: DONE }, answer()], expect: 'COMPLETE',
    check: (o) => (o.toolCalls.length === 1 ? [] : ['tool calls not executed']),
  },
  {
    id: 'F26', title: 'finish tool_calls but no calls present', providers: SSE,
    requests: [{ steps: [c('Let me check.'), fin('tool_calls')], end: DONE }], expect: 'INCOMPLETE_SURFACED',
  },
  {
    id: 'F27', title: 'finish reason before the final usage chunk', providers: ALL,
    requests: [{ steps: [c('Answer.'), fin('stop'), use({ prompt_tokens: 100, completion_tokens: 7 })], end: DONE }], expect: 'COMPLETE',
    check: (o) => (o.end?.promptTokens === 100 && o.end?.totalTokens === 7 ? [] : [`usage ${o.end?.promptTokens}/${o.end?.totalTokens}`]),
  },
  { id: 'F28', title: 'normal stop with empty content and no tool calls', providers: ALL, requests: [{ steps: [fin('stop')], end: DONE }], expect: 'INCOMPLETE_SURFACED' },
]
