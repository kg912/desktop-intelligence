// specs/agent-shell-and-parity.md 3.5 (single chat): the shell tools join the tool list after the file tools only
// when ShellTools offers them (never in MTPLX lite mode), the SHELL part follows FILE ACCESS, a bash call goes to
// ShellTools with the chat scope, the turn's signal, the call id and the provider's result limit, its output streams
// on CHAT_STREAM_TOOL_OUTPUT, and the result reaches the model through the usual sanitiser. Off: nothing changes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { IPC_CHANNELS } from '../../../shared/types'

const { mockFetch, mockReadSettings, shellCall, shellOn } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadSettings: vi.fn(),
  shellCall: vi.fn(),
  shellOn: { value: true },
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
vi.mock('../fs/fsAccessInstance', async () => {
  const { FS_TOOLS } = await import('../fs/fsToolSchemas')
  return {
    fsToolService: { getToolSchemas: () => FS_TOOLS.slice(0, 1), effectiveGrants: () => [{ path: '/Users/you/p', access: 'write', askBeforeEdit: false }], call: vi.fn(), cancelAll: vi.fn() },
    projectContextFiles: async () => [],
  }
})
vi.mock('../shell/shellInstance', async () => {
  const { BASH_TOOL } = await import('../shell/shellTools')
  return {
    shellTools: {
      schemas: () => (shellOn.value ? [BASH_TOOL] : []),
      call: (...a: unknown[]) => shellCall(...a),
      systemPart: (chatId: string) => (shellOn.value ? `SHELL\nfor ${chatId}` : null),
      isolationOf: () => 'vm',
    },
  }
})

import { chatService } from '../ChatService'

const sse = (chunks: string[]) => {
  let i = 0
  const enc = new TextEncoder()
  return { ok: true, status: 200, statusText: 'OK', body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined }) }) } }
}
const toolCall = (id: string, name: string, args: Record<string, unknown>): string[] => [
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] })}\n`,
  'data: [DONE]\n',
]
const text = (t: string): string[] => [`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n`, 'data: [DONE]\n']

let queue: ReturnType<typeof sse>[]
let wc: { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
const bodies = (): any[] => mockFetch.mock.calls.filter(([u]) => String(u).includes('completions')).map(([, o]) => JSON.parse(o.body))
const sent = (ch: string): any[] => wc.send.mock.calls.filter(([c]) => c === ch).map(([, v]) => v)
const LMSTUDIO = { backendProvider: 'lmstudio', maxSearchLoops: 2, maxOutputTokens: 1024, agentTools: { projectContext: false, webFetch: false } }
const send = (settings: Record<string, unknown> = LMSTUDIO) => {
  mockReadSettings.mockReturnValue(settings)
  return chatService.send({ chatId: 'chat-s', messages: [{ role: 'user', content: 'run the tests' }], model: 'm', thinkingMode: 'fast' }, 'm', wc as any)
}
const toolNames = (b: any): string[] => (b.tools ?? []).map((t: any) => t.function.name)

beforeEach(() => {
  vi.clearAllMocks()
  shellOn.value = true
  queue = []
  wc = { isDestroyed: () => false, send: vi.fn() }
  mockFetch.mockImplementation(async () => queue.shift() ?? sse(text('done')))
  shellCall.mockImplementation(async (_n: string, _a: unknown, _s: unknown, o: { onOutput?: (c: string) => void }) => {
    o.onOutput?.('PASS 3 tests\n')
    return { ok: true, text: 'exit 0 in /work/p\nPASS 3 tests\n<|endoftext|>' }
  })
})
afterEach(() => chatService.abort())

describe('offering and the system prompt', () => {
  it('on: bash after the file tools, and the SHELL part after FILE ACCESS', async () => {
    await send()
    const b = bodies()[0]
    expect(toolNames(b)).toEqual(['get_ticker_price', 'get_stock_chart', 'fs_request_access', 'bash'])
    const sys: string = b.messages[0].content
    expect(sys.indexOf('SHELL\nfor chat-s')).toBeGreaterThan(sys.indexOf('FILE ACCESS'))
  })

  it('off: no tool, no part; MTPLX lite mode: neither, even when on', async () => {
    shellOn.value = false
    await send()
    expect(toolNames(bodies()[0])).not.toContain('bash')
    expect(bodies()[0].messages[0].content).not.toContain('SHELL')
    shellOn.value = true
    mockFetch.mockClear()
    await send({ ...LMSTUDIO, backendProvider: 'mtplx' })
    expect(toolNames(bodies()[0])).not.toContain('bash')
    expect(bodies()[0].messages[0].content).not.toContain('SHELL')
  })
})

describe('a bash call', () => {
  it('goes to ShellTools with the chat scope, the call id and the signal; streams; reaches the model sanitised', async () => {
    queue = [sse(toolCall('call_1', 'bash', { command: 'npm test', description: 'Run the tests' }))]
    await send()
    expect(shellCall).toHaveBeenCalledWith('bash', { command: 'npm test', description: 'Run the tests' }, { chatId: 'chat-s' }, expect.objectContaining({ callId: 'call_1', signal: expect.any(AbortSignal) }))
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_OUTPUT)).toEqual([{ toolName: 'bash', callId: 'call_1', chunk: 'PASS 3 tests\n' }])
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE).at(-1)).toMatchObject({ toolName: 'bash', formattedContent: 'exit 0 in /work/p\nPASS 3 tests\n<|endoftext|>', toolArgs: { command: 'npm test', description: 'Run the tests' }, callId: 'call_1', shellIsolation: 'vm' })
    const tool = bodies()[1].messages.find((m: any) => m.role === 'tool')
    expect(tool.content).toBe('exit 0 in /work/p\nPASS 3 tests\n')
  })

  it('a denial or refusal is the tool result as is', async () => {
    shellCall.mockResolvedValueOnce({ ok: false, text: 'Denied by your rule "npm *". Do not retry this command.' })
    queue = [sse(toolCall('call_2', 'bash', { command: 'npm publish', description: 'Publish' }))]
    await send()
    expect(bodies()[1].messages.find((m: any) => m.role === 'tool').content).toBe('Denied by your rule "npm *". Do not retry this command.')
  })

  it('v3 V2: a result with isError marks the block failed (isError on TOOL_DONE); the model gets the text, banner first', async () => {
    const banner = '[1 change was NOT saved to your folder: /Users/you/p/.env (matches a blocked file name (.env)). Fix the cause or use fs_edit.]'
    shellCall.mockResolvedValueOnce({ ok: true, isError: true, text: `${banner}\nexit 0 in /work/p\n` })
    queue = [sse(toolCall('call_4', 'bash', { command: 'echo K=1 > .env', description: 'Write' })), sse(text('done'))]
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE).at(-1)).toMatchObject({ toolName: 'bash', callId: 'call_4', isError: true })
    expect(bodies()[1].messages.find((m: any) => m.role === 'tool').content.split('\n')[0]).toBe(banner)
  })

  it('a thrown error reaches the bash block with the command (not an empty "done" block)', async () => {
    shellCall.mockRejectedValueOnce(new Error('Invalid package /x/app.asar'))
    queue = [sse(toolCall('call_3', 'bash', { command: 'pwd', description: 'Where am I' }))]
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR).at(-1)).toMatchObject({ toolName: 'bash', error: 'Invalid package /x/app.asar', toolArgs: { command: 'pwd', description: 'Where am I' } })
  })
})

// ---- specs/agent-shell-v3.md 3.6 (V8), Y17: the round notice on the tool result at 70 % and at cap minus 2 ----
import { roundNotice, MAX_TOOL_ROUNDS } from '../streamPolicy'
describe('Y17: round notice (single chat)', () => {
  it('roundNotice: exact text at 70 % and cap - 2, once each; nothing else; the cap is unchanged', () => {
    expect(MAX_TOOL_ROUNDS).toBe(30)
    const hits = Array.from({ length: 30 }, (_, i) => roundNotice(i + 1, 30)).map((n, i) => (n ? [i + 1, n] : null)).filter(Boolean)
    expect(hits).toEqual([[21, '[round 21 of 30: if you still have to write a file or finish, do it now]'], [28, '[round 28 of 30: if you still have to write a file or finish, do it now]']])
    expect([9, 10].map((r) => roundNotice(r, 12))).toEqual(['[round 9 of 12: if you still have to write a file or finish, do it now]', '[round 10 of 12: if you still have to write a file or finish, do it now]'])
    expect(roundNotice(3, null)).toBeNull()
  })

  it('with the shell offered, the tool results of rounds 21 and 28 end with the notice, and no other does', async () => {
    shellCall.mockImplementation(async (_n: string, a: { command: string }) => ({ ok: true, text: `exit 0 in /work/p\n${a.command}\n` }))
    queue = [...Array.from({ length: 29 }, (_, i) => sse(toolCall(`call_${i}`, 'bash', { command: `echo ${i}`, description: 'n' }))), sse(text('done'))]
    await send({ ...LMSTUDIO, agentMaxToolRounds: 30 }) // H5: the notice follows the saved round limit
    const tools = bodies().at(-1).messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content as string)
    const noted = tools.map((c: string, i: number) => [i + 1, c.split('\n').at(-1)]).filter(([, last]: [number, string]) => last.startsWith('[round'))
    expect(noted).toEqual([[21, '[round 21 of 30: if you still have to write a file or finish, do it now]'], [28, '[round 28 of 30: if you still have to write a file or finish, do it now]']])
  })
})
