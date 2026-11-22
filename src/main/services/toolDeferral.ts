/**
 * toolDeferral — progressive disclosure for MCP tool schemas.
 *
 * Problem: every request used to carry the full JSON schema of EVERY tool from EVERY connected MCP server. A handful of
 * servers is tens of thousands of tokens, re-read (prefilled) on each first turn. On a local 27B model at ~400 tok/s
 * that is a minute or more before the first token; on a cloud provider it is paid for on every call.
 *
 * Approach (same idea as skills): the model sees a compact name-only index in the system prompt and one small tool,
 * `load_tools`. It asks for the tools it needs; those schemas join the `tools` array from the next step on and stay for
 * the rest of the chat. No retrieval, no embeddings: the model decides, as with load_skill.
 *
 * Pure functions plus a small per-chat registry. No Electron imports, so everything here is unit-testable.
 */

export const LOAD_TOOLS_TOOL_NAME = 'load_tools'

export interface DeferrableTool {
  type: 'function'
  function: { name: string; description?: string; parameters?: unknown }
}

export type ToolDeferralMode = 'auto' | 'on' | 'off'

/** In 'auto', MCP schemas are deferred once they would cost more than this (cl100k tokens, approximate). */
export const DEFER_THRESHOLD_TOKENS = 1500
/** Tools loaded by one load_tools call at most (a whole server is only loaded when it is this small). */
export const MAX_TOOLS_PER_LOAD = 12
/** Tools returned by a free-text query at most. */
export const MAX_QUERY_MATCHES = 8

export const LOAD_TOOLS_TOOL = {
  type: 'function' as const,
  function: {
    name: LOAD_TOOLS_TOOL_NAME,
    description:
      'Load tools listed under MCP TOOLS in the system prompt so you can call them. Pass the tool names you need ' +
      '(or a server name, or a short query). The tools become callable on your next step. Load only what the task needs.',
    parameters: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string' }, description: 'Tool names as listed, e.g. ["read_file", "write_file"].' },
        server: { type: 'string', description: 'A server name from the list; loads all its tools when it has few.' },
        query: { type: 'string', description: 'Words to look for in tool names and descriptions.' },
      },
    },
  },
}

export function sanitizeToolDeferralMode(raw: unknown): ToolDeferralMode {
  return raw === 'on' || raw === 'off' ? raw : 'auto'
}

/** Whether to defer: never when there is nothing to defer; 'on' always; 'auto' above the token threshold. */
export function shouldDefer(mode: ToolDeferralMode, toolCount: number, schemaTokens: number): boolean {
  if (toolCount === 0 || mode === 'off') return false
  if (mode === 'on') return true
  return schemaTokens > DEFER_THRESHOLD_TOKENS
}

/** MCP tools are namespaced "server__tool"; the tool part may itself contain "__". */
export function splitToolName(full: string): { server: string; tool: string } {
  const i = full.indexOf('__')
  return i < 0 ? { server: '', tool: full } : { server: full.slice(0, i), tool: full.slice(i + 2) }
}

/**
 * The system-prompt block: names only, grouped by server, in the order the servers report them (stable between turns
 * while the MCP configuration is unchanged, so it stays in the cached prefix).
 */
export function buildToolIndex(tools: readonly DeferrableTool[]): string {
  const byServer = new Map<string, string[]>()
  for (const t of tools) {
    const { server, tool } = splitToolName(t.function.name)
    const list = byServer.get(server) ?? []
    list.push(tool)
    byServer.set(server, list)
  }
  const lines = [...byServer].map(([server, names]) => `- ${server || 'tools'} (${names.length}): ${names.join(', ')}`)
  return (
    'MCP TOOLS (not loaded)\n' +
    'These tools exist but their schemas are not loaded. Before using one, call load_tools with its name; it is callable on your next step.\n' +
    'Load only what the task needs. If no listed tool fits, answer without them.\n' +
    lines.join('\n')
  )
}

export interface LoadRequest {
  names?: unknown
  server?: unknown
  query?: unknown
}

export interface LoadResolution {
  matched: DeferrableTool[]
  notFound: string[]
  /** A server or query matched more than the cap; the first ones were taken. */
  truncated: boolean
}

function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean)
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean)
  return []
}

/** Resolve one requested name: full "server__tool", else the bare tool name (every server that has it), case-insensitive. */
function resolveName(all: readonly DeferrableTool[], name: string): DeferrableTool[] {
  const exact = all.filter((t) => t.function.name === name)
  if (exact.length) return exact
  const lower = name.toLowerCase()
  return all.filter((t) => {
    const full = t.function.name.toLowerCase()
    return full === lower || splitToolName(t.function.name).tool.toLowerCase() === lower
  })
}

export function resolveLoadRequest(all: readonly DeferrableTool[], req: LoadRequest): LoadResolution {
  const picked = new Map<string, DeferrableTool>()
  const notFound: string[] = []
  let truncated = false

  for (const name of asStringList(req.names)) {
    const hit = resolveName(all, name)
    if (!hit.length) notFound.push(name)
    for (const t of hit) picked.set(t.function.name, t)
  }

  const server = typeof req.server === 'string' ? req.server.trim() : ''
  if (server) {
    const inServer = all.filter((t) => splitToolName(t.function.name).server.toLowerCase() === server.toLowerCase())
    if (!inServer.length) notFound.push(server)
    if (inServer.length > MAX_TOOLS_PER_LOAD) truncated = true
    for (const t of inServer.slice(0, MAX_TOOLS_PER_LOAD)) picked.set(t.function.name, t)
  }

  const query = typeof req.query === 'string' ? req.query.trim().toLowerCase() : ''
  if (query) {
    const words = query.split(/\s+/).filter(Boolean)
    const scored = all
      .map((t) => {
        const hay = `${t.function.name} ${t.function.description ?? ''}`.toLowerCase()
        return { t, score: words.filter((w) => hay.includes(w)).length }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
    if (!scored.length) notFound.push(query)
    if (scored.length > MAX_QUERY_MATCHES) truncated = true
    for (const { t } of scored.slice(0, MAX_QUERY_MATCHES)) picked.set(t.function.name, t)
  }

  let matched = [...picked.values()]
  if (matched.length > MAX_TOOLS_PER_LOAD) {
    matched = matched.slice(0, MAX_TOOLS_PER_LOAD)
    truncated = true
  }
  return { matched, notFound, truncated }
}

/** The tool result the model reads: what became callable, and a one-line hint per tool. */
export function loadResultText(r: LoadResolution, alreadyLoaded: ReadonlySet<string>): string {
  const parts: string[] = []
  if (r.matched.length) {
    const fresh = r.matched.filter((t) => !alreadyLoaded.has(t.function.name))
    const old = r.matched.length - fresh.length
    const lines = r.matched.map((t) => {
      const d = (t.function.description ?? '').replace(/\s+/g, ' ').trim()
      return `- ${t.function.name}${d ? `: ${d.length > 110 ? d.slice(0, 107) + '...' : d}` : ''}`
    })
    parts.push(
      `${fresh.length ? `Loaded ${fresh.length} tool${fresh.length === 1 ? '' : 's'}` : 'Already loaded'}` +
        `${old && fresh.length ? ` (${old} were already loaded)` : ''}. Call them by these exact names on your next step:\n${lines.join('\n')}`,
    )
  }
  if (r.notFound.length) parts.push(`Not found: ${r.notFound.join(', ')}. Use the names listed under MCP TOOLS.`)
  if (r.truncated) parts.push(`Only the first ${MAX_TOOLS_PER_LOAD} matches were loaded. Ask for specific tool names to load others.`)
  if (!parts.length) parts.push('Nothing was loaded. Pass names, server or query.')
  return parts.join('\n')
}

// ── Per-chat registry ─────────────────────────────────────────────────────────────────────────────
// In memory only. After a restart a chat starts empty, but loadedFromHistory() restores every tool the conversation
// already called, so a follow-up keeps working without another load_tools round.

const MAX_CHATS = 200
const loadedByChat = new Map<string, Set<string>>()
const keyOf = (chatId: string | undefined): string => chatId || '__no_chat__'

export function getLoadedTools(chatId: string | undefined): Set<string> {
  return new Set(loadedByChat.get(keyOf(chatId)) ?? [])
}

export function markToolsLoaded(chatId: string | undefined, names: readonly string[]): void {
  const key = keyOf(chatId)
  const set = loadedByChat.get(key) ?? new Set<string>()
  for (const n of names) set.add(n)
  loadedByChat.delete(key) // re-insert last: the oldest chat is evicted first
  loadedByChat.set(key, set)
  while (loadedByChat.size > MAX_CHATS) {
    const oldest = loadedByChat.keys().next().value
    if (oldest === undefined) break
    loadedByChat.delete(oldest)
  }
}

export function clearLoadedTools(chatId?: string): void {
  if (chatId === undefined) loadedByChat.clear()
  else loadedByChat.delete(keyOf(chatId))
}

/** Names of deferrable tools that earlier assistant turns in this conversation already called. */
export function loadedFromHistory(
  messages: ReadonlyArray<{ role?: string; tool_calls?: ReadonlyArray<{ function?: { name?: string } }> }>,
  all: readonly DeferrableTool[],
): Set<string> {
  const known = new Set(all.map((t) => t.function.name))
  const out = new Set<string>()
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.tool_calls) continue
    for (const c of m.tool_calls) {
      const n = c.function?.name
      if (n && known.has(n)) out.add(n)
    }
  }
  return out
}

/** The MCP tools to put in the `tools` array: all of them, or only the loaded ones, in the servers' own order. */
export function activeMcpTools<T extends DeferrableTool>(all: readonly T[], deferred: boolean, loaded: ReadonlySet<string>): T[] {
  return deferred ? all.filter((t) => loaded.has(t.function.name)) : [...all]
}

/** Correction for a call to a listed-but-not-loaded tool (the registry screen would otherwise list only the loaded ones). */
export function buildNotLoadedMessage(toolName: string): string {
  return (
    `"${toolName}" is listed under MCP TOOLS but is not loaded, so it was not run. ` +
    `Call load_tools with {"names": ["${splitToolName(toolName).tool}"]} first, then call it on your next step.`
  )
}
