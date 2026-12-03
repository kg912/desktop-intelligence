// The shell block's left edge (specs/designs/shell-edge-colours.html, option B): softened green for a standalone
// success, none for any block inside "Ran N commands"; red and amber unchanged. jsdom.
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ShellBlock, ShellGroup } from '../../renderer/src/components/chat/ShellBlock'
import { shellBlockModel } from '../../renderer/src/lib/shellResult'

afterEach(cleanup)
const base = { toolName: 'bash', args: { command: 'npm test' } }
const ok = shellBlockModel({ ...base, phase: 'done', text: 'exit 0 in /work/app\nok\n' })
const failed = shellBlockModel({ ...base, phase: 'done', text: 'exit 1 in /work/app\nboom\n' })
const amber = shellBlockModel({ ...base, phase: 'done', text: '[Nothing was written to your folder: /p is read-only. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]\nexit 0 in /work/p\n' })
const colour = (el: HTMLElement) => el.style.borderLeftColor.replace(/\s+/g, '')
const edges = () => screen.getAllByTestId('shell-block').map((el) => [colour(el), el.style.borderLeftWidth])

describe('shell block edge', () => {
  it('standalone success: softened green, collapsed and expanded', () => {
    render(<ShellBlock model={ok} />)
    expect(edges()).toEqual([['rgba(67,207,143,0.5)', '2px']])
    fireEvent.click(screen.getByTestId('shell-header'))
    expect(screen.getByTestId('shell-header').getAttribute('aria-expanded')).toBe('true')
    expect(edges()).toEqual([['rgba(67,207,143,0.5)', '2px']])
  })
  it('inside an open ShellGroup: transparent', () => {
    render(<ShellGroup count={2} totalMs={10}><ShellBlock model={ok} /><ShellBlock model={ok} /></ShellGroup>)
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    expect(edges()).toEqual([['transparent', '2px'], ['transparent', '2px']])
  })
  it('failed and amber unchanged, standalone and nested', () => {
    render(<><ShellBlock model={failed} /><ShellBlock model={amber} /></>)
    expect(edges()).toEqual([['rgb(229,57,53)', '2px'], ['rgb(226,169,59)', '2px']])
    cleanup()
    render(<ShellGroup count={2} totalMs={10}><ShellBlock model={failed} /><ShellBlock model={amber} /></ShellGroup>)
    fireEvent.click(screen.getByTestId('shell-group-toggle'))
    expect(edges()).toEqual([['rgb(229,57,53)', '2px'], ['rgb(226,169,59)', '2px']])
  })
})
