// The end of a streamed request, decided in one place (specs/agent-loop-fault-harness.md §7).
// ChatService's reader records what it saw into a StreamOutcome; decideStreamEnd() maps that to the next action.
// Pure: no Electron, no I/O, so the policy is unit-testable on its own.

export type EndReason = 'stop' | 'length' | 'error' | 'stall' | 'aborted' | 'step_limit' | 'no_progress' | 'spend_cap' | 'context'

/** Why the reader stopped reading early, if it did. */
export type AbortSource = 'user' | 'stall' | 'tool' | 'repetition' | null

export interface StreamOutcome {
  /** finish_reason (SSE) or done_reason (Ollama), when the backend sent one. */
  finishReason: string | null
  /** `[DONE]` (SSE) or `done: true` (Ollama) arrived. */
  sawTerminator: boolean
  /** In-band error object/field (OpenRouter error chunk, Ollama `error`). */
  error: string | null
  /** The body stream failed (connection reset). */
  transportError: string | null
  abortSource: AbortSource
  /** Any reasoning, content or tool-call delta arrived in this request. */
  contentStarted: boolean
  /** Visible answer text (outside reasoning) arrived in this request. */
  hasContent: boolean
  /** Tool calls collected (native deltas or a complete text call). */
  toolCalls: number
}

export type StreamAction =
  | { kind: 'complete' }
  | { kind: 'tools' }
  | { kind: 'continue' }
  | { kind: 'retry' }
  /** H4: an agent turn's stream failed after content started; send the same request again, partial text cleared. */
  | { kind: 'retry_mid' }
  | { kind: 'stopped' }
  | { kind: 'surface'; reason: EndReason; notice: string }

/** Pre-first-byte failures are retried this many times (so at most MAX_RETRIES + 1 attempts). */
export const MAX_RETRIES = 2
/** Mid-stream failures retried per agent turn (specs/agent-harness-reliability.md 5.3). */
export const MAX_MID_STREAM_RETRIES = 2
/** Automatic continuations after finish_reason "length" per turn. */
export const MAX_CONTINUATIONS = 1
/** No data frame for this long before the first one → the request has stalled (local prefill can be slow). */
export const STALL_FIRST_BYTE_MS = 300_000
/** No data frame for this long once the stream has started → stalled. Keep-alive comments do not count. */
export const STALL_IDLE_MS = 120_000
/** Tool-executing iterations per turn, all tools together (I8). */
export const MAX_TOOL_ROUNDS = 30
/**
 * v3 3.6 (V8): the line appended to a tool result at 70 % of the round cap and again at cap minus 2 (once each, as
 * rounds only grow), so the model sees its budget. The cap itself is unchanged. Null: no line for this round.
 */
export function roundNotice(round: number, cap: number | null): string | null {
  if (!cap || round >= cap) return null
  return round === Math.ceil(cap * 0.7) || round === cap - 2 ? `[round ${round} of ${cap}: if you still have to write a file or finish, do it now]` : null
}

/** The same tool with the same arguments is run at most this many times per turn. */
export const MAX_IDENTICAL_CALLS = 2

export function emptyOutcome(): StreamOutcome {
  return { finishReason: null, sawTerminator: false, error: null, transportError: null, abortSource: null, contentStarted: false, hasContent: false, toolCalls: 0 }
}

export function decideStreamEnd(o: StreamOutcome, ctx: { retries: number; continuations: number; agentTurn?: boolean; midRetries?: number }): StreamAction {
  if (o.abortSource === 'user') return { kind: 'stopped' }
  if (o.abortSource === 'tool') return { kind: 'tools' }
  if (o.abortSource === 'repetition')
    return { kind: 'surface', reason: 'error', notice: 'Stopped: the model kept repeating the same line. The partial answer is kept; you can retry.' }

  const failure = o.error ?? o.transportError ?? (o.abortSource === 'stall' ? 'stall' : null)
  const dropped = !o.sawTerminator && !failure
  if (failure || dropped) {
    if (!o.contentStarted && ctx.retries < MAX_RETRIES) return { kind: 'retry' }
    // A failed request's tool calls never ran (tools run after the stream ends), so replaying it is safe.
    if (o.contentStarted && ctx.agentTurn && (ctx.midRetries ?? 0) < MAX_MID_STREAM_RETRIES && !(o.error && CONTEXT_RE.test(o.error))) return { kind: 'retry_mid' }
    if (o.abortSource === 'stall')
      return { kind: 'surface', reason: 'stall', notice: o.contentStarted ? 'The model stopped responding mid-answer. The partial answer is kept; you can retry.' : 'The model did not respond. You can retry.' }
    if (o.error) return { kind: 'surface', reason: 'error', notice: `The provider reported an error: ${o.error}` }
    const what = o.toolCalls ? 'while the model was writing a tool call' : 'before the model finished'
    return { kind: 'surface', reason: 'error', notice: `The connection closed ${what}. ${o.contentStarted ? 'The partial answer is kept; ' : ''}You can retry.` }
  }

  const finish = o.finishReason ?? 'stop' // [DONE] without a finish reason: some servers omit it
  if (finish === 'length') {
    if (o.hasContent && ctx.continuations < MAX_CONTINUATIONS) return { kind: 'continue' }
    return {
      kind: 'surface', reason: 'length',
      notice: o.hasContent
        ? 'The answer reached the output-token limit. Ask the model to continue.'
        : 'The model ran out of output tokens while thinking, before it wrote an answer. Raise the output limit or use Fast mode.',
    }
  }
  if (o.toolCalls > 0) return { kind: 'tools' }
  if (finish === 'tool_calls') return { kind: 'surface', reason: 'error', notice: 'The model said it would call a tool but sent no tool call. You can retry.' }
  if (finish === 'stop' || finish === 'end_turn' || finish === 'eos') return { kind: 'complete' }
  const filtered = finish === 'content_filter'
  return { kind: 'surface', reason: 'error', notice: `The model stopped early (finish reason: ${finish}${filtered ? ', the provider\'s content filter' : ''}).` }
}

// ── HTTP failures before the stream ────────────────────────────────────────────────────────────────────────────
export type HttpAction =
  | { kind: 'retry'; retryAfterMs?: number }
  | { kind: 'retry_without_stream_options' }
  | { kind: 'surface'; reason: EndReason; notice: string }

const CONTEXT_RE = /context (length|window|size)|maximum context|too long|tokens to keep|exceed(s|ed)? .*context|context.*exceed/i

export function isContextOverflow(status: number, body: string): boolean {
  return (status === 400 || status === 413 || status === 422 || status === 500) && CONTEXT_RE.test(body)
}

/** Seconds (or an HTTP date) from a Retry-After header, as ms; capped at a minute. */
export function parseRetryAfter(h: string | null | undefined, now = Date.now()): number | undefined {
  if (!h) return undefined
  const s = Number(h)
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(h) - now
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 60_000) : undefined
}

export function classifyHttpFailure(status: number, body: string, label: string, retryAfter?: string | null, triedWithoutStreamOptions = false): HttpAction {
  const detail = body.length > 300 ? `${body.slice(0, 300)}…` : body
  if (isContextOverflow(status, body))
    return { kind: 'surface', reason: 'context', notice: `The conversation is longer than the model's context window (${label} ${status}: ${detail}). Compact the chat or start a new one.` }
  if (status === 400 && !triedWithoutStreamOptions && /stream_options|include_usage/i.test(body)) return { kind: 'retry_without_stream_options' }
  if (status === 429 || status >= 500) return { kind: 'retry', retryAfterMs: parseRetryAfter(retryAfter) }
  if (status === 401 || status === 403)
    return { kind: 'surface', reason: 'error', notice: `${label} rejected the API key (HTTP ${status}). Check the key in Settings → Provider. ${detail}` }
  if (status === 404)
    return { kind: 'surface', reason: 'error', notice: `${label} could not find the model or endpoint (HTTP 404). Check the selected model in Settings. ${detail}` }
  return { kind: 'surface', reason: 'error', notice: `${label} ${status}: ${detail}` }
}

/** Exponential backoff with jitter (1 s, 2 s, …), or the server's Retry-After when it sent one. */
export function backoffMs(attempt: number, retryAfterMs?: number, rand: () => number = Math.random): number {
  if (retryAfterMs !== undefined) return retryAfterMs
  return 1000 * 2 ** attempt + Math.floor(rand() * 250)
}

// ── Per-request line framing ───────────────────────────────────────────────────────────────────────────────────
/** Bytes → complete lines for one request. A fresh framer per request, so a cut-off line never reaches the next. */
export class LineFramer {
  private decoder = new TextDecoder()
  private rest = ''
  push(bytes: Uint8Array): string[] {
    this.rest += this.decoder.decode(bytes, { stream: true })
    const lines = this.rest.split('\n')
    this.rest = lines.pop() ?? ''
    return lines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
  }
}
