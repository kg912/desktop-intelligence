/**
 * specs/provider-settings.md U6 / section 4.2: evidence that the "instant" connection fields are read per request.
 * Two sends with the value changed in between; the second request must carry the new value. fetch and settings are
 * the only mocks.
 */
import { describe, it, expect, vi } from 'vitest'
import { chatService } from '../ChatService'
import type { ChatSendPayload } from '../../../shared/types'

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

/** URL, headers and parsed body of one send. */
async function send(p: P, s: Record<string, unknown>, model = 'm'): Promise<{ url: string; headers: Record<string, string>; body: any }> {
  mockReadSettings.mockReturnValue({ ...BASE[p], ...s })
  mockFetch.mockImplementation(() => Promise.resolve(response(p === 'ollama' ? NDJSON : SSE)))
  const n = mockFetch.mock.calls.length
  await chatService.send({ chatId: 'pr', model, thinkingMode: 'fast', messages: [{ role: 'user', content: 'hi' }] } as ChatSendPayload, model, wc)
  const [url, init] = mockFetch.mock.calls[n]
  return { url, headers: init.headers, body: JSON.parse(init.body) }
}

describe('connection fields are read per request', () => {
  it('ollamaBaseUrl: the endpoint follows the saved URL', async () => {
    expect((await send('ollama', { ollamaBaseUrl: 'http://localhost:11434' })).url).toBe('http://localhost:11434/api/chat')
    expect((await send('ollama', { ollamaBaseUrl: 'https://ollama.com' })).url).toBe('https://ollama.com/api/chat')
  })

  it('ollamaApiKey: the Authorization header follows the saved key', async () => {
    expect((await send('ollama', { ollamaApiKey: 'k1' })).headers.Authorization).toBe('Bearer k1')
    expect((await send('ollama', { ollamaApiKey: 'k2' })).headers.Authorization).toBe('Bearer k2')
    expect((await send('ollama', { ollamaApiKey: '' })).headers).not.toHaveProperty('Authorization')
  })

  it('openrouterApiKey: the Authorization header follows the saved key', async () => {
    expect((await send('openrouter', { openrouterApiKey: 'sk-or-1' })).headers.Authorization).toBe('Bearer sk-or-1')
    expect((await send('openrouter', { openrouterApiKey: 'sk-or-2' })).headers.Authorization).toBe('Bearer sk-or-2')
  })

  it.each(['ollama', 'openrouter', 'mtplx', 'lmstudio'] as P[])('%s: the body model is the model id of that send', async (p) => {
    expect((await send(p, {}, 'first/model')).body.model).toBe('first/model')
    expect((await send(p, {}, 'second/model')).body.model).toBe('second/model')
  })

  it('mtplxBaseUrl is also read per request by ChatService (the restart is for the MTPLX server port, read at boot)', async () => {
    expect((await send('mtplx', { mtplxBaseUrl: 'http://localhost:6000' })).url).toBe('http://localhost:6000/v1/chat/completions')
  })
})
