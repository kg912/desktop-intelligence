/**
 * specs/provider-settings.md U5: ChatService takes every sampling field from samplingPayload (the function the
 * Request preview also uses), so the preview and the payload cannot drift. samplingPayload is replaced by a
 * sentinel here; the body must carry the sentinel, and nothing of ChatService's own defaults.
 */
import { describe, it, expect, vi } from 'vitest'
import { chatService } from '../ChatService'
import type { ChatSendPayload } from '../../../shared/types'

vi.mock('../../../shared/providerParams', async (orig) => ({
  ...(await orig<typeof import('../../../shared/providerParams')>()),
  samplingPayload: (p: string) => (p === 'ollama'
    ? { options: { temperature: 9.1, top_p: 9.2, num_predict: 9 } }
    : { temperature: 9.1, top_p: 9.2, max_tokens: 9, repeat_penalty: 9.3, reasoning: { effort: 'sentinel' } }),
}))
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

async function body(p: P): Promise<any> {
  mockReadSettings.mockReturnValue({ ...BASE[p], temperature: 0.5 })
  mockFetch.mockImplementation(() => Promise.resolve(response(p === 'ollama' ? NDJSON : SSE)))
  const n = mockFetch.mock.calls.length
  await chatService.send({ chatId: 'src', model: 'm', thinkingMode: 'fast', messages: [{ role: 'user', content: 'hi' }] } as ChatSendPayload, 'm', wc)
  return JSON.parse(mockFetch.mock.calls[n][1].body)
}

describe('ChatService sampling comes from samplingPayload', () => {
  it.each(['lmstudio', 'mtplx', 'openrouter', 'nvidia'] as P[])('%s: flat sampling fields are samplingPayload output', async (p) => {
    const b = await body(p)
    expect([b.temperature, b.top_p, b.max_tokens]).toEqual([9.1, 9.2, 9])
    expect(b.repeat_penalty).toBe(9.3)
    expect(b.reasoning).toEqual({ effort: 'sentinel' })
  })

  it('ollama: options are samplingPayload output', async () => {
    expect((await body('ollama')).options).toEqual({ temperature: 9.1, top_p: 9.2, num_predict: 9 })
  })
})
