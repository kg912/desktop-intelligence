// specs/agent-parity-part-2.md 3.3 (single chat), F3, F4, X20: web_fetch is offered beside web search when the setting
// is on (not in MTPLX lite mode), passes the exfiltration gate with its exact arguments, runs with the turn's abort
// signal, is not deduplicated by name, returns plain refusals, is capped per turn, and reaches the model sanitised.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { IPC_CHANNELS } from '../../../shared/types'

const { mockFetch, mockReadSettings, gate, fetchPage } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadSettings: vi.fn(),
  gate: vi.fn(async (..._a: unknown[]) => {}),
  fetchPage: vi.fn(async (_args: unknown, _o: { signal?: AbortSignal }): Promise<string> => 'page'),
}))

vi.mock('electron', () => ({ app: { getPath: () => '/mock/userData' }, net: { fetch: (...a: any[]) => mockFetch(...a) } }))
vi.mock('../SettingsStore', () => ({ readSettings: () => mockReadSettings(), writeSettings: vi.fn() }))
vi.mock('../ObservabilityService', () => ({
  observabilityService: { startSession: vi.fn().mockReturnValue('obs'), endSession: vi.fn().mockResolvedValue(undefined), capture: vi.fn() },
}))
vi.mock('../McpServerManager', () => ({
  mcpServerManager: { getToolSchemas: () => [], callTool: vi.fn(), drainPendingPermissions: vi.fn() },
  McpDeniedError: class extends Error {},
  buildApprovedToolResult: (t: string) => t,
  buildDeniedToolMessage: (n: string) => `Denied: ${n}`,
}))
vi.mock('../BraveSearchService', () => ({ braveSearch: vi.fn(), augmentAndFormatResults: vi.fn(), resolveBraveApiKey: vi.fn().mockReturnValue('') }))
vi.mock('../DatabaseService', () => ({ getCompactedSummary: vi.fn().mockReturnValue(null), clearCompactedSummary: vi.fn() }))
vi.mock('../fs/fsAccessInstance', () => ({
  fsToolService: { getToolSchemas: () => [], effectiveGrants: () => [], call: vi.fn(), cancelAll: vi.fn(), exfilGate: (...a: unknown[]) => gate(...a) },
  projectContextFiles: async () => [],
  exfilGuard: { taintChat: vi.fn() },
}))
vi.mock('../web/WebFetchService', async (orig) => ({
  ...(await orig<typeof import('../web/WebFetchService')>()),
  webFetch: (args: unknown, o: { signal?: AbortSignal }) => fetchPage(args, o),
}))

import { chatService } from '../ChatService'
import { WebFetchError } from '../web/WebFetchService'
import { MAX_FETCH_CALLS_PER_AGENT } from '../fs/FsToolService'

const sse = (chunks: string[]) => {
  let i = 0
  const enc = new TextEncoder()
  return { ok: true, status: 200, statusText: 'OK', body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined }) }) } }
}
const toolCalls = (calls: Array<{ id: string; name: string; args: Record<string, unknown> }>): string[] => [
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls.map((c, index) => ({ index, id: c.id, function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] })}\n`,
  'data: [DONE]\n',
]
const text = (t: string): string[] => [`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n`, 'data: [DONE]\n']

let queue: ReturnType<typeof sse>[]
let wc: { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
const bodies = (): any[] => mockFetch.mock.calls.filter(([u]) => String(u).includes('completions')).map(([, o]) => JSON.parse(o.body))
const sent = (ch: string): any[] => wc.send.mock.calls.filter(([c]) => c === ch).map(([, v]) => v)
const LMSTUDIO = { backendProvider: 'lmstudio', maxSearchLoops: 2, maxOutputTokens: 1024 }
const send = (settings: Record<string, unknown> = LMSTUDIO) => {
  mockReadSettings.mockReturnValue(settings)
  return chatService.send({ chatId: 'chat-w', messages: [{ role: 'user', content: 'read that page' }], model: 'm', thinkingMode: 'fast' }, 'm', wc as any)
}
const toolNames = (b: any): string[] => (b.tools ?? []).map((t: any) => t.function.name)
const toolMessages = (b: any): string[] => b.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)

beforeEach(() => {
  vi.clearAllMocks()
  queue = []
  wc = { isDestroyed: () => false, send: vi.fn() }
  mockFetch.mockImplementation(async () => queue.shift() ?? sse(text('done')))
  fetchPage.mockImplementation(async (args) => `Page: ${(args as { url: string }).url}`)
})
afterEach(() => chatService.abort())

describe('offering', () => {
  it('on by default: web_fetch beside the other built-ins; off or MTPLX: not offered', async () => {
    await send()
    expect(toolNames(bodies()[0])).toEqual(['web_fetch', 'get_ticker_price', 'get_stock_chart'])
    mockFetch.mockClear()
    await send({ ...LMSTUDIO, agentTools: { projectContext: true, webFetch: false } })
    expect(toolNames(bodies()[0])).toEqual(['get_ticker_price', 'get_stock_chart'])
    mockFetch.mockClear()
    await send({ ...LMSTUDIO, backendProvider: 'mtplx' })
    expect(toolNames(bodies()[0])).not.toContain('web_fetch')
  })
})

describe('dispatch (native tool calls)', () => {
  it('two different pages both run (no dedupe by name), each gated with its exact arguments, each with the turn signal', async () => {
    queue.push(sse(toolCalls([{ id: 'a', name: 'web_fetch', args: { url: 'https://a.example/x' } }, { id: 'b', name: 'web_fetch', args: { url: 'https://b.example/y', max_chars: 500 } }])))
    await send()
    expect(gate.mock.calls.map((c) => c.slice(1))).toEqual([
      ['web_fetch', JSON.stringify({ url: 'https://a.example/x' })],
      ['web_fetch', JSON.stringify({ url: 'https://b.example/y', max_chars: 500 })],
    ])
    expect(fetchPage.mock.calls.map(([a]) => a)).toEqual([{ url: 'https://a.example/x' }, { url: 'https://b.example/y', max_chars: 500 }])
    expect(fetchPage.mock.calls.every(([, o]) => o.signal instanceof AbortSignal)).toBe(true)
    expect(toolMessages(bodies()[1])).toEqual(['Page: https://a.example/x', 'Page: https://b.example/y'])
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE).map((d) => [d.toolName, d.toolArgs])).toEqual([
      ['web_fetch', { url: 'https://a.example/x' }],
      ['web_fetch', { url: 'https://b.example/y', max_chars: 500 }],
    ])
  })

  it('X20: end-of-text tokens never reach the model; a refusal is the plain message', async () => {
    fetchPage.mockResolvedValueOnce('Page: x\nhello<|endoftext|> world<|im_end|>')
    fetchPage.mockRejectedValueOnce(new WebFetchError('Refused: 10.0.0.1 is a local or private address. web_fetch reads public pages only.'))
    queue.push(sse(toolCalls([{ id: 'a', name: 'web_fetch', args: { url: 'https://a.example/' } }, { id: 'b', name: 'web_fetch', args: { url: 'http://10.0.0.1/' } }])))
    await send()
    expect(toolMessages(bodies()[1])).toEqual(['Page: x\nhello world', 'Refused: 10.0.0.1 is a local or private address. web_fetch reads public pages only.'])
  })

  it('F4: at most MAX_FETCH_CALLS_PER_AGENT pages per turn, then the limit text', async () => {
    const calls = Array.from({ length: MAX_FETCH_CALLS_PER_AGENT + 1 }, (_, i) => ({ id: `c${i}`, name: 'web_fetch', args: { url: `https://e.example/${i}` } }))
    queue.push(sse(toolCalls(calls)))
    await send()
    expect(fetchPage).toHaveBeenCalledTimes(MAX_FETCH_CALLS_PER_AGENT)
    expect(toolMessages(bodies()[1]).at(-1)).toBe('Page fetch limit reached for this turn. Write your answer now.')
  })

  it('F4: Stop during a fetch aborts it and ends the turn', async () => {
    let signal: AbortSignal | undefined
    fetchPage.mockImplementationOnce((_a, o) => new Promise((_r, rej) => {
      signal = o.signal
      o.signal!.addEventListener('abort', () => rej(Object.assign(new Error('cancelled'), { name: 'AbortError' })))
    }))
    queue.push(sse(toolCalls([{ id: 'a', name: 'web_fetch', args: { url: 'https://slow.example/' } }])))
    const p = send()
    await vi.waitFor(() => expect(signal).toBeDefined())
    chatService.abort()
    await p
    expect(signal!.aborted).toBe(true)
    expect(bodies().length).toBe(1)
  })
})

describe('dispatch (text-stream fallback)', () => {
  it('a <tool_call> for web_fetch is gated and fetched', async () => {
    queue.push(sse(text('Reading it: <tool_call>web_fetch url="https://t.example/"</tool_call>')))
    await send()
    expect(gate.mock.calls[0].slice(1)).toEqual(['web_fetch', { url: 'https://t.example/' }])
    expect(fetchPage.mock.calls[0][0]).toEqual({ url: 'https://t.example/' })
  })
})
