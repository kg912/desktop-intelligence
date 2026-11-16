// Exfiltration guard (docs/exfiltration-guard.md, spec 3.7): taint, which tools are gated, the opt-outs, the dialog.
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-exfil-test' } }))

import { ExfilGuard, isGuardExempt, type ExfilGuardDeps } from '../ExfilGuard'
import { McpDeniedError } from '../../McpServerManager'

function make(over: Partial<{ mode: 'ask' | 'off'; local: string[]; bypass: boolean; remote: string[]; answer: { approved: boolean; userNote: string } }> = {}) {
  const ask = vi.fn(async (_req: unknown) => over.answer ?? { approved: true, userNote: "" })
  const grantOnce = vi.fn()
  const deps: ExfilGuardDeps = {
    settings: () => ({ exfiltrationGuard: over.mode ?? 'ask', localOnlyTools: over.local ?? [] }),
    bypassAll: () => over.bypass ?? false,
    remoteServers: () => over.remote ?? [],
    ask,
    grantOnce,
  }
  return { guard: new ExfilGuard(deps), ask, grantOnce }
}
const chat = { chatId: 'c1' }
const agent = (agentId: string, ancestors: string[] = []) => ({ chatId: 'c1', runId: 'r1', agentId, role: 'Researcher', model: 'm/w', hitlTimeoutMs: 90_000, ancestors })

describe('taint (single chat)', () => {
  it('each file tool taints the chat; fs_request_access does not', () => {
    for (const tool of ['fs_list', 'fs_glob', 'fs_grep', 'fs_read', 'fs_edit', 'fs_write']) {
      const { guard } = make()
      guard.noteFileResult('c1', tool)
      expect([tool, guard.isTainted(chat)]).toEqual([tool, true])
    }
    const { guard } = make()
    guard.noteFileResult('c1', 'fs_request_access')
    expect(guard.isTainted(chat)).toBe(false)
  })

  it('lasts until the chat is forgotten; other chats are unaffected', () => {
    const { guard } = make()
    guard.noteFileResult('c1', 'fs_read')
    expect(guard.isTainted({ chatId: 'c2' })).toBe(false)
    guard.forgetChat('c1')
    expect(guard.isTainted(chat)).toBe(false)
  })
})

describe('taint from project instructions (agent parity part 2, D8)', () => {
  it('taintChat taints only that chat; a later web_search, web_fetch or MCP call asks with the exact arguments; file tools do not', async () => {
    const { guard, ask } = make()
    guard.taintChat('c1')
    expect(guard.isTainted({ chatId: 'c2' })).toBe(false)
    for (const [tool, args] of [['web_search', { query: 'q' }], ['web_fetch', { url: 'https://example.com/a?b=1' }], ['notes__search', { q: 'x' }]] as const) {
      await guard.gate(chat, tool, args)
    }
    await guard.gate(chat, 'fs_read', { path: '/x' })
    await guard.gate(chat, 'read_evidence', {})
    expect(ask.mock.calls.map(([r]) => [(r as { toolName: string }).toolName, (r as { args: unknown }).args])).toEqual([
      ['web_search', { query: 'q' }],
      ['web_fetch', { url: 'https://example.com/a?b=1' }],
      ['notes__search', { q: 'x' }],
    ])
    guard.forgetChat('c1')
    expect(guard.isTainted(chat)).toBe(false)
  })

  it('web_fetch is never exempt (single-chat or worker name)', () => {
    expect(isGuardExempt('web_fetch')).toBe(false)
    expect(isGuardExempt('builtin__web_fetch')).toBe(false)
  })
})

describe('taint (multi-agent)', () => {
  it('the step that read files, and every step depending on it through two levels; an unrelated sibling is spared', () => {
    const { guard } = make()
    guard.noteFileResult('c1', 'fs_read', { runId: 'r1', agentId: '1.1' })
    expect(guard.isTainted(agent('1.1'))).toBe(true)
    expect(guard.isTainted(agent('2.1', ['1.1']))).toBe(true)
    expect(guard.isTainted(agent('3.1', ['2.1', '1.1']))).toBe(true)
    expect(guard.isTainted(agent('1.2'))).toBe(false)
    expect(guard.isTainted({ chatId: 'c1', runId: 'r2', agentId: '1.1', ancestors: [] })).toBe(false)
    expect(guard.isTainted(chat)).toBe(false) // a worker's read does not taint the chat's own scope
  })

  it('after resume or re-run every agent of the run is tainted; the run ending drops it', () => {
    const { guard } = make()
    guard.taintRun('r1')
    expect(guard.isTainted(agent('9.9'))).toBe(true)
    guard.forgetRun('r1')
    expect(guard.isTainted(agent('9.9'))).toBe(false)
  })
})

describe('the gate', () => {
  it('an untainted scope is never asked', async () => {
    const { guard, ask } = make()
    await guard.gate(chat, 'web_search', '{"query":"x"}')
    expect(ask).not.toHaveBeenCalled()
  })

  it('a tainted chat: asks with the tool and the full arguments; on approval the call proceeds and one generic prompt is skipped', async () => {
    const { guard, ask, grantOnce } = make()
    guard.noteFileResult('c1', 'fs_read')
    await guard.gate(chat, 'notes__search', '{"query":"my notes","limit":5}')
    expect(ask).toHaveBeenCalledWith({ chatId: 'c1', toolName: 'notes__search', args: { query: 'my notes', limit: 5 } })
    expect(grantOnce).toHaveBeenCalledWith('c1', 'notes__search')
  })

  it('a tainted agent: the dialog names it and uses the run\'s timeout', async () => {
    const { guard, ask } = make()
    guard.noteFileResult('c1', 'fs_read', { runId: 'r1', agentId: '1.1' })
    await guard.gate(agent('1.1'), 'builtin__web_search', { query: 'weather' })
    expect(ask).toHaveBeenCalledWith({ chatId: 'c1', toolName: 'builtin__web_search', args: { query: 'weather' }, agent: { runId: 'r1', agentId: '1.1', role: 'Researcher', model: 'm/w' }, timeoutMs: 90_000 })
  })

  it('deny and timeout throw McpDeniedError (the tool is never called)', async () => {
    const denied = make({ answer: { approved: false, userNote: 'no' } })
    denied.guard.noteFileResult('c1', 'fs_read')
    await expect(denied.guard.gate(chat, 'web_search', '{}')).rejects.toBeInstanceOf(McpDeniedError)
    const timedOut = make({ answer: { approved: false, userNote: 'Approval timed out' } })
    timedOut.guard.noteFileResult('c1', 'fs_read')
    await expect(timedOut.guard.gate(chat, 'web_search', '{}')).rejects.toMatchObject({ userNote: 'Approval timed out' })
    expect(denied.grantOnce).not.toHaveBeenCalled()
  })

  it('"off" and bypass-all remove the prompt (SA10, SA12)', async () => {
    for (const over of [{ mode: 'off' as const }, { bypass: true }]) {
      const { guard, ask } = make(over)
      guard.noteFileResult('c1', 'fs_read')
      await guard.gate(chat, 'web_search', '{}')
      expect(ask).not.toHaveBeenCalled()
    }
  })

  it('file tools and the evidence tools never prompt for this reason', async () => {
    const { guard, ask } = make()
    guard.noteFileResult('c1', 'fs_read')
    for (const t of ['fs_read', 'fs_edit', 'builtin__fs_write', 'builtin__fs_request_access', 'read_evidence', 'grep_evidence']) await guard.gate(chat, t, '{}')
    expect(ask).not.toHaveBeenCalled()
    expect(['fs_read', 'builtin__fs_grep', 'grep_evidence', 'fs__read', 'builtin__web_search'].map(isGuardExempt)).toEqual([true, true, true, false, false])
  })

  it('declared local tools skip it: a whole server, a tool, a built-in by its bare name (SA12)', async () => {
    const { guard, ask } = make({ local: ['calc', 'notes__count', 'get_ticker_price'] })
    guard.noteFileResult('c1', 'fs_read')
    for (const t of ['calc__add', 'notes__count', 'get_ticker_price', 'builtin__get_ticker_price']) await guard.gate(chat, t, '{}')
    expect(ask).not.toHaveBeenCalled()
    await guard.gate(chat, 'notes__search', '{}')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('a declared server that is now remote (HTTP) is gated anyway', async () => {
    const { guard, ask } = make({ local: ['calc'], remote: ['calc'] })
    guard.noteFileResult('c1', 'fs_read')
    await guard.gate(chat, 'calc__add', '{}')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('arguments that are not JSON are shown raw', async () => {
    const { guard, ask } = make()
    guard.noteFileResult('c1', 'fs_read')
    await guard.gate(chat, 'web_search', 'weather singapore')
    expect(ask.mock.calls[0][0]).toMatchObject({ args: { raw: 'weather singapore' } })
  })
})
