// Agent-loop fault harness, renderer side (specs/agent-loop-fault-harness.md §5.7 L06–L08): useChat with a fake IPC
// layer and a virtual clock. L07: a live reasoning stream is never cut by a renderer wall clock. L08: a non-normal end
// shows the surfaced reason from the end payload and persists it. L06: partial content survives an error.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../renderer/src/store/ModelStore', () => ({
  useModelStore: () => ({ selectedModel: 'fault-model', thinkingMode: 'thinking', setContextUsage: () => {} }),
}))

import { useChat } from '../../renderer/src/hooks/useChat'
import { completedMessages, streamingMessage, isStreamingSignal } from '../../renderer/src/signals/chatSignals'
import { caseFor } from '../../main/services/__tests__/faultHarness/knownGaps'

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

describe('agent-loop faults — renderer (useChat)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    completedMessages.value = []
    streamingMessage.value = null
    isStreamingSignal.value = false
    installApi()
  })
  afterEach(() => { vi.useRealTimers() })

  caseFor('L07', 'renderer')('L07 a reasoning stream alive longer than the renderer thinking timer is not aborted', async () => {
    await startTurn()
    act(() => handlers.chunk('<think>start'))
    for (let i = 0; i < 40; i++) { // 40 chunks, 10 s apart: 400 s of live reasoning
      act(() => { vi.advanceTimersByTime(10_000); handlers.chunk(' still thinking') })
    }
    expect(api.abortChat).not.toHaveBeenCalled()
  })

  caseFor('L08', 'renderer')('L08 a non-normal end shows the surfaced reason from the end payload and persists it', async () => {
    await startTurn()
    act(() => handlers.chunk('Half an answer'))
    act(() => handlers.end({ ttft: 1, tokensPerSec: 1, totalMs: 1, totalTokens: 3, aborted: false, endReason: 'stall', notice: 'The model stopped responding. Partial answer kept.' }))
    const msg = lastAssistant()!
    const notice = msg.blocks?.find((b) => b.type === 'notice') as { text?: string; endReason?: string } | undefined
    expect(notice?.text).toBe('The model stopped responding. Partial answer kept.')
    expect(notice?.endReason).toBe('stall')
    const saved = api.saveMessage.mock.calls.at(-1)!
    expect(saved[3]).toBe('Half an answer')
    expect(String(saved[6])).toContain('"type":"notice"')
  })

  it('L08 a normal end adds no notice', async () => {
    await startTurn()
    act(() => handlers.chunk('Full answer.'))
    act(() => handlers.end({ ttft: 1, tokensPerSec: 1, totalMs: 1, totalTokens: 3, aborted: false, endReason: 'stop' }))
    expect(lastAssistant()!.blocks?.some((b) => b.type === 'notice')).toBe(false)
  })

  caseFor('L06', 'renderer')('L06 partial content before an error is persisted with the error as its notice', async () => {
    await startTurn()
    act(() => handlers.chunk('Partial text before the failure'))
    act(() => handlers.error('tool registry unavailable'))
    act(() => handlers.end({ ttft: 1, tokensPerSec: 1, totalMs: 1, totalTokens: 3, aborted: true, endReason: 'error', notice: 'tool registry unavailable' }))
    const assistants = completedMessages.value.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    const saved = api.saveMessage.mock.calls.find((c) => c[2] === 'assistant')
    expect(saved?.[3]).toBe('Partial text before the failure')
    expect(String(saved?.[6])).toContain('tool registry unavailable')
  })
})
