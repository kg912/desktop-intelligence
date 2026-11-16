import { webSearchWorkerTools } from './search/webSearchTools'
import type { WorkerSearchContext } from './search/webSearchTools'
import { TICKER_TOOL, fetchTickerPrice } from './ChatService'
import type { LMStudioTool } from './McpServerManager'
import { WEB_FETCH_TOOL_NAME, WEB_FETCH_WORKER_TOOL, createWorkerWebFetch } from './web/WebFetchService'

// Electron-side tools offered to multi-agent workers (server "builtin"). Lives
// here, not in search/, because ChatService already imports that code.
// The ticker schema is ChatService's, renamed, so the two paths cannot drift.

const TICKER_WORKER_TOOL: LMStudioTool = {
  type: 'function',
  function: {
    name: 'builtin__get_ticker_price',
    description: TICKER_TOOL.function.description,
    parameters: { ...TICKER_TOOL.function.parameters, required: [...TICKER_TOOL.function.parameters.required] },
  },
}

/** web_fetch for workers: per-agent and per-run caps, run-scoped cancellation (agent parity part 2, 3.3). */
const workerWebFetch = createWorkerWebFetch()

export const workerBuiltinTools = {
  /** Ticker always (no key needed); web search only when isWebSearchReady(). */
  getToolSchemas(): LMStudioTool[] {
    return [...webSearchWorkerTools.getToolSchemas(), TICKER_WORKER_TOOL]
  },
  /** Offered by the coordinator only while Settings → agentTools.webFetch is on. */
  webFetchTool: WEB_FETCH_WORKER_TOOL,
  cancelRun: (runId: string): void => workerWebFetch.cancelRun(runId),
  forgetRun: (runId: string): void => workerWebFetch.forgetRun(runId),
  /** Plain text only: no renderer events (CHAT_STREAM_TICKER_DONE is single-chat UI). */
  async call(toolName: string, args: Record<string, unknown>, ctx?: WorkerSearchContext): Promise<string> {
    if (toolName === WEB_FETCH_TOOL_NAME) {
      if (!ctx) throw new Error('web_fetch needs the run and agent')
      return workerWebFetch.call(args, { runId: ctx.runId, agentId: ctx.agentId })
    }
    if (toolName !== 'get_ticker_price') return webSearchWorkerTools.call(toolName, args, ctx)
    const symbol = args.symbol
    if (typeof symbol !== 'string' || !symbol.trim()) throw new Error('get_ticker_price needs a non-empty string symbol')
    return await fetchTickerPrice(symbol)
  },
}
