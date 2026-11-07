// Multi-agent file access Phase 2: the exfiltration-guard settings through FS_GET_SETTINGS / FS_SAVE_SETTINGS.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, dialog: {}, BrowserWindow: {} }))

import { createFsAccessHandlers } from '../fsAccessHandlers'
import { FsGrantStore } from '../../services/fs/FsGrantStore'
import { realFsDeps } from '../../services/fs/pathPolicy'
import { defaultFsAccessSettings, type FsAccessSettings } from '../../../shared/fsAccess'

let base: string
let saved: FsAccessSettings
let h: ReturnType<typeof createFsAccessHandlers>

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-fshx-')))
  saved = defaultFsAccessSettings()
  h = createFsAccessHandlers({
    getSettings: () => saved,
    saveSettings: (s) => (saved = s),
    policyDeps: realFsDeps({ homedir: join(base, 'home'), userDataDir: join(base, 'ud'), credentialEntries: [] }),
    grants: new FsGrantStore(),
    respond: () => {},
    pickFolder: async () => null,
    chatTitle: () => null,
    remoteMcpServers: () => ['notes'],
  })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('exfiltration guard settings over IPC', () => {
  it('FS_GET_SETTINGS also names the remote (HTTP) MCP servers, for the renderer\'s validator', () => {
    expect(h.getSettings().remoteServers).toEqual(['notes'])
  })

  it('save → get round trip keeps the guard mode and the declared local tools', () => {
    const r = h.saveSettings({ ...defaultFsAccessSettings(), exfiltrationGuard: 'off', localOnlyTools: ['calc__add', 'get_ticker_price'] })
    expect([r.settings.exfiltrationGuard, r.settings.localOnlyTools, r.rejectedTools]).toEqual(['off', ['calc__add', 'get_ticker_price'], []])
    expect(h.getSettings().settings).toEqual(r.settings)
    expect(saved).toEqual(r.settings)
  })

  it('a tool of a remote MCP server or web search is refused in main with the reason; the rest is saved', () => {
    const r = h.saveSettings({ ...defaultFsAccessSettings(), localOnlyTools: ['notes__search', 'calc__add', 'web_search'] })
    expect(r.settings.localOnlyTools).toEqual(['calc__add'])
    expect(r.rejectedTools).toEqual([
      { name: 'notes__search', reason: 'notes is a remote (HTTP) MCP server: its tools send data off this computer.' },
      { name: 'web_search', reason: 'Web search sends your query off this computer, so it cannot be listed.' },
    ])
  })
})
