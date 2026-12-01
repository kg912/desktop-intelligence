// specs/agent-shell-v3.md 3.7 (V13), Y24 data half: the renderer's view store loads a run's stored views when it opens
// and adds live ones from SHELL_CALL_VIEW for that run only.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'
import { useShellViews } from '../../renderer/src/hooks/useShellViews'
import type { ShellCallView } from '../../shared/shellView'

afterEach(() => { cleanup(); delete (window as { api?: unknown }).api })
const v = (callId: string): ShellCallView => ({ callId, toolName: 'bash', command: 'ls', description: 'd', isolation: 'vm', exitCode: 0, durationMs: 1, startedAt: 1, text: 'exit 0 in /work/a\n', reachedDisk: [] })

describe('useShellViews', () => {
  it('loads stored views, then adds live ones for this run only; keyed by call id', async () => {
    let push: (p: { chatId: string; runId: string; agentId: string; callId: string; view: ShellCallView }) => void = () => {}
    const off = vi.fn()
    ;(window as unknown as { api: unknown }).api = {
      shellCallViews: vi.fn(async () => [{ agentId: '1.1', view: v('a') }]),
      onShellCallView: (cb: typeof push) => { push = cb; return off },
    }
    const { result, unmount } = renderHook(() => useShellViews('chat1', 'run1'))
    await waitFor(() => expect(result.current.get('a')?.agentId).toBe('1.1'))
    act(() => { push({ chatId: 'chat1', runId: 'run1', agentId: '1.2', callId: 'b', view: v('b') }); push({ chatId: 'chat1', runId: 'other', agentId: '9', callId: 'c', view: v('c') }) })
    expect([...result.current.keys()]).toEqual(['a', 'b'])
    unmount()
    expect(off).toHaveBeenCalled()
  })

  it('no run: empty, and nothing is asked', () => {
    const shellCallViews = vi.fn()
    ;(window as unknown as { api: unknown }).api = { shellCallViews, onShellCallView: () => () => {} }
    const { result } = renderHook(() => useShellViews('chat1', null))
    expect(result.current.size).toBe(0)
    expect(shellCallViews).not.toHaveBeenCalled()
  })
})
