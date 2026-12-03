// H8 (specs/agent-harness-reliability.md 5.7; mockup card 5): shell changes in an "edits ask first" folder, in the
// existing apply dialog: the title, one row per change (renames paired), the decline sentence, Decline and Apply.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { ShellPermissionDialog } from '../../renderer/src/components/chat/ShellPermissionDialog'
import type { McpToolPermissionRequest } from '../../shared/types'

afterEach(cleanup)
const req = (why: string): McpToolPermissionRequest => ({
  requestId: 'a1', chatId: 'c1', serverName: 'shell', toolName: 'gate', timeoutMs: 300_000,
  args: {
    root: '/Users/you/project', why, created: 1, modified: 1, deleted: 1, paths: ['README.md', 'app_images/sanbox.png', 'app_images/sandbox.png'],
    rows: [{ op: 'edit', path: 'README.md' }, { op: 'rename', path: 'app_images/sanbox.png', to: 'app_images/sandbox.png' }],
    message: 'This command changed 3 files in /Users/you/project, a folder where edits ask you first. Nothing is applied until you approve.', isolation: 'vm',
  },
})

describe('ask-first apply dialog', () => {
  it('lists every change, says what declining does, and answers Apply / Decline', () => {
    const onRespond = vi.fn()
    render(<ShellPermissionDialog request={req('ask-first')} onRespond={onRespond} />)
    expect(screen.getByRole('dialog', { name: "Apply this command's changes to your folder?" })).toBeTruthy()
    expect(screen.getByTestId('shell-gate-rows').textContent).toBe('edit README.mdrename app_images/sanbox.png → app_images/sandbox.png')
    expect(screen.getByText('Declining resets these files in the sandbox copy.')).toBeTruthy()
    expect(screen.queryByText(/Asked even when Bypass all permissions is on/)).toBeNull()
    fireEvent.click(screen.getByText('Apply'))
    expect(onRespond).toHaveBeenLastCalledWith(expect.objectContaining({ approved: true }))
    cleanup() // one answer per dialog: it is busy after the first
    render(<ShellPermissionDialog request={req('ask-first')} onRespond={onRespond} />)
    fireEvent.click(screen.getByText('Decline'))
    expect(onRespond).toHaveBeenLastCalledWith(expect.objectContaining({ approved: false }))
  })

  it('a mass change there keeps its own title and never-bypassed note, and still lists the rows', () => {
    render(<ShellPermissionDialog request={req('deletes')} onRespond={vi.fn()} />)
    expect(screen.getByRole('dialog', { name: 'Apply these changes to your folder?' })).toBeTruthy()
    expect(screen.getByTestId('shell-gate-rows').textContent).toContain('rename app_images/sanbox.png → app_images/sandbox.png')
    expect(screen.getByText(/Asked even when Bypass all permissions is on/)).toBeTruthy()
  })
})
