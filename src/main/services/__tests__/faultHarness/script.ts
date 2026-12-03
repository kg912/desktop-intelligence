// Scenario DSL (specs/agent-loop-fault-harness.md §2.3). A scenario is one request script per HTTP request the loop
// makes in a turn; each script is timed steps plus exactly one terminator. wire.ts encodes it per provider flavour.

/** Provider plus the wire variant it can produce. lmstudio-think = reasoning as <think> tags inside content. */
export type ProviderFlavour = 'openrouter' | 'lmstudio' | 'lmstudio-think' | 'mtplx' | 'nvidia' | 'ollama'
export const ALL_FLAVOURS: ProviderFlavour[] = ['openrouter', 'lmstudio', 'lmstudio-think', 'mtplx', 'nvidia', 'ollama']
export const SSE_FLAVOURS: ProviderFlavour[] = ['openrouter', 'lmstudio', 'lmstudio-think', 'mtplx', 'nvidia']
export const providerOf = (f: ProviderFlavour): string => (f === 'lmstudio-think' ? 'lmstudio' : f)

export type UsageShape = { prompt_tokens?: number; completion_tokens?: number; cost?: number }

export type Step =
  | { t: number; reasoning: string }
  | { t: number; content: string }
  | { t: number; toolCall: { index: number; id?: string; name?: string; args?: string } }
  | { t: number; usage: UsageShape }
  | { t: number; finish: string | null }
  | { t: number; keepAlive: true }
  | { t: number; raw: string }
  | { t: number; errorChunk: unknown }

export type Terminator =
  | { kind: 'done' }
  | { kind: 'eof' }
  | { kind: 'reset' }
  | { kind: 'hang' }
  | { kind: 'http'; status: number; body?: unknown; retryAfter?: number }

export type RequestScript = { steps: Step[]; end: Terminator }

/** Behaviour of the fake MCP tools offered in a scenario (fakeTools.ts). */
export type ToolBehaviour = 'echo' | 'throw' | 'timeout' | 'deny' | 'slow' | 'huge' | 'registry'
export type ToolScript = Record<string, ToolBehaviour>

export type Expectation = 'COMPLETE' | 'STOPPED_BY_USER' | 'INCOMPLETE_SURFACED'

export type Scenario = {
  id: string
  title: string
  providers: ProviderFlavour[]
  setup?: { history?: Array<{ role: string; content: string }>; settings?: Record<string, unknown>; tools?: ToolScript; fs?: Record<string, string>; systemPrompt?: string }
  requests: RequestScript[]
  /** Section 7 acceptance: every request is answered by this function of what was sent (requests is then unused). */
  reactive?: (body: Record<string, unknown>) => RequestScript
  /** When the loop asks for more requests than scripted, repeat the last script (models that never stop). */
  repeatLast?: boolean
  actions?: Array<{ at: number; user: 'stop' }>
  expect: Expectation
}

// ── Step builders: keep scenario files short ─────────────────────────────────────────────────────────────────────
export const c = (content: string, t = 0): Step => ({ t, content })
export const r = (reasoning: string, t = 0): Step => ({ t, reasoning })
export const fin = (finish: string | null, t = 0): Step => ({ t, finish })
export const use = (usage: UsageShape, t = 0): Step => ({ t, usage })
export const tc = (index: number, p: { id?: string; name?: string; args?: string }, t = 0): Step => ({ t, toolCall: { index, ...p } })
export const raw = (s: string, t = 0): Step => ({ t, raw: s })
export const ka = (t = 0): Step => ({ t, keepAlive: true })
export const err = (errorChunk: unknown, t = 0): Step => ({ t, errorChunk })
export const DONE: Terminator = { kind: 'done' }
export const EOF: Terminator = { kind: 'eof' }
export const RESET: Terminator = { kind: 'reset' }
export const HANG: Terminator = { kind: 'hang' }
export const http = (status: number, body?: unknown, retryAfter?: number): Terminator => ({ kind: 'http', status, body, retryAfter })

/** A plain answer that finishes normally. */
export const answer = (text = 'The answer is 42.'): RequestScript => ({ steps: [c(text), fin('stop')], end: DONE })
/** A single native tool call to `name` with JSON args. */
export const toolTurn = (name: string, args: Record<string, unknown> = {}, id = 'call_1'): RequestScript => ({
  steps: [tc(0, { id, name, args: JSON.stringify(args) }), fin('tool_calls')],
  end: DONE,
})
