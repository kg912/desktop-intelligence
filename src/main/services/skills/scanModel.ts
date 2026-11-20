// ScanModelClient (SKILL_SCREENER_SPEC §06): one plain, non-streaming completion to the selected model. No tools, no
// tool_choice, no app system prompt, no history: exactly the two messages it is given. One adapter per provider; the
// endpoint and authorization come from providerEndpoint.ts, the same helper chat uses.

import type { BackendProvider } from '../../../shared/types'
import { chatEndpoint, chatHeaders, type ProviderSettings } from '../providerEndpoint'

export type Rung = 'schema' | 'json-object' | 'prompt'

export interface CompleteInput {
  system: string
  user: string
  schema: object
  rung: Rung
  maxTokens: number
  /** Send the provider's thinking/reasoning switch set to off. */
  thinkingOff: boolean
  signal?: AbortSignal
}

export interface CompleteResult {
  text: string
  usage: { tokensIn?: number; tokensOut?: number; costUsd?: number }
  /** The provider reported that it stopped at the output cap. */
  capped: boolean
  /** The provider returned reasoning (a reasoning field or a think block). */
  reasoned: boolean
  /** The exact JSON body sent (no headers). */
  request: string
  /** The exact response text received. */
  response: string
}

/** An HTTP failure with the provider's own message (never the key). */
export class ScanHttpError extends Error {
  constructor(public status: number, message: string, public request: string, public response: string) { super(message) }
}

const OPENAI_LIKE: ReadonlySet<BackendProvider> = new Set(['lmstudio', 'mtplx', 'nvidia', 'openrouter'])

/** The request body: the single place it is built (§10). */
export function scanRequestBody(provider: BackendProvider, model: string, i: Omit<CompleteInput, 'signal'>): Record<string, unknown> {
  const messages = [{ role: 'system', content: i.system }, { role: 'user', content: i.user }]
  if (provider === 'ollama') {
    return {
      model, messages, stream: false,
      ...(i.thinkingOff ? { think: false } : {}),
      ...(i.rung === 'schema' ? { format: i.schema } : i.rung === 'json-object' ? { format: 'json' } : {}),
      options: { temperature: 0, num_predict: i.maxTokens },
    }
  }
  const maxTokens = provider === 'nvidia' ? Math.min(i.maxTokens, 8192) : i.maxTokens
  const format = i.rung === 'schema'
    ? { response_format: { type: 'json_schema', json_schema: { name: 'skill_scan', strict: true, schema: i.schema } } }
    : i.rung === 'json-object' ? { response_format: { type: 'json_object' } } : {}
  // Thinking switches as chat sends them. LM Studio: no stop sequences (they end Qwen/Gemma replies at once).
  const thinking = !i.thinkingOff ? {}
    : provider === 'openrouter' ? { reasoning: { enabled: false } }
      : provider === 'lmstudio' ? { thinking: { type: 'disabled' } }
        : { chat_template_kwargs: { enable_thinking: false } } // mtplx, nvidia
  return { model, messages, temperature: 0, max_tokens: maxTokens, stream: false, ...format, ...thinking }
}

export class ScanModelClient {
  constructor(private d: { provider: BackendProvider; model: string; settings: ProviderSettings; fetch?: typeof fetch; timeoutMs?: number }) {}

  get provider(): BackendProvider { return this.d.provider }
  get model(): string { return this.d.model }

  async complete(i: CompleteInput): Promise<CompleteResult> {
    const { provider, model } = this.d
    const request = JSON.stringify(scanRequestBody(provider, model, i))
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(new ScanTimeoutError()), this.d.timeoutMs ?? 90_000)
    const onAbort = () => timeout.abort(i.signal?.reason)
    i.signal?.addEventListener('abort', onAbort)
    try {
      let res: Response
      try {
        res = await (this.d.fetch ?? fetch)(chatEndpoint(provider, this.d.settings), { method: 'POST', headers: chatHeaders(provider, this.d.settings), body: request, signal: timeout.signal })
      } catch (err) {
        if (timeout.signal.reason instanceof ScanTimeoutError) throw timeout.signal.reason
        throw err
      }
      const response = await res.text()
      if (!res.ok) throw new ScanHttpError(res.status, errorMessage(res.status, response), request, response)
      return { ...readReply(provider, response), request, response }
    } finally {
      clearTimeout(timer)
      i.signal?.removeEventListener('abort', onAbort)
    }
  }
}

export class ScanTimeoutError extends Error {
  constructor() { super('Timed out after 90 s') }
}

function errorMessage(status: number, body: string): string {
  let msg = ''
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string }
    msg = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message ?? ''
  } catch { msg = body }
  return `HTTP ${status}${msg ? `: ${String(msg).slice(0, 300)}` : ''}`
}

function readReply(provider: BackendProvider, body: string): Omit<CompleteResult, 'request' | 'response'> {
  const j = JSON.parse(body) as Record<string, any>
  if (provider === 'ollama') {
    const text = String(j.message?.content ?? '')
    return {
      text, capped: j.done_reason === 'length',
      reasoned: !!j.message?.thinking || /<think>/.test(text),
      usage: { tokensIn: j.prompt_eval_count, tokensOut: j.eval_count },
    }
  }
  if (!OPENAI_LIKE.has(provider)) throw new Error(`Unknown provider ${provider}`)
  const c = j.choices?.[0] ?? {}
  const text = String(c.message?.content ?? '')
  const u = j.usage ?? {}
  return {
    text, capped: c.finish_reason === 'length',
    reasoned: !!(c.message?.reasoning || c.message?.reasoning_content) || /<think>/.test(text),
    usage: { tokensIn: u.prompt_tokens ?? u.input_tokens, tokensOut: u.completion_tokens ?? u.output_tokens, ...(typeof u.cost === 'number' ? { costUsd: u.cost } : {}) },
  }
}
