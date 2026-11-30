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
export type ShellNetworkMode = 'none' | 'registries' | 'custom' | 'public'

/**
 * D19 (g): on the pinned engine (0.8.3) HTTPS to a host allowed by name fails (spike F), so `registries`, `custom` and
 * network escalation are hidden: not offered and not selectable. Re-test on every pin bump (vmEnginePin.test.ts).
 */
export const NAMED_HOSTS_HTTPS = false

/**
 * D19 (g): "Public internet" (`public`) is offered only if X24 passes under it. On 0.8.3 it does not: names resolve only
 * with the engine's host-group DNS rule (its own `public` profile), and with that rule the guest reaches the host's port
 * 53 (spike "Public internet"). VmShellBackend.vm.test.ts measures this and fails if the flag and the result disagree.
 */
export const PUBLIC_INTERNET_X24 = false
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

/** Never copied into the guest and never applied back (a macOS node_modules cannot run on a Linux guest; 3.2.4). */
export const DEFAULT_GUEST_ONLY_PATHS: readonly string[] = ['node_modules', '.venv', 'venv', '__pycache__', '.tox', 'target', '.gradle', '.next/cache']

/** A guest-only entry: relative, slash-separated names of [A-Za-z0-9._-], none of them `.` or `..`. */
export const isGuestOnlyEntry = (e: unknown): e is string =>
  typeof e === 'string' && /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(e) && !e.split('/').some((s) => s === '.' || s === '..')

/**
 * Shell Tooling settings (specs/agent-shell-and-parity.md Phase 2, D12). Stored as AppSettings.shellTooling, not
 * inside AgentToolsSettings, so the existing agent-tools sanitiser and its tests stay as they are (progress row 548).
 */
export interface ShellToolingSettings {
  shell: boolean
  shellIsolation: ShellIsolation
  shellApproval: ShellApprovalMode
  shellRules: { deny: string[]; ask: string[]; allow: string[] }
  shellNetwork: ShellNetworkMode
  shellNetworkHosts: string[]
  shellNetworkEscalation: boolean
  shellCpus: number
  /** 'auto': 1,536 MiB for an agent, 2,048 MiB for a chat. */
  shellMemoryMb: number | 'auto'
  shellTimeoutMs: number
  shellBackground: boolean
  shellMaxJobs: number
  shellPty: boolean
  shellApplyGate: { deleteFiles: number; deletePercent: number; changedFiles: number }
  shellGuestOnlyPaths: string[]
  /** Seatbelt profile only: folders under the home folder the shell may read for node, git, python. */
  toolchainRoots: string[] | 'auto'
}

export const defaultShellToolingSettings = (): ShellToolingSettings => ({
  shell: false,
  shellIsolation: 'vm',
  shellApproval: 'ask',
  shellRules: { deny: [], ask: [], allow: [] },
  shellNetwork: 'none',
  shellNetworkHosts: [],
  shellNetworkEscalation: NAMED_HOSTS_HTTPS,
  shellCpus: 2,
  shellMemoryMb: 'auto',
  shellTimeoutMs: 120_000,
  shellBackground: true,
  shellMaxJobs: 4,
  shellPty: false,
  shellApplyGate: { deleteFiles: 20, deletePercent: 5, changedFiles: 500 },
  shellGuestOnlyPaths: [...DEFAULT_GUEST_ONLY_PATHS],
  toolchainRoots: 'auto',
})

const RULE_MAX = 200
const LIST_MAX = 500
const clampInt = (v: unknown, lo: number, hi: number, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d)
const uniq = (a: string[]) => [...new Set(a)].slice(0, LIST_MAX)
const ruleList = (v: unknown): string[] =>
  Array.isArray(v) ? uniq(v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter((x) => x !== '' && x.length <= RULE_MAX)) : []

/** Fill defaults, drop unknown keys and malformed entries, clamp numbers. Never repairs a value into a wider one. */
export function sanitizeShellToolingSettings(raw: unknown): ShellToolingSettings {
  const d = defaultShellToolingSettings()
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rules = r.shellRules && typeof r.shellRules === 'object' ? (r.shellRules as Record<string, unknown>) : {}
  const gate = r.shellApplyGate && typeof r.shellApplyGate === 'object' ? (r.shellApplyGate as Record<string, unknown>) : {}
  return {
    shell: r.shell === true,
    shellIsolation: oneOf(r.shellIsolation, ['vm', 'seatbelt'] as const, d.shellIsolation),
    shellApproval: oneOf(r.shellApproval, ['ask', 'ask-unless-safe', 'auto-in-sandbox'] as const, d.shellApproval),
    shellRules: { deny: ruleList(rules.deny), ask: ruleList(rules.ask), allow: ruleList(rules.allow) },
    shellNetwork: oneOf(r.shellNetwork, [...(['none'] as const), ...(NAMED_HOSTS_HTTPS ? (['registries', 'custom'] as const) : []), ...(PUBLIC_INTERNET_X24 ? (['public'] as const) : [])], d.shellNetwork),
    shellNetworkHosts: Array.isArray(r.shellNetworkHosts)
      ? uniq(r.shellNetworkHosts.filter((h): h is string => typeof h === 'string').map((h) => h.trim().toLowerCase()).filter(isBareHostName))
      : [],
    shellNetworkEscalation: NAMED_HOSTS_HTTPS && r.shellNetworkEscalation !== false,
    shellCpus: clampInt(r.shellCpus, 1, 4, d.shellCpus),
    shellMemoryMb: typeof r.shellMemoryMb === 'number' && Number.isFinite(r.shellMemoryMb) ? clampInt(r.shellMemoryMb, 512, 4096, 2048) : 'auto',
    shellTimeoutMs: clampInt(r.shellTimeoutMs, 1000, 600_000, d.shellTimeoutMs),
    shellBackground: r.shellBackground !== false,
    shellMaxJobs: clampInt(r.shellMaxJobs, 1, 4, d.shellMaxJobs),
    shellPty: r.shellPty === true,
    shellApplyGate: {
      deleteFiles: clampInt(gate.deleteFiles, 1, 1_000_000, d.shellApplyGate.deleteFiles),
      deletePercent: clampInt(gate.deletePercent, 1, 100, d.shellApplyGate.deletePercent),
      changedFiles: clampInt(gate.changedFiles, 1, 1_000_000, d.shellApplyGate.changedFiles),
    },
    shellGuestOnlyPaths: Array.isArray(r.shellGuestOnlyPaths) ? uniq(r.shellGuestOnlyPaths.filter(isGuestOnlyEntry)) : [...d.shellGuestOnlyPaths],
    toolchainRoots: Array.isArray(r.toolchainRoots)
      ? uniq(r.toolchainRoots.filter((p): p is string => typeof p === 'string' && p.startsWith('/') && !p.split('/').some((s) => s === '.' || s === '..')))
      : 'auto',
  }
}
