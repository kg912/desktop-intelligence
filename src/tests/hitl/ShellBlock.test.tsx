// specs/agent-shell-v3.md 3.8 (V10, V12), Y19 (collapsed in every state, one-line header, exact chips), Y20 (separate
// Command and Output sections, caps, copy), Y23 (grouping in the chat). jsdom; motion timing is W14 and W21.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react'
import { ShellBlock, ChatShellBlock } from '../../renderer/src/components/chat/ShellBlock'
import { MessageBubble, type Message } from '../../renderer/src/components/chat/MessageBubble'
import { shellBlockModel } from '../../renderer/src/lib/shellResult'
import type { MessageBlock } from '../../shared/types'

type Search = Extract<MessageBlock, { type: 'search' }>
let copied: string[] = []
beforeEach(() => {
  copied = []
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async (t: string) => { copied.push(t) }) } })
  ;(window as any).api = { onShellCallView: () => () => {}, shellCallViews: async () => [] }
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const lines = (n: number, p = 'l') => Array.from({ length: n }, (_, i) => `${p}${i}`).join('\n')
const block = (id: string, text: string, o: Partial<Search> = {}): Search => ({
  type: 'search', id, query: 'bash', toolName: 'bash', phase: 'done', results: [], callId: `c-${id}`, startedAt: 1000, endedAt: 1200,
  toolArgs: { command: 'npm test', description: `Step ${id}` }, formattedContent: text, shellIsolation: 'vm', ...o,
} as Search)

describe('Y19: collapsed by default in every state, one-line header, exact chip', () => {
  const cases: [string, Search, string][] = [
    ['done', block('a', 'exit 0 in /work/app\nok\n'), 'exit 0 · 0.2 s'],
    ['failed', block('b', 'exit 1 in /work/app\nboom\n'), 'exit 1 · 0.2 s'],
    ['not saved', block('c', '[Nothing was written to your folder: /Users/you/p is read-only. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]\nexit 0 in /work/p\n'), 'changes not applied'],
    ['running', block('d', '', { phase: 'searching', liveOutput: 'partial' }), 'running'],
    ['job', block('e', 'Started job j2 (Dev). Read its output with bash_output { "job_id": "j2" }; stop it with bash_kill.\n'), 'running · job 2'],
    ['refused', block('f', 'Denied by your rule "rm *". Do not retry this command.'), 'not run'],
  ]
  for (const [name, b, chip] of cases) {
    it(name, () => {
      render(<ChatShellBlock block={b} />)
      const header = screen.getByTestId('shell-header')
      expect(header.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByTestId('shell-command')).toBeNull()
      expect(screen.getByTestId('shell-status').textContent).toBe(chip)
      expect(within(header).getByTestId('shell-title').textContent).toBe(`Step ${b.id}`)
      expect(within(header).getByTestId('shell-preview').textContent).toBe('npm test')
      expect(header.textContent).not.toContain('\n')
    })
  }
  it('edges: failed red, not saved amber', () => {
    render(<ChatShellBlock block={cases[1][1]} />)
    expect(screen.getByTestId('shell-block').getAttribute('data-edge')).toBe('red')
    cleanup()
    render(<ChatShellBlock block={cases[2][1]} />)
    expect(screen.getByTestId('shell-block').getAttribute('data-edge')).toBe('amber')
  })
})

describe('Y20: separate sections, caps, copy', () => {
  it('Command and Output are separate; the command section never contains output; 6 and 12 line caps with exact "more" text; copy copies the section', async () => {
    const b = block('g', `exit 0 in /work/app\n${lines(20, 'out')}\n`, { toolArgs: { command: lines(10, 'cmd'), description: 'Long' } })
    render(<ChatShellBlock block={b} />)
    fireEvent.click(screen.getByTestId('shell-header'))
    const cmd = screen.getByTestId('shell-command'), out = screen.getByTestId('shell-output')
    expect(cmd.contains(out) || out.contains(cmd)).toBe(false)
    expect(cmd.textContent).not.toContain('out0')
    expect(within(cmd).getByTestId('shell-command-text').textContent).toBe(`$ ${lines(6, 'cmd')}`)
    expect(within(cmd).getByTestId('shell-command-more').textContent).toBe('4 more lines')
    expect(within(out).getByTestId('shell-output-text').textContent).toBe(lines(12, 'out'))
    expect(within(out).getByTestId('shell-output-more').textContent).toBe('8 more lines, open in pane')
    await act(async () => { fireEvent.click(within(cmd).getByText('copy')) })
    await act(async () => { fireEvent.click(within(out).getByText('copy')) })
    expect(copied).toEqual([lines(10, 'cmd'), lines(20, 'out')])
  })

  it('the not-saved banner sits under the output as an amber note; collapse keeps the body ~300 ms then removes it', () => {
    vi.useFakeTimers()
    const b = block('h', '[Nothing was written to your folder: /Users/you/p is read-only. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]\nexit 0 in /work/p\nx\n')
    render(<ChatShellBlock block={b} />)
    fireEvent.click(screen.getByTestId('shell-header'))
    expect(screen.getByTestId('shell-note').textContent).toContain('Nothing was written to your folder')
    fireEvent.click(screen.getByTestId('shell-header'))
    expect(screen.queryByTestId('shell-command')).not.toBeNull()
    act(() => { vi.advanceTimersByTime(310) })
    expect(screen.queryByTestId('shell-command')).toBeNull()
  })

  it('a worker view renders the same block from the model', () => {
    render(<ShellBlock model={shellBlockModel({ toolName: 'bash', args: { command: 'ls', description: 'List' }, phase: 'done', text: 'exit 0 in /work/a\nx\n', durationMs: 300, isolation: 'vm' })} />)
    expect(screen.getByTestId('shell-status').textContent).toBe('exit 0 · 0.3 s')
  })
})

describe('Y23: grouping in the chat', () => {
  const msg = (blocks: Message['blocks']): Message => ({ id: 'm', role: 'assistant', content: 'Done.', blocks, stats: { tokensPerSec: 1, totalTokens: 1 } as never, isThinking: false, isStreaming: false, isSearching: false, error: null } as Message)
  it('two or more consecutive successful commands are one row; a failed one breaks the group and stays visible; the group expands', () => {
    const ok = (id: string) => block(id, 'exit 0 in /work/app\nok\n')
    render(<MessageBubble message={msg([ok('1'), ok('2'), ok('3'), block('4', 'exit 1 in /work/app\nno\n'), ok('5'), { id: 'a', type: 'answer', content: 'Done.', isStreaming: false } as never])} />)
    const groups = screen.getAllByTestId('shell-group')
    expect(groups.map((g) => g.querySelector('[data-testid="shell-group-label"]')!.textContent)).toEqual(['Ran 3 commands · 0.6 s total'])
    expect(screen.getAllByTestId('shell-block').map((b) => b.getAttribute('data-state'))).toEqual(['failed', 'done'])
    fireEvent.click(within(groups[0]).getByTestId('shell-group-toggle'))
    expect(screen.getAllByTestId('shell-block').length).toBe(5)
  })
})

describe.skipIf(!process.env.DI_BUDGETS)('budget (DI_BUDGETS=1)', () => {
  it('200 collapsed blocks mount in at most 150 ms', () => {
    const blocks = Array.from({ length: 200 }, (_, i) => block(`p${i}`, `exit 0 in /work/app\n${'x\n'.repeat(50)}`))
    const t0 = performance.now()
    render(<div>{blocks.map((b) => <ChatShellBlock key={b.id} block={b} />)}</div>)
    const ms = performance.now() - t0
    console.log(`[budget] 200 collapsed shell blocks mount ms: ${ms.toFixed(0)}`)
    expect(screen.getAllByTestId('shell-block').length).toBe(200)
    expect(ms).toBeLessThanOrEqual(150)
  })
})
