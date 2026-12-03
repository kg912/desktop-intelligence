// H2 (specs/agent-harness-reliability.md 5.2): the renderer keeps an agent turn's transcript on its message, saves it,
// sends it on the next turn, and still saves it when the turn ended in an error.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../renderer/src/store/ModelStore', () => ({
  useModelStore: () => ({ selectedModel: 'm', thinkingMode: 'fast', setContextUsage: () => {} }),
}))

import { useChat } from '../../renderer/src/hooks/useChat'
import { completedMessages, streamingMessage, isStreamingSignal } from '../../renderer/src/signals/chatSignals'

type Handler = (...a: unknown[]) => void
let handlers: Record<string, Handler>
let api: Record<string, ReturnType<typeof vi.fn>>
const T = [
  { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fs_read', arguments: '{"path":"/Users/you/project/a.md"}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: 'A' },
  { role: 'assistant', content: 'Read it.' },
]
const STATS = { ttft: 1, tokensPerSec: 1, totalMs: 1, totalTokens: 1 }

beforeEach(() => {
  completedMessages.value = []; streamingMessage.value = null; isStreamingSignal.value = false
  handlers = {}
  const on = (name: string) => vi.fn((cb: Handler) => { handlers[name] = cb; return () => { delete handlers[name] } })
  api = {
    onChatStreamChunk: on('chunk'), onChatStreamEnd: on('end'), onChatError: on('error'),
    onChatStreamToolStart: on('toolStart'), onChatStreamToolDone: on('toolDone'), onChatStreamToolError: on('toolError'), onChatStreamToolOutput: on('toolOutput'),
    onChatStreamSkill: on('skill'), onChatStreamStockChartReady: on('chart'),
    sendChatMessage: vi.fn(async () => {}), abortChat: vi.fn(), saveMessage: vi.fn(async () => {}),
    getModelConfig: vi.fn(async () => ({ contextLength: 32768 })), getSettings: vi.fn(async () => ({})),
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, { get: (t, k: string) => t[k] ?? vi.fn(async () => undefined) })
})

describe('useChat transcript', () => {
  it('saved with the message, kept out of its stats, and replayed on the next send', async () => {
    const hook = renderHook(() => useChat({ chatId: 'chat-1' }))
    await act(async () => { await hook.result.current.sendMessage('read a.md') })
    act(() => handlers.chunk('Read it.'))
    act(() => handlers.end({ ...STATS, transcript: T }))
    const msg = completedMessages.value.at(-1)!
    expect(msg.transcript).toEqual(T)
    expect((msg.stats as Record<string, unknown>).transcript).toBeUndefined()
    expect(api.saveMessage.mock.calls.at(-1)![7]).toBe(JSON.stringify(T))
    await act(async () => { await hook.result.current.sendMessage('and now?') })
    const wire = api.sendChatMessage.mock.calls.at(-1)![0].messages
    expect(wire.slice(1, 4)).toEqual(T.map((m) => ({ ...m, fromTranscript: true })))
  })

  it('an error turn: the transcript on the end that follows is saved with the errored message', async () => {
    const hook = renderHook(() => useChat({ chatId: 'chat-1' }))
    await act(async () => { await hook.result.current.sendMessage('read a.md') })
    act(() => handlers.chunk('partial'))
    act(() => handlers.error('The provider reported an error'))
    act(() => handlers.end({ ...STATS, endReason: 'error', transcript: T }))
    const last = api.saveMessage.mock.calls.at(-1)!
    expect([last[2], last[3], last[7]]).toEqual(['assistant', 'partial', JSON.stringify(T)])
    expect(completedMessages.value.filter((m) => m.role === 'assistant')).toHaveLength(1)
    expect(completedMessages.value.at(-1)!.transcript).toEqual(T)
  })

  it('the reset sentinel drops only the text streamed since the last tool started (H4 mid-stream retry)', async () => {
    const hook = renderHook(() => useChat({ chatId: 'chat-1' }))
    await act(async () => { await hook.result.current.sendMessage('read a.md') })
    act(() => handlers.chunk('Reading it. '))
    act(() => handlers.toolStart({ query: 'a.md', toolName: 'fs_read' }))
    act(() => handlers.toolDone({ toolName: 'fs_read', results: [], formattedContent: 'A' }))
    act(() => handlers.chunk('Half an ans'))
    act(() => handlers.chunk('\x00RESET\x00'))
    act(() => handlers.chunk('The file says A.'))
    act(() => handlers.end({ ...STATS, transcript: T }))
    const msg = completedMessages.value.at(-1)!
    expect(api.saveMessage.mock.calls.at(-1)![3]).toBe('Reading it. The file says A.')
    expect(msg.blocks!.map((b) => b.type)).toEqual(['answer', 'search', 'answer'])
    expect(JSON.stringify(msg.blocks)).not.toContain('Half an ans')
  })
})
