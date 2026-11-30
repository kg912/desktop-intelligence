// specs/agent-parity-part-2.md 3.1: get and save of the agent tool settings (sanitised in main).
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

import { createAgentToolsHandlers } from '../agentToolsHandlers'

describe('agent tools settings IPC', () => {
  it('get returns the sanitised stored value; save sanitises, stores and returns it', () => {
    let stored: unknown = undefined
    const h = createAgentToolsHandlers({ read: () => stored, write: (s) => (stored = s) })
    expect(h.get()).toEqual({ projectContext: true, webFetch: true })
    expect(h.save({ projectContext: false, webFetch: 'no', extra: 1 })).toEqual({ projectContext: false, webFetch: true })
    expect(stored).toEqual({ projectContext: false, webFetch: true })
    expect(h.get()).toEqual({ projectContext: false, webFetch: true })
    expect(h.save(null)).toEqual({ projectContext: true, webFetch: true })
  })
})

import { createShellToolingHandlers } from '../agentToolsHandlers'
import { sanitizeShellToolingSettings } from '../../../shared/agentTools'

describe('shell tooling settings IPC (Phase 2)', () => {
  it('get returns the sanitised stored value; save sanitises, stores and returns it', () => {
    let stored: unknown = undefined
    const h = createShellToolingHandlers({ read: () => stored, write: (s) => (stored = s) })
    expect(h.get()).toMatchObject({ shell: false, shellIsolation: 'vm' })
    const saved = h.save({ shell: true, shellNetwork: 'registries', shellNetworkHosts: ['example.com', '127.0.0.1'], junk: 1 })
    expect(saved).toMatchObject({ shell: true, shellNetwork: 'none', shellNetworkHosts: ['example.com'] })
    expect(stored).toEqual(saved)
    expect('junk' in (stored as object)).toBe(false)
  })
})

import { createShellUiHandlers } from '../agentToolsHandlers'

describe('shell UI IPC (U22)', () => {
  const calls: unknown[][] = []
  const h = createShellUiHandlers({
    settings: () => ({ ...sanitizeShellToolingSettings({ shellRules: { deny: ['rm -rf *'] } }) }),
    chatChanges: (c) => { calls.push(['changes', c]); return [] },
    revertCommand: async (c, k) => { calls.push(['revertCommand', c, k]); return { reverted: [], skipped: [] } },
    revertChat: async (c, p) => { calls.push(['revertChat', c, p]); return { reverted: [], skipped: [] } },
    jobs: (c) => { calls.push(['jobs', c]); return [] },
    killJob: async (c, j) => { calls.push(['kill', c, j]); return { ok: true, text: '' } },
  })
  it('Test a command uses the saved rules and mode; malformed input is refused plainly', () => {
    expect(h.testCommand('rm -rf /')).toMatchObject({ action: 'deny' })
    expect(h.testCommand(42)).toEqual({ action: 'ask', reason: 'Type a command to test.', commands: null })
    expect(h.testCommand('x'.repeat(20_001))).toEqual({ action: 'ask', reason: 'Type a command to test.', commands: null })
  })
  it('chat-scoped calls pass only well-formed string ids and paths', async () => {
    h.chatChanges('c1'); h.chatChanges(1)
    await h.revertCommand({ chatId: 'c1', callId: 'k1' }); await h.revertCommand({ chatId: 'c1' })
    await h.revertChat({ chatId: 'c1', paths: ['/a'] }); await h.revertChat({ chatId: 'c1', paths: [1] }); await h.revertChat({ chatId: 'c1' })
    h.jobs('c1'); await h.killJob({ chatId: 'c1', jobId: 'j1' }); await h.killJob({ chatId: 'c1', jobId: 'nope' })
    expect(calls).toEqual([['changes', 'c1'], ['revertCommand', 'c1', 'k1'], ['revertChat', 'c1', ['/a']], ['revertChat', 'c1', undefined], ['jobs', 'c1'], ['kill', 'c1', 'j1']])
  })
})
