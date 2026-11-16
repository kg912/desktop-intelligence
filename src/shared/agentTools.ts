// Agent tool settings (specs/agent-parity-part-2.md 3.1): project instructions and web_fetch, both on by default.
// No shell settings here: a switch that controls nothing must not ship.

export interface AgentToolsSettings {
  /** Load CLAUDE.md (else AGENTS.md) from granted folders into the system prompt. Counts as file content (D8). */
  projectContext: boolean
  /** Offer web_fetch (read a web page) to single chats and agents. */
  webFetch: boolean
}

export const defaultAgentToolsSettings = (): AgentToolsSettings => ({ projectContext: true, webFetch: true })

/** Fill defaults; only an explicit false turns a setting off. */
export function sanitizeAgentToolsSettings(raw: unknown): AgentToolsSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return { projectContext: r.projectContext !== false, webFetch: r.webFetch !== false }
}
