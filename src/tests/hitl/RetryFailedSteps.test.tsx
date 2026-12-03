// H4 (specs/agent-harness-reliability.md 5.3, mockup "failed step"): a finished run with failed steps offers
// "Retry failed steps", which goes through the run's existing re-run action (sidecar step id "failed").
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RetryFailedSteps } from '../../renderer/src/components/chat/StepControls'
import { RunActionsContext, type RunActions } from '../../renderer/src/components/chat/RunActions'
import { reduceRunEvents } from '../../renderer/src/lib/multiAgentRunState'
import type { AgentEvent } from '../../shared/types'

const ev = (seq: number, e: Record<string, unknown>) => ({ runId: 'r', seq, ts: seq * 1000, ...e }) as unknown as AgentEvent
const step = (id: string, deps: string[] = []) => ({ id, label: `Step ${id}`, stage: 'worker', role: 'Docs', model: 'm', phase: 1, dependsOn: deps })
const EVENTS = [
  ev(1, { type: 'orchestrator_plan', steps: [step('1.1'), step('1.2'), step('2.1', ['1.1', '1.2'])] }),
  ev(2, { type: 'agent_start', agentId: '1.2', role: 'Docs', model: 'm' }),
  ev(3, { type: 'agent_failed', agentId: '1.2', reason: 'OpenRouter error: upstream idle timeout' }),
]
const actions = (rerun = vi.fn(async () => ({ ok: true as const }))): RunActions => ({ models: [], estimateFor: () => null, steer: vi.fn(), rerun, rerunUnavailable: null })

describe('Retry failed steps', () => {
  it('names the failed step and its reason, and re-runs every failed step with its dependants', async () => {
    const a = actions()
    const view = reduceRunEvents('r', [...EVENTS, ev(4, { type: 'task_complete', finalOutput: 'x', totalCostUsd: 0, totalTokens: 0 })])
    render(<RunActionsContext.Provider value={a}><RetryFailedSteps view={view} /></RunActionsContext.Provider>)
    expect(screen.getByTestId('failed-steps').textContent).toContain('1.2 failed: OpenRouter error: upstream idle timeout')
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed steps' }))
    await waitFor(() => expect(a.rerun).toHaveBeenCalledWith('failed', { withDependents: true }))
  })

  it('is not shown while the run is live, nor when nothing failed', () => {
    const { container } = render(<RunActionsContext.Provider value={actions()}><RetryFailedSteps view={reduceRunEvents('r', EVENTS)} /></RunActionsContext.Provider>)
    expect(container.textContent).toBe('')
    const ok = reduceRunEvents('r', [EVENTS[0], ev(4, { type: 'task_complete', finalOutput: 'x', totalCostUsd: 0, totalTokens: 0 })])
    const r2 = render(<RunActionsContext.Provider value={actions()}><RetryFailedSteps view={ok} /></RunActionsContext.Provider>)
    expect(r2.container.textContent).toBe('')
  })

  it('shows a refusal in plain words', async () => {
    const a = actions(vi.fn(async () => ({ ok: false as const, reason: 'The run is still in progress.' })))
    const view = reduceRunEvents('r', [...EVENTS, ev(4, { type: 'task_complete', finalOutput: 'x', totalCostUsd: 0, totalTokens: 0 })])
    render(<RunActionsContext.Provider value={a}><RetryFailedSteps view={view} /></RunActionsContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed steps' }))
    await waitFor(() => expect(screen.getByTestId('failed-steps').textContent).toContain('Wait for it to finish'))
  })
})
