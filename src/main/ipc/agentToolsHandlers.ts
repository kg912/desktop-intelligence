// Agent tool settings IPC (specs/agent-parity-part-2.md 3.1), following the fs settings pattern: main sanitises.
import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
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
}
