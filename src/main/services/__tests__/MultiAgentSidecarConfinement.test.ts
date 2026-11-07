// Multi-agent file access Phase 3 (spec 3.12, adopted after the Phase 0 spike): the sidecar runs with denyRead [home]
// and reads only its script folder, its interpreter (venv and real base install) and its workspace under home.
import { EventEmitter } from 'events'
import { describe, it, expect, vi } from 'vitest'
import { MultiAgentSidecarManager, sidecarReadDirs } from '../MultiAgentSidecarManager'
import type { SandboxRunSpec } from '../sandbox/types'

function child() {
  const p = Object.assign(new EventEmitter(), { pid: 7, exitCode: null, signalCode: null, stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { end: vi.fn(), destroy: vi.fn() }, kill: vi.fn() })
  return p
}

describe('sidecar read confinement', () => {
  it('sidecarReadDirs keeps the script folder, interpreter dirs and workspace that lie under home, once each', () => {
    expect(sidecarReadDirs({
      home: '/Users/you',
      scriptPath: '/Users/you/di/resources/python/multi_agent_sidecar.py',
      interpreterDirs: ['/Users/you/di/node_modules/.cache/venv', '/Users/you/.pyenv/versions/3.14.4', '/opt/homebrew/opt/python@3.14/Frameworks'],
      workspaceDir: '/Users/you/Library/Application Support/DI/sandboxes/multi-agent',
    })).toEqual([
      '/Users/you/di/resources/python',
      '/Users/you/di/node_modules/.cache/venv',
      '/Users/you/.pyenv/versions/3.14.4',
      '/Users/you/Library/Application Support/DI/sandboxes/multi-agent',
    ])
    // The packaged app: script and interpreter outside home; only the workspace remains.
    expect(sidecarReadDirs({ home: '/Users/you', scriptPath: '/Applications/DI.app/Contents/Resources/python/s.py', interpreterDirs: ['/usr/local'], workspaceDir: '/Users/you/ws' })).toEqual(['/Users/you/ws'])
  })

  it('the spawn spec denies reading home and allows exactly those folders', async () => {
    const specs: SandboxRunSpec[] = []
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const mgr = new MultiAgentSidecarManager({
      fetchFn: fetchFn as unknown as typeof fetch,
      spawnSidecar: async (spec) => (specs.push(spec), child() as never),
      findPort: async (p) => p,
      watchMemory: () => () => {},
      healthIntervalMs: 60_000,
      home: '/Users/you',
      interpreterDirs: () => ['/Users/you/venv'],
    })
    mgr.configure({ scriptPath: '/Users/you/di/s.py', workspaceDir: '/tmp/di-ws-confine', pythonPath: '/Users/you/venv/bin/python' })
    await mgr.start()
    expect([specs[0].denyRead, specs[0].allowRead]).toEqual([['/Users/you'], ['/Users/you/di', '/Users/you/venv']])
    await mgr.stop()
  })
})
