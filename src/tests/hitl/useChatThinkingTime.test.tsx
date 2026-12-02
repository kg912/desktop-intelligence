// specs/chat-renderer-rebuild.md 5.5: useChat stamps a live thinking block's startedAt and endedAt with the clock, so
// "Thought for Xs" is a fact of the block (saved with it), not of when its row mounted. A tool call or the stream end
// closes an open thinking block. (Harness as in useChatFaults.test.tsx.)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../renderer/src/store/ModelStore', () => ({
  useModelStore: () => ({ selectedModel: 'fault-model', thinkingMode: 'thinking', setContextUsage: () => {} }),
}))

import { useChat } from '../../renderer/src/hooks/useChat'
import { completedMessages, streamingMessage, isStreamingSignal } from '../../renderer/src/signals/chatSignals'

type Handler = (...a: unknown[]) => void
let handlers: Record<string, Handler>
let api: Record<string, ReturnType<typeof vi.fn>>

function installApi() {
  handlers = {}
  const on = (name: string) => vi.fn((cb: Handler) => { handlers[name] = cb; return () => { delete handlers[name] } })
  api = {
    onChatStreamChunk: on('chunk'), onChatStreamEnd: on('end'), onChatError: on('error'),
    onChatStreamToolStart: on('toolStart'), onChatStreamToolDone: on('toolDone'), onChatStreamToolError: on('toolError'), onChatStreamToolOutput: on('toolOutput'),
    onChatStreamSkill: on('skill'), onChatStreamStockChartReady: on('chart'),
    sendChatMessage: vi.fn(async () => {}), abortChat: vi.fn(), saveMessage: vi.fn(async () => {}),
    newChat: vi.fn(async (id: string, title: string) => ({ id, title })),
    getModelConfig: vi.fn(async () => ({ contextLength: 32768 })),
    getChatSystemInstructions: vi.fn(async () => ''), setChatSystemInstructions: vi.fn(async () => {}),
    getSettings: vi.fn(async () => ({})),
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, { get: (t, k: string) => t[k] ?? vi.fn(async () => undefined) })
}

async function startTurn() {
  const hook = renderHook(() => useChat({ chatId: 'chat-1' }))
  await act(async () => { await hook.result.current.sendMessage('question') })
  return hook
}

const lastAssistant = () => completedMessages.value.filter((m) => m.role === 'assistant').at(-1)
const thinking = () => (lastAssistant()?.blocks ?? []).filter((b) => b.type === 'thinking') as Array<{ startedAt?: number; endedAt?: number }>

describe('thinking timestamps (useChat)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    vi.setSystemTime(100_000)
    completedMessages.value = []
    streamingMessage.value = null
    isStreamingSignal.value = false
    installApi()
  })
  afterEach(() => { vi.useRealTimers() })
  const end = () => act(() => handlers.end({ ttft: 1, tokensPerSec: 1, totalMs: 1, totalTokens: 3, aborted: false, endReason: 'stop' }))

  it('the close tag stamps endedAt; the saved blocks carry both', async () => {
    await startTurn()
    act(() => handlers.chunk('<think>step one'))
    act(() => { vi.advanceTimersByTime(6_000); handlers.chunk(' and two</think>Answer.') })
    end()
    expect(thinking()).toEqual([expect.objectContaining({ startedAt: 100_000, endedAt: 106_000 })])
    const saved = api.saveMessage.mock.calls.filter((c) => c[2] === 'assistant').at(-1)!
    expect(String(saved[6])).toContain('"startedAt":100000')
  })

  it('a tool call closes an open thinking block', async () => {
    await startTurn()
    act(() => handlers.chunk('<think>planning'))
    act(() => { vi.advanceTimersByTime(3_000); handlers.toolStart({ query: 'q', toolName: 'brave_web_search' }) })
    end()
    expect(thinking()[0]).toEqual(expect.objectContaining({ startedAt: 100_000, endedAt: 103_000 }))
  })

  it('the stream end closes an open thinking block', async () => {
    await startTurn()
    act(() => handlers.chunk('<think>never closed'))
    act(() => { vi.advanceTimersByTime(2_000) })
    end()
    expect(thinking()[0]).toEqual(expect.objectContaining({ startedAt: 100_000, endedAt: 102_000 }))
  })
})
