// specs/agent-harness-reliability.md 5.11 (R15): single chat records every request of a turn for observability:
// messages_sent with the tool set, then request_end with usage and end reason. fetch, settings and the log are mocked.
import { describe, it, expect, vi } from 'vitest'
import { chatService } from '../ChatService'
import { observabilityService } from '../ObservabilityService'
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

const call = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"get_ticker_price","arguments":"{}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":11,"completion_tokens":4}}\n'
const done = 'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":2}}\n'
const wc: any = { isDestroyed: () => false, send: vi.fn() }

describe('R15: every request of a turn is recorded', () => {
  it('two requests: two messages_sent with the tool set, two request_end with usage and end reason', async () => {
    mockReadSettings.mockReturnValue({ backendProvider: 'openrouter', openrouterApiKey: 'sk-or-test' })
    const bodies = [[call, 'data: [DONE]\n'], [done, 'data: [DONE]\n']]
    mockFetch.mockImplementation((url: string) => Promise.resolve(String(url).includes('openrouter.ai') ? response(bodies.shift()!) : { ok: false, status: 404, statusText: 'x', text: async () => '', json: async () => ({}) }))
    await chatService.send({ chatId: 'obs', model: 'm', thinkingMode: 'fast', messages: [{ role: 'user', content: 'price of X?' }] } as ChatSendPayload, 'm', wc)
    const events = (observabilityService.capture as any).mock.calls.map((c: any[]) => c[1]).filter((e: any) => e.type === 'messages_sent' || e.type === 'request_end')
    expect(events.map((e: any) => e.type)).toEqual(['messages_sent', 'request_end', 'messages_sent', 'request_end'])
    expect(events[0].payload.tools).toContain('get_ticker_price')
    expect(events[1].payload).toEqual({ usage: { promptTokens: 11, completionTokens: 4 }, endReason: 'tool_calls' })
    expect(events[3].payload).toEqual({ usage: { promptTokens: 30, completionTokens: 2 }, endReason: 'stop' })
  })
})
