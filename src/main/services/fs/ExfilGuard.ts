// Exfiltration guard (docs/exfiltration-guard.md; specs/multi-agent-file-system-access.md 3.7). Once a chat or an agent
// has received file content, every call to a tool that is not a file or evidence tool waits for a per-call approval
// showing the exact arguments. It never inspects content: it gates the capability to send data out. No Electron here;
// the dialog, the settings and bypass-all come in as deps (wired in fsAccessInstance.ts).

import { McpDeniedError } from '../McpServerManager'
import { validateLocalOnlyTool } from '../../../shared/fsAccess'
import { WORKER_FS_TOOL_NAMES } from './workerFsTools'

/** Who is calling: a chat, or one agent of a multi-agent run with its dependency closure from the approved plan. */
export interface ExfilScope {
  chatId: string
  runId?: string
  agentId?: string
  role?: string
  model?: string
  hitlTimeoutMs?: number
  /** Every step this step depends on, directly or through others. */
  ancestors?: string[]
}

export interface ExfilAsk {
  chatId: string
  toolName: string
  args: Record<string, unknown>
  agent?: { runId: string; agentId: string; role: string; model: string }
  timeoutMs?: number
}

export interface ExfilGuardDeps {
  settings: () => { exfiltrationGuard: 'ask' | 'off'; localOnlyTools: string[] }
  bypassAll: () => boolean
  /** Remote (HTTP) MCP servers now: a declared local tool of one is gated anyway. */
  remoteServers: () => string[]
  /** The dialog; resolves not approved on deny or timeout (userNote "Approval timed out" then). */
  ask: (req: ExfilAsk) => Promise<{ approved: boolean; userNote: string }>
  /** After an approval: the call's next generic tool prompt is skipped once (the person just saw the arguments). */
  grantOnce: (chatId: string, toolName: string) => void
}

const EVIDENCE_TOOLS = new Set(['read_evidence', 'grep_evidence'])
const bare = (toolName: string): string => toolName.replace(/^builtin__/, '')

/** File tools (single-chat or worker names) and the sidecar's evidence tools are never gated. */
export const isGuardExempt = (toolName: string): boolean => WORKER_FS_TOOL_NAMES.has(bare(toolName)) || EVIDENCE_TOOLS.has(toolName)

/** Declared local: the bare tool name, its server, or the tool itself is listed, and it is still a valid entry now. */
export function isDeclaredLocal(toolName: string, list: string[], remoteServers: string[]): boolean {
  const name = bare(toolName)
  const server = name.split('__')[0]
  return [name, server].some((key) => list.includes(key)) && validateLocalOnlyTool(name, remoteServers) === null
}

function asArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== 'string') return args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  try {
    const parsed = JSON.parse(args)
    return parsed && typeof parsed === 'object' ? parsed : { raw: args }
  } catch {
    return { raw: args }
  }
}

export class ExfilGuard {
  private chats = new Set<string>()
  /** runId → tainted step ids. */
  private agents = new Map<string, Set<string>>()
  /** Runs resumed or re-run: every agent counts as tainted (taint lives in memory). */
  private wholeRuns = new Set<string>()

  constructor(private readonly d: ExfilGuardDeps) {}

  /** A file tool returned successfully: taint its chat, or its agent. fs_request_access never taints. */
  noteFileResult(chatId: string, toolName: string, actor?: { runId: string; agentId: string }): void {
    if (bare(toolName) === 'fs_request_access') return
    if (!actor) {
      this.chats.add(chatId)
      return
    }
    const set = this.agents.get(actor.runId) ?? new Set<string>()
    set.add(actor.agentId)
    this.agents.set(actor.runId, set)
  }

  /** Project instructions were added to this chat's system prompt: that is file content received (D8). */
  taintChat(chatId: string): void {
    this.chats.add(chatId)
  }

  taintRun(runId: string): void {
    this.wholeRuns.add(runId)
  }

  forgetRun(runId: string): void {
    this.agents.delete(runId)
    this.wholeRuns.delete(runId)
  }

  forgetChat(chatId: string): void {
    this.chats.delete(chatId)
  }

  isTainted(scope: ExfilScope): boolean {
    if (!scope.runId) return this.chats.has(scope.chatId)
    if (this.wholeRuns.has(scope.runId)) return true
    const set = this.agents.get(scope.runId)
    return !!set && [scope.agentId, ...(scope.ancestors ?? [])].some((id) => id !== undefined && set.has(id))
  }

  /** Resolves when the call may run; throws McpDeniedError when the person denies it or the dialog times out. */
  async gate(scope: ExfilScope, toolName: string, args: unknown): Promise<void> {
    // Untainted first: a chat or agent that has read no file is never touched (no settings read, no dialog).
    if (!this.isTainted(scope) || isGuardExempt(toolName)) return
    const s = this.d.settings()
    if (s.exfiltrationGuard === 'off' || this.d.bypassAll()) return
    if (isDeclaredLocal(toolName, s.localOnlyTools, this.d.remoteServers())) return
    const agent = scope.runId && scope.agentId ? { runId: scope.runId, agentId: scope.agentId, role: scope.role ?? '', model: scope.model ?? '' } : undefined
    const answer = await this.d.ask({
      chatId: scope.chatId, toolName, args: asArgs(args),
      ...(agent ? { agent } : {}),
      ...(scope.hitlTimeoutMs !== undefined ? { timeoutMs: scope.hitlTimeoutMs } : {}),
    })
    if (!answer.approved) throw new McpDeniedError(answer.userNote)
    this.d.grantOnce(scope.chatId, toolName)
  }
}
