// makeHarness(): mocks ChatService's collaborators, drives the real send() on a virtual clock with a scripted
// backend, and returns a TurnOutcome (spec §2.5). Tests call it once per file (beforeAll); runTurn per case.
import { vi } from 'vitest'
import { tmpdir } from 'os'
import { join } from 'path'
import { makeFakeBackend, type BackendPlan, type RequestLog } from './fakeBackend'
import { makeFakeWebContents, type RecordedEvent } from './fakeWebContents'
import { FakeDeniedError, fsCall, makeFakeTools, type ToolCallLog } from './fakeTools'
import { encodeRequest, isCleanCompletion } from './wire'
import { providerOf, type ProviderFlavour, type Scenario } from './script'
import { classify, type TerminalClass } from './invariants'

export type EndPayload = {
  ttft: number; tokensPerSec: number; totalMs: number; totalTokens: number
  promptTokens?: number; answerTokens?: number; aborted?: boolean
  endReason?: string; notice?: string; usageEstimated?: boolean; generationMs?: number
}

export type TurnOutcome = {
  flavour: ProviderFlavour
  events: RecordedEvent[]
  end: EndPayload | undefined
  endCount: number
  /** Everything streamed to the renderer, as it would accumulate (RESET sentinel applied). */
  text: string
  /** The answer the renderer would show: reasoning removed, a thinking block closed at each tool start (chunkBuffer). */
  answer: string
  errors: string[]
  requests: RequestLog[]
  toolCalls: ToolCallLog[]
  obs: Array<{ type: string; payload: Record<string, unknown> }>
  sendResolved: boolean
  sendThrew: unknown
  startedAt: number
  settledAt: number | null
  stopAt: number | null
  /** Ground truth: the last request the loop made was served a clean, normal completion in full. */
  lastClean: boolean
  terminal: TerminalClass
}

/** Virtual-time cap for one turn. A turn still running past it is a hang (I1/I8). */
export const MAX_TURN_MS = 20 * 60_000

export const FAKE_TOOL = 'fake__echo'

function baseSettings(flavour: ProviderFlavour): Record<string, unknown> {
  return {
    backendProvider: providerOf(flavour),
    openrouterApiKey: 'test-key', // synthetic; the fake backend never checks it
    nvidiaApiKey: 'test-key',
    ollamaBaseUrl: 'http://ollama.test',
    braveSearchEnabled: false,
    agentTools: { webFetch: false, projectContext: false },
    skills: { enabled: false },
    maxOutputTokens: 4096,
  }
}

let shared: Promise<HarnessImpl> | null = null
/** One harness per test file: ChatService binds its mocked collaborators once, at first import. */
export function makeHarness(): Promise<HarnessImpl> {
  shared ??= createHarness()
  return shared
}

async function createHarness() {
  let settings: Record<string, unknown> = {}
  let currentFetch: (url: string, init: never) => Promise<unknown> = async () => { throw new Error('no backend') }
  const tools = makeFakeTools()
  const obs: Array<{ type: string; payload: Record<string, unknown> }> = []
  let runCount = 0
  let fsFiles: Record<string, string> | null = null

  vi.doMock('electron', () => ({
    app: { getPath: () => join(tmpdir(), 'di-fault-harness') },
    net: { fetch: (url: string, init: never) => currentFetch(url, init) },
  }))
  vi.doMock('../../SettingsStore', () => ({ readSettings: () => settings, writeSettings: () => {} }))
  vi.doMock('../../ObservabilityService', () => ({
    observabilityService: {
      startSession: () => 'obs-fault',
      endSession: async () => {},
      capture: (_id: string, e: { type: string; payload: Record<string, unknown> }) => { obs.push({ type: e.type, payload: e.payload }) },
    },
  }))
  vi.doMock('../../McpServerManager', () => ({
    mcpServerManager: tools.manager,
    McpDeniedError: FakeDeniedError,
    buildApprovedToolResult: (t: string) => t,
    buildDeniedToolMessage: (n?: string) => `Denied: ${n ?? ''}`,
  }))
  vi.doMock('../../DatabaseService', () => ({ getCompactedSummary: () => null, clearCompactedSummary: () => {} }))
  // File tools are offered only when a scenario sets setup.fs (an agent turn); otherwise the turn has none, as before.
  vi.doMock('../../fs/fsAccessInstance', async () => {
    const { FS_TOOLS } = await import('../../fs/fsToolSchemas')
    return {
      fsToolService: {
        getToolSchemas: () => (fsFiles ? FS_TOOLS : []),
        effectiveGrants: () => [{ path: '/Users/you/project', access: 'write' }],
        call: async (name: string, args: Record<string, unknown>) => {
          const entry: ToolCallLog = { name, args, t: Date.now(), settled: true }
          tools.calls.push(entry)
          return fsCall(fsFiles ?? {}, name, args)
        },
        cancelAll: () => {},
      },
      projectContextFiles: async () => [],
    }
  })

  const mod = await import('../../ChatService')
  const chatService = mod.chatService

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })

  /** Real macrotask ticks, so promise chains that cross real I/O can settle; timers stay virtual. */
  const realTick = (): Promise<void> => new Promise((res) => setImmediate(res))

  async function runTurn(
    sc: Scenario,
    flavour: ProviderFlavour,
    opts: { plans?: BackendPlan[]; cleanByIndex?: boolean[]; secondSendAt?: number } = {},
  ): Promise<TurnOutcome> {
    settings = { ...baseSettings(flavour), ...(sc.setup?.settings ?? {}) }
    tools.setScript(sc.setup?.tools)
    fsFiles = sc.setup?.fs ? { ...sc.setup.fs } : null
    obs.length = 0
    const react = sc.reactive
    const plans = opts.plans ?? (react
      ? Array.from({ length: 64 }, () => (body: Record<string, unknown>) => { const r = react(body); return { frames: encodeRequest(flavour, r), end: r.end } })
      : sc.requests.map((r) => ({ frames: encodeRequest(flavour, r), end: r.end })))
    const wc = makeFakeWebContents()
    const backend = makeFakeBackend(plans, { repeatLast: sc.repeatLast, eventCount: () => wc.events.length })
    currentFetch = backend.fetch as typeof currentFetch
    const payload = {
      chatId: `fault-chat-${++runCount}`,
      model: 'fault-model',
      thinkingMode: 'thinking',
      ...(sc.setup?.systemPrompt ? { systemPrompt: sc.setup.systemPrompt } : {}),
      messages: [...(sc.setup?.history ?? []), { role: 'user', content: 'Please answer the question.' }],
    }
    const startedAt = Date.now()
    let stopAt: number | null = null
    for (const a of sc.actions ?? []) setTimeout(() => { stopAt ??= Date.now(); chatService.abort() }, a.at)

    let sendResolved = false
    let sendThrew: unknown = undefined
    let settledAt: number | null = null
    void chatService.send(payload as never, 'fault-model', wc as never).then(
      () => { sendResolved = true; settledAt = Date.now() },
      (e) => { sendThrew = e ?? new Error('rejected'); settledAt = Date.now() },
    )
    let secondSettled = opts.secondSendAt === undefined
    if (opts.secondSendAt !== undefined) {
      setTimeout(() => {
        void chatService.send(payload as never, 'fault-model', wc as never).finally(() => { secondSettled = true })
      }, opts.secondSendAt)
    }
    const done = (): boolean => settledAt !== null && secondSettled
    let idle = 0
    while (!done() && Date.now() - startedAt < MAX_TURN_MS) {
      for (let i = 0; i < 3; i++) await realTick()
      if (done()) break
      if (vi.getTimerCount() === 0) { if (++idle > 10) break; continue }
      idle = 0
      await vi.advanceTimersToNextTimerAsync()
    }
    // Clean up a hung turn so it cannot leak into the next case.
    if (!done()) {
      chatService.abort()
      for (let i = 0; i < 20 && !done(); i++) { await realTick(); await vi.advanceTimersByTimeAsync(1000) }
    }
    // Let actions scheduled after the end (L02) fire against the idle service.
    await vi.advanceTimersByTimeAsync(0)
    vi.clearAllTimers()

    const ends = wc.events.filter((e) => e.channel === 'chat:streamEnd')
    let text = ''
    let answer = ''
    let inThink = false
    // The renderer's reset drops what streamed since the last tool start (that request's partial text).
    let mark = { text: 0, answer: 0 }
    for (const e of wc.events) {
      if (e.channel === 'chat:streamToolStart') { inThink = false; mark = { text: text.length, answer: answer.length } }
      if (e.channel !== 'chat:streamChunk') continue
      if (e.data === '\x00RESET\x00') { text = text.slice(0, mark.text); answer = answer.slice(0, mark.answer); inThink = false; continue }
      text += String(e.data)
      for (const part of String(e.data).split(/(<think>|<\/think>)/)) {
        if (part === '<think>') inThink = true
        else if (part === '</think>') inThink = false
        else if (!inThink) answer += part
      }
    }
    const lastIdx = backend.log.length - 1
    const lastScript = react && lastIdx >= 0 ? react(backend.log[lastIdx].body) : sc.requests[Math.min(lastIdx, sc.requests.length - 1)]
    const lastClean = lastIdx >= 0 && (opts.cleanByIndex
      ? !!opts.cleanByIndex[Math.min(lastIdx, opts.cleanByIndex.length - 1)] && backend.log[lastIdx].state !== 'open'
      : backend.log[lastIdx].state === 'closed' && !!lastScript && isCleanCompletion(lastScript))
    const outcome: Omit<TurnOutcome, 'terminal'> = {
      flavour,
      events: wc.events,
      end: ends[0]?.data as EndPayload | undefined,
      endCount: ends.length,
      text,
      answer,
      errors: wc.events.filter((e) => e.channel === 'chat:error').map((e) => String(e.data)),
      requests: backend.log,
      toolCalls: tools.calls.slice(),
      obs: obs.slice(),
      sendResolved,
      sendThrew,
      startedAt,
      settledAt,
      stopAt,
      lastClean,
    }
    return { ...outcome, terminal: classify(outcome) }
  }

  return { runTurn, chatService, tools, mod, files: () => fsFiles }
}

type HarnessImpl = Awaited<ReturnType<typeof createHarness>>
export type Harness = HarnessImpl
