// specs/agent-shell-v3.md 3.8 (V11), Y22: one right-hand drawer for every shell block. Opens from "Open in pane" and
// from a collapsed header while open; one at a time; Esc closes and focus returns to the opener; All / stdout /
// stderr (stdout and stderr cannot be told apart: merged stream, findings W15); line numbers; find; the per-file
// list from reachedDisk; output over 2,000 lines is windowed.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react'
import { ShellPaneHost } from '../../renderer/src/components/chat/ShellPane'
import { ShellBlock } from '../../renderer/src/components/chat/ShellBlock'
import { shellBlockModel } from '../../renderer/src/lib/shellResult'

beforeEach(() => { window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }) as never })
afterEach(() => { cleanup(); vi.useRealTimers() })
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')
const model = (title: string, out: string, o: Partial<Parameters<typeof shellBlockModel>[0]> = {}) => shellBlockModel({
  toolName: 'bash', args: { command: 'git commit --no-verify -F /tmp/msg.txt', description: title }, phase: 'done', isolation: 'vm', durationMs: 500,
  text: `[Nothing was written to your folder: /Users/you/p is read-only. 2 files changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]\nexit 0 in /work/p\n${out}\n`,
  reachedDisk: [{ root: '/Users/you/p', mode: 'none', paths: [{ path: 'CLAUDE.md', outcome: 'policy', why: 'read-only-root' }, { path: 'a.txt', outcome: 'saved', kind: 'modified' }] }], ...o,
})

function app(n = 40) {
  return render(<ShellPaneHost>
    <ShellBlock model={model('First', lines(n))} />
    <ShellBlock model={model('Second', 'two')} />
  </ShellPaneHost>)
}
const pane = () => screen.queryByTestId('shell-pane')

describe('Y22: the pane', () => {
  it('opens from "Open in pane"; title, meta (isolation, exit, time), full command, note, per-file list', () => {
    app()
    const [first] = screen.getAllByTestId('shell-header')
    fireEvent.click(first)
    fireEvent.click(screen.getByTestId('shell-open-pane'))
    const p = pane()!
    expect(within(p).getByTestId('shell-pane-title').textContent).toBe('First')
    expect(within(p).getByTestId('shell-pane-meta').textContent).toBe('IsolationmicroVMExit0Time0.5 sStatuschanges not applied')
    expect(within(p).getByTestId('shell-pane-command').textContent).toBe('$ git commit --no-verify -F /tmp/msg.txt')
    expect(within(p).getByTestId('shell-pane-note').textContent).toContain('Nothing was written to your folder')
    expect(within(p).getAllByTestId('shell-pane-file').map((f) => f.textContent)).toEqual(['not appliedCLAUDE.md · read-only folder', 'applieda.txt · modified'])
  })

  it('a collapsed header opens in the pane while it is open; one pane at a time; Esc closes and focus returns to the opener', () => {
    app()
    const [first, second] = screen.getAllByTestId('shell-header')
    fireEvent.click(first)
    fireEvent.click(screen.getByTestId('shell-open-pane'))
    fireEvent.click(second)
    expect(screen.getAllByTestId('shell-pane').length).toBe(1)
    expect(within(pane()!).getByTestId('shell-pane-title').textContent).toBe('Second')
    expect(second.getAttribute('aria-expanded')).toBe('false')
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(pane()).toBeNull()
    expect(document.activeElement).toBe(second)
  })

  it('tabs: All on; stdout and stderr disabled with the reason; line numbers; find counts and marks matches; wrap toggles', () => {
    app(30)
    fireEvent.click(screen.getAllByTestId('shell-header')[0])
    fireEvent.click(screen.getByTestId('shell-open-pane'))
    const p = pane()!
    expect(within(p).getByRole('tab', { name: 'All' }).getAttribute('aria-selected')).toBe('true')
    for (const t of ['stdout', 'stderr']) {
      const tab = within(p).getByRole('tab', { name: t }) as HTMLButtonElement
      expect([tab.disabled, tab.title]).toEqual([true, 'Commands run with stderr merged into stdout (2>&1), so the two cannot be told apart.'])
    }
    const rows = within(p).getAllByTestId('shell-pane-line')
    expect(rows.slice(0, 2).map((r) => r.textContent)).toEqual(['1line 0', '2line 1'])
    fireEvent.change(within(p).getByPlaceholderText('Find'), { target: { value: 'line 2' } })
    expect(within(p).getByTestId('shell-pane-find-count').textContent).toBe('11 matches')
    expect(p.querySelectorAll('mark').length).toBe(11)
    const wrap = within(p).getByRole('button', { name: 'Wrap' })
    fireEvent.click(wrap)
    expect(wrap.getAttribute('aria-pressed')).toBe('false')
  })

  it('output over 2,000 lines is windowed (far fewer rows rendered than lines)', () => {
    app(5000)
    fireEvent.click(screen.getAllByTestId('shell-header')[0])
    fireEvent.click(screen.getByTestId('shell-open-pane'))
    const n = within(pane()!).getAllByTestId('shell-pane-line').length
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThan(400)
    expect(within(pane()!).getByTestId('shell-pane-lines').getAttribute('data-total')).toBe('5000')
  })
})
