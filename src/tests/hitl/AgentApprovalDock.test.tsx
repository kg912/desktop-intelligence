// Agent approvals in the multi-agent dock (found in the multi-agent file access Phase 8 real-app walk): they show there
// as strips / cards, not as McpPermissionDialog. Ordinary requests keep their trust controls; edits show path and diff.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import { MultiAgentSidebarView } from '../../renderer/src/components/chat/MultiAgentSidebarView'
import { AgentFocusView } from '../../renderer/src/components/chat/AgentFocusView'
import { reduceRunEvents } from '../../renderer/src/lib/multiAgentRunState'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../../shared/types'
import type { AgentEvent, McpToolPermissionRequest } from '../../shared/types'

afterEach(cleanup)

let seq = 0
const ev = (e: Record<string, unknown>): AgentEvent => ({ runId: 'run-1', seq: ++seq, ts: 1_000 * seq, ...e }) as AgentEvent
const view = () => {
  seq = 0
  return reduceRunEvents('run-1', [
    ev({ type: 'orchestrator_plan', steps: [{ id: '1.3', label: 'Check c.md', stage: 'worker', role: 'Reviewer', model: 'm', phase: 1 }] }),
    ev({ type: 'agent_start', agentId: '1.3', role: 'Reviewer', model: 'm', attempt: 0 }),
    ev({ type: 'hitl_pause', agentId: '1.3', role: 'Reviewer', model: 'm', toolName: 'get_ticker_price', serverName: 'builtin', args: { symbol: 'AAPL' } }),
  ])
}
const req = (over: Partial<McpToolPermissionRequest> = {}): McpToolPermissionRequest => ({
  serverName: 'builtin', toolName: 'get_ticker_price', args: { symbol: 'AAPL', note: 'Ship the parser on Friday' }, requestId: 'g1', chatId: 'c',
  agent: { runId: 'run-1', agentId: '1.3', role: 'Reviewer', model: 'm' }, timeoutMs: 300_000, ...over,
})

describe('ordinary requests in the dock', () => {
  const dock = {
    task: 't', config: DEFAULT_MULTI_AGENT_CONFIG, readOnly: false, estimate: null, onRespondPermission: vi.fn(), onApprove: vi.fn(), onCancel: vi.fn(),
    onAbort: vi.fn(), focusAgentId: null, onSelectAgent: vi.fn(), onClose: vi.fn(),
  }

  it('an ordinary agent request keeps its trust controls', () => {
    render(<MultiAgentSidebarView {...dock} view={view()} permissionRequests={[req()]} />)
    expect(within(screen.getByTestId('approval-g1')).getByText('Trust agent')).toBeTruthy()
  })
})

describe('a worker\'s edit approval in the dock (found in the Phase 8 real-app walk; spec 3.6, 3.11 item 3)', () => {
  const edit = (): McpToolPermissionRequest => ({
    serverName: 'fs', toolName: 'fs_edit', requestId: 'e1', chatId: 'c', timeoutMs: 300_000,
    agent: { runId: 'run-1', agentId: '1.3', role: 'Reviewer', model: 'm' },
    args: { path: '/Users/you/p/a.md', summary: 'Edited /Users/you/p/a.md: replaced 1 occurrence (line 3).', diff: '--- a/a.md\n+++ b/a.md\n@@ -3 +3 @@\n-Instal the dependencies.\n+Install the dependencies.' },
  })
  const dock = {
    task: 't', config: DEFAULT_MULTI_AGENT_CONFIG, readOnly: false, estimate: null, onRespondPermission: vi.fn(), onApprove: vi.fn(), onCancel: vi.fn(),
    onAbort: vi.fn(), focusAgentId: null, onSelectAgent: vi.fn(), onClose: vi.fn(),
  }
  it('the strip shows the path and the rendered diff, and labels trust for edits', () => {
    render(<MultiAgentSidebarView {...dock} view={view()} permissionRequests={[edit()]} />)
    const strip = screen.getByTestId('approval-e1')
    expect(within(strip).getByTestId('fs-edit-path').textContent).toBe('/Users/you/p/a.md')
    expect(within(strip).getByText('+Install the dependencies.')).toBeTruthy()
    expect(within(strip).getAllByRole('button').map((b) => b.textContent)).toEqual(['Allow', 'Allow all edits from this agent', 'Deny'])
  })
  it('the focus view\'s pinned approval: the same', () => {
    render(<AgentFocusView view={view()} agentId="1.3" task="t" config={DEFAULT_MULTI_AGENT_CONFIG} queue={[edit()]} readOnly={false} onRespond={vi.fn()} onNavigate={vi.fn()} onClose={vi.fn()} />)
    const card = screen.getByTestId('focus-approval')
    expect(within(card).getByTestId('fs-edit-path').textContent).toBe('/Users/you/p/a.md')
    expect(within(card).getByText('-Instal the dependencies.')).toBeTruthy()
    expect(within(card).getByText('Allow all edits from this agent')).toBeTruthy()
  })
})
