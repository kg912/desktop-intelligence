/**
 * Sampling contract (specs/provider-settings.md section 3, unit U1): characterization of the sampling fields every
 * provider's request body carries, pinned against unmodified ChatService.send at 3.4.120.
 *
 * Covers ChatService.ts: the per-request readSettings() of the sampling fields (~1749), thinkingBudget (~1763),
 * commonFields (~1767), the Ollama body (~1873), the OpenRouter body and reasoning rule (~1889), the MTPLX body
 * (~1924) and the LM Studio body with repeat_penalty and thinking (~1932).
 *
 * NEVER edit these assertions to make a refactor pass (spec section 6.2). Only fetch is mocked; every assertion is
 * on the parsed JSON ChatService actually produced.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { chatService } from '../ChatService'
import type { ChatSendPayload } from '../../../shared/types'
import { GOLDEN_SETTINGS, GOLDEN_OLLAMA_LOCAL_URL } from '../../../tests/fixtures/providerSettings.golden'

const { mockFetch, mockReadSettings } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadSettings: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/mock/userData' },
  net: { fetch: (...args: any[]) => mockFetch(...args) },
}))

vi.mock('../SettingsStore', () => ({
  readSettings: () => mockReadSettings(),
  writeSettings: vi.fn(),
}))

vi.mock('../ObservabilityService', () => ({
  observabilityService: {
    startSession: vi.fn().mockReturnValue('obs-id'),
    endSession: vi.fn().mockResolvedValue(undefined),
    capture: vi.fn(),
  },
}))

vi.mock('../McpServerManager', () => ({
  mcpServerManager: {
    getToolSchemas: () => [],
    callTool: vi.fn(),
    drainPendingPermissions: vi.fn(),
  },
  McpDeniedError: class extends Error {},
  buildApprovedToolResult: (t: string) => t,
  buildDeniedToolMessage: (n: string) => `Denied: ${n}`,
}))

vi.mock('../BraveSearchService', () => ({
  braveSearch: vi.fn(),
  augmentAndFormatResults: vi.fn(),
  resolveBraveApiKey: vi.fn().mockReturnValue(''),
}))

vi.mock('../DatabaseService', () => ({
  getCompactedSummary: vi.fn().mockReturnValue(null),
  clearCompactedSummary: vi.fn(),
}))

// ── Harness (same shape as ChatService.mtplx.test.ts) ─────────────────────────

const createMockReader = (chunks: string[]) => {
  let index = 0
  const encoder = new TextEncoder()
  return {
    read: async () => {
      if (index >= chunks.length) return { done: true, value: undefined }
      return { done: false, value: encoder.encode(chunks[index++]) }
    },
  }
}

const mockResponse = (chunks: string[]) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  body: { getReader: () => createMockReader(chunks) },
})

const SSE_DONE = ['data: {"choices":[{"delta":{"content":"ok"}}]}\n', 'data: [DONE]\n']
const NDJSON_DONE = ['{"message":{"content":"ok"},"done":false}\n', '{"done":true,"eval_count":1,"prompt_eval_count":1}\n']

type Provider = 'lmstudio' | 'mtplx' | 'openrouter' | 'ollama'

/** The minimum a provider needs to send at all (endpoint and key), nothing sampling-related. */
const BASE: Record<Provider, Record<string, unknown>> = {
  lmstudio: { backendProvider: 'lmstudio' },
  mtplx: { backendProvider: 'mtplx', mtplxBaseUrl: 'http://localhost:8000' },
  openrouter: { backendProvider: 'openrouter', openrouterApiKey: 'sk-or-test' },
  ollama: { backendProvider: 'ollama', ollamaBaseUrl: GOLDEN_OLLAMA_LOCAL_URL },
}

let wc: any

function payload(thinking = false): ChatSendPayload {
  return {
    chatId: 'chat-sampling',
    model: 'test-model',
    thinkingMode: thinking ? 'thinking' : 'fast',
    messages: [{ role: 'user', content: 'hello' }],
  } as ChatSendPayload
}

/** Send one turn with these settings and return the parsed body of the request at `call`. */
async function bodyFor(provider: Provider, settings: Record<string, unknown> = {}, opts: { thinking?: boolean } = {}): Promise<any> {
  mockReadSettings.mockReturnValue({ ...BASE[provider], ...settings })
  mockFetch.mockImplementation(() => Promise.resolve(mockResponse(provider === 'ollama' ? NDJSON_DONE : SSE_DONE)))
  const before = mockFetch.mock.calls.length
  await chatService.send(payload(opts.thinking), 'test-model', wc)
  expect(mockFetch.mock.calls.length).toBe(before + 1)
  return JSON.parse(mockFetch.mock.calls[before][1].body)
}

/** No key anywhere in the body (any depth) names the context length. */
function expectNoContextKey(body: any): void {
  const keys: string[] = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k !== 'messages') { keys.push(k); walk(x) } }
  }
  walk(body)
  expect(keys.filter((k) => /ctx|context/i.test(k))).toEqual([])
}

beforeEach(() => {
  vi.clearAllMocks()
  wc = { isDestroyed: vi.fn().mockReturnValue(false), send: vi.fn() }
})

// ── LM Studio ────────────────────────────────────────────────────────────────

describe('LM Studio sampling contract', () => {
  it('defaults: temperature 0.7, top_p 0.95, max_tokens 16384, repeat_penalty 1.1', async () => {
    const b = await bodyFor('lmstudio')
    expect(b.temperature).toBe(0.7)
    expect(b.top_p).toBe(0.95)
    expect(b.max_tokens).toBe(16384)
    expect(b.repeat_penalty).toBe(1.1)
  })

  it('sends the set values', async () => {
    const b = await bodyFor('lmstudio', { temperature: 1.3, topP: 0.8, maxOutputTokens: 2048, repeatPenalty: 1.25 })
    expect(b.temperature).toBe(1.3)
    expect(b.top_p).toBe(0.8)
    expect(b.max_tokens).toBe(2048)
    expect(b.repeat_penalty).toBe(1.25)
  })

  it('temperature 0, topP 0 and repeatPenalty 0 are sent as 0, not replaced by the default', async () => {
    const b = await bodyFor('lmstudio', { temperature: 0, topP: 0, repeatPenalty: 0 })
    expect(b.temperature).toBe(0)
    expect(b.top_p).toBe(0)
    expect(b.repeat_penalty).toBe(0)
  })

  it('unlimitedOutputTokens omits max_tokens (set or unset)', async () => {
    expect(await bodyFor('lmstudio', { unlimitedOutputTokens: true })).not.toHaveProperty('max_tokens')
    expect(await bodyFor('lmstudio', { unlimitedOutputTokens: true, maxOutputTokens: 4096 })).not.toHaveProperty('max_tokens')
  })

  it('thinking off sends thinking:{type:"disabled"}', async () => {
    const b = await bodyFor('lmstudio')
    expect(b.thinking).toEqual({ type: 'disabled' })
  })

  it('thinking on sends budget_tokens = max(1024, floor(0.75 * maxOutputTokens ?? 16384))', async () => {
    expect((await bodyFor('lmstudio', {}, { thinking: true })).thinking).toEqual({ type: 'enabled', budget_tokens: 12288 })
    expect((await bodyFor('lmstudio', { maxOutputTokens: 1000 }, { thinking: true })).thinking).toEqual({ type: 'enabled', budget_tokens: 1024 })
    // Unlimited still budgets from the stored value: max_tokens is omitted but the budget is not.
    const u = await bodyFor('lmstudio', { maxOutputTokens: 70144, unlimitedOutputTokens: true }, { thinking: true })
    expect(u.thinking).toEqual({ type: 'enabled', budget_tokens: 52608 })
    expect(u).not.toHaveProperty('max_tokens')
  })

  it('carries no other provider\'s fields and never the context length', async () => {
    const b = await bodyFor('lmstudio', { contextLength: 262144, openrouterReasoningEffort: 'high' }, { thinking: true })
    expect(b).not.toHaveProperty('options')
    expect(b).not.toHaveProperty('reasoning')
    expect(b).not.toHaveProperty('chat_template_kwargs')
    expect(b).not.toHaveProperty('think')
    expectNoContextKey(b)
  })
})

// ── MTPLX ────────────────────────────────────────────────────────────────────

describe('MTPLX sampling contract', () => {
  it('defaults: temperature 0.7, top_p 0.95, max_tokens 16384', async () => {
    const b = await bodyFor('mtplx')
    expect(b.temperature).toBe(0.7)
    expect(b.top_p).toBe(0.95)
    expect(b.max_tokens).toBe(16384)
  })

  it('sends the set values, and 0 as 0', async () => {
    const b = await bodyFor('mtplx', { temperature: 1.1, topP: 0.5, maxOutputTokens: 3000 })
    expect([b.temperature, b.top_p, b.max_tokens]).toEqual([1.1, 0.5, 3000])
    const z = await bodyFor('mtplx', { temperature: 0, topP: 0 })
    expect([z.temperature, z.top_p]).toEqual([0, 0])
  })

  it('unlimitedOutputTokens omits max_tokens', async () => {
    expect(await bodyFor('mtplx', { unlimitedOutputTokens: true, maxOutputTokens: 4096 })).not.toHaveProperty('max_tokens')
  })

  it('never sends repeat_penalty, even when set', async () => {
    expect(await bodyFor('mtplx', { repeatPenalty: 1.3 })).not.toHaveProperty('repeat_penalty')
  })

  it('always sends chat_template_kwargs.enable_thinking', async () => {
    expect((await bodyFor('mtplx')).chat_template_kwargs).toEqual({ enable_thinking: false })
    expect((await bodyFor('mtplx', {}, { thinking: true })).chat_template_kwargs).toEqual({ enable_thinking: true })
  })

  it('carries no other provider\'s fields and never the context length', async () => {
    const b = await bodyFor('mtplx', { contextLength: 262144, openrouterReasoningEffort: 'high' }, { thinking: true })
    for (const k of ['options', 'reasoning', 'thinking', 'think']) expect(b).not.toHaveProperty(k)
    expectNoContextKey(b)
  })
})

// ── OpenRouter ───────────────────────────────────────────────────────────────

describe('OpenRouter sampling contract', () => {
  it('temperature default is 0.7 with thinking off and 0.6 with it on', async () => {
    expect((await bodyFor('openrouter')).temperature).toBe(0.7)
    expect((await bodyFor('openrouter', {}, { thinking: true })).temperature).toBe(0.6)
  })

  it('an explicit temperature wins in both modes, including 0', async () => {
    expect((await bodyFor('openrouter', { temperature: 1.2 })).temperature).toBe(1.2)
    expect((await bodyFor('openrouter', { temperature: 1.2 }, { thinking: true })).temperature).toBe(1.2)
    expect((await bodyFor('openrouter', { temperature: 0 })).temperature).toBe(0)
    expect((await bodyFor('openrouter', { temperature: 0 }, { thinking: true })).temperature).toBe(0)
  })

  it('top_p default 0.95, set value sent, 0 sent as 0', async () => {
    expect((await bodyFor('openrouter')).top_p).toBe(0.95)
    expect((await bodyFor('openrouter', { topP: 0.4 })).top_p).toBe(0.4)
    expect((await bodyFor('openrouter', { topP: 0 })).top_p).toBe(0)
  })

  it('max_tokens: unset is 32768, 100000 is capped to 32768, below the cap is sent as set', async () => {
    expect((await bodyFor('openrouter')).max_tokens).toBe(32768)
    expect((await bodyFor('openrouter', { maxOutputTokens: 100000 })).max_tokens).toBe(32768)
    expect((await bodyFor('openrouter', { maxOutputTokens: 2048 })).max_tokens).toBe(2048)
  })

  it('unlimitedOutputTokens omits max_tokens', async () => {
    expect(await bodyFor('openrouter', { unlimitedOutputTokens: true, maxOutputTokens: 100000 })).not.toHaveProperty('max_tokens')
  })

  it('never sends repeat_penalty, even when set', async () => {
    expect(await bodyFor('openrouter', { repeatPenalty: 1.3 })).not.toHaveProperty('repeat_penalty')
  })

  it('reasoning.effort only when thinking is on AND effort is not auto', async () => {
    expect((await bodyFor('openrouter', { openrouterReasoningEffort: 'high' }, { thinking: true })).reasoning).toEqual({ effort: 'high' })
    expect((await bodyFor('openrouter', { openrouterReasoningEffort: 'low' }, { thinking: true })).reasoning).toEqual({ effort: 'low' })
    expect(await bodyFor('openrouter', { openrouterReasoningEffort: 'auto' }, { thinking: true })).not.toHaveProperty('reasoning')
    expect(await bodyFor('openrouter', {}, { thinking: true })).not.toHaveProperty('reasoning')
    expect(await bodyFor('openrouter', { openrouterReasoningEffort: 'high' })).not.toHaveProperty('reasoning')
  })

  it('carries no other provider\'s fields and never the context length', async () => {
    const b = await bodyFor('openrouter', { contextLength: 262144 }, { thinking: true })
    for (const k of ['options', 'thinking', 'chat_template_kwargs', 'think']) expect(b).not.toHaveProperty(k)
    expectNoContextKey(b)
  })
})

// ── Ollama ───────────────────────────────────────────────────────────────────

describe('Ollama sampling contract', () => {
  it('defaults under options: temperature 0.7, top_p 0.95, num_predict 16384', async () => {
    const b = await bodyFor('ollama')
    expect(b.options).toEqual({ temperature: 0.7, top_p: 0.95, num_predict: 16384 })
  })

  it('sends the set values, and 0 as 0', async () => {
    expect((await bodyFor('ollama', { temperature: 1.4, topP: 0.6, maxOutputTokens: 512 })).options)
      .toEqual({ temperature: 1.4, top_p: 0.6, num_predict: 512 })
    const z = await bodyFor('ollama', { temperature: 0, topP: 0 })
    expect([z.options.temperature, z.options.top_p]).toEqual([0, 0])
  })

  it('unlimitedOutputTokens omits num_predict', async () => {
    expect((await bodyFor('ollama', { unlimitedOutputTokens: true, maxOutputTokens: 512 })).options).not.toHaveProperty('num_predict')
  })

  it('sampling is never at the top level, and repeat_penalty is never sent', async () => {
    const b = await bodyFor('ollama', { repeatPenalty: 1.3, temperature: 0.5 })
    for (const k of ['temperature', 'top_p', 'max_tokens', 'num_predict', 'repeat_penalty']) expect(b).not.toHaveProperty(k)
    expect(b.options).not.toHaveProperty('repeat_penalty')
  })

  it('think is a top-level boolean following the thinking mode', async () => {
    expect((await bodyFor('ollama')).think).toBe(false)
    expect((await bodyFor('ollama', {}, { thinking: true })).think).toBe(true)
  })

  it('carries no other provider\'s fields and never the context length', async () => {
    const b = await bodyFor('ollama', { contextLength: 262144, openrouterReasoningEffort: 'high' }, { thinking: true })
    for (const k of ['reasoning', 'thinking', 'chat_template_kwargs', 'stream_options']) expect(b).not.toHaveProperty(k)
    expectNoContextKey(b)
  })
})

// ── Read per request ─────────────────────────────────────────────────────────

describe('settings are read per request', () => {
  it.each(['lmstudio', 'mtplx', 'openrouter', 'ollama'] as Provider[])('%s: a change between two sends reaches the second body', async (p) => {
    const pick = (b: any) => (p === 'ollama' ? b.options : b)
    const first = pick(await bodyFor(p, { temperature: 0.2, topP: 0.3, maxOutputTokens: 1000 }))
    const second = pick(await bodyFor(p, { temperature: 0.9, topP: 0.7, maxOutputTokens: 2000 }))
    expect(first.temperature).toBe(0.2)
    expect(second.temperature).toBe(0.9)
    expect(first.top_p).toBe(0.3)
    expect(second.top_p).toBe(0.7)
    const maxKey = p === 'ollama' ? 'num_predict' : 'max_tokens'
    expect([first[maxKey], second[maxKey]]).toEqual([1000, 2000])
  })

  it('lmstudio: repeatPenalty and unlimited change between two sends', async () => {
    const a = await bodyFor('lmstudio', { repeatPenalty: 1.05, unlimitedOutputTokens: false, maxOutputTokens: 700 })
    const b = await bodyFor('lmstudio', { repeatPenalty: 1.4, unlimitedOutputTokens: true, maxOutputTokens: 700 })
    expect(a.repeat_penalty).toBe(1.05)
    expect(a.max_tokens).toBe(700)
    expect(b.repeat_penalty).toBe(1.4)
    expect(b).not.toHaveProperty('max_tokens')
  })

  it('openrouter: reasoning effort changes between two sends', async () => {
    const a = await bodyFor('openrouter', { openrouterReasoningEffort: 'auto' }, { thinking: true })
    const b = await bodyFor('openrouter', { openrouterReasoningEffort: 'medium' }, { thinking: true })
    expect(a).not.toHaveProperty('reasoning')
    expect(b.reasoning).toEqual({ effort: 'medium' })
  })
})

// ── Golden fixture (spec section 4.6, test 4) ────────────────────────────────

/** The sampling slice of a body: every sampling key that is present. */
function samplingSlice(b: any): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ['temperature', 'top_p', 'max_tokens', 'repeat_penalty', 'reasoning', 'options']) if (k in b) out[k] = b[k]
  return out
}

describe('golden fixture reaches the model as set', () => {
  const golden = { ...GOLDEN_SETTINGS }

  it('lmstudio (Unlimited on: no max_tokens)', async () => {
    expect(samplingSlice(await bodyFor('lmstudio', golden))).toEqual({ temperature: 0.7, top_p: 0.95, repeat_penalty: 1.1 })
  })

  it('mtplx', async () => {
    expect(samplingSlice(await bodyFor('mtplx', { ...golden, backendProvider: 'mtplx' }))).toEqual({ temperature: 0.7, top_p: 0.95 })
  })

  it('openrouter (effort auto: no reasoning, even with thinking on)', async () => {
    expect(samplingSlice(await bodyFor('openrouter', { ...golden, backendProvider: 'openrouter' }, { thinking: true }))).toEqual({ temperature: 0.7, top_p: 0.95 })
  })

  it('ollama', async () => {
    expect(samplingSlice(await bodyFor('ollama', { ...golden, backendProvider: 'ollama' }))).toEqual({ options: { temperature: 0.7, top_p: 0.95 } })
  })

  it('turning Unlimited off restores the stored 70144', async () => {
    const off = { ...golden, unlimitedOutputTokens: false }
    expect((await bodyFor('lmstudio', off)).max_tokens).toBe(70144)
    expect((await bodyFor('mtplx', { ...off, backendProvider: 'mtplx' })).max_tokens).toBe(70144)
    expect((await bodyFor('openrouter', { ...off, backendProvider: 'openrouter' })).max_tokens).toBe(32768)
    expect((await bodyFor('ollama', { ...off, backendProvider: 'ollama' })).options.num_predict).toBe(70144)
  })
})
