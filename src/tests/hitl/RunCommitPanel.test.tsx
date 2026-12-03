// specs/agent-shell-v3.md 3.8, Y25 (mockup screen 4): the run's changes panel lists every path with its outcome and
// agent; Commit… is disabled with a reason when nothing reached disk; the dialog text is exact; Commit sends the message.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { RunCommitSection } from '../../renderer/src/components/chat/FsRunChangesPanel'

afterEach(() => { cleanup(); delete (window as any).api })
const plan = (o = {}) => ({
  saved: [{ path: '/Users/you/p/CLAUDE.md', agents: ['1.1'] }, { path: '/Users/you/p/package.json', agents: ['1.1'] }],
  notSaved: [{ path: '/Users/you/p/CHANGELOG.md', agentId: '2.1', why: 'outside-write-set' }],
  commit: { ok: true, branch: 'main', repo: '/Users/you/p' }, ...o,
})

describe('Y25: the run changes panel', () => {
  it('rows with outcome and agent; branch line; the dialog text; Commit sends the message', async () => {
    const runCommit = vi.fn(async () => ({ ok: true, text: 'committed abc1234 on main: 2 files; hooks not run; not pushed.' }))
    ;(window as any).api = { runCommitPlan: vi.fn(async () => plan()), runCommit, onFsRunChanged: () => () => {} }
    render(<RunCommitSection chatId="chat-1" runId="run-1" goal={'Rewrite CLAUDE.md against the 3.4.94 codebase\nand more'} live={false} />)
    await waitFor(() => expect(screen.getAllByTestId('run-reach-row').length).toBe(3))
    expect(screen.getAllByTestId('run-reach-row').map((r) => r.textContent)).toEqual([
      'appliedCLAUDE.md · 1.1', 'appliedpackage.json · 1.1', "not savedCHANGELOG.md · 2.1 · outside this step's write set",
    ])
    expect(screen.getByTestId('run-commit-footer').textContent).toBe('Branch main · 2 changed files · nothing committedCommit…')
    fireEvent.click(screen.getByText('Commit…'))
    expect((screen.getByTestId('run-commit-message') as HTMLTextAreaElement).value).toBe('Rewrite CLAUDE.md against the 3.4.94 codebase')
    expect(screen.getByTestId('run-commit-note').textContent).toBe('Commits only the 2 files above, on main. Git hooks are not run (the app does not run repository scripts on your Mac). Nothing is pushed.')
    fireEvent.change(screen.getByTestId('run-commit-message'), { target: { value: 'docs: rewrite CLAUDE.md' } })
    await act(async () => { fireEvent.click(screen.getByText('Commit 2 files')) })
    expect(runCommit).toHaveBeenCalledWith('chat-1', 'run-1', 'docs: rewrite CLAUDE.md')
    expect(screen.getByTestId('run-commit-result').textContent).toBe('committed abc1234 on main: 2 files; hooks not run; not pushed.')
  })

  it('nothing reached disk: Commit… is disabled with the reason; a live run waits', async () => {
    ;(window as any).api = { runCommitPlan: vi.fn(async () => plan({ saved: [], commit: { ok: false, text: 'Nothing reached your folder, so there is nothing to commit.' } })), runCommit: vi.fn(), onFsRunChanged: () => () => {} }
    render(<RunCommitSection chatId="chat-1" runId="run-1" goal="g" live={false} />)
    await waitFor(() => expect(screen.getByText('Commit…')).toBeTruthy())
    const b = screen.getByText('Commit…') as HTMLButtonElement
    expect([b.disabled, b.title]).toEqual([true, 'Nothing reached your folder, so there is nothing to commit.'])
    cleanup()
    ;(window as any).api = { runCommitPlan: vi.fn(async () => plan()), runCommit: vi.fn(), onFsRunChanged: () => () => {} }
    render(<RunCommitSection chatId="chat-1" runId="run-1" goal="g" live />)
    await waitFor(() => expect(screen.getByText('Commit…')).toBeTruthy())
    expect([(screen.getByText('Commit…') as HTMLButtonElement).disabled, (screen.getByText('Commit…') as HTMLButtonElement).title]).toEqual([true, 'Available when the run has ended.'])
  })
})

// specs/agent-harness-reliability.md 5.8 (R14, H11; mockup card 7): the task asked for a commit, so when the run ends
// with saved changes the dialog opens by itself, prefilled; a failed step is named; nothing is committed without a click.
describe('R14: the run-end commit dialog', () => {
  const api = () => { const runCommit = vi.fn(); (window as any).api = { runCommitPlan: vi.fn(async () => plan()), runCommit, onFsRunChanged: () => () => {} }; return runCommit }

  it('opens when the run ends, prefilled with the planned message, naming the failed step; Cancel closes it for good', async () => {
    const runCommit = api()
    const { rerender } = render(<RunCommitSection chatId="chat-1" runId="run-1" goal="g" live suggested="docs: update public documentation" failed={['1.2']} />)
    await waitFor(() => expect(screen.getAllByTestId('run-reach-row').length).toBe(3))
    expect(screen.queryByTestId('run-commit-message')).toBeNull()
    rerender(<RunCommitSection chatId="chat-1" runId="run-1" goal="g" live={false} suggested="docs: update public documentation" failed={['1.2']} />)
    await waitFor(() => expect(screen.getByTestId('run-commit-message')).toBeTruthy())
    expect((screen.getByTestId('run-commit-message') as HTMLTextAreaElement).value).toBe('docs: update public documentation')
    expect(screen.getByTestId('run-commit-failed').textContent).toBe('Step 1.2 failed, so its changes may be missing.')
    expect(runCommit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Cancel'))
    rerender(<RunCommitSection chatId="chat-1" runId="run-1" goal="g2" live={false} suggested="docs: update public documentation" failed={['1.2', '2.1']} />)
    expect(screen.queryByTestId('run-commit-message')).toBeNull()
    fireEvent.click(screen.getByText('Commit…'))
    expect(screen.getByTestId('run-commit-failed').textContent).toBe('Steps 1.2 and 2.1 failed, so their changes may be missing.')
  })

  it('no planned commit: the dialog waits for the button', async () => {
    api()
    render(<RunCommitSection chatId="chat-1" runId="run-1" goal="g" live={false} />)
    await waitFor(() => expect(screen.getAllByTestId('run-reach-row').length).toBe(3))
    expect(screen.queryByTestId('run-commit-message')).toBeNull()
  })
})
