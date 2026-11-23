// SKILLS spec §04, §05, §16: load_skill is offered only with a non-empty index (and joins validToolNames), the index
// sits right after the core prompt before the date line, slash bodies go right before the last user turn, the model
// path emits loading then done rows on chat:streamSkill, and the split flag swaps BASE for CORE.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { IPC_CHANNELS } from '../../../shared/types'
import { builtinsOff, makeService } from '../skills/__tests__/helpers'
import type { SkillService } from '../skills/SkillService'

const { mockFetch, mockReadSettings, box } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadSettings: vi.fn(),
  box: { svc: null as SkillService | null, scripts: null as null | { run: ReturnType<typeof vi.fn> } },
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
  fsToolService: { getToolSchemas: () => [], effectiveGrants: () => [], call: vi.fn(), cancelAll: vi.fn() },
  projectContextFiles: async () => [],
}))
vi.mock('../skills/skillServiceInstance', () => ({
  withSkills: <T,>(fallback: T, fn: (s: SkillService) => T): T => (box.svc ? fn(box.svc) : fallback),
  skillScripts: () => box.scripts,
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
  it('no skills service: BASE then the date line; no eligible skills: CORE then the date line; never load_skill', async () => {
    await send()
    expect(toolNames(bodies()[0])).toEqual(['get_ticker_price', 'get_stock_chart'])
    expect(bodies()[0].messages[0].content.startsWith(BASE_SYSTEM_PROMPT + '\n\nCurrent date:')).toBe(true)
    box.svc = makeService().svc
    builtinsOff(box.svc) // built-ins are indexed by default since SKILLS_SPEC_V2
    mockFetch.mockClear()
    await send()
    const b = bodies()[0]
    expect(toolNames(b)).toEqual(['get_ticker_price', 'get_stock_chart'])
    expect(b.messages[0].content.startsWith(CORE_SYSTEM_PROMPT + '\n\nCurrent date:')).toBe(true)
  })

  it('with a skill: load_skill is last in tools and the SKILLS block sits between the core and the date line', async () => {
    const m = makeService(); m.add('weekly-report'); box.svc = m.svc
    await send()
    const b = bodies()[0]
    expect(toolNames(b)).toEqual(['get_ticker_price', 'get_stock_chart', 'load_skill'])
    expect(b.tool_choice).toBe('auto')
    const sys: string = b.messages[0].content
    expect(sys.startsWith(`${CORE_SYSTEM_PROMPT}\n\nSKILLS\n`)).toBe(true)
    expect(sys.indexOf('- weekly-report: Use when weekly-report is needed.')).toBeLessThan(sys.indexOf('Current date:'))
  })

  it('default: CORE plus the built-ins in the index; master switch off or the dev monolith switch: BASE', async () => {
    box.svc = makeService().svc
    await send()
    const sys: string = bodies()[0].messages[0].content
    expect(sys.startsWith(`${CORE_SYSTEM_PROMPT}\n\nSKILLS\n`)).toBe(true)
    expect(sys).toContain('- charts-matplotlib: ')
    expect(sys).toContain('- skill-builder: ')
    mockFetch.mockClear()
    box.svc = makeService({ enabled: false }).svc
    await send({ skills: { enabled: false } })
    expect(bodies()[0].messages[0].content.startsWith(BASE_SYSTEM_PROMPT + '\n\nCurrent date')).toBe(true)
    mockFetch.mockClear()
    box.svc = makeService().svc
    process.env.DI_SKILLS_MONOLITH = '1'
    try { await send() } finally { delete process.env.DI_SKILLS_MONOLITH }
    const mono: string = bodies()[0].messages[0].content
    expect(mono.startsWith(`${BASE_SYSTEM_PROMPT}\n\nSKILLS\n`)).toBe(true) // skill-builder is still indexed
    expect(mono).not.toContain('- charts-matplotlib: ')
  })

  it('a pinned skill: its body is in the first system message, after the index and before the date line', async () => {
    const m = makeService(); m.add('weekly-report', 'Group by project.'); m.svc.setPinned('weekly-report', true); box.svc = m.svc
    await send()
    const sys: string = bodies()[0].messages[0].content
    expect(sys.indexOf('[Skill: weekly-report]\nGroup by project.')).toBeGreaterThan(sys.indexOf('- weekly-report: '))
    expect(sys.indexOf('[Skill: weekly-report]')).toBeLessThan(sys.indexOf('Current date:'))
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
    builtinsOff(m.svc)
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'weekly-reprot' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL).at(-1).phase).toBe('error')
    expect(bodies()[1].messages.find((x: any) => x.role === 'tool').content).toBe('No skill named "weekly-reprot". Valid skill names: weekly-report. Call load_skill with one of these, or answer without a skill.')
  })

  it('load_skill with no skills indexed is screened out by validToolNames (no row, corrective message)', async () => {
    box.svc = makeService().svc
    builtinsOff(box.svc)
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'x' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL)).toEqual([])
    expect(bodies()[1].messages.find((x: any) => x.role === 'tool').content).toContain('load_skill')
  })
})

describe('per-turn rules (SKILLS_SPEC_V2 §04)', () => {
  it('/name loaded the skill: a load_skill for it the same turn gets a short note, no second copy, no row', async () => {
    const m = makeService(); m.add('weekly-report', 'Group by project.'); box.svc = m.svc
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'weekly-report' })))
    await send({}, { skillContext: '[Skill: weekly-report]\nGroup by project.\n[End of skill: weekly-report]' })
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL)).toEqual([])
    expect(bodies()[1].messages.find((x: any) => x.role === 'tool').content).toBe('The skill "weekly-report" is already loaded this turn. Follow it as given above.')
  })

  it('the model loads the same skill twice in one turn: the second call gets the short note', async () => {
    const m = makeService(); m.add('weekly-report', 'Group by project.'); box.svc = m.svc
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'weekly-report' })), sse(toolCall('t2', 'load_skill', { name: 'weekly-report' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL).map((r) => r.phase)).toEqual(['loading', 'done'])
    expect(bodies()[2].messages.filter((x: any) => x.role === 'tool').map((x: any) => x.content)).toEqual([
      '[Skill: weekly-report]\nGroup by project.\n[End of skill: weekly-report]', 'The skill "weekly-report" is already loaded this turn. Follow it as given above.',
    ])
  })
})

describe('load_skill with file (SKILLS_SPEC_V2 §05 level 3)', () => {
  it('body then file in one turn: both are tool results and each writes a row', async () => {
    const m = makeService(); m.add('pdf-tools', 'Read ref.md.', { files: { 'ref.md': 'Table B.' } }); box.svc = m.svc
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'pdf-tools' })), sse(toolCall('t2', 'load_skill', { name: 'pdf-tools', file: 'ref.md' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL).filter((r) => r.phase === 'done').map((r) => r.files.map((f: any) => f.path))).toEqual([['SKILL.md'], ['ref.md']])
    const tools = bodies()[2].messages.filter((x: any) => x.role === 'tool').map((x: any) => x.content)
    expect(tools[1]).toBe('[Skill file: pdf-tools/ref.md]\nTable B.\n[End of skill file: pdf-tools/ref.md]')
  })
})

describe('a file of a skill with no files (UI_POLISH_AND_SKILLS_FIXES_SPEC §1)', () => {
  it('screenshot 1: load charts-matplotlib, then file "none" → one row, no failure, and a success note to the model', async () => {
    const m = makeService(); box.svc = m.svc
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'charts-matplotlib' })), sse(toolCall('t2', 'load_skill', { name: 'charts-matplotlib', file: 'none' })))
    await send()
    expect(sent(IPC_CHANNELS.CHAT_STREAM_SKILL).map((r) => [r.slug, r.phase])).toEqual([['charts-matplotlib', 'loading'], ['charts-matplotlib', 'done']])
    const tools = bodies()[2].messages.filter((x: any) => x.role === 'tool').map((x: any) => x.content)
    expect(tools[1]).toBe('The skill "charts-matplotlib" has no bundled files. Its full instructions are already in the conversation. Continue from them.')
  })

  it('built-ins only: load_skill has no file parameter; a skill with files adds it back', async () => {
    box.svc = makeService().svc
    await send()
    const ls = (b: any) => b.tools.find((t: any) => t.function.name === 'load_skill').function.parameters.properties
    expect(Object.keys(ls(bodies()[0]))).toEqual(['name'])
    const m = makeService(); m.add('pdf-tools', 'Read ref.md.', { files: { 'ref.md': 'Table B.' } }); box.svc = m.svc
    await send()
    expect(Object.keys(ls(bodies()[1]))).toEqual(['name', 'file'])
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

describe('run_skill_script offering (SKILLS_SPEC_V2 §05, §09)', () => {
  const withScript = () => {
    const m = makeService(); builtinsOff(m.svc)
    m.add('pdf-tools', 'Run scripts/extract.py.', { files: { 'scripts/extract.py': 'print(1)\n' } }); box.svc = m.svc
    return m
  }

  it('scripts off (the default): never offered and never mentioned, even after the skill loads', async () => {
    withScript()
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'pdf-tools' })))
    await send()
    for (const b of bodies()) {
      expect(toolNames(b)).not.toContain('run_skill_script')
      expect(JSON.stringify(b.messages)).not.toContain('run_skill_script')
    }
  })

  it('scripts on: offered only after a skill with scripts loads; the call goes to the runner and its result to the model', async () => {
    withScript()
    box.scripts = { run: vi.fn().mockResolvedValue({ content: '[Skill script output: pdf-tools/scripts/extract.py. …]', ok: true, label: 'pdf-tools/scripts/extract.py' }) }
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'pdf-tools' })), sse(toolCall('t2', 'run_skill_script', { skill: 'pdf-tools', script: 'scripts/extract.py', args: ['a'] })))
    await send({ skills: { scriptsEnabled: true } })
    const b = bodies()
    expect(toolNames(b[0])).not.toContain('run_skill_script')
    expect(toolNames(b[1])).toContain('run_skill_script')
    expect(box.scripts.run).toHaveBeenCalledWith('c1', { skill: 'pdf-tools', script: 'scripts/extract.py', args: ['a'] }, expect.anything(), expect.any(Set), expect.any(AbortSignal))
    expect(b[2].messages.filter((x: any) => x.role === 'tool').at(-1).content).toBe('[Skill script output: pdf-tools/scripts/extract.py. …]')
    expect(sent(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE).map((d) => d.query)).toContain('pdf-tools/scripts/extract.py')
  })

  it('scripts on but the loaded skill has no scripts: not offered', async () => {
    const m = makeService(); builtinsOff(m.svc); m.add('notes', 'Just text.'); box.svc = m.svc
    queue.push(sse(toolCall('t1', 'load_skill', { name: 'notes' })))
    await send({ skills: { scriptsEnabled: true } })
    for (const b of bodies()) expect(toolNames(b)).not.toContain('run_skill_script')
  })
})
