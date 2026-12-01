// specs/agent-shell-v3.md 3.8 (V10, V13), Y24 (UI half), Y22 from the focus view: a worker's shell call renders the
// same ShellBlock in the timeline and the Tool calls tab from the stored view; with no view it keeps the preview card;
// a finished run reopened (views loaded from the store) still shows them; the block opens the same pane.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { AgentFocusView } from '../../renderer/src/components/chat/AgentFocusView'
import { ShellPaneHost } from '../../renderer/src/components/chat/ShellPane'
import { reduceRunEvents } from '../../renderer/src/lib/multiAgentRunState'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../../shared/types'
import type { AgentEvent } from '../../shared/types'
import type { ShellCallView } from '../../shared/shellView'

let seq = 0
const ev = (e: Record<string, unknown>): AgentEvent => ({ runId: 'run-1', seq: ++seq, ts: 1_000 * seq, ...e }) as AgentEvent
const runView = () => {
  seq = 0
  return reduceRunEvents('run-1', [
    ev({ type: 'orchestrator_plan', steps: [{ id: '2.1', label: 'Verify the rewrite', stage: 'worker', role: 'Tester', model: 'm', phase: 1 }] }),
    ev({ type: 'agent_start', agentId: '2.1', role: 'Tester', model: 'm' }),
    ev({ type: 'tool_start', agentId: '2.1', attempt: 0, callId: 'b1', tool: 'builtin__bash', server: 'builtin', argsPreview: '{"command":"npm run typecheck"}' }),
    ev({ type: 'tool_done', agentId: '2.1', attempt: 0, callId: 'b1', ok: true, durationMs: 8400, resultPreview: 'exit 0 in /work/app', resultChars: 30 }),
    ev({ type: 'tool_start', agentId: '2.1', attempt: 0, callId: 'b2', tool: 'builtin__bash', server: 'builtin', argsPreview: '{"command":"echo x >> CHANGELOG.md"}' }),
    ev({ type: 'tool_done', agentId: '2.1', attempt: 0, callId: 'b2', ok: false, durationMs: 200, resultPreview: '[Nothing was written…', resultChars: 200 }),
  ])
}
const view = (callId: string, o: Partial<ShellCallView>): ShellCallView => ({ callId, toolName: 'bash', command: 'npm run typecheck', description: 'Run the typecheck', isolation: 'vm', exitCode: 0, durationMs: 8400, startedAt: 1, text: 'exit 0 in /work/app\n> tsc -p tsconfig.json --noEmit\n(no errors)\n', reachedDisk: [], ...o })
const props = { agentId: '2.1', task: 'Rewrite CLAUDE.md', config: DEFAULT_MULTI_AGENT_CONFIG, readOnly: false, onRespond: vi.fn(), onNavigate: vi.fn(), onClose: vi.fn(), queue: [] }

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }) as never
  ;(window as any).api = {
    shellCallViews: vi.fn(async () => [{ agentId: '2.1', view: view('b1', {}) }]),
    onShellCallView: () => () => {},
    getMultiAgentEvidence: async () => null,
  }
})
afterEach(cleanup)

describe('Y24: the worker shell block', () => {
  it('a stored view renders ShellBlock (after a reopen: views come from the store); no view keeps the preview card', async () => {
    render(<ShellPaneHost><AgentFocusView {...props} chatId="chat-1" view={runView()} /></ShellPaneHost>)
    await waitFor(() => expect(within(screen.getByTestId('focus-tool-b1')).getByTestId('shell-block')).toBeTruthy())
    const b1 = within(screen.getByTestId('focus-tool-b1'))
    expect([b1.getByTestId('shell-title').textContent, b1.getByTestId('shell-status').textContent]).toEqual(['Run the typecheck', 'exit 0 · 8.4 s'])
    expect(within(screen.getByTestId('focus-tool-b2')).queryByTestId('shell-block')).toBeNull()
    expect(screen.getByTestId('focus-tool-b2').textContent).toContain('Ran: echo x >> CHANGELOG.md')
    expect((window as any).api.shellCallViews).toHaveBeenCalledWith('chat-1', 'run-1')
  })

  it('the Tool calls tab renders it too, and it opens the same pane', async () => {
    render(<ShellPaneHost><AgentFocusView {...props} chatId="chat-1" view={runView()} /></ShellPaneHost>)
    fireEvent.click(screen.getByRole('tab', { name: /Tool calls/ }))
    await waitFor(() => expect(within(screen.getByTestId('focus-tool-b1')).getByTestId('shell-block')).toBeTruthy())
    fireEvent.click(within(screen.getByTestId('focus-tool-b1')).getByTestId('shell-header'))
    fireEvent.click(within(screen.getByTestId('focus-tool-b1')).getByTestId('shell-open-pane'))
    expect(within(screen.getByTestId('shell-pane')).getByTestId('shell-pane-title').textContent).toBe('Run the typecheck')
  })
})
