// H1 (specs/agent-harness-reliability.md 5.1): compaction only under pressure, one rule for single chat and the
// sidecar (its twin is plan_compaction in multi_agent_sidecar.py; both run resources/python/fixtures/context_policy_cases.json).
// Nothing is stubbed until the request exceeds 60 % of the window; then tool results are stubbed oldest first until it
// is at or under 50 %. The last 3 tool rounds are never stubbed. Pure: no I/O.

export const COMPACT_AT = 0.6
export const COMPACT_TO = 0.5
export const KEEP_ROUNDS = 3
/** Window assumed for an OpenRouter model the catalogue does not know. */
export const UNKNOWN_CLOUD_WINDOW = 128_000
const DEFAULT_LOCAL_WINDOW = 32_768

export type PolicyMessage = { role: string; tokens: number; stubTokens?: number; toolCalls?: boolean; stubbed?: boolean }

/** Which message indices to stub, and whether the request is still over 50 % afterwards. */
export function planCompaction(
  messages: PolicyMessage[], window: number, extraTokens = 0, limits: { at: number; to: number } = { at: COMPACT_AT, to: COMPACT_TO },
): { stub: number[]; total: number; over: boolean } {
  let total = extraTokens + messages.reduce((s, m) => s + m.tokens, 0)
  if (total <= window * limits.at) return { stub: [], total, over: false }
  // A tool message belongs to the round of the last assistant turn that called tools before it.
  const roundOf: number[] = []
  let round = 0
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls) round++
    roundOf.push(m.role === 'tool' ? round : 0)
  }
  const firstKept = round - KEEP_ROUNDS + 1
  const stub: number[] = []
  for (let i = 0; i < messages.length && total > window * limits.to; i++) {
    const m = messages[i]
    if (m.role !== 'tool' || m.stubbed || roundOf[i] >= firstKept) continue
    const saved = m.tokens - (m.stubTokens ?? 0)
    if (saved <= 0) continue
    stub.push(i)
    total -= saved
  }
  return { stub, total, over: total > window * limits.to }
}

/** The model's window: OpenRouter's catalogue figure (128,000 when unknown); local providers the configured length. */
export function contextWindowFor(provider: string, w: { catalogue?: number; configured?: number }): number {
  if (provider === 'openrouter') return w.catalogue || UNKNOWN_CLOUD_WINDOW
  return w.configured || DEFAULT_LOCAL_WINDOW
}

type WireLike = { role: string; content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>; tool_call_id?: string }

const STUB_PREFIX = '[earlier result of '

/** Single chat's stub: the tool, its real arguments, the size, and how to see it again. */
export function isChatStub(text: string): boolean {
  return text.startsWith(STUB_PREFIX)
}

export function chatStub(name: string, args: string, chars: number): string {
  return `${STUB_PREFIX}${name} ${args}: ${chars} characters, shown as a stub to fit the context window; call the tool again to see it]`
}

/** Applies planCompaction to wire messages. Returns the same array when nothing is stubbed (byte-identical request). */
export function compactMessages<M extends WireLike>(
  messages: M[], window: number, o: { count: (text: string) => number; extraTokens?: number; limits?: { at: number; to: number } },
): { messages: M[]; stubbed: number[]; tokensFreed: number } {
  const calls = new Map<string, { name: string; args: string }>()
  for (const m of messages) for (const c of m.tool_calls ?? []) if (c.id) calls.set(c.id, { name: c.function?.name ?? 'tool', args: c.function?.arguments ?? '{}' })
  const text = (m: M): string => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))
  const stubs = messages.map((m) => {
    if (m.role !== 'tool' || typeof m.content !== 'string') return null
    const c = calls.get(m.tool_call_id ?? '') ?? { name: 'tool', args: '{}' }
    return chatStub(c.name, c.args, m.content.length)
  })
  const plan = planCompaction(messages.map((m, i) => ({
    role: m.role,
    tokens: o.count(text(m)) + 4,
    toolCalls: !!m.tool_calls?.length,
    ...(stubs[i] !== null ? { stubTokens: o.count(stubs[i]!) + 4, stubbed: text(m).startsWith(STUB_PREFIX) } : {}),
  })), window, o.extraTokens ?? 0, o.limits)
  if (!plan.stub.length) return { messages, stubbed: [], tokensFreed: 0 }
  const set = new Set(plan.stub)
  let freed = 0
  const out = messages.map((m, i) => {
    if (!set.has(i)) return m
    freed += o.count(text(m)) - o.count(stubs[i]!)
    return { ...m, content: stubs[i]! }
  })
  return { messages: out, stubbed: plan.stub, tokensFreed: freed }
}
