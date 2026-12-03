// Deterministic MCP tools for scenarios. Each tool's behaviour is scripted; every call is recorded.
import type { ToolBehaviour, ToolScript } from './script'

export class FakeDeniedError extends Error {
  userNote?: string
  constructor(note?: string) { super('denied'); this.name = 'McpDeniedError'; this.userNote = note }
}

export type ToolCallLog = { name: string; args: Record<string, unknown>; t: number; settled: boolean }

export const HUGE_RESULT_CHARS = 200_000

export function makeFakeTools() {
  let script: ToolScript = {}
  const calls: ToolCallLog[] = []
  const schemas = () => Object.keys(script).map((name) => ({
    type: 'function' as const,
    function: { name, description: `fake tool ${name}`, parameters: { type: 'object', properties: { q: { type: 'string' } } } },
  }))
  const after = <T>(ms: number, fn: () => T): Promise<T> => new Promise((res, rej) => setTimeout(() => { try { res(fn()) } catch (e) { rej(e) } }, ms))
  const run = (b: ToolBehaviour, args: Record<string, unknown>): Promise<{ text: string; images: never[] }> => {
    const ok = (text: string) => ({ text, images: [] as never[] })
    switch (b) {
      case 'echo': return after(100, () => ok(`echo:${JSON.stringify(args)}`))
      case 'slow': return after(5_000, () => ok('slow result'))
      case 'huge': return after(100, () => ok('x'.repeat(HUGE_RESULT_CHARS)))
      case 'throw': return after(100, () => { throw new Error('tool exploded') })
      case 'timeout': return after(30_000, () => { throw new Error('MCP tool call timed out after 30000 ms') })
      case 'deny': return after(100, () => { throw new FakeDeniedError('Not allowed.') })
      case 'registry': return after(100, () => ok('registry tool'))
    }
  }
  return {
    calls,
    setScript(s: ToolScript | undefined) { script = s ?? {}; calls.length = 0 },
    manager: {
      // 'registry': the tool registry itself throws once any tool has run (L06).
      getToolSchemas: () => {
        if (calls.length && Object.values(script).includes('registry')) throw new Error('tool registry unavailable')
        return schemas()
      },
      drainPendingPermissions: () => {},
      callTool: async (server: string, tool: string, args: Record<string, unknown>) => {
        const name = `${server}__${tool}`
        const entry: ToolCallLog = { name, args, t: Date.now(), settled: false }
        calls.push(entry)
        try { return await run(script[name] ?? 'echo', args) } finally { entry.settled = true }
      },
    },
  }
}

/** A small in-memory file service for agent-turn scenarios (setup.fs): read, write, edit, list. Paths are keys. */
export function fsCall(files: Record<string, string>, name: string, args: Record<string, unknown>): { text: string } {
  const path = String(args.path ?? '')
  switch (name) {
    case 'fs_read': {
      if (!(path in files)) throw new Error(`Not found: ${path}`)
      return { text: files[path] }
    }
    case 'fs_write': files[path] = String(args.content ?? ''); return { text: `Wrote ${path}` }
    case 'fs_edit': {
      const old = String(args.old_string ?? '')
      if (!(path in files) || !files[path].includes(old)) throw new Error(`old_string not found in ${path}`)
      files[path] = files[path].replace(old, String(args.new_string ?? ''))
      return { text: `Edited ${path}` }
    }
    case 'fs_list': return { text: Object.keys(files).sort().join('\n') }
    default: return { text: `${name}: not supported by the fake file service` }
  }
}
