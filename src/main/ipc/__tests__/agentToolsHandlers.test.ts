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
