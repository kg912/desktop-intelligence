// Multi-agent worker shell tools (specs/agent-shell-and-parity.md 3.4; D4, D5). The shared schemas renamed
// builtin__<name> so the sidecar routes them to Electron as server "builtin"; the bridge runs a worker's call through
// the agent layer (McpServerManager.authorizeWorkerExec) and ShellTools with the agent's own scope and write set.
// Copied from fs/workerFsTools.ts.

import type { LMStudioTool, MultiAgentToolContext } from '../McpServerManager'
import { McpDeniedError } from '../McpServerManager'
import { SHELL_TOOL_NAMES, type ShellTools } from './shellTools'
import type { ShellCallView } from '../../../shared/shellView'

/** Workers never commit (v3 V5): their bash description names the run's changes panel, not git_commit. */
export const toWorkerShellSchemas = (tools: LMStudioTool[]): LMStudioTool[] =>
  tools.map((t) => ({ ...t, function: { ...t.function, name: `builtin__${t.function.name}`, description: t.function.description.replace('the shell cannot commit: use git_commit.', "the shell cannot commit: the user commits from the run's changes panel.") } }))

/** An MCP server that happens to be called "bash" is not this. */
export const isWorkerShellTool = (serverName: string, toolName: string): boolean => serverName === 'builtin' && SHELL_TOOL_NAMES.has(toolName)

export interface WorkerShellCallContext extends MultiAgentToolContext {
  /** The step's declared write set, resolved real paths ([] = read-only step, D5). */
  writes: string[]
  /** The model's tool call id (journal attribution, 3.6). */
  callId?: string
}

export function createWorkerShellBridge(d: { tools: Pick<ShellTools, 'call' | 'schemas'>; authorize: (ctx: MultiAgentToolContext) => { trusted: boolean }; onView?: (ctx: WorkerShellCallContext, view: ShellCallView) => void }) {
  return {
    schemas: (): LMStudioTool[] => toWorkerShellSchemas(d.tools.schemas('worker')),
    /** v3 V14: only a denial is "not approved"; a refusal, a failure or changes not saved go back as a tool error. */
    async call(toolName: string, args: Record<string, unknown>, ctx: WorkerShellCallContext): Promise<{ approved: boolean; text: string; isError?: true; wrote?: true }> {
      try {
        d.authorize(ctx)
      } catch (e) {
        if (e instanceof McpDeniedError) return { approved: false, text: `${e.userNote}.` }
        throw e
      }
      const startedAt = Date.now()
      const r = await d.tools.call(toolName, args, { chatId: ctx.chatId, runId: ctx.runId, agentId: ctx.agentId, role: ctx.role, model: ctx.model, writes: ctx.writes, hitlTimeoutMs: ctx.hitlTimeoutMs }, ctx.callId ? { callId: ctx.callId } : {})
      // v3 V13: the structured view for the run's shell blocks (the sidecar's tool_done keeps its previews).
      const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '')
      d.onView?.(ctx, {
        callId: ctx.callId ?? '', toolName, command: str('command') || str('input') || str('job_id') || str('pty_id'), description: str('description'),
        isolation: r.isolation ?? 'vm', exitCode: r.run?.exitCode ?? null, durationMs: Date.now() - startedAt, startedAt, text: r.text,
        reachedDisk: r.run?.reachedDisk ?? [], ...(r.isError || !r.ok ? { isError: true } : {}),
      })
      if (r.denied) return { approved: false, text: r.text }
      // H7: changes that reached the folder count as progress for the sidecar's no-progress detector.
      const wrote = r.run?.reachedDisk.some((root) => root.paths.some((p) => p.outcome === 'saved')) ? { wrote: true as const } : {}
      return !r.ok || r.isError ? { approved: true, text: r.text, isError: true, ...wrote } : { approved: true, text: r.text, ...wrote }
    },
  }
}
