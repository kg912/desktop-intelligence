// SA14 (multi-agent file access spec section 5): a run aborted while a worker's edit dialog is open — the dialog
// expires, no write happens, another chat's file operation is unaffected. Real McpServerManager, real worker.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-sa14-test' } }))

import { McpServerManager } from '../../McpServerManager'
import { FsToolService } from '../FsToolService'
import { FsGrantStore } from '../FsGrantStore'
import { FsReadLedger } from '../FsReadLedger'
import { FsChangeJournal } from '../FsChangeJournal'
import { realFsDeps } from '../pathPolicy'
import { defaultFsAccessSettings } from '../../../../shared/fsAccess'
import type { McpToolPermissionRequest } from '../../../../shared/types'

const REPO = resolve(__dirname, '../../../../..')
const WORKER = resolve(__dirname, '../fsWorker.ts')
const kids: ChildProcessWithoutNullStreams[] = []
let base = ''
afterEach(() => {
  for (const k of kids.splice(0)) k.kill('SIGKILL')
  rmSync(base, { recursive: true, force: true })
})

describe('SA14', () => {
  it('abort while the edit dialog is open: it expires, nothing is written or journaled, another chat carries on', async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'di-sa14-')))
    const root = join(base, 'root')
    mkdirSync(root)
    writeFileSync(join(root, 'a.txt'), 'one\n')
    const mcp = new McpServerManager()
    const opened: McpToolPermissionRequest[] = []
    const expired: string[] = []
    mcp.on('permissionRequest', (r: McpToolPermissionRequest) => opened.push(r))
    mcp.on('permissionExpired', (id: string) => expired.push(id))
    const journal = new FsChangeJournal(join(base, 'ud', 'fs-journal'))
    const svc = new FsToolService({
      spawn: async (spec) => {
        const c = spawn(process.execPath, ['--import', 'tsx', WORKER], { cwd: REPO, env: { ...process.env, ...spec.env } })
        kids.push(c)
        return c
      },
      sandboxReady: () => true,
      getSettings: () => ({ ...defaultFsAccessSettings(), roots: [{ path: root, access: 'write', askBeforeEdit: true, addedAt: 1 }] }),
      grants: new FsGrantStore(),
      ledger: new FsReadLedger(),
      policyDeps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: [] }),
      userDataDir: join(base, 'ud'),
      worker: { args: ['--import', 'tsx', WORKER], codeDirs: [] },
      execPath: '/x/Electron',
      journal,
      requestEditApproval: (chatId, tool, args, a) =>
        mcp.requestFsEditPermission(tool, args, { chatId, runId: a!.runId, agentId: a!.agentId, role: a!.role, model: a!.model, requirePermissions: true, hitlTimeoutMs: a!.hitlTimeoutMs }),
    })
    const actor = { runId: 'r1', agentId: '1.1', role: 'Editor', model: 'm/w', writes: [root], hitlTimeoutMs: 300_000 }
    await svc.call('fs_read', { path: join(root, 'a.txt') }, { chatId: 'c1', actor })
    const pending = svc.call('fs_edit', { path: join(root, 'a.txt'), old_string: 'one', new_string: 'ONE' }, { chatId: 'c1', actor }).catch((e: Error) => e.message)
    while (opened.length === 0) await new Promise((r) => setTimeout(r, 10))
    const other = svc.call('fs_read', { path: join(root, 'a.txt') }, { chatId: 'c2' })
    // What the coordinator does when the run ends: cancel its permission dialogs and its file work.
    mcp.cancelRunPermissions('r1')
    svc.cancelRun('r1')
    expect(await pending).toBe('The operation was cancelled.')
    expect(expired).toEqual([opened[0].requestId])
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one\n')
    expect(journal.entries('c1', 'r1')).toEqual([])
    expect((await other).text.split('\n')[1]).toBe('     1\tone')
    await svc.shutdown()
  })
})
