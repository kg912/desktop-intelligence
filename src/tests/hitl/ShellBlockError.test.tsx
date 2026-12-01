// specs/agent-shell-v3.md V2 (W3): a shell result the main process marked isError shows the block's failed state.
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { ShellToolBlock } from '../../renderer/src/components/chat/ShellToolBlock'
import type { MessageBlock } from '../../shared/types'

afterEach(cleanup)
type Search = Extract<MessageBlock, { type: 'search' }>
const block = (over: Partial<Search>): Search => ({
  type: 'search', id: 'b1', query: 'bash', phase: 'done', toolName: 'bash', results: [],
  toolArgs: { command: 'echo K=1 > .env', description: 'Write the env file' },
  formattedContent: '[1 change was NOT saved to your folder: /Users/you/p/.env (matches a blocked file name (.env)). Fix the cause or use fs_edit.]\nexit 0 in /work/p\n',
  ...over,
} as Search)

describe('bash block: isError', () => {
  it('shows "changes not applied" with the red edge; without it, exit 0', () => {
    render(<ShellToolBlock block={block({ shellError: true })} />)
    expect(screen.getByText('changes not applied')).toBeTruthy()
    expect((screen.getByTestId('shell-block') as HTMLElement).style.borderLeft).toContain('2px solid')
    cleanup()
    render(<ShellToolBlock block={block({})} />)
    expect(screen.queryByText('changes not applied')).toBeNull()
  })
})
