// Multi-agent worker file tools (specs/multi-agent-file-system-access.md 3.1, 3.4). The single-chat schemas, renamed
// builtin__<name> so the sidecar routes them to Electron as server "builtin"; the bridge runs a worker's call through
// the agent permission check and FsToolService with the agent as actor.

import { FS_TOOLS } from './fsToolSchemas'
import { FsToolError, type FsToolService } from './FsToolService'
import type { LMStudioTool, MultiAgentToolContext, ToolApproval } from '../McpServerManager'

/** OpenRouter's tool result limit, as single chat uses it; workers always run on OpenRouter. */
export const WORKER_FS_MAX_CHARS = 50_000

/** Local names (without the builtin__ prefix), in the single-chat order. */
export const WORKER_FS_TOOL_NAMES: ReadonlySet<string> = new Set(FS_TOOLS.map((t) => t.function.name))

export function getWorkerFsToolSchemas(): LMStudioTool[] {
  return FS_TOOLS.map((t) => ({ ...t, function: { ...t.function, name: `builtin__${t.function.name}` } }))
}

/** An MCP server that happens to be called "fs" is not this. */
export const isWorkerFsTool = (serverName: string, toolName: string): boolean => serverName === 'builtin' && WORKER_FS_TOOL_NAMES.has(toolName)

export interface WorkerFsCallContext extends MultiAgentToolContext {
  /** The step's declared write set, resolved real paths ([] = read-only step). */
  writes: string[]
}

export interface WorkerFsResult {
  text: string
  approval?: ToolApproval
  /** A recoverable file tool error: its message goes to the worker as is, not as a denial. */
  toolError?: true
  /** An edit or write: its line counts (the agent view's pill). */
  added?: number
  removed?: number
}

export function createWorkerFsBridge(d: {
  service: Pick<FsToolService, 'call'>
  /** The agent layers (block denies everything; throws McpDeniedError). */
  authorize: (ctx: MultiAgentToolContext) => ToolApproval
}) {
  return {
    async call(toolName: string, args: Record<string, unknown>, ctx: WorkerFsCallContext): Promise<WorkerFsResult> {
      const approval = d.authorize(ctx)
      const actor = { runId: ctx.runId, agentId: ctx.agentId, role: ctx.role, model: ctx.model, writes: ctx.writes, hitlTimeoutMs: ctx.hitlTimeoutMs }
      try {
        const r = await d.service.call(toolName, args, { chatId: ctx.chatId, maxChars: WORKER_FS_MAX_CHARS, actor })
        return { text: r.text, approval: r.approval ?? approval, ...(r.added !== undefined ? { added: r.added, removed: r.removed ?? 0 } : {}) }
      } catch (err) {
        if (err instanceof FsToolError) return { text: err.message, toolError: true, approval }
        throw err
      }
    },
  }
}
