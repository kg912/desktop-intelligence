/**
 * specs/lms-load-controls.md 7 and 8: the warm-up request equals a new chat's first request except max_tokens, and
 * turn N+1's history is byte-identical to what turn N sent (the thinking prefix is on every user message).
 * fetch and settings are the only mocks, as in ChatService.perRequest.test.ts.
 */
import { describe, it, expect, vi } from 'vitest'
import { chatService, WARM_UP_TEXT } from '../ChatService'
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
const SSE = ['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']
const respond = () => Promise.resolve({ ok: true, status: 200, statusText: 'OK', body: { getReader: () => reader(SSE) } })
const wc: any = { isDestroyed: () => false, send: vi.fn() }
const SETTINGS = { backendProvider: 'lmstudio', systemPrompt: '  Be brief.  ', maxOutputTokens: 4096 }

async function bodiesOf(run: () => Promise<void>, settings: Record<string, unknown> = SETTINGS): Promise<any[]> {
  mockReadSettings.mockReturnValue(settings)
  mockFetch.mockImplementation(respond)
  const n = mockFetch.mock.calls.length
  await run()
  return mockFetch.mock.calls.slice(n).map(([, init]) => JSON.parse(init.body))
}

describe('warm-up request', () => {
  it.each(['thinking', 'fast'] as const)('equals a new chat\'s first request except max_tokens (%s)', async (mode) => {
    // A new chat as chat:send hands it to ChatService: the saved prompt (trimmed), no documents, the typed message.
    const chat = await bodiesOf(() => chatService.send({ chatId: 'new-chat', model: 'qwen/q', thinkingMode: mode, systemPrompt: 'Be brief.', hasDocuments: false, messages: [{ role: 'user', content: WARM_UP_TEXT }] } as ChatSendPayload, 'qwen/q', wc))
    const warm = await bodiesOf(() => chatService.warmUp('qwen/q', mode, new AbortController().signal))
    expect(chat).toHaveLength(1)
    expect(warm).toHaveLength(1)
    expect(warm[0].max_tokens).toBe(1)
    const { max_tokens: _a, ...c } = chat[0]
    const { max_tokens: _b, ...w } = warm[0]
    expect(JSON.stringify(w)).toBe(JSON.stringify(c))
  })

  // specs/lms-mtp.md 6: speculative decoding is a load setting; it never reaches the request.
  it('is unchanged by saved MTP load settings', async () => {
    const plain = await bodiesOf(() => chatService.warmUp('qwen/q', 'thinking', new AbortController().signal))
    const mtp = await bodiesOf(() => chatService.warmUp('qwen/q', 'thinking', new AbortController().signal),
      { ...SETTINGS, lmsLoadSettings: { 'qwen/q': { speculativeMtp: true, draftMaxTokens: 2 } } })
    expect(JSON.stringify(mtp)).toBe(JSON.stringify(plain))
  })

  it('streams nothing to the window', async () => {
    wc.send.mockClear()
    await bodiesOf(() => chatService.warmUp('qwen/q', 'fast', new AbortController().signal))
    expect(wc.send).not.toHaveBeenCalled()
  })
})

describe('prefix stability', () => {
  it('turn N+1 starts with exactly the messages turn N sent', async () => {
    const base = { chatId: 'c', model: 'qwen/q', thinkingMode: 'thinking' as const, systemPrompt: 'Be brief.' }
    const [t1] = await bodiesOf(() => chatService.send({ ...base, messages: [{ role: 'user', content: 'first' }] } as ChatSendPayload, 'qwen/q', wc))
    const [t2] = await bodiesOf(() => chatService.send({ ...base, messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'second' }] } as ChatSendPayload, 'qwen/q', wc))
    expect(JSON.stringify(t2.messages.slice(0, t1.messages.length))).toBe(JSON.stringify(t1.messages))
  })
})
