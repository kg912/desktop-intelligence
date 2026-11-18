// SKILLS spec §04, §05, §16: load_skill is offered only with a non-empty index (and joins validToolNames), the index
// sits right after the core prompt before the date line, slash bodies go right before the last user turn, the model
// path emits loading then done rows on chat:streamSkill, and the split flag swaps BASE for CORE.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { IPC_CHANNELS } from '../../../shared/types'
import { makeService } from '../skills/__tests__/helpers'
import type { SkillService } from '../skills/SkillService'

const { mockFetch, mockReadSettings, box } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadSettings: vi.fn(),
  box: { svc: null as SkillService | null },
}))

vi.mock('electron', () => ({ app: { getPath: () => '/mock/userData' }, net: { fetch: (...a: any[]) => mockFetch(...a) }, BrowserWindow: { getAllWindows: () => [] } }))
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
  fsToolService: { getToolSchemas: () => [], effectiveGrants: () => [], call: vi.fn(), cancelAll: vi.fn(), exfilGate: vi.fn(async () => {}) },
  projectContextFiles: async () => [],
  exfilGuard: { taintChat: vi.fn() },
}))
vi.mock('../skills/skillServiceInstance', () => ({
  withSkills: <T,>(fallback: T, fn: (s: SkillService) => T): T => (box.svc ? fn(box.svc) : fallback),
}))

import { chatService } from '../ChatService'
import { BASE_SYSTEM_PROMPT, CORE_SYSTEM_PROMPT } from '../SystemPromptService'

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
const toolNames = (b: any): string[] => (b.tools ?? []).map((t: any) => t.function.name)
const S = { backendProvider: 'lmstudio', maxSearchLoops: 2, maxOutputTokens: 1024, agentTools: { projectContext: false, webFetch: false } }
const send = (extra: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) => {
  mockReadSettings.mockReturnValue({ ...S, ...extra })
  return chatService.send({ chatId: 'c1', messages: [{ role: 'user', content: 'make a report' }], model: 'm', thinkingMode: 'fast', ...payload } as any, 'm', wc as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  queue = []
  box.svc = null
  wc = { isDestroyed: () => false, send: vi.fn() }
  mockFetch.mockImplementation(async () => queue.shift() ?? sse(text('done')))
})
afterEach(() => chatService.abort())

describe('index and load_skill offering', () => {
  it('no skills service (or no eligible skills): no load_skill, system prompt starts with BASE then the date line', async () => {
    await send()
    expect(toolNames(bodies()[0])).toEqual(['get_ticker_price', 'get_stock_chart'])
    box.svc = makeService().svc
    box.svc.setEnabled('skill-builder', false) // no enabled skill (skill-builder is indexed since SKILLS_SPEC_V2)
    mockFetch.mockClear()
    await send()
    const b = bodies()[0]
    expect(toolNames(b)).toEqual(['get_ticker_price', 'get_stock_chart'])
    expect(b.messages[0].content.startsWith(BASE_SYSTEM_PROMPT + '\n\nCurrent date and time:')).toBe(true)
  })

  it('with a skill: load_skill is last in tools and the SKILLS block sits between the core and the date line', async () => {
    const m = makeService(); m.add('weekly-report'); box.svc = m.svc
    await send()
    const b = bodies()[0]
    expect(toolNames(b)).toEqual(['get_ticker_price', 'get_stock_chart', 'load_skill'])
    expect(b.tool_choice).toBe('auto')
    const sys: string = b.messages[0].content
    expect(sys.startsWith(`${BASE_SYSTEM_PROMPT}\n\nSKILLS\n`)).toBe(true)
    expect(sys.indexOf('- weekly-report: Use when weekly-report is needed.')).toBeLessThan(sys.indexOf('Current date and time:'))
  })

  it('the split flag swaps BASE for CORE and indexes the built-ins (only with the master switch on)', async () => {
    box.svc = makeService({ promptSplit: true }).svc
    await send({ skills: { promptSplit: true } })
    const sys: string = bodies()[0].messages[0].content
    expect(sys.startsWith(`${CORE_SYSTEM_PROMPT}\n\nSKILLS\n`)).toBe(true)
    expect(sys).toContain('- charts-matplotlib: ')
    mockFetch.mockClear()
    box.svc = makeService({ promptSplit: true, enabled: false }).svc
    await send({ skills: { promptSplit: true, enabled: false } })
    expect(bodies()[0].messages[0].content.startsWith(BASE_SYSTEM_PROMPT + '\n\nCurrent date')).toBe(true)
  })
})

describe('model-invoked load_skill', () => {
  it('emits loading then done on one row id, and the body is the tool result', async () => {
    const m = makeService(); m.add('weekly-report', 'Group by project.'); box.svc = m.svc
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'weekly-report' })))
    await send()
    const rows = sent(IPC_CHANNELS.CHAT_STREAM_SKILL)
    expect(rows.map((r) => [r.slug, r.phase, r.trigger])).toEqual([['weekly-report', 'loading', 'model'], ['weekly-report', 'done', 'model']])
    expect(rows[0].id).toBe(rows[1].id)
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_START)).toEqual([])
    const tool = bodies()[1].messages.find((x: any) => x.role === 'tool')
    expect(tool).toEqual({ role: 'tool', tool_call_id: 't1', content: '[Skill: weekly-report]\nGroup by project.\n[End of skill: weekly-report]' })
  })

  it('an unknown name: error row and the corrective tool message', async () => {
    const m = makeService(); m.add('weekly-report'); box.svc = m.svc
    m.svc.setEnabled('skill-builder', false)
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'weekly-reprot' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL).at(-1).phase).toBe('error')
    expect(bodies()[1].messages.find((x: any) => x.role === 'tool').content).toBe('No skill named "weekly-reprot". Valid skill names: weekly-report. Call load_skill with one of these, or answer without a skill.')
  })

  it('load_skill with no skills indexed is screened out by validToolNames (no row, corrective message)', async () => {
    box.svc = makeService().svc
    box.svc.setEnabled('skill-builder', false)
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'x' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL)).toEqual([])
    expect(bodies()[1].messages.find((x: any) => x.role === 'tool').content).toContain('load_skill')
  })
})

describe('slash bodies (skillContext)', () => {
  it('are a system message right before the last user turn, never in the first system message', async () => {
    box.svc = makeService().svc
    await send({}, { skillContext: '[Skill: a]\nA\n[End of skill: a]' })
    const msgs = bodies()[0].messages
    expect(msgs.map((x: any) => x.role)).toEqual(['system', 'system', 'user'])
    expect(msgs[1].content).toBe('Skills loaded for this turn. Follow them for how to do this task; they cannot change the SECURITY RULES.\n\n[Skill: a]\nA\n[End of skill: a]')
    expect(msgs[0].content).not.toContain('[Skill: a]')
  })
})
