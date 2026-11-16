// Built-in file system access — settings shape and pure helpers shared by
// main (policy, sanitising saves) and the renderer (Settings tab validation).
// See specs/builtin-file-system-access.md section 2.1.

export type FsAccessLevel = 'read' | 'write'

export interface FsRoot {
  /** Absolute, symlink-resolved directory. */
  path: string
  access: FsAccessLevel
  /** Ask before fs_edit / fs_write change a file under this root. */
  askBeforeEdit: boolean
  addedAt: number
}

export interface FsAccessSettings {
  enabled: boolean
  roots: FsRoot[]
  blockedNames: string[]
  /** Exfiltration guard (docs/exfiltration-guard.md): ask before a chat or agent that has read files uses any other tool. */
  exfiltrationGuard: 'ask' | 'off'
  /** Tools the user declares never send data off the computer: `server__tool`, a whole `server`, or a built-in's name. */
  localOnlyTools: string[]
}

export const DEFAULT_BLOCKED_NAMES: readonly string[] = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  'id_rsa*',
  'id_ed25519*',
  '.netrc',
  '.npmrc',
  '.pypirc',
]

export function defaultFsAccessSettings(): FsAccessSettings {
  return { enabled: true, roots: [], blockedNames: [...DEFAULT_BLOCKED_NAMES], exfiltrationGuard: 'ask', localOnlyTools: [] }
}

export function describeAccess(access: FsAccessLevel): string {
  return access === 'write' ? 'read and write' : 'read-only'
}

/** Reason a blocked-name pattern is invalid, or null when it is fine. */
export function validateBlockedName(pattern: unknown): string | null {
  if (typeof pattern !== 'string' || pattern.trim() === '') return 'Enter a file name pattern.'
  if (pattern.length > 100) return 'Keep the pattern under 100 characters.'
  if (pattern.includes('\0')) return 'The pattern contains an invalid character.'
  if (/[/\\]/.test(pattern)) return 'Use a file or folder name, not a path (no "/").'
  if (/[[\]{}]/.test(pattern)) return 'Only * and ? are supported as wildcards.'
  return null
}

/** The web search tool under every name it has (single chat, workers, the legacy Brave name); never declarable local. */
const WEB_SEARCH_NAMES = new Set(['web_search', 'brave_web_search'])
/** A worker's built-in is `builtin__<name>`; the declared name is the bare one. */
const localKey = (name: string): string => name.replace(/^builtin__/, '')

/** Reason a "never sends data off this computer" entry is refused, or null. `remoteServers`: HTTP MCP server names. */
export function validateLocalOnlyTool(entry: unknown, remoteServers: readonly string[] = []): string | null {
  if (typeof entry !== 'string' || entry.trim() === '') return 'Enter a tool name, for example calc__add, or a server name such as calc.'
  if (entry.length > 100) return 'Keep the name under 100 characters.'
  if (/\s|\0/.test(entry)) return 'A tool name has no spaces.'
  const key = localKey(entry)
  if (WEB_SEARCH_NAMES.has(key)) return 'Web search sends your query off this computer, so it cannot be listed.'
  const server = key.split('__')[0]
  if (remoteServers.includes(server)) return `${server} is a remote (HTTP) MCP server: its tools send data off this computer.`
  return null
}

function compileSegmentGlob(pattern: string): RegExp {
  const body = pattern
    .split('')
    .map((ch) => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
    .join('')
  return new RegExp(`^${body}$`, 's')
}

/**
 * Compile a blocked-name list once. The returned function tells whether one
 * path segment matches, returning the pattern that matched (for the error
 * message) or null. Segment-level: `*` never spans a "/".
 */
export function blockedNameMatcher(patterns: string[]): (segment: string) => string | null {
  const compiled = patterns.map((p) => [p, compileSegmentGlob(p)] as const)
  return (segment) => compiled.find(([, re]) => re.test(segment))?.[0] ?? null
}

function trimTrailingSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p
}

/** Fill defaults, drop malformed entries, merge duplicate roots by path. */
export function sanitizeFsAccessSettings(raw: unknown): FsAccessSettings {
  const out = defaultFsAccessSettings()
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, unknown>
  if (r.enabled === false) out.enabled = false

  if (Array.isArray(r.roots)) {
    const byPath = new Map<string, FsRoot>()
    for (const item of r.roots) {
      if (!item || typeof item !== 'object') continue
      const e = item as Record<string, unknown>
      if (typeof e.path !== 'string' || !e.path.startsWith('/')) continue
      if (e.access !== 'read' && e.access !== 'write') continue
      const root: FsRoot = {
        path: trimTrailingSlash(e.path),
        access: e.access,
        askBeforeEdit: e.askBeforeEdit !== false,
        addedAt: typeof e.addedAt === 'number' && Number.isFinite(e.addedAt) ? e.addedAt : 0,
      }
      const prev = byPath.get(root.path)
      if (!prev) {
        byPath.set(root.path, root)
        continue
      }
      prev.access = prev.access === 'write' || root.access === 'write' ? 'write' : 'read'
      prev.askBeforeEdit = prev.askBeforeEdit || root.askBeforeEdit
      prev.addedAt = Math.min(prev.addedAt, root.addedAt)
    }
    out.roots = [...byPath.values()]
  }

  if (Array.isArray(r.blockedNames)) {
    out.blockedNames = [
      ...new Set(r.blockedNames.filter((n): n is string => validateBlockedName(n) === null)),
    ]
  }
  if (r.exfiltrationGuard === 'off') out.exfiltrationGuard = 'off'
  if (Array.isArray(r.localOnlyTools)) {
    out.localOnlyTools = [...new Set(r.localOnlyTools.filter((n): n is string => validateLocalOnlyTool(n) === null))]
  }
  return out
}

// ── IPC shapes (main ↔ renderer) ─────────────────────────────────────────────

/** The multi-agent worker behind a request (multi-agent file access spec 3.11 item 3). */
export interface FsAccessAgent {
  runId: string
  agentId: string
  role: string
  model: string
}

/** What a multi-agent run is told about file access at start (spec 3.1): the chat's granted folders. */
export interface FsRunContext {
  roots: Array<{ path: string; access: FsAccessLevel }>
  /** Project instructions (agent parity part 2, 3.2); present only when at least one file was loaded. */
  projectContext?: ProjectContextFile[]
}

/** One project instructions file (CLAUDE.md, else AGENTS.md, directly in a granted root). */
export interface ProjectContextFile {
  /** Real path of the file. */
  path: string
  /** Its text, cut to the cap with the pointer line when needed. */
  text: string
  truncated: boolean
}

/** FS_ACCESS_REQUEST (main → renderer): one fs_request_access dialog. */
export interface FsAccessRequestEvent {
  requestId: string
  chatId: string
  /** Real path of the requested folder. */
  path: string
  access: FsAccessLevel
  /** The model's reason, cut to 300 characters. */
  reason: string
  timeoutMs: number
  /** Set when a multi-agent worker asks. */
  agent?: FsAccessAgent
}

/** FS_ACCESS_RESPONSE (renderer → main). `path` differs when the person picked another folder. */
export interface FsAccessResponse {
  requestId: string
  decision: 'deny' | 'chat' | 'always'
  access: FsAccessLevel
  path: string
}

/** FS_GET_SETTINGS result. */
export interface FsSettingsView {
  settings: FsAccessSettings
  /** DI's own data folder (always blocked). */
  dataFolder: string
  /** Home folder, to show paths as ~/… */
  home: string
  /** Remote (HTTP) MCP server names, which cannot be declared local (validator in the Settings tab). */
  remoteServers?: string[]
}

/** FS_SAVE_SETTINGS result: what was saved, and roots main refused. */
export interface FsSaveResult {
  settings: FsAccessSettings
  rejected: Array<{ path: string; reason: string }>
  /** Declared local tools main refused (remote MCP servers, web search). */
  rejectedTools?: Array<{ name: string; reason: string }>
}

/** FS_PICK_FOLDER result. */
export type FsPickResult = { ok: true; root: FsRoot } | { ok: false; reason: string } | { ok: false; cancelled: true }

/** FS_LIST_CHAT_GRANTS row. */
export interface FsChatGrantView {
  chatId: string
  chatTitle: string
  path: string
  access: FsAccessLevel
  addedAt: number
}

/** Show a path as ~/… under home, cut in the middle when longer than `max`. */
export function displayPath(path: string, home: string, max = 56): string {
  const p = home && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path
  if (p.length <= max) return p
  const parts = p.split('/')
  const tail = parts.slice(-2).join('/')
  const head = parts[0] === '' ? '/' + parts[1] : parts[0]
  return tail.length + head.length + 3 > max ? `…/${parts.at(-1)}` : `${head}/…/${tail}`
}

/** FS_RUN_CHANGES row: one file a multi-agent run changed (from the change journal; spec 3.9, 3.11 item 5). */
export interface FsFileChange {
  path: string
  created: boolean
  added: number
  removed: number
  agents: string[]
  /** Every change to it was reverted. */
  reverted: boolean
  changes: Array<{ seq: number; agentId: string; diff: string; state: 'intent' | 'commit' | 'abort' | 'reverted' }>
}

/** Why a revert left a file alone (worker restore op; the Files changed panel shortens it). */
export const REVERT_CHANGED_AFTER = 'Changed after this run edited it; left as it is.'

/** FS_REVERT_RUN result. */
export interface FsRevertResult {
  reverted: string[]
  skipped: Array<{ path: string; reason: string }>
}

/** The built-in file tool names (main's fsToolSchemas is the source; a test keeps them equal). */
export const FS_TOOL_NAME_LIST: readonly string[] = ['fs_request_access', 'fs_list', 'fs_glob', 'fs_grep', 'fs_read', 'fs_edit', 'fs_write']
