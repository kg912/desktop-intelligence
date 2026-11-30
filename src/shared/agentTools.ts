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

// ---- Agent shell (specs/agent-shell-and-parity.md v2): shared types. The settings themselves arrive with U11. ----

export type ShellIsolation = 'vm' | 'seatbelt'
export type ShellNetworkMode = 'none' | 'registries' | 'custom'
export type ShellApprovalMode = 'ask' | 'ask-unless-safe' | 'auto-in-sandbox'

/** Suffixes that name the local network, the host or cloud metadata, never a public host (3.3, X33). */
const LOCAL_SUFFIXES = ['localhost', 'local', 'internal', 'lan', 'home.arpa', 'localdomain', 'intranet', 'home', 'corp']
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * A bare public host name: lower case, at least two labels, no scheme, port, path, wildcard or IP literal (the last
 * label must start with a letter), and not a local, host-alias or metadata name. Used for the network allowlist and
 * network escalation; anything else is refused, never repaired.
 */
export function isBareHostName(h: string): boolean {
  if (h.length > 253) return false
  const labels = h.split('.')
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !/^[a-z]/.test(labels[labels.length - 1])) return false
  return !LOCAL_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`))
}
