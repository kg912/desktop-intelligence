// Agent tool settings IPC (specs/agent-parity-part-2.md 3.1), following the fs settings pattern: main sanitises.
import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import type { FsFileChange, FsRevertResult } from '../../shared/fsAccess'
import { testCommand } from '../services/shell/shellRules'
import { sanitizeAgentToolsSettings, sanitizeShellToolingSettings, type AgentToolsSettings, type ShellToolingSettings } from '../../shared/agentTools'

export function createAgentToolsHandlers(d: { read: () => unknown; write: (s: AgentToolsSettings) => void }) {
  return {
    get: (): AgentToolsSettings => sanitizeAgentToolsSettings(d.read()),
    save(raw: unknown): AgentToolsSettings {
      const s = sanitizeAgentToolsSettings(raw)
      d.write(s)
      return s
    },
  }
}

/** Shell Tooling settings (specs/agent-shell-and-parity.md Phase 2): the same pattern, its own record. */
export function createShellToolingHandlers(d: { read: () => unknown; write: (s: ShellToolingSettings) => void }) {
  return {
    get: (): ShellToolingSettings => sanitizeShellToolingSettings(d.read()),
    save(raw: unknown): ShellToolingSettings {
      const s = sanitizeShellToolingSettings(raw)
      d.write(s)
      return s
    },
  }
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200
const EMPTY_TEST = { action: 'ask' as const, reason: 'Type a command to test.', commands: null }

export interface ShellUiDeps {
  settings(): ShellToolingSettings
  chatChanges(chatId: string): FsFileChange[]
  revertCommand(chatId: string, callId: string): Promise<FsRevertResult>
  revertChat(chatId: string, paths?: string[]): Promise<FsRevertResult>
  jobs(chatId: string): { id: string; command: string; state: string; startedAt: number }[]
  killJob(chatId: string, jobId: string): Promise<{ ok: boolean; text: string }>
}

/** The shell's UI calls (U22): Test a command, a chat's command changes and undo, the jobs strip. Ids are checked. */
export function createShellUiHandlers(d: ShellUiDeps) {
  return {
    testCommand: (command: unknown) => {
      if (typeof command !== 'string' || !command.trim() || command.length > 20_000) return EMPTY_TEST
      const s = d.settings()
      return testCommand(command, { rules: s.shellRules, mode: s.shellApproval, isolation: s.shellIsolation })
    },
    chatChanges: (chatId: unknown): FsFileChange[] => (isId(chatId) ? d.chatChanges(chatId) : []),
    revertCommand: async (r: { chatId?: unknown; callId?: unknown }): Promise<FsRevertResult> =>
      isId(r?.chatId) && isId(r?.callId) ? d.revertCommand(r.chatId, r.callId) : { reverted: [], skipped: [] },
    revertChat: async (r: { chatId?: unknown; paths?: unknown }): Promise<FsRevertResult> => {
      if (!isId(r?.chatId)) return { reverted: [], skipped: [] }
      if (r.paths === undefined) return d.revertChat(r.chatId)
      return Array.isArray(r.paths) && r.paths.every((p) => typeof p === 'string') ? d.revertChat(r.chatId, r.paths as string[]) : { reverted: [], skipped: [] }
    },
    jobs: (chatId: unknown) => (isId(chatId) ? d.jobs(chatId) : []),
    killJob: async (r: { chatId?: unknown; jobId?: unknown }) =>
      isId(r?.chatId) && typeof r?.jobId === 'string' && /^j\d{1,6}$/.test(r.jobId) ? d.killJob(r.chatId, r.jobId) : { ok: false, text: 'No such job.' },
  }
}

export async function registerAgentToolsHandlers(): Promise<void> {
  const { readSettings, writeSettings } = await import('../services/SettingsStore')
  const h = createAgentToolsHandlers({ read: () => readSettings().agentTools, write: (agentTools) => writeSettings({ agentTools }) })
  ipcMain.handle(IPC_CHANNELS.AGENT_TOOLS_GET_SETTINGS, () => h.get())
  ipcMain.handle(IPC_CHANNELS.AGENT_TOOLS_SAVE_SETTINGS, (_e, raw: unknown) => h.save(raw))
  const shell = createShellToolingHandlers({ read: () => readSettings().shellTooling, write: (shellTooling) => writeSettings({ shellTooling }) })
  ipcMain.handle(IPC_CHANNELS.SHELL_GET_SETTINGS, () => shell.get())
  ipcMain.handle(IPC_CHANNELS.SHELL_SAVE_SETTINGS, (_e, raw: unknown) => shell.save(raw))
  // VM readiness and first-enable setup (the engine loads only when one of these is called).
  ipcMain.handle(IPC_CHANNELS.SHELL_VM_STATUS, async () => (await import('../services/shell/shellInstance')).vmStatus.ready())
  ipcMain.handle(IPC_CHANNELS.SHELL_VM_CHECK, async () => (await import('../services/shell/shellInstance')).vmStatus.check({ full: true }))
  ipcMain.handle(IPC_CHANNELS.SHELL_VM_SETUP, async (e) => {
    const { vmStatus } = await import('../services/shell/shellInstance')
    return vmStatus.setup((line) => { if (!e.sender.isDestroyed()) e.sender.send(IPC_CHANNELS.SHELL_VM_PROGRESS, line) })
  })
  // Loaded on first use, so with the shell off nothing of it is imported at launch (section 6).
  const ui = async () => {
    const si = await import('../services/shell/shellInstance')
    return createShellUiHandlers({
      settings: () => shell.get(),
      chatChanges: (chatId) => si.shellChatChanges(chatId),
      revertCommand: (chatId, callId) => si.revertShellCommand(chatId, si.SINGLE_CHAT_JOURNAL, callId),
      revertChat: (chatId, paths) => si.revertShellChat(chatId, paths),
      jobs: (chatId) => si.shellService.listJobs(`chat:${chatId}`),
      killJob: (chatId, jobId) => si.shellService.killJob(`chat:${chatId}`, jobId),
    })
  }
  ipcMain.handle(IPC_CHANNELS.SHELL_TEST_COMMAND, async (_e, c: unknown) => (await ui()).testCommand(c))
  ipcMain.handle(IPC_CHANNELS.SHELL_CHAT_CHANGES, async (_e, c: unknown) => (await ui()).chatChanges(c))
  ipcMain.handle(IPC_CHANNELS.SHELL_REVERT_COMMAND, async (_e, r: { chatId?: unknown; callId?: unknown }) => (await ui()).revertCommand(r))
  ipcMain.handle(IPC_CHANNELS.SHELL_REVERT_CHAT, async (_e, r: { chatId?: unknown; paths?: unknown }) => (await ui()).revertChat(r))
  ipcMain.handle(IPC_CHANNELS.SHELL_JOBS, async (_e, c: unknown) => (await ui()).jobs(c))
  ipcMain.handle(IPC_CHANNELS.SHELL_KILL_JOB, async (_e, r: { chatId?: unknown; jobId?: unknown }) => (await ui()).killJob(r))
  // v3 3.8: the run's changes panel. With the shell off there is no plan, and nothing of GitCommitService is loaded.
  const ID = /^[A-Za-z0-9._-]{1,128}$/
  ipcMain.handle(IPC_CHANNELS.RUN_COMMIT_PLAN, async (_e, r: { chatId?: unknown; runId?: unknown }) => {
    if (!shell.get().shell || typeof r?.chatId !== 'string' || typeof r?.runId !== 'string' || !ID.test(r.chatId) || !ID.test(r.runId)) return null
    const [{ runCommitDeps }, { runCommitPlan }] = await Promise.all([import('../services/shell/shellInstance'), import('../services/git/runCommit')])
    return runCommitPlan(runCommitDeps(r.chatId, r.runId))
  })
  ipcMain.handle(IPC_CHANNELS.RUN_COMMIT, async (_e, r: { chatId?: unknown; runId?: unknown; message?: unknown }) => {
    if (!shell.get().shell) return { ok: false, text: 'The shell is off in Settings.' }
    if (typeof r?.chatId !== 'string' || typeof r?.runId !== 'string' || !ID.test(r.chatId) || !ID.test(r.runId)) return { ok: false, text: 'No such run.' }
    if (typeof r?.message !== 'string' || !r.message.trim()) return { ok: false, text: 'A commit message is needed.' }
    const [{ runCommitDeps }, { runCommit }] = await Promise.all([import('../services/shell/shellInstance'), import('../services/git/runCommit')])
    return runCommit(runCommitDeps(r.chatId, r.runId), r.message)
  })
  ipcMain.handle(IPC_CHANNELS.SHELL_CALL_VIEWS, async (_e, r: { chatId?: unknown; runId?: unknown }) =>
    typeof r?.chatId === 'string' && typeof r?.runId === 'string' ? (await import('../services/shell/shellInstance')).shellViews.list(r.chatId, r.runId).catch(() => []) : [])
}
