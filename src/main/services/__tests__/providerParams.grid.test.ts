/**
 * specs/provider-settings.md U4: samplingPayload equals the sampling slice of the body ChatService.send actually
 * builds, over a grid of settings (0, undefined, unlimited, the OpenRouter cap, thinking, reasoning effort) for every
 * provider. GRID_DUMP=<file> also writes every raw body, for U5's byte-for-byte before/after diff. Same harness as ChatService.samplingContract.test.ts: fetch and settings mocked, nothing else.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { appendFileSync } from 'fs'
import { chatService } from '../ChatService'
import type { ChatSendPayload } from '../../../shared/types'
import { samplingPayload } from '../../../shared/providerParams'

const { mockFetch, mockReadSettings } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockReadSettings: vi.fn() }))

vi.mock('electron', () => ({ app: { getPath: () => '/mock/userData' }, net: { fetch: (...a: any[]) => mockFetch(...a) } }))
vi.mock('../SettingsStore', () => ({ readSettings: () => mockReadSettings(), writeSettings: vi.fn() }))
vi.mock('../ObservabilityService', () => ({
  observabilityService: { startSession: vi.fn().mockReturnValue('obs-id'), endSession: vi.fn().mockResolvedValue(undefined), capture: vi.fn() },
}))
vi.mock('../McpServerManager', () => ({
  mcpServerManager: { getToolSchemas: () => [], callTool: vi.fn(), drainPendingPermissions: vi.fn() },
  McpDeniedError: class extends Error {},
  buildApprovedToolResult: (t: string) => t,
  buildDeniedToolMessage: (n: string) => `Denied: ${n}`,
}))
vi.mock('../BraveSearchService', () => ({ braveSearch: vi.fn(), augmentAndFormatResults: vi.fn(), resolveBraveApiKey: vi.fn().mockReturnValue('') }))
vi.mock('../DatabaseService', () => ({ getCompactedSummary: vi.fn().mockReturnValue(null), clearCompactedSummary: vi.fn() }))

const reader = (chunks: string[]) => {
  let i = 0
  const enc = new TextEncoder()
  return { read: async () => (i >= chunks.length ? { done: true, value: undefined } : { done: false, value: enc.encode(chunks[i++]) }) }
}
const response = (chunks: string[]) => ({ ok: true, status: 200, statusText: 'OK', body: { getReader: () => reader(chunks) } })
const SSE = ['data: {"choices":[{"delta":{"content":"ok"}}]}\n', 'data: [DONE]\n']
const NDJSON = ['{"message":{"content":"ok"},"done":false}\n', '{"done":true,"eval_count":1,"prompt_eval_count":1}\n']

type P = 'lmstudio' | 'mtplx' | 'openrouter' | 'ollama' | 'nvidia'
const BASE: Record<P, Record<string, unknown>> = {
  lmstudio: { backendProvider: 'lmstudio' },
  mtplx: { backendProvider: 'mtplx', mtplxBaseUrl: 'http://localhost:8000' },
  openrouter: { backendProvider: 'openrouter', openrouterApiKey: 'sk-or-test' },
  ollama: { backendProvider: 'ollama', ollamaBaseUrl: 'http://localhost:11434' },
  nvidia: { backendProvider: 'nvidia', nvidiaApiKey: 'nvapi-test' },
}

const wc: any = { isDestroyed: () => false, send: vi.fn() }

/** The raw request body string and the parsed body. */
async function send(p: P, s: Record<string, unknown>, thinking: boolean): Promise<{ raw: string; body: any }> {
  mockReadSettings.mockReturnValue({ ...BASE[p], ...s })
  mockFetch.mockImplementation(() => Promise.resolve(response(p === 'ollama' ? NDJSON : SSE)))
  const n = mockFetch.mock.calls.length
  await chatService.send({ chatId: 'grid', model: 'm', thinkingMode: thinking ? 'thinking' : 'fast', messages: [{ role: 'user', content: 'hi' }] } as ChatSendPayload, 'm', wc)
  const raw = mockFetch.mock.calls[n][1].body as string
  return { raw, body: JSON.parse(raw) }
}

const slice = (b: any) => {
  const out: Record<string, unknown> = {}
  for (const k of ['temperature', 'top_p', 'max_tokens', 'repeat_penalty', 'reasoning', 'options']) if (k in b) out[k] = b[k]
  return out
}

const opt = <T,>(...v: T[]) => v
function* grid(p: P): Generator<[Record<string, unknown>, boolean]> {
  for (const temperature of opt(undefined, 0, 1.3))
    for (const topP of opt(undefined, 0, 0.5))
      for (const maxOutputTokens of opt(undefined, 2048, 100000))
        for (const unlimitedOutputTokens of opt(undefined, false, true))
          for (const repeatPenalty of opt(undefined, 0, 1.3))
            for (const thinking of [false, true])
              for (const openrouterReasoningEffort of p === 'openrouter' ? opt(undefined, 'auto', 'high') : [undefined]) {
                const s: Record<string, unknown> = {}
                Object.entries({ temperature, topP, maxOutputTokens, unlimitedOutputTokens, repeatPenalty, openrouterReasoningEffort })
                  .forEach(([k, v]) => { if (v !== undefined) s[k] = v })
                yield [s, thinking]
              }
}

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })

describe('samplingPayload equals the sampling slice of the real body', () => {
  it.each(['lmstudio', 'mtplx', 'openrouter', 'ollama', 'nvidia'] as P[])('%s, whole grid', async (p) => {
    let n = 0
    for (const [s, thinking] of grid(p)) {
      const { raw, body } = await send(p, s, thinking)
      if (process.env.GRID_DUMP) appendFileSync(process.env.GRID_DUMP, `${p} ${JSON.stringify(s)} ${thinking}\n${raw}\n`)
      expect({ s, thinking, got: slice(body) }).toEqual({ s, thinking, got: samplingPayload(p, s, { thinking }) })
      n++
    }
    expect(n).toBeGreaterThanOrEqual(486)
  }, 60_000)
})
