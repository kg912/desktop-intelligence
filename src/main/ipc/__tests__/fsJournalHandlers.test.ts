// Multi-agent file access Phase 6: FS_RUN_CHANGES and FS_REVERT_RUN (spec 3.9, 3.11 item 5).
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, dialog: {}, BrowserWindow: {} }))

import { createFsAccessHandlers } from '../fsAccessHandlers'
import { FsGrantStore } from '../../services/fs/FsGrantStore'
import { realFsDeps } from '../../services/fs/pathPolicy'
import { defaultFsAccessSettings } from '../../../shared/fsAccess'

const rows = [{ path: '/Users/you/p/a.ts', created: false, added: 1, removed: 1, agents: ['1.1'], reverted: false, changes: [{ seq: 1, agentId: '1.1', diff: '-a\n+b', state: 'commit' as const }] }]

function handlers() {
  const revertRun = vi.fn(async () => ({ reverted: ['/Users/you/p/a.ts'], skipped: [] }))
  const h = createFsAccessHandlers({
    getSettings: defaultFsAccessSettings, saveSettings: () => {}, policyDeps: realFsDeps({ homedir: '/Users/you', userDataDir: '/ud', credentialEntries: [] }),
    grants: new FsGrantStore(), respond: () => {}, pickFolder: async () => null, chatTitle: () => null,
    runChanges: (runId) => (runId === 'r1' ? rows : []), revertRun,
  })
  return { h, revertRun }
}

describe('run changes over IPC', () => {
  it('FS_RUN_CHANGES returns the journal rows of a run', () => {
    expect(handlers().h.runChanges('r1')).toEqual(rows)
    expect(handlers().h.runChanges('nope')).toEqual([])
  })

  it('FS_REVERT_RUN passes the run and the chosen paths; bad input reverts nothing', async () => {
    const { h, revertRun } = handlers()
    expect(await h.revertRun({ runId: 'r1', paths: ['/Users/you/p/a.ts'] })).toEqual({ reverted: ['/Users/you/p/a.ts'], skipped: [] })
    await h.revertRun({ runId: 'r1' })
    expect(revertRun.mock.calls).toEqual([['r1', ['/Users/you/p/a.ts']], ['r1', undefined]])
    expect(await h.revertRun({ runId: 42 } as never)).toEqual({ reverted: [], skipped: [] })
    expect(await h.revertRun({ runId: 'r1', paths: [7] } as never)).toEqual({ reverted: [], skipped: [] })
    expect(revertRun).toHaveBeenCalledTimes(2)
  })
})
