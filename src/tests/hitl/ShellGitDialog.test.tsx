// specs/agent-shell-v3.md 3.5 (V5), mockup screen 4: the git_commit approval dialog's exact text.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { ShellPermissionDialog } from '../../renderer/src/components/chat/ShellPermissionDialog'
import type { McpToolPermissionRequest } from '../../shared/types'

afterEach(cleanup)
const req = (files: string[]): McpToolPermissionRequest => ({
  requestId: 'g1', chatId: 'c1', serverName: 'shell', toolName: 'git', timeoutMs: 300_000,
  args: { message: 'docs: rewrite CLAUDE.md', files, branch: 'main', repo: '/Users/you/p', note: 'x' },
})

describe('git_commit dialog', () => {
  it('message, files, branch, the hooks sentence; Cancel and "Commit 2 files"; no isolation chip', () => {
    const onRespond = vi.fn()
    render(<ShellPermissionDialog request={req(['/Users/you/p/CLAUDE.md', '/Users/you/p/package.json'])} onRespond={onRespond} />)
    expect(screen.getByRole('dialog', { name: 'Commit these files?' })).toBeTruthy()
    expect(screen.getByTestId('shell-git-message').textContent).toBe('docs: rewrite CLAUDE.md')
    expect(screen.getByTestId('shell-git-note').textContent).toBe('Commits only the 2 files above, on main. Git hooks are not run (the app does not run repository scripts on your Mac). Nothing is pushed.')
    expect(screen.queryByTestId('shell-isolation-chip')).toBeNull()
    fireEvent.click(screen.getByText('Commit 2 files'))
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'g1', approved: true }))
  })

  it('one file reads "the file above"; Cancel declines', () => {
    const onRespond = vi.fn()
    render(<ShellPermissionDialog request={req(['/Users/you/p/CLAUDE.md'])} onRespond={onRespond} />)
    expect(screen.getByTestId('shell-git-note').textContent).toMatch(/^Commits only the file above, on main\./)
    fireEvent.click(screen.getByText('Cancel'))
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ approved: false }))
  })
})
