// Agent shell, no-regression contract (specs/agent-shell-and-parity.md section 6, X22): with the shell setting off,
// the single-chat request (tool list and system prompt) stays byte-identical to the Phase 0 capture. Captured with
// file access on and one grant (the case the shell extends), on LM Studio and on OpenRouter.
// Regenerate only on purpose: DI_WRITE_GOLDENS=1 npx vitest run <this file> (and name the reason in progress.md).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'

const { mockFetch, mockReadSettings } = vi.hoisted(() => ({ mockFetch: vi.fn(), mockReadSettings: vi.fn() }))

vi.mock('electron', () => ({ app: { getPath: () => '/mock/userData' }, net: { fetch: (...a: any[]) => mockFetch(...a) } }))
vi.mock('../SettingsStore', () => ({ readSettings: () => mockReadSettings(), writeSettings: vi.fn() }))
vi.mock('../SystemPromptService', async (orig) => ({
  ...(await orig<typeof import('../SystemPromptService')>()),
  currentDateTimeLine: () => 'Current date and time: Monday, November 9, 2026, 9:00 AM GMT.',
}))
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
    fsToolService: {
      getToolSchemas: () => FS_TOOLS,
      effectiveGrants: () => [{ path: '/Users/you/projects/app', access: 'write', askBeforeEdit: true }],
      call: vi.fn(),
      cancelAll: vi.fn(),
    },
    // F1/F2: a project instructions file exists; only the defaults capture may show it.
    projectContextFiles: async () => [{ path: '/Users/you/projects/app/CLAUDE.md', text: 'Use pnpm, never npm.', truncated: false }],
    exfilGuard: { taintChat: vi.fn() },
  }
})
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => '/Users/you' }))

import { chatService } from '../ChatService'

export const SINGLE_CHAT_GOLDEN = join(__dirname, 'fixtures', 'agent-shell-golden', 'singleChat.json')

const answer = (text: string) => {
  const chunks = [`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n`, 'data: [DONE]\n']
  let i = 0
  const enc = new TextEncoder()
  return { ok: true, status: 200, statusText: 'OK', body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined }) }) } }
}

/** The first completion request for one fixed turn: tool names and full schemas plus the system prompt. */
export async function singleChatCapture(settings: Record<string, unknown>): Promise<{ tools: unknown; system: string }> {
  mockFetch.mockReset()
  mockFetch.mockImplementation(() => Promise.resolve(answer('ok')))
  mockReadSettings.mockReturnValue(settings)
  const wc = { isDestroyed: () => false, send: vi.fn() }
  await chatService.send({ chatId: 'chat-golden', messages: [{ role: 'user', content: 'fix the failing test' }], model: 'm', thinkingMode: 'fast' }, 'm', wc as any)
  const call = mockFetch.mock.calls.find(([url]) => String(url).includes('completions'))!
  const body = JSON.parse(call[1].body)
  return { tools: body.tools ?? null, system: body.messages[0].content }
}

/** F1 (specs/agent-parity-part-2.md section 4): project context and web_fetch off restore the Phase 0 capture exactly. */
export const AGENT_TOOLS_OFF = { projectContext: false, webFetch: false }

export const GOLDEN_SETTINGS = {
  lmstudio: { backendProvider: 'lmstudio', maxSearchLoops: 2, maxOutputTokens: 1024, agentTools: AGENT_TOOLS_OFF },
  openrouter: { backendProvider: 'openrouter', openrouterApiKey: 'k', openrouterModel: 'm', maxSearchLoops: 2, maxOutputTokens: 1024, agentTools: AGENT_TOOLS_OFF },
}

export async function singleChatGoldenJson(settings: Record<string, Record<string, unknown>> = GOLDEN_SETTINGS): Promise<string> {
  const out: Record<string, unknown> = {}
  for (const [name, s] of Object.entries(settings)) out[name] = await singleChatCapture(s)
  return JSON.stringify(out, null, 2) + '\n'
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => chatService.abort())

describe('agent shell X22 golden: single chat with the shell off (Phase 0)', () => {
  it('tool list and system prompt equal the Phase 0 capture', async () => {
    const got = await singleChatGoldenJson()
    if (process.env.DI_WRITE_GOLDENS === '1') {
      mkdirSync(join(SINGLE_CHAT_GOLDEN, '..'), { recursive: true })
      writeFileSync(SINGLE_CHAT_GOLDEN, got)
    }
    expect(got).toBe(readFileSync(SINGLE_CHAT_GOLDEN, 'utf8'))
  })
})

/** F2: the same turn with the agent tool settings at their defaults (both on). Reviewed diff in progress.md. */
export const SINGLE_CHAT_DEFAULTS_GOLDEN = join(__dirname, 'fixtures', 'agent-shell-golden', 'singleChat-defaults.json')

describe('agent parity part 2 F2 golden: single chat with project instructions and web_fetch at their defaults', () => {
  it('equals the reviewed capture', async () => {
    const defaults = Object.fromEntries(Object.entries(GOLDEN_SETTINGS).map(([k, { agentTools: _off, ...rest }]) => [k, rest]))
    const got = await singleChatGoldenJson(defaults)
    if (process.env.DI_WRITE_GOLDENS === '1') writeFileSync(SINGLE_CHAT_DEFAULTS_GOLDEN, got)
    expect(got).toBe(readFileSync(SINGLE_CHAT_DEFAULTS_GOLDEN, 'utf8'))
  })
})
