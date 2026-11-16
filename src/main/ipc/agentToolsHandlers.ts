// Agent tool settings IPC (specs/agent-parity-part-2.md 3.1), following the fs settings pattern: main sanitises.
import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../shared/types'
import { sanitizeAgentToolsSettings, type AgentToolsSettings } from '../../shared/agentTools'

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

export async function registerAgentToolsHandlers(): Promise<void> {
  const { readSettings, writeSettings } = await import('../services/SettingsStore')
  const h = createAgentToolsHandlers({ read: () => readSettings().agentTools, write: (agentTools) => writeSettings({ agentTools }) })
  ipcMain.handle(IPC_CHANNELS.AGENT_TOOLS_GET_SETTINGS, () => h.get())
  ipcMain.handle(IPC_CHANNELS.AGENT_TOOLS_SAVE_SETTINGS, (_e, raw: unknown) => h.save(raw))
}
