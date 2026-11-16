// Agent shell, no-regression contract (specs/agent-shell-and-parity.md section 6, X22): with the shell setting off,
// the startRun request (worker tool list, RunRequest JSON) with file access ON stays byte-identical to the Phase 0
// capture. The file-access-off case is pinned by MultiAgentFsGolden.test.ts.
// Regenerate only on purpose: DI_WRITE_GOLDENS=1 npx vitest run <this file> (and name the reason in progress.md).
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-shell-golden-test' } }))
vi.mock('../SystemPromptService', () => ({ currentDateTimeLine: () => 'Current date and time: Monday, November 9, 2026, 9:00 AM GMT.' }))

import { goldenRequestJson, goldenBuiltin } from './MultiAgentFsGolden.test'
import { getWorkerFsToolSchemas } from '../fs/workerFsTools'
import type { CoordinatorDeps } from '../MultiAgentRunCoordinator'

export const MA_SHELL_GOLDEN = join(__dirname, 'fixtures', 'agent-shell-golden', 'startRun-fs.json')

/** File access on with one write root and one read root (the case the shell extends). */
export const fsOnBridge = () => ({
  available: () => true,
  context: vi.fn(() => ({ roots: [{ path: '/Users/you/projects/app', access: 'write' }, { path: '/Users/you/notes', access: 'read' }] })),
  schemas: vi.fn(() => getWorkerFsToolSchemas()),
  call: vi.fn(),
  cancelRun: vi.fn(),
  forgetRun: vi.fn(),
  forgetAgent: vi.fn(),
  taintRun: vi.fn(),
  // F1: files exist, but with the setting off they are never read and nothing is added.
  projectContext: vi.fn(async () => [{ path: '/Users/you/projects/app/CLAUDE.md', text: 'Use pnpm.', truncated: false }]),
})

/** F1 (specs/agent-parity-part-2.md section 4): project context and web_fetch off. */
export const AGENT_TOOLS_OFF = () => ({ projectContext: false, webFetch: false })

describe('agent shell X22 golden: multi-agent request with file access on and the shell off (Phase 0)', () => {
  it('equals the Phase 0 capture', async () => {
    const fs = fsOnBridge()
    const { WEB_FETCH_WORKER_TOOL } = await import('../web/WebFetchService')
    const got = await goldenRequestJson({ fs, builtin: { ...goldenBuiltin(), webFetchTool: WEB_FETCH_WORKER_TOOL }, agentTools: AGENT_TOOLS_OFF } as Partial<CoordinatorDeps>)
    expect(fs.projectContext).not.toHaveBeenCalled()
    expect(fs.taintRun).not.toHaveBeenCalled()
    if (process.env.DI_WRITE_GOLDENS === '1') {
      mkdirSync(join(MA_SHELL_GOLDEN, '..'), { recursive: true })
      writeFileSync(MA_SHELL_GOLDEN, got)
    }
    expect(got).toBe(readFileSync(MA_SHELL_GOLDEN, 'utf8'))
  })
})

/** F2: the same request with the agent tool settings at their defaults (both on). Reviewed diff in progress.md. */
export const MA_DEFAULTS_GOLDEN = join(__dirname, 'fixtures', 'agent-shell-golden', 'startRun-fs-defaults.json')
export const AGENT_TOOLS_DEFAULTS = () => ({ projectContext: true, webFetch: true })

describe('agent parity part 2 F2 golden: multi-agent request with the agent tool settings at their defaults', () => {
  it('equals the reviewed capture, and the run is tainted', async () => {
    const fs = fsOnBridge()
    const { WEB_FETCH_WORKER_TOOL } = await import('../web/WebFetchService')
    const builtin = { ...goldenBuiltin(), webFetchTool: WEB_FETCH_WORKER_TOOL }
    const got = await goldenRequestJson({ fs, builtin, agentTools: AGENT_TOOLS_DEFAULTS } as Partial<CoordinatorDeps>)
    if (process.env.DI_WRITE_GOLDENS === '1') writeFileSync(MA_DEFAULTS_GOLDEN, got)
    expect(got).toBe(readFileSync(MA_DEFAULTS_GOLDEN, 'utf8'))
    expect(fs.taintRun).toHaveBeenCalledTimes(1)
  })
})
