// Multi-agent file access Phase 7 (spec 3.11 item 5): the Files changed panel of a run.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react'
import { FsRunChangesPanel } from '../../renderer/src/components/chat/FsRunChangesPanel'
import type { FsFileChange, FsRevertResult } from '../../shared/fsAccess'

const P = '/Users/you/projects/foo'
const row = (path: string, extra: Partial<FsFileChange> = {}): FsFileChange => ({
  path, created: false, added: 2, removed: 1, agents: ['1.1'], reverted: false,
  changes: [{ seq: 1, agentId: '1.1', diff: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new', state: 'commit' }], ...extra,
})
let rows: FsFileChange[]
let changed: ((e: { runId: string }) => void) | null
const revert = vi.fn(async (_runId: string, _paths?: string[]): Promise<FsRevertResult> => ({ reverted: [], skipped: [] }))

beforeEach(() => {
  rows = [row(`${P}/src/parser.ts`, { agents: ['1.1', '1.2'] }), row(`${P}/docs/new.md`, { created: true, added: 4, removed: 0, agents: ['1.2'] })]
  changed = null
  revert.mockClear()
  ;(window as any).api = {
    fsRunChanges: vi.fn(async () => rows),
    fsRevertRun: (runId: string, paths?: string[]) => revert(runId, paths),
    onFsRunChanged: (cb: (e: { runId: string }) => void) => ((changed = cb), () => (changed = null)),
  }
})
afterEach(cleanup)

const panel = async (live = false) => {
  render(<FsRunChangesPanel runId="run-1" live={live} />)
  return screen.findByTestId('fs-run-changes')
}

describe('FsRunChangesPanel', () => {
  it('is hidden when the run changed no file', async () => {
    rows = []
    render(<FsRunChangesPanel runId="run-1" live={false} />)
    await waitFor(() => expect((window as any).api.fsRunChanges).toHaveBeenCalledWith('run-1'))
    expect(screen.queryByTestId('fs-run-changes')).toBeNull()
  })

  it('one row per file: path, created mark, +N −M, agent chips; the diff opens under it', async () => {
    await panel()
    expect(screen.getByTestId('fs-run-changes-title').textContent).toBe('Files changed · 2')
    const r = screen.getAllByTestId('fs-change-row')
    expect(r.map((x) => within(x).getByTestId('fs-change-path').textContent)).toEqual([`${P}/src/parser.ts`, `${P}/docs/new.md`])
    expect(within(r[0]).getByTestId('fs-change-counts').textContent).toBe('+2 −1')
    expect(within(r[0]).getAllByTestId('fs-change-agent').map((c) => c.textContent)).toEqual(['1.1', '1.2'])
    expect(within(r[1]).getByText('created')).toBeTruthy()
    expect(screen.queryByTestId('diff-view')).toBeNull()
    fireEvent.click(within(r[0]).getByRole('button', { name: `Show the changes to ${P}/src/parser.ts` }))
    expect(within(r[0]).getByText('+new')).toBeTruthy()
  })

  it('Revert file asks first, naming what will be restored; confirming reverts that file only', async () => {
    revert.mockResolvedValueOnce({ reverted: [`${P}/src/parser.ts`], skipped: [] })
    await panel()
    fireEvent.click(within(screen.getAllByTestId('fs-change-row')[0]).getByRole('button', { name: 'Revert file' }))
    expect(screen.getByTestId('fs-revert-confirm').textContent).toContain(`Restore ${P}/src/parser.ts to what it was before this run.`)
    expect(revert).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByTestId('fs-revert-confirm')).getByRole('button', { name: 'Revert' }))
    await waitFor(() => expect(screen.getByTestId('fs-revert-result').textContent).toBe('Reverted 1.'))
    expect(revert).toHaveBeenCalledWith('run-1', [`${P}/src/parser.ts`])
  })

  it('Revert all lists what is restored and what is removed; a partial result says what was left and why', async () => {
    revert.mockResolvedValueOnce({ reverted: [`${P}/docs/new.md`], skipped: [{ path: `${P}/src/parser.ts`, reason: 'Changed after this run edited it; left as it is.' }] })
    await panel()
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    const confirm = screen.getByTestId('fs-revert-confirm')
    expect(confirm.textContent).toContain(`Restore ${P}/src/parser.ts to what it was before this run.`)
    expect(confirm.textContent).toContain(`Remove ${P}/docs/new.md (this run created it).`)
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('fs-revert-confirm')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    fireEvent.click(within(screen.getByTestId('fs-revert-confirm')).getByRole('button', { name: 'Revert' }))
    await waitFor(() => expect(screen.getByTestId('fs-revert-result').textContent).toBe('Reverted 1, left 1: changed after this run edited it.'))
    expect(revert).toHaveBeenCalledWith('run-1', undefined)
  })

  it('refreshes when the run\'s journal changes; reverted files say so and offer no revert', async () => {
    await panel()
    rows = [row(`${P}/src/parser.ts`, { reverted: true })]
    changed?.({ runId: 'run-1' })
    await waitFor(() => expect(screen.getByTestId('fs-run-changes-title').textContent).toBe('Files changed · 1'))
    expect(screen.getByText('reverted')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Revert file' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Revert all' })).toBeNull()
  })

  it('while the run is live, revert waits for it to end', async () => {
    await panel(true)
    expect((screen.getByRole('button', { name: 'Revert all' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Revert all' }).getAttribute('title')).toBe('Available when the run has ended.')
  })
})
