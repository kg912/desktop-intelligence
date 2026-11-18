// SKILLS spec §08: the builder's save_skill_draft tool is offered only on turns where skill-builder is loaded (by
// slash/auto context or by load_skill), writes a draft and nothing else, and is never in the default tool list.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { makeService } from '../skills/__tests__/helpers'
import type { SkillService } from '../skills/SkillService'
import { SkillDrafts } from '../skills/SkillDrafts'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const { mockFetch, mockReadSettings, box } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadSettings: vi.fn(),
  box: { svc: null as SkillService | null, drafts: null as any },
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
  skillDrafts: () => box.drafts,
}))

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

const useSvc = () => {
  const m = makeService()
  box.svc = m.svc
  box.drafts = new SkillDrafts({ dir: mkdtempSync(join(tmpdir(), 'di-cd-')), svc: m.svc, countTokens: (t: string) => t.length })
  return m
}

describe('save_skill_draft', () => {
  it('is not offered by default', async () => {
    useSvc()
    await send()
    expect(toolNames(bodies()[0])).not.toContain('save_skill_draft')
  })

  it('offered when /skill-builder put the skill in context; a call saves a draft only (not a skill, not enabled)', async () => {
    const m = useSvc()
    queue.push(sse(toolCall('t1', 'save_skill_draft', { name: 'weekly-report', description: 'Use when notes.', body: 'Steps.' })))
    await send({}, { skillContext: '[Skill: skill-builder]\n…\n[End of skill: skill-builder]' })
    expect(toolNames(bodies()[0])).toContain('save_skill_draft')
    expect(box.drafts.list().map((d: { name: string; author: string }) => [d.name, d.author])).toEqual([['weekly-report', 'model']])
    expect(m.svc.get('weekly-report')).toBeNull()
    const tool = bodies()[1].messages.find((x: any) => x.role === 'tool')
    expect(tool.content).toMatch(/^Draft "weekly-report" saved for review in Settings → Skills → Drafts \(body \d+ tokens\)\. The user can test and publish it there; it is not active yet\.$/)
  })

  it('offered after the model loads skill-builder with load_skill (same turn, next request)', async () => {
    const m = useSvc()
    m.add('other') // something indexed so load_skill is offered
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'skill-builder' })))
    await send()
    expect(toolNames(bodies()[0])).not.toContain('save_skill_draft')
    expect(toolNames(bodies()[1])).toContain('save_skill_draft')
  })
})
