import { describe, it, expect, beforeEach } from 'vitest'
import {
  LOAD_TOOLS_TOOL, LOAD_TOOLS_TOOL_NAME, DEFER_THRESHOLD_TOKENS, MAX_TOOLS_PER_LOAD, MAX_QUERY_MATCHES,
  sanitizeToolDeferralMode, shouldDefer, splitToolName, buildToolIndex, resolveLoadRequest, loadResultText,
  getLoadedTools, markToolsLoaded, clearLoadedTools, loadedFromHistory, activeMcpTools, buildNotLoadedMessage,
  type DeferrableTool,
} from '../toolDeferral'

const tool = (name: string, description = ''): DeferrableTool => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: {} } } })

const FS = [tool('files__read_file', 'Read a file from disk'), tool('files__write_file', 'Write a file to disk'), tool('files__list_dir', 'List a directory')]
const AV = Array.from({ length: 30 }, (_, i) => tool(`alpha__metric_${i}`, `Alpha Vantage metric number ${i}`))
const ALL = [...FS, ...AV, tool('notes__read_file', 'Read a note'), tool('shell__run__fast', 'Run a command quickly')]

beforeEach(() => clearLoadedTools())

describe('sanitizeToolDeferralMode and shouldDefer', () => {
  it('only an explicit on/off changes the default', () => {
    expect(sanitizeToolDeferralMode(undefined)).toBe('auto')
    expect(sanitizeToolDeferralMode('nonsense')).toBe('auto')
    expect(sanitizeToolDeferralMode('on')).toBe('on')
    expect(sanitizeToolDeferralMode('off')).toBe('off')
  })
  it('never defers with no tools or when off; always when on; auto only above the threshold', () => {
    expect(shouldDefer('on', 0, 99999)).toBe(false)
    expect(shouldDefer('off', 50, 99999)).toBe(false)
    expect(shouldDefer('on', 1, 1)).toBe(true)
    expect(shouldDefer('auto', 5, DEFER_THRESHOLD_TOKENS)).toBe(false)
    expect(shouldDefer('auto', 5, DEFER_THRESHOLD_TOKENS + 1)).toBe(true)
  })
})

describe('splitToolName', () => {
  it('splits on the first double underscore only', () => {
    expect(splitToolName('files__read_file')).toEqual({ server: 'files', tool: 'read_file' })
    expect(splitToolName('shell__run__fast')).toEqual({ server: 'shell', tool: 'run__fast' })
    expect(splitToolName('bare')).toEqual({ server: '', tool: 'bare' })
  })
})

describe('buildToolIndex', () => {
  it('groups bare tool names by server with counts, in the given order, and carries no schemas or descriptions', () => {
    const idx = buildToolIndex(FS)
    expect(idx).toBe(
      'MCP TOOLS (not loaded)\n' +
        'These tools exist but their schemas are not loaded. Before using one, call load_tools with its name; it is callable on your next step.\n' +
        'Load only what the task needs. If no listed tool fits, answer without them.\n' +
        '- files (3): read_file, write_file, list_dir',
    )
    expect(idx).not.toContain('Read a file from disk')
  })
  it('is identical on every call for the same tools (stays in the cached prefix)', () => {
    expect(buildToolIndex(ALL)).toBe(buildToolIndex([...ALL]))
  })
  it('is far smaller than the schemas it replaces', () => {
    expect(buildToolIndex(ALL).length).toBeLessThan(JSON.stringify(ALL).length / 2)
  })
})

describe('resolveLoadRequest', () => {
  it('resolves a full name exactly', () => {
    const r = resolveLoadRequest(ALL, { names: ['files__read_file'] })
    expect(r.matched.map((t) => t.function.name)).toEqual(['files__read_file'])
    expect(r.notFound).toEqual([])
  })
  it('a bare name loads every server that has it', () => {
    const r = resolveLoadRequest(ALL, { names: ['read_file'] })
    expect(r.matched.map((t) => t.function.name).sort()).toEqual(['files__read_file', 'notes__read_file'])
  })
  it('is case-insensitive, accepts a comma-separated string, and keeps names containing __', () => {
    expect(resolveLoadRequest(ALL, { names: 'READ_FILE, run__fast' }).matched.map((t) => t.function.name).sort())
      .toEqual(['files__read_file', 'notes__read_file', 'shell__run__fast'])
  })
  it('reports unknown names and ignores non-string entries', () => {
    const r = resolveLoadRequest(ALL, { names: ['nope', 42, null, 'list_dir'] })
    expect(r.notFound).toEqual(['nope'])
    expect(r.matched.map((t) => t.function.name)).toEqual(['files__list_dir'])
  })
  it('loads a small server whole; a large one is cut at the cap and flagged', () => {
    expect(resolveLoadRequest(ALL, { server: 'FILES' }).matched).toHaveLength(3)
    const big = resolveLoadRequest(ALL, { server: 'alpha' })
    expect(big.matched).toHaveLength(MAX_TOOLS_PER_LOAD)
    expect(big.truncated).toBe(true)
  })
  it('an unknown server is not found', () => {
    expect(resolveLoadRequest(ALL, { server: 'ghost' }).notFound).toEqual(['ghost'])
  })
  it('a query matches names and descriptions, best match first, capped', () => {
    const r = resolveLoadRequest(ALL, { query: 'write disk' })
    expect(r.matched[0].function.name).toBe('files__write_file')
    const many = resolveLoadRequest(ALL, { query: 'metric' })
    expect(many.matched).toHaveLength(MAX_QUERY_MATCHES)
    expect(many.truncated).toBe(true)
    expect(resolveLoadRequest(ALL, { query: 'zzzz' }).notFound).toEqual(['zzzz'])
  })
  it('never returns more than the per-call cap, and an empty request loads nothing', () => {
    const r = resolveLoadRequest(ALL, { names: AV.map((t) => t.function.name) })
    expect(r.matched).toHaveLength(MAX_TOOLS_PER_LOAD)
    expect(r.truncated).toBe(true)
    expect(resolveLoadRequest(ALL, {}).matched).toEqual([])
  })
})

describe('loadResultText', () => {
  it('names each loaded tool with a one-line description cut at 110 chars', () => {
    const long = tool('x__t', 'a'.repeat(200))
    const text = loadResultText({ matched: [FS[0], long], notFound: [], truncated: false }, new Set())
    expect(text).toContain('Loaded 2 tools. Call them by these exact names on your next step:')
    expect(text).toContain('- files__read_file: Read a file from disk')
    expect(text).toContain(`- x__t: ${'a'.repeat(107)}...`)
  })
  it('says already loaded when nothing is new, and counts the old ones when mixed', () => {
    expect(loadResultText({ matched: [FS[0]], notFound: [], truncated: false }, new Set(['files__read_file']))).toMatch(/^Already loaded\./)
    expect(loadResultText({ matched: [FS[0], FS[1]], notFound: [], truncated: false }, new Set(['files__read_file']))).toContain('Loaded 1 tool (1 were already loaded).')
  })
  it('reports not-found, truncation, and the empty case', () => {
    const text = loadResultText({ matched: [], notFound: ['a', 'b'], truncated: true }, new Set())
    expect(text).toContain('Not found: a, b.')
    expect(text).toContain(`Only the first ${MAX_TOOLS_PER_LOAD} matches were loaded.`)
    expect(loadResultText({ matched: [], notFound: [], truncated: false }, new Set())).toBe('Nothing was loaded. Pass names, server or query.')
  })
})

describe('per-chat registry', () => {
  it('is per chat, additive, and returns a copy', () => {
    markToolsLoaded('a', ['x'])
    markToolsLoaded('a', ['y'])
    markToolsLoaded('b', ['z'])
    expect([...getLoadedTools('a')].sort()).toEqual(['x', 'y'])
    expect([...getLoadedTools('b')]).toEqual(['z'])
    getLoadedTools('a').add('mutation')
    expect(getLoadedTools('a').has('mutation')).toBe(false)
    expect(getLoadedTools('none').size).toBe(0)
  })
  it('a chat without an id has its own bucket; clear removes one chat or all', () => {
    markToolsLoaded(undefined, ['u'])
    expect(getLoadedTools('').has('u')).toBe(true)
    markToolsLoaded('a', ['x'])
    clearLoadedTools('a')
    expect(getLoadedTools('a').size).toBe(0)
    expect(getLoadedTools(undefined).has('u')).toBe(true)
    clearLoadedTools()
    expect(getLoadedTools(undefined).size).toBe(0)
  })
  it('evicts the oldest chat past 200', () => {
    for (let i = 0; i < 201; i++) markToolsLoaded(`c${i}`, ['t'])
    expect(getLoadedTools('c0').size).toBe(0)
    expect(getLoadedTools('c1').size).toBe(1)
    expect(getLoadedTools('c200').size).toBe(1)
  })
})

describe('loadedFromHistory', () => {
  it('collects deferrable tools earlier assistant turns called, ignoring other roles and unknown names', () => {
    const msgs = [
      { role: 'user' },
      { role: 'assistant', tool_calls: [{ function: { name: 'files__read_file' } }, { function: { name: 'web_search' } }] },
      { role: 'tool' },
      { role: 'assistant', tool_calls: [{ function: { name: 'notes__read_file' } }] },
      { role: 'user', tool_calls: [{ function: { name: 'files__list_dir' } }] },
      { role: 'assistant' },
    ]
    expect([...loadedFromHistory(msgs, ALL)].sort()).toEqual(['files__read_file', 'notes__read_file'])
  })
})

describe('activeMcpTools', () => {
  it('not deferred: everything, as a copy; deferred: only loaded ones, in the servers order', () => {
    expect(activeMcpTools(ALL, false, new Set())).toEqual(ALL)
    expect(activeMcpTools(ALL, false, new Set())).not.toBe(ALL)
    const active = activeMcpTools(ALL, true, new Set(['notes__read_file', 'files__read_file']))
    expect(active.map((t) => t.function.name)).toEqual(['files__read_file', 'notes__read_file'])
    expect(activeMcpTools(ALL, true, new Set())).toEqual([])
  })
})

describe('the load_tools tool and the not-loaded hint', () => {
  it('has the fixed name and no required parameters (names, server or query)', () => {
    expect(LOAD_TOOLS_TOOL.function.name).toBe(LOAD_TOOLS_TOOL_NAME)
    expect(LOAD_TOOLS_TOOL_NAME).toBe('load_tools')
    expect(Object.keys(LOAD_TOOLS_TOOL.function.parameters.properties)).toEqual(['names', 'server', 'query'])
    expect((LOAD_TOOLS_TOOL.function.parameters as { required?: string[] }).required).toBeUndefined()
    expect(JSON.stringify(LOAD_TOOLS_TOOL).length).toBeLessThan(900)
  })
  it('the hint names the bare tool for load_tools', () => {
    expect(buildNotLoadedMessage('files__read_file')).toBe(
      '"files__read_file" is listed under MCP TOOLS but is not loaded, so it was not run. ' +
        'Call load_tools with {"names": ["read_file"]} first, then call it on your next step.',
    )
  })
})
