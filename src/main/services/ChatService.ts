/**
 * ChatService — Main process
 *
 * Streams completions from LM Studio's OpenAI-compatible SSE endpoint.
 * Uses Electron's net.fetch (Chromium-backed, bypasses CSP/CORS issues)
 * with an AbortController for clean cancellation.
 *
 * Responsibilities:
 *  - SSE parsing and chunk forwarding via webContents.send
 *  - TTFT / tokens-per-sec / total-time telemetry
 *  - Abort support (user stop or app quit)
 */

import { chatEndpoint, chatHeaders, EOS_TOKENS_RE } from './providerEndpoint';
import { net, app } from "electron";
import type { WebContents } from "electron";
import { promises as fs } from 'fs'
import { join } from 'path'
import { IPC_CHANNELS } from "../../shared/types";
import type {
  GenerationStats,
  ChatSendPayload,
  WireMessage,
} from "../../shared/types";
import { readSettings } from "./SettingsStore";
import { samplingPayload } from "../../shared/providerParams";
import { observabilityService } from "./ObservabilityService";
import type { ObsEvent } from "./ObservabilityService";
import { runWebSearch, webSearchToolSchema } from "./search/webSearchTools";
import type { SearchCap, SearchCallRecord, SearchOutcome } from "./search/SearchProvider";
import {
  effectiveSearchRounds,
  isWebSearchReady,
  isWebSearchToolName,
  normalizeWebSearchSettings,
  LEGACY_WEB_SEARCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from "../../shared/webSearch";
import type { WebSearchMeta } from "../../shared/webSearch";
import { mcpServerManager, McpDeniedError, buildApprovedToolResult, buildDeniedToolMessage } from "./McpServerManager";
import { BASE_SYSTEM_PROMPT, CORE_SYSTEM_PROMPT, agentPrompt, currentDateTimeLine, monolithPrompt } from "./SystemPromptService";
import { sanitizeSkillsSettings } from "../../shared/skills";
import { LOAD_SKILL_TOOL_NAME, loadSkillTool, type TurnContext } from "./skills/SkillService";
import {
  LOAD_TOOLS_TOOL, LOAD_TOOLS_TOOL_NAME, activeMcpTools, buildNotLoadedMessage, buildToolIndex, getLoadedTools,
  loadResultText, loadedFromHistory, markToolsLoaded, resolveLoadRequest, sanitizeToolDeferralMode, shouldDefer,
} from "./toolDeferral";
import { withSkills, skillDrafts, skillScripts } from "./skills/skillServiceInstance";
import { RUN_SKILL_SCRIPT_TOOL, RUN_SKILL_SCRIPT_TOOL_NAME } from "./skills/SkillScriptRunner";
import { SAVE_SKILL_DRAFT_TOOL, SAVE_SKILL_DRAFT_TOOL_NAME } from "./skills/SkillDrafts";
import { countTokens } from "./tokenUtils";
import { getCompactedSummary, clearCompactedSummary } from "./DatabaseService";
import { homedir } from "os";
import { fsToolService, projectContextFiles } from "./fs/fsAccessInstance";
import { projectContextPart } from "./fs/ProjectContextService";
import { sanitizeAgentToolsSettings } from "../../shared/agentTools";
import type { AppSettings } from "./SettingsStore";
import { FS_TOOL_NAMES, FS_WRITE_TOOL_NAMES, fileAccessSystemPart } from "./fs/fsToolSchemas";
import { FsToolError, MAX_FETCH_CALLS_PER_AGENT } from "./fs/FsToolService";
import { WEB_FETCH_TOOL, WEB_FETCH_TOOL_NAME, WebFetchError, webFetch } from "./web/WebFetchService";
import { randomUUID } from "crypto";
import { shellTools } from "./shell/shellInstance";
import { compactMessages, contextWindowFor, isChatStub } from "./contextPolicy";
import { NO_PROGRESS_LINE, RepeatMemory, nextIdle, roundIsNew } from "./progressGuard";
import { PAUSE_REASONS, agentRoundLimit, agentSpendCap } from "../../shared/agentLimits";
import { turnTranscript } from "./turnTranscript";
import { SHELL_TOOL_NAMES, fsSchemasWithShell } from "./shell/shellTools";

/** v3 V8: with the shell offered, the round's last tool result gets the budget line at 70 % and cap - 2. */
function withRoundNotice<T extends { role: string; content: unknown }>(msgs: T[], round: number, cap: number | null): T[] {
  const notice = roundNotice(round, cap);
  const i = msgs.map((m) => m.role).lastIndexOf("tool");
  if (!notice || i < 0 || typeof msgs[i].content !== "string") return msgs;
  return msgs.map((m, k) => (k === i ? { ...m, content: `${m.content as string}\n${notice}` } : m));
}
import {
  LineFramer, MAX_IDENTICAL_CALLS, MAX_RETRIES, MAX_TOOL_ROUNDS, STALL_FIRST_BYTE_MS, STALL_IDLE_MS, roundNotice,
  backoffMs, classifyHttpFailure, decideStreamEnd, emptyOutcome, type AbortSource, type EndReason,
} from "./streamPolicy";

/** A turn that ends in a surfaced terminal state (spec §7) rather than a plain error. */
class TurnEndError extends Error {
  constructor(public reason: EndReason, public notice: string) { super(notice); }
}
const abortError = (): Error => Object.assign(new Error("Stopped"), { name: "AbortError" });
/** Waits ms, or rejects with AbortError as soon as the turn is stopped. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = (): void => { clearTimeout(t); reject(abortError()); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
/** Ends a tool wait at Stop: tools without a signal of their own (MCP, Yahoo) would otherwise hold the turn. */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then((v) => { signal.removeEventListener("abort", onAbort); resolve(v); }, (e) => { signal.removeEventListener("abort", onAbort); reject(e); });
  });
}
const isJson = (s: string): boolean => { try { JSON.parse(s); return true; } catch { return false; } };

/** Built-in file tool calls allowed per send() (spec 2.4); only Brave counts toward MAX_SEARCH_LOOPS. */
export const MAX_FS_CALLS_PER_TURN = 60;
const FS_CALL_LIMIT_MESSAGE = "File tool limit for this turn reached. Write your answer now.";

/** One built-in file tool call, counted against the per-turn cap. */
async function executeFsTool(
  toolName: string,
  args: Record<string, unknown>,
  chatId: string,
  maxChars: number | null,
  turn: { fsCalls: number },
): Promise<{ text: string; diff?: string; capped: boolean }> {
  if (turn.fsCalls >= MAX_FS_CALLS_PER_TURN) return { text: FS_CALL_LIMIT_MESSAGE, capped: true };
  turn.fsCalls++;
  const r = await fsToolService.call(toolName, args, { chatId, maxChars });
  return { text: r.text, diff: r.diff, capped: false };
}

/**
 * Project instructions for this chat's system prompt (specs/agent-parity-part-2.md 3.2), or null. Not in MTPLX lite mode:
 * it serves small local models and a block of up to 24,000 characters would outweigh the turn. Any failure adds nothing.
 */
async function singleChatProjectContext(chatId: string, settings: AppSettings, isMtplx: boolean): Promise<string | null> {
  if (isMtplx || !chatId || !sanitizeAgentToolsSettings(settings.agentTools).projectContext) return null;
  try {
    const files = await projectContextFiles(chatId);
    if (!files.length) return null;
    return projectContextPart(files, homedir());
  } catch (err) {
    console.warn("[ProjectContext] not loaded:", (err as Error).message);
    return null;
  }
}

const FETCH_TURN_LIMIT_MESSAGE = "Page fetch limit reached for this turn. Write your answer now.";

/** One web_fetch call (specs/agent-parity-part-2.md 3.3), at most MAX_FETCH_CALLS_PER_AGENT per send(); Stop aborts it. */
async function executeWebFetch(args: Record<string, unknown>, turn: { fetchCalls: number }, signal?: AbortSignal): Promise<string> {
  if (turn.fetchCalls >= MAX_FETCH_CALLS_PER_AGENT) return FETCH_TURN_LIMIT_MESSAGE;
  turn.fetchCalls++;
  return webFetch(args, { signal });
}

// Endpoints, base URLs and authorization headers live in providerEndpoint.ts (shared with Scan with LLM).

// Debug logging — only active in dev builds (npm run package:dev sets DEV_MODE=true).
// __DEV_MODE__ is a compile-time constant injected by Rollup define — see globals.d.ts.
const DEBUG = __DEV_MODE__;

// TARGET_MODEL_ID removed — the model is now supplied dynamically via the IPC
// payload (ChatSendPayload.model) and passed as the modelId argument to send().
// The DEFAULT_MODEL_ID fallback lives in shared/types.ts.

/**
 * Stop sequences — official EOS tokens for Qwen/MLX chat templates.
 * LM Studio may not always inject these automatically; including them
 * prevents tokens being generated past the natural end-of-turn marker.
 * The repetition detector handles actual runaway loops independently.
 */
export const STOP_SEQUENCES = ["<|im_end|>", "<|endoftext|>"];

/**
 * Returns a safe effective context-window size for OpenRouter cloud models.
 *
 * The `contextLength` setting in AppSettings is the LM Studio n_ctx value —
 * it has no meaning for cloud providers.  Using it for the history-budget
 * calculation in buildMessages() collapses the available token budget to ~10k
 * for models that actually have 128k–1M windows, causing tool-result messages
 * to be aggressively trimmed just before the final answer turn.
 *
 * Values are conservative 128k caps even where the model supports more
 * (e.g. DeepSeek V4 Flash = 1M) so the history budget is always safely
 * smaller than the actual window. Pure function — no side effects.
 */
export function getOpenRouterContextLength(modelId: string): number {
  const id = modelId.toLowerCase();
  if (id.includes('deepseek')) return 131072;   // DeepSeek V3/V4 series
  if (id.includes('claude'))   return 200000;   // Anthropic
  if (id.includes('gemini'))   return 1000000;  // Google Gemini
  return 131072;                                // Llama, Qwen, Mistral, Grok, Phi, unknown: 128k
}

/**
 * CODE_FENCE_TOOL_NAMES
 *
 * Names the model may mistakenly call as structured tool_calls when they are
 * actually code-fence execution primitives intercepted by the renderer.
 * Used by buildUnregisteredToolMessage to return a targeted corrective hint.
 */
export const CODE_FENCE_TOOL_NAMES = new Set([
  'matplotlib', 'python', 'python3', 'echarts', 'mermaid', 'svg',
])

/**
 * buildUnregisteredToolMessage
 *
 * Returns the corrective tool-result string injected into the message history
 * when the model attempts to call a tool name that is not in the session
 * registry. Pure function — no side effects, no IPC, fully unit-testable.
 *
 * Two cases:
 *  - Code-fence pseudo-tool (matplotlib, python, echarts, …): explains the
 *    model must write a code fence in its text response, not call a function.
 *  - Any other unregistered name: lists the actual registered tool names so
 *    the model can self-correct on the next iteration.
 */
export function buildUnregisteredToolMessage(
  toolName: string,
  validNames: ReadonlySet<string>,
): string {
  if (CODE_FENCE_TOOL_NAMES.has(toolName)) {
    return (
      `"${toolName}" is not a callable tool and cannot be invoked via tool_calls. ` +
      `To produce ${toolName} output, write a \`\`\`${toolName} code fence directly ` +
      `in your response text — the app intercepts and executes it natively. ` +
      `Do not attempt to call "${toolName}" as a function again.`
    )
  }
  const registered = [...validNames].join(', ') || '(none)'
  return (
    `"${toolName}" is not registered in the tool schema for this session and cannot ` +
    `be called. Do not call it again. ` +
    `Registered tools for this session: ${registered}.`
  )
}

/**
 * partialContentOrNull
 *
 * Returns the trimmed stream buffer as the `content` field of an assistant
 * message that also carries tool_calls, or null if the buffer is empty/
 * whitespace-only (the normal case for pure tool-call turns).
 *
 * Used in the native tool call path to preserve text the model streamed
 * before emitting tool_calls in the same turn — preventing the model from
 * losing memory of its own partial output and restarting from scratch on
 * the next loop iteration.
 *
 * Matches the existing mid-stream path pattern: `patchedCleaned || null`.
 * Pure function — no side effects, fully unit-testable.
 */
export function partialContentOrNull(streamBuffer: string): string | null {
  return streamBuffer.trim() || null
}

const OLLAMA_MAX_TOOL_RESULT_CHARS = 12_000
const CLOUD_MAX_TOOL_RESULT_CHARS  = 50_000

/**
 * The exact tool message content the model receives: provider truncation (limit), then the
 * EOS strip the request body gets anyway. `truncated` is set when the limit applied (spec 8a item 1).
 */
export function toModelToolContent(
  result: string,
  limit: number | null,
): { content: string; truncated?: { originalChars: number } } {
  const cut = limit && result.length > limit
    ? result.slice(0, limit) + `\n\n[Result truncated at ${limit.toLocaleString()} chars to fit provider limit.]`
    : result;
  return {
    content: cut.replace(EOS_TOKENS_RE, ""),
    ...(cut !== result ? { truncated: { originalChars: result.length } } : {}),
  };
}

/** Stream-event and block metadata for one finished web search (spec 5). */
function webSearchMeta(out: SearchOutcome): WebSearchMeta {
  const n = out.normalized;
  return {
    provider: n.provider,
    ...(n.mode ? { mode: n.mode } : {}),
    ...(n.contentMode ? { contentMode: n.contentMode } : {}),
    searchTimeMs: n.searchTimeMs,
    ...(n.costDollars !== undefined ? { costDollars: n.costDollars } : {}),
    ...(n.synthesis ? { synthesis: { text: n.synthesis.text, ...(n.synthesis.grounding ? { citations: n.synthesis.grounding } : {}) } } : {}),
  };
}

/**
 * Repetition detector state.
 * Tracks the last N trimmed non-empty lines seen in the stream.
 * If the same line appears REPETITION_THRESHOLD times consecutively,
 * the stream is aborted and an error is sent to the renderer.
 */
const REPETITION_WINDOW = 5; // consecutive identical lines to trigger abort
const REPETITION_MIN_LETTERS = 12; // shorter lines (braces, table rows, "- item") never count
const REPETITION_MAX_LEN = 200; // only track lines up to this length (ignore long prose)

export const TICKER_TOOL = {
  type: "function",
  function: {
    name: "get_ticker_price",
    description:
      "Get the current price and key stats for a stock ticker symbol. " +
      "Use this to retrieve exact, up-to-date price data (current price, open, high, low, " +
      "volume, % change, market cap) for any publicly traded equity. " +
      "Always prefer this over web search when the user wants a specific stock price or quote.",
    parameters: {
      type: "object",
      properties: {
        symbol: {
          type: "string",
          description: "The ticker symbol, e.g. NVDA, AAPL, MSFT.",
        },
      },
      required: ["symbol"],
    },
  },
} as const;

const STOCK_CHART_TOOL = {
  type: "function",
  function: {
    name: "get_stock_chart",
    description:
      "Renders a professional interactive stock price chart for a given ticker symbol. " +
      "Returns a chart with 8 time-range views (1D/5D/1M/6M/YTD/1Y/5Y/Max), hover crosshair, " +
      "live price header, and OHLC stats footer. " +
      "Use this tool — instead of writing Python/matplotlib code — whenever the user asks " +
      "to see a stock chart, price history, or price performance.",
    parameters: {
      type: "object",
      properties: {
        symbol: {
          type: "string",
          description: "The ticker symbol, e.g. NVDA, AAPL, MSFT.",
        },
        company_name: {
          type: "string",
          description: "Full company name for the chart header (optional).",
        },
      },
      required: ["symbol"],
    },
  },
} as const;

function buildWebSearchAddendum(maxSearchRounds: number): string {
  return `
You have access to a real-time web search tool: ${WEB_SEARCH_TOOL_NAME}.

SEARCH ONLY when the question genuinely requires it:
- Live or fast-changing data: stock prices, weather, live scores, breaking news, today's events
- The user explicitly asks you to search or look something up
- You encounter an entity (product, person, company, event) you do not recognise at all — search rather than invent

DO NOT search for:
- Anything you can answer reliably from training: concepts, history, established facts, coding, math, creative tasks
- Information that is unlikely to have changed in a meaningful way
- Topics where you have solid knowledge and the user has not asked for current data

You may call ${WEB_SEARCH_TOOL_NAME} at most ${maxSearchRounds} time(s) per turn. After each result, re-run the sufficiency check (step 4 of the agent loop). If you have enough to answer — write the answer. If the budget is exhausted, produce the best answer from what is already in context and say so plainly.

CRITICAL — DATA INTEGRITY:
- Your answer must be grounded in what the search results actually say.
- If results contain only titles and URLs with no substantive content, say: "The search returned only links — I cannot provide current figures. Check these sources directly: [URLs]"
- Do not fill gaps with training data presented as search-derived facts.
- Numbers, prices, dates, and quotes must come from the results. If a figure is absent, say so.

After searching, cite your sources using result titles and URLs.
When you do not search, answer directly from training knowledge without mentioning the search tool.

When you have received web search results:
- Put ALL your analysis of the results inside <think>…</think>.
- Your response to the user must start with the answer directly.

HEURISTIC SEARCH STRATEGY:
 1. ENTITY PAIRING: If the query contains [Company/Entity] + [Noun], search for "[Entity] [Noun]" specifically — do not treat the noun as a generic concept.
 2. DISAMBIGUATION: If a term has dual meanings, your first query must include the entity name to disambiguate.
 3. PIVOT: If results are clearly off-topic, one follow-up query is permitted to correct course — this counts against the budget.
`.trim();
}

const WEB_SEARCH_DISABLED_ADDENDUM = `
Web search is currently disabled. You do not have access to real-time information.

If the user asks you to search the web or asks about current events or recent information:
1. Tell the user that web search is disabled and can be enabled in Settings → MCP & Tools.
2. Answer as best you can from your training knowledge, clearly noting your knowledge cutoff.
3. Suggest that the user can paste relevant content directly into the chat for you to analyse.

Never pretend to have searched when you have not.
`.trim();

/**
 * Attempts to parse a raw tool call from content text.
 * Fallback for models that emit tool calls as text rather than structured tool_calls.
 *
 * Handles all observed formats:
 *   Format A — XML arg_key/arg_value:
 *     <tool_call>brave_web_search<arg_key>query</arg_key><arg_value>...</arg_value></tool_call>
 *   Format B — unquoted key=value:
 *     <tool_call>brave_web_search query=the query here count=5</tool_call>
 *   Format C — quoted key="value":
 *     <tool_call>brave_web_search query="the query here"</tool_call>
 *   Format D — JSON object after tool name:
 *     <tool_call>brave_web_search {"query": "the query"}</tool_call>
 *   Format G — GLM-5.2 mismatched-tag format:
 *     <tool_call>memory__add_observations<arg_value>entity_name</arg_key><arg_value>Stock Ticker...</arg_value>...</tool_call>
 *     Keys are wrapped in <arg_value>...</arg_key> (wrong closing tag); values in <arg_value>...</arg_value>.
 *
 * Returns null if no recognisable tool call is found.
 */
export function parseRawToolCall(
  content: string,
): { name: string; args: Record<string, string> } | null {
  // Format F: pipe-delimited format used by Gemma 4 and similar models
  // <|tool_call>call:brave_web_search{queries:["...","..."]}<tool_call|>
  const pipeMatch = content.match(/<\|tool_call>([\s\S]*?)<tool_call\|>/);
  if (pipeMatch) {
    const inner = pipeMatch[1].trim();
    // Strip the "call:" prefix to get the function name
    const callMatch = inner.match(/^call:(\w+)(.*)$/s);
    if (callMatch) {
      const name = callMatch[1].trim();
      const rawArgs = callMatch[2].trim();

      // Gemma 4 uses LM Studio tokenizer delimiters instead of standard JSON quotes:
      //   <|"> = opening string delimiter
      //   <|"|> = closing string delimiter
      // Normalise both to standard double quotes before attempting JSON.parse.
      const argsStr = rawArgs
        .replace(/<\|"\|>/g, '"') // closing delimiter first (longer pattern)
        .replace(/<\|"/g, '"'); // opening delimiter second

      try {
        const parsed = JSON.parse(argsStr);
        if (typeof parsed === "object" && parsed !== null) {
          const args: Record<string, string> = {};
          // Normalise: "queries" array → take first element as "query"
          if (Array.isArray(parsed.queries) && parsed.queries.length > 0) {
            args["query"] = String(parsed.queries[0]);
          } else if (typeof parsed.query === "string") {
            args["query"] = parsed.query;
          }
          // Pass through any other string fields
          for (const [k, v] of Object.entries(parsed)) {
            if (k !== "queries" && k !== "query") args[k] = String(v);
          }
          if (args["query"]) return { name, args };
        }
      } catch {
        /* not valid JSON — fall through */
      }
    }
  }

  // Whitespace-tolerant: Qwen3 emits `<tool_call> <function=` (space after tag).
  const match = content.match(/<tool_call>\s*([\s\S]*?)<\/tool_call>/);
  if (!match) return null;

  const inner = match[1].trim();

  // Format E: Qwen structured format
  // Handles both `<tool_call><function=name>` and `<tool_call> <function=name>`.
  const funcMatch = inner.match(
    /<function=([^>]+)>([\s\S]*?)(?:<\/function>|$)/,
  );
  if (funcMatch) {
    const name = funcMatch[1].trim();
    const argsContent = funcMatch[2];
    const args: Record<string, string> = {};
    const paramRegex = /<parameter=([^>]+)>([\s\S]*?)(?:<\/parameter>|$)/g;
    let pm: RegExpExecArray | null;
    while ((pm = paramRegex.exec(argsContent)) !== null) {
      args[pm[1].trim()] = pm[2].trim();
    }
    if (Object.keys(args).length > 0) return { name, args };
  }

  const nameMatch = inner.match(/^(\w+)/);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  const rest = inner.slice(name.length).trim();

  const args: Record<string, string> = {};
  let m: RegExpExecArray | null;

  // Format A: XML arg_key/arg_value tags
  const xmlPattern =
    /<arg_key>(.*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
  while ((m = xmlPattern.exec(rest)) !== null) {
    args[m[1]] = m[2].trim();
  }
  if (Object.keys(args).length > 0) return { name, args };

  // Format G: GLM-5.2 mismatched-tag format.
  // Keys appear as <arg_value>key_name</arg_key> (opened with arg_value, closed with arg_key)
  // Values appear as <arg_value>actual_value</arg_value>.
  const glmPattern = /<arg_value>([^<]+?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
  let glmHit = false;
  while ((m = glmPattern.exec(rest)) !== null) {
    args[m[1].trim()] = m[2].trim();
    glmHit = true;
  }
  if (glmHit && Object.keys(args).length > 0) return { name, args };

  // Format C: quoted key="value" pairs (before unquoted to avoid partial match)
  const quotedPattern = /(\w+)="([^"]*)"/g;
  while ((m = quotedPattern.exec(rest)) !== null) {
    args[m[1]] = m[2];
  }
  if (Object.keys(args).length > 0) return { name, args };

  // Format B: unquoted key=value pairs
  const unquotedPattern = /(\w+)=([^=\s"]+(?:\s+(?!\w+=)[^=\s"]+)*)/g;
  while ((m = unquotedPattern.exec(rest)) !== null) {
    args[m[1]] = m[2].trim();
  }
  if (Object.keys(args).length > 0) return { name, args };

  // Format D: JSON object
  try {
    const parsed = JSON.parse(rest);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      for (const [k, v] of Object.entries(parsed)) {
        args[k] = String(v);
      }
      if (Object.keys(args).length > 0) return { name, args };
    }
  } catch {
    /* not JSON */
  }

  return { name, args };
}

/**
 * Extracts a search query from code-fence tool calls or bare JSON arrays.
 *
 * Handles:
 *   - ```BRAVE_WEB_SEARCH\n[{"query":"..."}, ...]\n```
 *   - ```brave_web_search\n{"query":"..."}\n```
 *   - Bare JSON array in content: [{"query":"..."}, ...]
 *
 * Returns the first query string found, or null.
 */
export function extractQueryFromCodeFenceToolCall(content: string): string | null {
  // Match fenced code blocks with tool-related language tags
  const fencePattern =
    /```(?:brave_web_search|BRAVE_WEB_SEARCH|tool_call|TOOL_CALL)\n([\s\S]*?)```/i;
  const fenceMatch = content.match(fencePattern);
  const raw = fenceMatch ? fenceMatch[1].trim() : content.trim();

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = parsed[0];
      if (
        typeof first === "object" &&
        first !== null &&
        typeof first.query === "string"
      ) {
        return first.query;
      }
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Record<string, unknown>).query === "string"
    ) {
      return (parsed as Record<string, string>).query;
    }
  } catch {
    /* not JSON */
  }

  return null;
}

/**
 * Parse DeepSeek DSML tool call format emitted inline in delta.content.
 *
 * DeepSeek V4 models (and potentially others) may bypass the structured
 * delta.tool_calls path and instead emit tool calls as text using a
 * proprietary XML-like syntax where tag delimiters are fullwidth vertical
 * bars (｜, U+FF5C) or regular pipes with surrounding spaces.
 *
 * Observed format:
 *   <｜DSML｜tool_calls>
 *     <｜DSML｜invoke name="serverName__toolName">
 *       <｜DSML｜parameter name="key" string="true">value</｜DSML｜parameter>
 *     </｜DSML｜invoke>
 *   </｜DSML｜tool_calls>
 *
 * Returns an array of { id, name, argsRaw } objects ready to populate
 * pendingToolCalls, which the existing post-stream handler then executes.
 * Returns [] if no complete DSML block is found.
 */
export function parseDsmlToolCalls(
  buffer: string,
): Array<{ id: string; name: string; argsRaw: string }> {
  // Normalise: fullwidth bar ｜ (U+FF5C) → | and collapse whitespace around pipes.
  const norm = buffer
    .replace(/\uFF5C/g, "|")
    .replace(/\s*\|\s*/g, "|");

  const results: Array<{ id: string; name: string; argsRaw: string }> = [];

  // Match each <|DSML|invoke name="...">...</|DSML|invoke> block,
  // capturing the inner content for parameter extraction.
  const invokeCapture =
    /<\|DSML\|invoke\s+name="([^"]+)">(\s*[\s\S]*?)<\/\|DSML\|invoke>/gi;
  let invokeMatch: RegExpExecArray | null;
  while ((invokeMatch = invokeCapture.exec(norm)) !== null) {
    const toolName = invokeMatch[1].trim();
    const innerContent = invokeMatch[2];

    // Extract <|DSML|parameter name="key">value</|DSML|parameter> entries.
    const args: Record<string, string> = {};
    const paramRe =
      /<\|DSML\|parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/\|DSML\|parameter>/gi;
    let paramMatch: RegExpExecArray | null;
    while ((paramMatch = paramRe.exec(innerContent)) !== null) {
      args[paramMatch[1].trim()] = paramMatch[2].trim();
    }

    results.push({
      id:      `call_dsml_${Date.now()}_${results.length}`,
      name:    toolName,
      argsRaw: JSON.stringify(args),
    });
  }

  return results;
}

/**
 * Parse GLM-5.2 (ZhipuAI) inline tool call format emitted in delta.content.
 *
 * GLM-5.2 on OpenRouter may bypass delta.tool_calls and instead emit tool
 * calls as text using a proprietary XML-like format with <tool_call> tags
 * and interleaved <arg_key>/<arg_value> children.
 *
 * Observed format (from z-ai/glm-5.2 via OpenRouter):
 *   <tool_call>serverName__toolName<arg_value>key1</arg_key><arg_value>val1</arg_value>
 *              <arg_value>key2</arg_key><arg_value>val2</arg_value></tool_call>
 *
 * Note: GLM emits <arg_value> where <arg_key> is expected (malformed XML).
 * The parser tolerates both <arg_key>k</arg_key> and <arg_value>k</arg_value>
 * as the key tag to handle this inconsistency.
 *
 * Returns an array of { id, name, argsRaw } objects ready to populate
 * pendingToolCalls, which the existing post-stream handler then executes.
 * Returns [] if no complete GLM tool_call block is found.
 */
export function parseGlmToolCalls(
  buffer: string,
): Array<{ id: string; name: string; argsRaw: string }> {
  const results: Array<{ id: string; name: string; argsRaw: string }> = [];

  // Match complete <tool_call>...</tool_call> blocks.
  const blockRe = /<tool_call>([\s\S]*?)<\/tool_call>/gi;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRe.exec(buffer)) !== null) {
    const inner = blockMatch[1];

    // First token before any tag = tool name.
    const nameMatch = inner.match(/^([^\s<]+)/);
    if (!nameMatch) continue;
    const toolName = nameMatch[1].trim();
    const rest = inner.slice(nameMatch[0].length);

    // GLM interleaves key and value in consecutive <arg_value> tags:
    //   <arg_value>key</arg_key><arg_value>value</arg_value>
    // Some emissions use proper <arg_key> for the key tag; handle both.
    // Strategy: collect all tag content in document order, then pair them as
    // alternating (key, value) from the first tag onward.
    const tagRe = /<(?:arg_key|arg_value)>([\s\S]*?)<\/(?:arg_key|arg_value)>/gi;
    const tokens: string[] = [];
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRe.exec(rest)) !== null) {
      tokens.push(tagMatch[1].trim());
    }

    const args: Record<string, string> = {};
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const k = tokens[i];
      const v = tokens[i + 1];
      if (k) args[k] = v ?? '';
    }

    // Fallback: if the alternating strategy yielded nothing, try well-formed
    // arg_key/arg_value pairs (handles non-GLM models using the same tag names).
    if (Object.keys(args).length === 0) {
      const xmlRe = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/gi;
      let xm: RegExpExecArray | null;
      while ((xm = xmlRe.exec(rest)) !== null) {
        args[xm[1].trim()] = xm[2].trim();
      }
    }

    results.push({
      id:      `call_glm_${Date.now()}_${results.length}`,
      name:    toolName,
      argsRaw: JSON.stringify(args),
    });
  }

  return results;
}

// FALLBACK ONLY: handles models that ignore the tools array and
// emit tool call syntax as raw text. With LM Studio native tool
// calling active this path should rarely fire. Do not remove —
// it guards against regressions on unknown models.
/**
 * Mid-stream tool call detection logic.
 * Handles extracting tool queries from incomplete or incorrectly formatted tags during SSE stream decoding.
 * Returns the detected tool name, args, and cleaned buffer to retract.
 *
 * For Brave Search: args.query is the search string.
 * For MCP/other tools: args contains the raw arguments (entity_name, observations, etc.).
 */
export function detectMidStreamToolCall(
  buffer: string,
): { name: string; args: Record<string, string>; query: string; cleanedBuffer: string } | null {
  // Case 1: Closed <tool_call> tag (e.g. standard fallback)
  if (buffer.includes("</tool_call>")) {
    const raw = parseRawToolCall(buffer);
    if (raw) {
      const q = raw.args["query"] ?? "";
      return {
        name: raw.name,
        args: raw.args,
        query: q,
        cleanedBuffer: buffer
          .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
          .trim(),
      };
    }
  }

  // Case 2: Unclosed <tool_call> (often emitted at stream end or mid-stream before stop token).
  // Whitespace-tolerant regex to handle Qwen3's `<tool_call> <function=` format.
  const unclosedMatch = buffer.match(/<tool_call>\s*([\s\S]+)$/i);
  if (unclosedMatch) {
    const inner = unclosedMatch[1].trim();
    // Completeness heuristics — any of these indicate the tag is parseable:
    //   • ends with }          → Format D (JSON)
    //   • includes ="          → Format C (quoted key=value)
    //   • includes </parameter> → Format E (Qwen) — at least one param closed
    //   • includes <parameter=  → Format E (Qwen) — param tag opened; may be
    //     mid-stream, so we attempt parse and only fire when query is non-empty.
    const likelyClosed =
      inner.endsWith("}") ||
      inner.includes('="') ||
      inner.includes("</parameter>") ||
      inner.includes("<parameter=");

    if (likelyClosed) {
      const fakeClosed = buffer + "</tool_call>";
      const raw = parseRawToolCall(fakeClosed);
      // Guard: only intercept when we got a name back.  For search tools, ensure
      // the query is non-empty (still accumulating if blank).  For other MCP tools
      // (memory writes, etc.) we intercept even without a query field.
      if (raw && raw.name) {
        const q = raw.args["query"] ?? "";
        const isBrave = isWebSearchToolName(raw.name);
        // For Brave Search specifically: skip if query is empty — still accumulating.
        if (isBrave && !q) { /* fall through */ } else {
          return {
            name: raw.name,
            args: raw.args,
            query: q,
            cleanedBuffer: buffer.replace(/<tool_call>[\s\S]*$/i, "").trim(),
          };
        }
      }
    }
  }

  // Case 5: Closed pipe-delimited tag <|tool_call>...<tool_call|>
  if (buffer.includes("<tool_call|>")) {
    const raw = parseRawToolCall(buffer);
    if (raw && raw.name) {
      const q = raw.args["query"] ?? "";
      return {
        name: raw.name,
        args: raw.args,
        query: q,
        cleanedBuffer: buffer
          .replace(/<\|tool_call>[\s\S]*?<tool_call\|>/gi, "")
          .trim(),
      };
    }
  }

  // Case 6: Unclosed pipe-delimited tag — stream ended before <tool_call|>
  const unclosedPipeMatch = buffer.match(/<\|tool_call>([\s\S]+)$/i);
  if (unclosedPipeMatch) {
    const inner = unclosedPipeMatch[1].trim();
    // Looks complete if it ends with ] or } (JSON closed)
    if (inner.endsWith("]") || inner.endsWith("}")) {
      const fakeClosed = buffer + "<tool_call|>";
      const raw = parseRawToolCall(fakeClosed);
      if (raw && raw.name) {
        const q = raw.args["query"] ?? "";
        return {
          name: raw.name,
          args: raw.args,
          query: q,
          cleanedBuffer: buffer.replace(/<\|tool_call>[\s\S]*$/i, "").trim(),
        };
      }
    }
  }

  // Case 3: Closed code fence (```brave_web_search)
  const fenceQuery = extractQueryFromCodeFenceToolCall(buffer);
  if (fenceQuery) {
    return {
      name: "brave_web_search",
      args: { query: fenceQuery },
      query: fenceQuery,
      cleanedBuffer: buffer
        .replace(
          /```(?:brave_web_search|BRAVE_WEB_SEARCH|tool_call|TOOL_CALL)[\s\S]*?```/gi,
          "",
        )
        .trim(),
    };
  }

  // Case 4: Unclosed code fence
  const unclosedFenceMatch = buffer.match(
    /```(?:brave_web_search|BRAVE_WEB_SEARCH|tool_call|TOOL_CALL)\n([\s\S]+)$/i,
  );
  if (unclosedFenceMatch) {
    const inner = unclosedFenceMatch[1].trim();
    if (inner.endsWith("}") || inner.endsWith("]")) {
      const fakeClosed = buffer + "\n```";
      const fq = extractQueryFromCodeFenceToolCall(fakeClosed);
      if (fq) {
        return {
          name: "brave_web_search",
          args: { query: fq },
          query: fq,
          cleanedBuffer: buffer
            .replace(
              /```(?:brave_web_search|BRAVE_WEB_SEARCH|tool_call|TOOL_CALL)[\s\S]*$/i,
              "",
            )
            .trim(),
        };
      }
    }
  }

  return null;
}

/**
 * Strips a leading orphaned </think> tag from content.
 * Safe to apply to every chunk — only removes a tag at the very start.
 * Handles both Qwen3 </think> and Gemma 4 <channel|> orphaned close tags.
 */
/**
 * EOS tokens that some models (Qwen, DeepSeek) leak literally into the stream
 * instead of relying on the provider's stop-sequence enforcement.
 * Strip these anywhere they appear — they must never reach the renderer or persisted content.
 */
// EOS_TOKENS_RE is imported from providerEndpoint.ts (one pattern for chat and Scan with LLM).

export function stripLeadingThinkClose(content: string): string {
  // Only strip the closing tag and its immediately following whitespace.
  // Do NOT trimStart() — that would eat "\n\n" chunks (paragraph/code-block
  // separators sent as whitespace-only deltas), merging all text together.
  return content
    .replace(/^<\/think>\s*/i, "")
    .replace(/^<channel\|>\s*/i, "");
}

// Vision content parts (OpenAI-compatible multimodal format)
type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

// Rough token estimator — Qwen tokenizer averages ~3.6 chars/token for English.
// Good enough for the telemetry display; we don't need exact counts here.
const estimateTokens = (text: string): number => Math.ceil(text.length / 3.6);

/**
 * Replaces matplotlib/python code fences in old assistant history messages
 * with a compact stub describing what the chart was.
 *
 * Motivation: the code blocks in old turns are not needed by the model on
 * the next turn — only the fact that a chart was generated matters.  Stubbing
 * them saves a significant number of tokens without losing conversational context.
 *
 * Exported for unit testing.
 */
export function stubMatplotlibBlocks(content: string): string {
  return content.replace(
    /```(?:python|matplotlib)\n([\s\S]*?)```/gi,
    (_match, code: string) => {
      // Extract a human-readable caption from the code
      const titleMatch = code.match(
        /plt\.(?:title|suptitle)\(\s*['"]([^'"]+)['"]/,
      );
      const xlabelMatch = code.match(/plt\.xlabel\(\s*['"]([^'"]+)['"]/);
      const varMatch = code.match(/^(\w+)\s*=/m);
      const caption =
        titleMatch?.[1] ??
        xlabelMatch?.[1] ??
        (varMatch ? `chart of ${varMatch[1]}` : "chart");
      return `[Previously generated matplotlib chart: "${caption}"]`;
    },
  );
}

// ── Exported helpers (also used by unit tests) ───────────────────

/**
 * Prepends the Qwen3 soft-prompt prefix (/no_think or /think) to every
 * user message so the MLX inference backend reliably enables or suppresses
 * the model's reasoning chain.
 *
 * Rules:
 *  • Every user message carries the current prefix, so earlier turns are byte-identical from turn to turn.
 *  • For multimodal messages (ContentPart[]), the prefix is prepended to the
 *    first text part so image_url parts are not disturbed.
 *  • When there are no user messages the input is returned unchanged.
 *
 * Exported for unit testing — the logic is pure (no side effects, no I/O).
 */
export function applyThinkingPrefix(
  messages: Array<{ role: string; content: string | ContentPart[] }>,
  thinkingMode: import("../../shared/types").ThinkingMode | undefined,
  model?: string,
  provider?: import("../../shared/types").BackendProvider,
): Array<{ role: string; content: string | ContentPart[] }> {
  // NVIDIA-hosted, Ollama, OpenRouter and MTPLX models do not use /think or /no_think
  // soft-prompt tokens.
  // MTPLX in particular silently IGNORES them: the tokens are echoed back as literal
  // text in the response and thinking runs regardless of which one was sent. Thinking
  // is controlled there by chat_template_kwargs.enable_thinking on the request body
  // instead — see the isMtplx payload branch in send().
  if (
    provider === "nvidia" ||
    provider === "ollama" ||
    provider === "openrouter" ||
    provider === "mtplx"
  )
    return messages;
  // Gemma models do not recognise /think or /no_think — they are Qwen/MLX-specific
  // soft-prompt tokens. Injecting them into Gemma messages causes them to be echoed
  // verbatim inside the <think> block, polluting the thought accordion with junk text.
  if (model?.toLowerCase().includes("gemma")) return messages;

  const isFast = thinkingMode !== "thinking";
  const prefix = isFast ? "/no_think\n" : "/think\n";

  // Every user message, not only the last (specs/lms-load-controls.md 7): turn N+1 then repeats turn N's messages
  // byte for byte while the mode is unchanged, so LM Studio reuses its cached prompt instead of reading it again.
  return messages.map((msg) => {
    if (msg.role !== "user") return msg;
    if (typeof msg.content === "string") return { ...msg, content: prefix + msg.content };
    if (!Array.isArray(msg.content)) return msg;
    const parts = [...msg.content] as ContentPart[];
    const textIdx = parts.findIndex((p) => p.type === "text");
    if (textIdx === -1) return msg;
    parts[textIdx] = { type: "text", text: prefix + (parts[textIdx] as { type: "text"; text: string }).text };
    return { ...msg, content: parts };
  });
}

/** Shape of a single tool call as returned by Ollama in message.tool_calls */
interface OllamaToolCall {
  type: string
  function: { name: string; arguments: Record<string, unknown> }
}

/** Shape of one NDJSON chunk from Ollama /api/chat with stream:true */
interface OllamaStreamChunk {
  message?: {
    role?:       string
    content?:    string
    thinking?:   string
    tool_calls?: OllamaToolCall[]
  }
  done:                boolean
  done_reason?:        string
  eval_count?:         number
  prompt_eval_count?:  number
  error?:              string
}

/**
 * Converts the OpenAI-wire-format messages produced by buildMessages() into
 * Ollama /api/chat native format:
 *  - tool result messages use `tool_name` instead of `tool_call_id`
 *  - assistant tool_calls have `arguments` as an object (not a JSON string)
 */
export function buildOllamaMessages(
  messages: Array<{ role: string; content: unknown }>,
): Array<Record<string, unknown>> {
  return messages.map((m, i) => {
    if (m.role === 'tool') {
      const wm = m as unknown as WireMessage
      const toolCallId = wm.tool_call_id ?? ''
      let toolName = 'unknown_tool'
      for (let j = i - 1; j >= 0; j--) {
        const prev = messages[j] as unknown as WireMessage
        if (prev.role === 'assistant' && prev.tool_calls) {
          const match = prev.tool_calls.find((tc) => tc.id === toolCallId)
          if (match) { toolName = match.function.name; break }
        }
      }
      return { role: 'tool', content: m.content, tool_name: toolName }
    }
    if (m.role === 'assistant') {
      const wm = m as unknown as WireMessage
      if (wm.tool_calls && wm.tool_calls.length > 0) {
        return {
          role: 'assistant',
          content: m.content ?? '',
          tool_calls: wm.tool_calls.map((tc) => ({
            type: 'function',
            function: {
              name:      tc.function.name,
              arguments: (() => { try { return JSON.parse(tc.function.arguments) } catch { return {} } })(),
            },
          })),
        }
      }
    }
    // Convert ContentPart[] to Ollama native format: { content: string, images: string[] }
    if (Array.isArray(m.content)) {
      const parts = m.content as ContentPart[]
      const textContent = parts
        .filter((p) => p.type === 'text')
        .map((p) => (p as { type: 'text'; text: string }).text)
        .join('')
      const images = parts
        .filter((p) => p.type === 'image_url')
        .map((p) => {
          const url = (p as { type: 'image_url'; image_url: { url: string } }).image_url.url
          if (url.startsWith('data:')) {
            const commaIdx = url.indexOf(',')
            return commaIdx !== -1 ? url.slice(commaIdx + 1) : url
          }
          return url
        })
      if (images.length > 0) {
        return { role: m.role, content: textContent, images }
      }
    }
    return m as Record<string, unknown>
  })
}

/**
 * Fetches current price data for a ticker from Yahoo Finance's public JSON API.
 * Uses Electron's net.fetch — no Python, no shell, no external dependencies.
 * Returns a human-readable string suitable for injection into the model context.
 */
export async function fetchTickerPrice(symbol: string): Promise<string> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  try {
    const resp = await net.fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        "Accept": "application/json",
      },
    });

    if (!resp.ok) {
      return `[Ticker lookup failed for ${symbol}: HTTP ${resp.status}]`;
    }

    const data = await resp.json() as {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            regularMarketOpen?: number;
            regularMarketDayHigh?: number;
            regularMarketDayLow?: number;
            regularMarketVolume?: number;
            marketCap?: number;
            currency?: string;
            exchangeName?: string;
            regularMarketTime?: number;
            preMarketPrice?: number;
            postMarketPrice?: number;
          };
        }>;
        error?: { description?: string };
      };
    };

    const err = data?.chart?.error;
    if (err) return `[Ticker lookup failed for ${symbol}: ${err.description ?? "unknown error"}]`;

    const meta = data?.chart?.result?.[0]?.meta;
    if (!meta) return `[No data returned for ${symbol}]`;

    const price         = meta.regularMarketPrice;
    const prev          = meta.chartPreviousClose;
    const open          = meta.regularMarketOpen;
    const high          = meta.regularMarketDayHigh;
    const low           = meta.regularMarketDayLow;
    const volume        = meta.regularMarketVolume;
    const mktCap        = meta.marketCap;
    const currency      = meta.currency ?? "USD";
    const exchange      = meta.exchangeName ?? "";
    const preMarketPrice  = (meta as Record<string, unknown>).preMarketPrice as number | undefined;
    const postMarketPrice = (meta as Record<string, unknown>).postMarketPrice as number | undefined;

    const pct = price != null && prev != null && prev !== 0
      ? (((price - prev) / prev) * 100).toFixed(2)
      : null;

    const fmt = (n?: number, decimals = 2) =>
      n != null ? n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : "N/A";

    const fmtVol = (n?: number) => {
      if (n == null) return "N/A";
      if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
      if (n >= 1_000_000)     return `${(n / 1_000_000).toFixed(2)}M`;
      return n.toLocaleString("en-US");
    };

    const changeStr = pct != null
      ? ` (${Number(pct) >= 0 ? "+" : ""}${pct}% vs prev close)`
      : "";

    const lines = [
      `[Ticker: ${symbol.toUpperCase()} | ${exchange} | ${currency}]`,
      `Price:   ${fmt(price)}${changeStr}`,
    ];
    if (preMarketPrice != null)  lines.push(`Pre-Mkt: ${fmt(preMarketPrice)}`);
    if (postMarketPrice != null) lines.push(`Aft-Mkt: ${fmt(postMarketPrice)}`);
    lines.push(
      `Open:    ${fmt(open)}`,
      `High:    ${fmt(high)}`,
      `Low:     ${fmt(low)}`,
      `Prev:    ${fmt(prev)}`,
      `Volume:  ${fmtVol(volume)}`,
      `Mkt Cap: ${fmtVol(mktCap)}`,
    );
    return lines.join("\n");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `[Ticker lookup failed for ${symbol}: ${msg}]`;
  }
}

/**
 * Fetches 1-day chart data from Yahoo Finance and builds a self-contained
 * HTML file with Chart.js, 8 range tabs, hover crosshair, and OHLC stats.
 */
export async function fetchStockChartHtml(symbol: string, companyName: string): Promise<string> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d`
  try {
    const resp = await net.fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)

    const data = await resp.json() as {
      chart?: {
        result?: Array<{
          meta?: Record<string, unknown>
          timestamp?: number[]
          indicators?: { quote?: Array<{ close?: Array<number | null> }> }
        }>
        error?: { description?: string }
      }
    }

    const apiErr = data?.chart?.error
    if (apiErr) throw new Error(String(apiErr.description ?? 'unknown error'))

    const result = data?.chart?.result?.[0]
    if (!result) throw new Error('No data returned')

    const meta = result.meta ?? {}
    const timestamps = result.timestamp ?? []
    const closes = (result.indicators?.quote?.[0]?.close ?? []) as Array<number | null>
    const pairs = timestamps
      .map((t, i) => ({ t, c: closes[i] }))
      .filter((p): p is { t: number; c: number } => p.c != null)

    const initialData = {
      company: companyName,
      meta: {
        regularMarketPrice:  meta.regularMarketPrice,
        chartPreviousClose:  meta.chartPreviousClose,
        regularMarketOpen:   meta.regularMarketOpen,
        regularMarketDayHigh: meta.regularMarketDayHigh,
        regularMarketDayLow:  meta.regularMarketDayLow,
        marketCap:           meta.marketCap,
        trailingPE:          meta.trailingPE,
        fiftyTwoWeekHigh:    meta.fiftyTwoWeekHigh,
        fiftyTwoWeekLow:     meta.fiftyTwoWeekLow,
        dividendRate:        meta.dividendRate,
        regularMarketTime:   meta.regularMarketTime,
      },
      timestamps: pairs.map(p => p.t),
      closes:     pairs.map(p => p.c),
      prevClose:  meta.chartPreviousClose as number | undefined,
    }

    return buildChartHtml(symbol, initialData)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return buildErrorHtml(symbol, companyName, msg)
  }
}

function buildErrorHtml(symbol: string, companyName: string, reason: string): string {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:100%;height:100%;overflow:hidden;background:#0e0e0e;
color:rgba(255,255,255,0.7);font-family:system-ui,-apple-system,sans-serif;
display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px}
.sym{font-size:18px;font-weight:700;color:rgba(255,255,255,0.85)}
.msg{font-size:12px;color:rgba(255,255,255,0.38);max-width:300px;text-align:center}
button{padding:6px 16px;border-radius:6px;border:1px solid rgba(220,38,38,0.4);
background:rgba(220,38,38,0.12);color:#dc2626;font-size:12px;cursor:pointer}
button:hover{background:rgba(220,38,38,0.22)}
</style></head><body>
<div class="sym">${symbol}</div>
<div class="msg">${companyName} — data unavailable</div>
<div class="msg" style="font-size:10px;margin-top:-4px">${reason}</div>
<button onclick="location.reload()">Retry</button>
</body></html>`
}

function buildChartHtml(symbol: string, init: {
  company: string
  meta: Record<string, unknown>
  timestamps: number[]
  closes: number[]
  prevClose: number | undefined
}): string {
  const initJson = JSON.stringify(init)
  const sym = symbol.toUpperCase()

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:100%;height:100%;overflow:hidden;background:#0e0e0e;
color:rgba(255,255,255,0.85);font-family:system-ui,-apple-system,sans-serif;
display:flex;flex-direction:column;touch-action:none}
.hdr{padding:10px 16px 5px;flex-shrink:0}
.htop{display:flex;align-items:baseline;gap:6px}
.co{font-size:13px;font-weight:600;color:rgba(255,255,255,0.9)}
.sym{font-size:11px;color:rgba(255,255,255,0.35);font-family:monospace}
.prow{display:flex;align-items:baseline;gap:7px;margin-top:1px}
.pr{font-size:20px;font-weight:700;color:rgba(255,255,255,0.95)}
.chg{font-size:11px;padding:1px 5px;border-radius:3px;font-weight:500}
.up{background:rgba(22,163,74,0.18);color:#4ade80}
.dn{background:rgba(220,38,38,0.18);color:#f87171}
.sub{font-size:10px;color:rgba(255,255,255,0.25);margin-top:1px}
.tabs{display:flex;gap:2px;padding:2px 16px 4px;flex-shrink:0}
.tab{padding:2px 7px;font-size:10px;font-family:monospace;border-radius:3px;
cursor:pointer;border:none;background:transparent;
color:rgba(255,255,255,0.3);transition:color 0.1s,background 0.1s}
.tab:hover{color:rgba(255,255,255,0.6);background:rgba(255,255,255,0.05)}
.tab.active{background:rgba(220,38,38,0.18);color:#dc2626}
.cw{height:180px;flex-shrink:0;padding:0 8px;position:relative}
canvas{display:block;width:100% !important;height:100% !important}
.stats{display:grid;grid-template-columns:repeat(3,1fr);
border-top:1px solid rgba(255,255,255,0.06);padding:5px 16px 0;flex:1;min-height:0;
align-content:start}
.st{padding:3px 0}
.sl{font-size:9px;color:rgba(255,255,255,0.25);text-transform:uppercase;letter-spacing:0.04em}
.sv{font-size:11px;font-family:monospace;color:rgba(255,255,255,0.7);margin-top:1px}
</style>
</head>
<body>
<div class="hdr">
  <div class="htop">
    <span class="co" id="cn"></span>
    <span class="sym">${sym}</span>
  </div>
  <div class="prow">
    <span class="pr" id="cp">—</span>
    <span class="chg" id="cc"></span>
  </div>
  <div class="sub" id="cs"></div>
</div>
<div class="tabs" id="tabs">
  <button class="tab active" data-r="1d" data-i="5m">1D</button>
  <button class="tab" data-r="5d" data-i="15m">5D</button>
  <button class="tab" data-r="1mo" data-i="1d">1M</button>
  <button class="tab" data-r="6mo" data-i="1d">6M</button>
  <button class="tab" data-r="ytd" data-i="1d">YTD</button>
  <button class="tab" data-r="1y" data-i="1wk">1Y</button>
  <button class="tab" data-r="5y" data-i="1mo">5Y</button>
  <button class="tab" data-r="max" data-i="3mo">Max</button>
</div>
<div class="cw" id="cw">
  <canvas id="ch"></canvas>
</div>
<div class="stats">
  <div class="st"><div class="sl">Open</div><div class="sv" id="so">—</div></div>
  <div class="st"><div class="sl">High</div><div class="sv" id="sh">—</div></div>
  <div class="st"><div class="sl">Low</div><div class="sv" id="sl">—</div></div>
  <div class="st"><div class="sl">Mkt Cap</div><div class="sv" id="smc">—</div></div>
  <div class="st"><div class="sl">P/E</div><div class="sv" id="spe">—</div></div>
  <div class="st"><div class="sl">52w High</div><div class="sv" id="s52h">—</div></div>
  <div class="st"><div class="sl">52w Low</div><div class="sv" id="s52l">—</div></div>
  <div class="st"><div class="sl">Dividend</div><div class="sv" id="sdv">—</div></div>
  <div class="st"><div class="sl">Prev Close</div><div class="sv" id="spc">—</div></div>
</div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js"></script>
<script>
(function() {
  var SYM = '${sym}';
  var INIT = ${initJson};
  var ci = null;

  function h(id) { return document.getElementById(id); }
  function s(id, v) { h(id).textContent = v; }
  function f(n, d) { return n == null ? '—' : Number(n).toLocaleString('en-US', {minimumFractionDigits:d||2,maximumFractionDigits:d||2}); }
  function fcap(n) {
    if (!n) return '—';
    if (n >= 1e12) return '$' + (n/1e12).toFixed(2) + 'T';
    if (n >= 1e9)  return '$' + (n/1e9).toFixed(2)  + 'B';
    if (n >= 1e6)  return '$' + (n/1e6).toFixed(2)  + 'M';
    return '$' + Number(n).toLocaleString();
  }

  function updMeta(m) {
    var price = m.regularMarketPrice;
    var prev  = m.chartPreviousClose;
    if (price == null || prev == null) return;
    var chg = price - prev;
    var pct = (chg / prev) * 100;
    var up  = chg >= 0;
    s('cn', INIT.company || SYM);
    s('cp', '$' + f(price));
    var ce = h('cc');
    ce.textContent = (up ? '+' : '') + f(chg) + ' (' + (up ? '+' : '') + f(pct) + '%)';
    ce.className   = 'chg ' + (up ? 'up' : 'dn');
    var t = m.regularMarketTime ? new Date(m.regularMarketTime * 1000) : new Date();
    s('cs', 'As of ' + t.toLocaleDateString('en-US', {month:'short', day:'numeric', year:'numeric'}));
    s('so',   '$' + f(m.regularMarketOpen));
    s('sh',   '$' + f(m.regularMarketDayHigh));
    s('sl',   '$' + f(m.regularMarketDayLow));
    s('smc',  fcap(m.marketCap));
    s('spe',  m.trailingPE    ? f(m.trailingPE, 1) : '—');
    s('s52h', m.fiftyTwoWeekHigh ? '$' + f(m.fiftyTwoWeekHigh) : '—');
    s('s52l', m.fiftyTwoWeekLow  ? '$' + f(m.fiftyTwoWeekLow)  : '—');
    s('sdv',  m.dividendRate  ? '$' + f(m.dividendRate) : '—');
    s('spc',  '$' + f(prev));
  }

  function drawChart(ts, cs, prevClose, is1d) {
    var ctx = h('ch').getContext('2d');
    var last = cs.length ? cs[cs.length - 1] : prevClose;
    var up   = last >= prevClose;
    var col  = up ? '#16a34a' : '#dc2626';
    var fill = up ? 'rgba(22,163,74,0.07)' : 'rgba(220,38,38,0.07)';
    var labels = ts.map(function(x) {
      var d = new Date(x * 1000);
      if (is1d) return d.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit', hour12:false});
      return d.toLocaleDateString('en-US', {month:'short', day:'numeric'});
    });
    var datasets = [{
      data: cs, borderColor: col, backgroundColor: fill,
      borderWidth: 1.5, fill: true, tension: 0.1,
      pointRadius: 0, pointHoverRadius: 4,
      pointHoverBackgroundColor: col, pointHoverBorderColor: '#0e0e0e', pointHoverBorderWidth: 2
    }];
    if (is1d && prevClose) datasets.push({
      data: cs.map(function() { return prevClose; }),
      borderColor: 'rgba(255,255,255,0.12)', borderWidth: 1,
      borderDash: [4, 4], fill: false, tension: 0,
      pointRadius: 0, pointHoverRadius: 0
    });
    if (ci) { ci.destroy(); ci = null; }
    ci = new Chart(ctx, {
      type: 'line',
      data: { labels: labels, datasets: datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(18,18,18,0.95)',
            borderColor: 'rgba(255,255,255,0.1)', borderWidth: 1,
            titleColor: 'rgba(255,255,255,0.4)',
            bodyColor: 'rgba(255,255,255,0.8)', padding: 6,
            filter: function(item) { return item.datasetIndex === 0; },
            callbacks: { label: function(c) { return ' $' + f(c.raw); } }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255,255,255,0.04)' },
            ticks: { color: 'rgba(255,255,255,0.25)', font: { size: 9, family: 'monospace' }, maxTicksLimit: 6, maxRotation: 0 },
            border: { color: 'rgba(255,255,255,0.07)' }
          },
          y: {
            position: 'right',
            grid: { color: 'rgba(255,255,255,0.04)' },
            ticks: { color: 'rgba(255,255,255,0.25)', font: { size: 9, family: 'monospace' },
              callback: function(v) { return '$' + Number(v).toFixed(2); } },
            border: { color: 'rgba(255,255,255,0.07)' }
          }
        }
      }
    });
  }

  function loadRange(r, iv) {
    var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + SYM + '?interval=' + iv + '&range=' + r;
    fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } })
      .then(function(res) { return res.json(); })
      .then(function(data) {
        var result = data.chart && data.chart.result && data.chart.result[0];
        if (!result) return;
        var meta = result.meta;
        var ts   = result.timestamp || [];
        var raw  = result.indicators && result.indicators.quote && result.indicators.quote[0] && result.indicators.quote[0].close || [];
        var pairs = ts
          .map(function(t, i) { return { t: t, c: raw[i] }; })
          .filter(function(p) { return p.c != null; });
        updMeta(meta);
        drawChart(
          pairs.map(function(p) { return p.t; }),
          pairs.map(function(p) { return p.c; }),
          meta.chartPreviousClose, r === '1d'
        );
      })
      .catch(function(e) { console.error('Range load error', r, e); });
  }

  h('tabs').addEventListener('click', function(e) {
    var btn = e.target.closest('.tab');
    if (!btn) return;
    document.querySelectorAll('.tab').forEach(function(t) { t.classList.remove('active'); });
    btn.classList.add('active');
    loadRange(btn.dataset.r, btn.dataset.i);
  });

  if (INIT && INIT.timestamps && INIT.timestamps.length) {
    updMeta(INIT.meta);
    drawChart(INIT.timestamps, INIT.closes, INIT.prevClose || 0, true);
  } else {
    loadRange('1d', '5m');
  }

  // Prevent visual and layout zoom inside the webview, and forward zoom keys to the host
  window.addEventListener('keydown', function(e) {
    var isCmdOrCtrl = e.metaKey || e.ctrlKey;
    if (isCmdOrCtrl && (e.key === '+' || e.key === '-' || e.key === '=' || e.key === '0')) {
      e.preventDefault();
      console.log(JSON.stringify({ type: 'webview-zoom', action: e.key }));
    }
  });

  window.addEventListener('wheel', function(e) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      console.log(JSON.stringify({ type: 'webview-zoom-wheel', deltaY: e.deltaY }));
    }
  }, { passive: false });
})();
</script>
</body>
</html>`
}

/**
 * Writes an HTML chart string to userData/charts/ and returns its file:// URI.
 */
export async function writeChartFile(html: string, symbol: string): Promise<string> {
  const chartsDir = join(app.getPath('userData'), 'charts')
  await fs.mkdir(chartsDir, { recursive: true })
  const fileName = `${symbol.toUpperCase()}_${Date.now()}.html`
  const filePath = join(chartsDir, fileName)
  await fs.writeFile(filePath, html, 'utf-8')
  return `file://${filePath}`
}

export class ChatService {
  private controller: AbortController | null = null;
  private obsSessionId = '';

  // ----------------------------------------------------------------
  // Public API
  // ----------------------------------------------------------------

  async send(
    payload: ChatSendPayload,
    modelId: string,
    wc: WebContents,
  ): Promise<void> {
    // Cancel any in-flight request before starting a new one
    this.abort();
    // The turn's controller: aborted only by Stop (or a newer send). Each request gets its own controller linked to it,
    // so internal aborts (a text tool call, the repetition detector, the idle timer) end one request, not the turn.
    const turnController = new AbortController();
    this.controller = turnController;
    const { signal } = turnController;

    // ── Read MCP settings ──────────────────────────────────────────
    const appSettings = readSettings();
    const provider = appSettings.backendProvider ?? "lmstudio";
    const isNvidia = provider === "nvidia";
    const isOllama = provider === "ollama";
    const isOpenRouter = provider === "openrouter";
    const isMtplx = provider === "mtplx";
    const getToolResultLimit = (): number | null => {
      if (isOllama)                return OLLAMA_MAX_TOOL_RESULT_CHARS
      if (isNvidia || isOpenRouter) return CLOUD_MAX_TOOL_RESULT_CHARS
      return null  // LM Studio and MTPLX: local backends, no limit
    }
    // 5i — session_start
    const obsSessionId = observabilityService.startSession(payload.chatId ?? '', modelId, provider)
    this.obsSessionId = obsSessionId

    // Web search: on, and the selected provider (Settings → Web Search) has a key.
    const braveEnabled = isWebSearchReady(appSettings);
    const webSearch = normalizeWebSearchSettings(appSettings);

    // ── Build base messages ────────────────────────────────────────
    const projectContext = await singleChatProjectContext(payload.chatId ?? "", appSettings, isMtplx);
    // Agent shell (3.5): offered only when ShellTools offers it; never in MTPLX lite mode (payload weight, like web_fetch).
    const shellSchemas = isMtplx ? [] : shellTools.schemas({ chatId: payload.chatId ?? "" });
    const shellPart = shellSchemas.length ? shellTools.systemPart(payload.chatId ?? "") : null;
    // An agent turn offers file or shell tools (specs/agent-harness-reliability.md). Turns without them keep today's behaviour.
    const agentTurn = shellSchemas.length > 0 || fsToolService.getToolSchemas(payload.chatId ?? "").length > 0;
    // H1: the window the compaction policy measures against (OpenRouter's catalogue, else the configured length).
    const chatWindow = contextWindowFor(provider, { catalogue: isOpenRouter ? getOpenRouterContextLength(modelId) : undefined, configured: appSettings.contextLength });
    let toolTokens = 0; // the tool schemas' share of the request, for the policy (set when the tool list is built)
    // Skills (SKILLS spec §04, §16): the index lists skills whose required tools are offered this turn. Empty index
    // → no SKILLS block and no load_skill tool, so the request is byte-identical to one without the framework.
    const skillCtx: TurnContext = {
      provider,
      toolNames: new Set<string>([
        ...(braveEnabled ? [webSearchToolSchema(appSettings, { lite: isMtplx }).function.name] : []),
        ...(!isMtplx && sanitizeAgentToolsSettings(appSettings.agentTools).webFetch ? [WEB_FETCH_TOOL_NAME] : []),
        TICKER_TOOL.function.name,
        STOCK_CHART_TOOL.function.name,
        ...fsToolService.getToolSchemas(payload.chatId ?? "").map((t) => t.function.name),
        ...shellSchemas.map((t) => t.function.name),
        ...mcpServerManager.getToolSchemas().map((t) => t.function.name),
      ]),
    };
    // null = the skills service is unavailable (buildMessages then falls back to the monolith, so rules are not lost).
    const skillIndex = withSkills<string | null>(null, (s) => s.buildIndex(skillCtx));
    // Bodies the model already has this turn: /name loads (SKILLS_SPEC_V2 §04), plus load_skill results below.
    const skillsThisTurn = new Set([...(payload.skillContext ?? "").matchAll(/\[Skill: ([a-z0-9-]+)\]/g)].map((m) => m[1]));
    // The builder's one tool (SKILLS §08): offered only on turns where the skill-builder skill is loaded.
    let builderActive = !!payload.skillContext?.includes("[Skill: skill-builder]");
    // MCP tool deferral (toolDeferral.ts): above a token threshold the MCP schemas are not sent; the system prompt gets a
    // name-only index and the model loads what it needs with load_tools. Decided once per request, from the servers' schemas.
    const mcpAtStart = mcpServerManager.getToolSchemas();
    const deferMcp = shouldDefer(
      sanitizeToolDeferralMode(appSettings.mcpToolDeferral),
      mcpAtStart.length,
      mcpAtStart.length ? countTokens(JSON.stringify(mcpAtStart)) : 0,
    );
    const mcpToolIndex = deferMcp ? buildToolIndex(mcpAtStart) : null;
    // Tools loaded so far in this chat, plus any the conversation already called (restores state after a restart).
    const loadedMcpNow = (): Set<string> => {
      const set = getLoadedTools(payload.chatId);
      for (const n of loadedFromHistory(payload.messages as Array<{ role?: string; tool_calls?: Array<{ function?: { name?: string } }> }>, mcpServerManager.getToolSchemas())) set.add(n);
      return set;
    };
    const _rawBuilt = this.buildMessages(payload, isNvidia || isOllama || isOpenRouter, projectContext, skillIndex, mcpToolIndex, shellPart);
    const builtMessages = applyThinkingPrefix(
      _rawBuilt,
      payload.thinkingMode,
      payload.model,
      provider,
    );
    // 5b — system_prompt capture
    const _obsSysMsg = builtMessages.find((m) => m.role === 'system')
    this._obsCapture({ type: 'system_prompt', payload: { text: typeof _obsSysMsg?.content === 'string' ? _obsSysMsg.content : '' }, ts: Date.now() })
    // 5c — rag_chunks capture (from RAG/inject system messages added in handlers.ts)
    const _obsRagChunks = payload.messages
      .filter((m) => m.role === 'system' && typeof m.content === 'string' &&
        (m.content.includes('[SYSTEM DIRECTIVE: You are equipped') ||
         m.content.includes('[DOCUMENT CONTENT — READ THIS CAREFULLY')))
      .map((m) => ({ source: 'rag', content: m.content as string }))
    this._obsCapture({ type: 'rag_chunks', payload: { chunks: _obsRagChunks }, ts: Date.now() })

    if (DEBUG)
      console.log(
        `🚀 FINAL ${isNvidia ? "NVIDIA" : isOllama ? "OLLAMA" : isOpenRouter ? "OPENROUTER" : isMtplx ? "MTPLX" : "LM STUDIO"} PAYLOAD (${builtMessages.length} messages):`,
        JSON.stringify(builtMessages, null, 2),
      );

    const isThinking = payload.thinkingMode === "thinking";

    const startTime = Date.now();
    let firstTokenAt: number | null = null;
    let totalTokens = 0; // completion tokens (for TPS calculation)
    let promptTokens = 0; // cumulative prompt size from server usage field
    let searchLoopCount = 0;
    const configuredSearchLoops = appSettings.maxSearchLoops ?? 4;
    // Deep Exa types take up to 15 s a round: at most 2 rounds (spec 2.3), recorded on each search.
    const MAX_SEARCH_LOOPS = braveEnabled ? effectiveSearchRounds(configuredSearchLoops, webSearch) : configuredSearchLoops;
    const searchCaps: SearchCap[] = MAX_SEARCH_LOOPS < configuredSearchLoops
      ? [{ kind: "deep_round_cap", from: configuredSearchLoops, to: MAX_SEARCH_LOOPS }]
      : [];
    /** Provider and type shown on the searching / error accordion before a result exists. */
    const searchStartMeta: WebSearchMeta = webSearch.provider === "exa"
      ? { provider: "exa", mode: webSearch.exaSearchType }
      : { provider: "brave" };
    /** One search through the selected provider; its search_call record is logged before the tool result. */
    const doWebSearch = async (query: string, args: Record<string, unknown>): Promise<SearchOutcome> => {
      try {
        const out = await runWebSearch(query, {
          objective: typeof args.objective === "string" ? args.objective : undefined,
          signal: this.controller?.signal,
          caps: searchCaps,
          settings: appSettings,
        });
        this._obsCapture({ type: "search_call", payload: out.record as unknown as Record<string, unknown>, ts: Date.now() });
        return out;
      } catch (err) {
        const rec = (err as { record?: SearchCallRecord }).record;
        if (rec) this._obsCapture({ type: "search_call", payload: rec as unknown as Record<string, unknown>, ts: Date.now() });
        throw err;
      }
    };
    const fsTurn = { fsCalls: 0, fetchCalls: 0 };
    // web_fetch: offered while Settings → agentTools.webFetch is on, never in MTPLX lite mode (small local models).
    const webFetchOn = !isMtplx && sanitizeAgentToolsSettings(appSettings.agentTools).webFetch;
    console.log(
      `[ChatService] Max search loops: ${MAX_SEARCH_LOOPS} (read from settings)`,
    );

    // Repetition detector state
    let lineBuffer = "";
    let lastLine = "";
    let consecutiveCount = 0;
    let capturedFinishReason = 'unknown';
    // Terminal-state policy (streamPolicy.ts): one end reason and notice per turn, sent on CHAT_STREAM_END.
    let endReason: EndReason = "stop";
    let notice: string | undefined;
    let retries = 0;
    let continuations = 0;
    let midRetries = 0;
    // H5, H6 (5.6): agent turns have the saved round limit (default 100, null = Unlimited) and, on OpenRouter, an
    // optional spend cap on reported cost; reaching either pauses the turn. Tools-off turns keep MAX_TOOL_ROUNDS.
    const roundLimit = agentTurn ? agentRoundLimit(appSettings.agentMaxToolRounds) : MAX_TOOL_ROUNDS;
    const spendCap = agentTurn && isOpenRouter ? agentSpendCap(appSettings.agentTurnBudgetUsd) : null;
    let turnCostUsd = 0;
    let toolRounds = 0;          // tool-executing iterations, all tools together (MAX_TOOL_ROUNDS)
    let blockedRepeats = 0;      // identical calls refused (MAX_IDENTICAL_CALLS)
    let capHit = false;          // the step cap or repeat guard forced the final answer
    const callCounts = new Map<string, number>();
    // H7 (5.5): agent turns' repeat memory (cleared by a successful write) and no-progress count.
    const repeatMemory = new RepeatMemory();
    let idleRounds = 0;
    let noProgressPause = false;
    let dropStreamOptions = false;
    let promptReported = false;
    let generationMs = 0;        // request time, without tool execution (I9 tokens/s)
    let badFrames = 0;
    let anyVisibleContent = false;
    let sentContent = false;     // any chunk reached the renderer this turn

    const send = (channel: string, data: unknown): void => {
      if (!wc.isDestroyed()) wc.send(channel, data);
    };

    let accumulatedChunks: string[] = [];
    let lastFlushTime = Date.now();
    const FLUSH_INTERVAL = 50; // ms

    const flushChunkBuffer = (): void => {
      if (accumulatedChunks.length > 0) {
        const consolidated = accumulatedChunks.join("");
        send(IPC_CHANNELS.CHAT_STREAM_CHUNK, consolidated);
        sentContent = true;
        accumulatedChunks = [];
        lastFlushTime = Date.now();
      }
    };

    let currentMessages = [...builtMessages];
    // H2 (5.2): this turn's transcript starts after the history; results are kept as first sent (before any stub).
    const turnStart = builtMessages.length;
    const sentResults = new Map<string, string>();
    let continuedText = ""; // answer text of requests that were continued after finish_reason "length"
    const noteSentResults = (): void => {
      for (const m of currentMessages.slice(turnStart) as Array<{ role: string; content: unknown; tool_call_id?: string }>)
        if (m.role === "tool" && m.tool_call_id && typeof m.content === "string" && !sentResults.has(m.tool_call_id)) sentResults.set(m.tool_call_id, m.content);
    };
    const transcriptField = (): { transcript?: WireMessage[] } => {
      if (!agentTurn) return {};
      noteSentResults();
      return { transcript: turnTranscript(currentMessages, turnStart, sentResults, continuedText + this.stripThinkBlocks(lastStreamBuffer)) };
    };
    /** Local estimate of the prompt just sent (fallback when the backend reports no usage, and the C03 check). */
    const estimatePrompt = (): number => currentMessages.reduce((sum, m) => {
        let tokenEstimate: number;
        if (typeof m.content === "string") {
          tokenEstimate = countTokens(m.content);
        } else if (Array.isArray(m.content)) {
          // Multipart content (vision) — count text parts normally,
          // substitute a fixed 1000-token estimate per image to avoid
          // stringifying base64 data URLs (which are 600K+ chars and
          // produce wildly inflated token counts).
          tokenEstimate = (m.content as ContentPart[]).reduce(
            (partSum, part) => {
              if (part.type === "text") return partSum + countTokens(part.text);
              if (part.type === "image_url") return partSum + 1000; // ~1K tokens per image
              return partSum;
            },
            0,
          );
        } else {
          tokenEstimate = countTokens(JSON.stringify(m.content));
        }
        return sum + tokenEstimate + 4; // +4 per-message role overhead
      }, 0);

    // Accumulates the full raw stream output across all search loops.
    // Used after the loop to compute answerTokens (stripped of thinking blocks).
    let lastStreamBuffer = "";

    try {
      // ── Streaming request ────────────────────────────────────────────────────────
      // Single path for all models: native tool calling via delta.tool_calls[].
      // The model autonomously decides whether to search and what query to use.
      // Text-stream fallback (detectMidStreamToolCall) catches models that emit
      // tool call syntax as raw text instead of the structured channel.
      while (true) {
        if (DEBUG)
          console.log(
            `[Debug][ChatService][LoopStart] iteration=${searchLoopCount} MAX=${MAX_SEARCH_LOOPS} totalTokens=${totalTokens} braveEnabled=${braveEnabled}`,
          );

        // When the search limit has been reached, strip tools from the payload
        // so the model is forced to synthesize an answer. The loop exits naturally
        // when toolCallIntercepted is false (model wrote an answer, not a tool call).
        if (signal.aborted) throw abortError();
        if (agentTurn) {
          noteSentResults();
          // H1 (5.1): nothing is stubbed until the request passes 60 % of the window; never the last 3 tool rounds.
          const fit = compactMessages(currentMessages, chatWindow, { count: countTokens, extraTokens: toolTokens });
          if (fit.stubbed.length) {
            currentMessages = fit.messages;
            this._obsCapture({ type: "compaction", payload: { stubbed: fit.stubbed.length, tokensFreed: fit.tokensFreed, window: chatWindow, round: toolRounds }, ts: Date.now() });
          }
        }
        if (agentTurn) {
          const atLimit = roundLimit !== null && toolRounds >= roundLimit;
          const atCap = spendCap !== null && turnCostUsd >= spendCap;
          if (atLimit || atCap) {
            // H6: a pause, not a forced answer: no request is made; Continue picks the work up on the next turn.
            endReason = atLimit ? "step_limit" : "spend_cap";
            notice = atLimit
              ? `Paused after ${toolRounds} tool rounds. Nothing was lost.`
              : `Paused: this turn reached its $${(spendCap ?? 0).toFixed(2)} spend cap.`;
            this._obsCapture({ type: "round_limit", payload: { reason: endReason, rounds: toolRounds, costUsd: turnCostUsd }, ts: Date.now() });
            break;
          }
        } else if (toolRounds >= MAX_TOOL_ROUNDS || blockedRepeats >= 2) capHit = true;
        const forceFinalAnswer = searchLoopCount >= MAX_SEARCH_LOOPS || capHit;
        // When forcing a final answer, inject an explicit stop instruction so
        // aggressive tool-calling models (Qwen3.6, Gemma 4) don't try to search
        // again via text-stream fallback even though tools are stripped from the payload.
        const messagesForRequest = forceFinalAnswer
          ? [
              ...currentMessages,
              {
                // role:system so the instruction ranks above user/assistant turns
                // and is treated as an authoritative directive by the model rather
                // than as user content it can choose to ignore.
                role: "system" as const,
                content:
                  (capHit ? "You have used all permitted tool steps for this turn. " : "You have used all permitted web searches. ") +
                  "Do NOT emit any tool calls. " +
                  "Write your complete final answer now using only the " +
                  (capHit ? "tool results already provided above." : "search results already provided above."),
              },
            ]
          : currentMessages;
        // Sampling settings are read per request (spec provider-settings section 3); reasoning effort per turn, as before.
        const requestSettings = readSettings();
        const { maxOutputTokens } = requestSettings;
        // Every sampling field comes from samplingPayload, the function Settings → Provider's Request preview uses.
        const sampling = samplingPayload(
          provider,
          { ...requestSettings, openrouterReasoningEffort: appSettings.openrouterReasoningEffort },
          { thinking: isThinking },
        );
        const { options: ollamaOptions, ...flatSampling } = sampling;

        // Reset repetition detector for each new streaming request —
        // </think> appears as a completed line at the end of every thinking
        // block, so its count accumulates across search loops and incorrectly
        // triggers an abort on the 3rd loop iteration.
        lastLine = "";
        consecutiveCount = 0;

        // budget_tokens caps the thinking portion only — must leave room for the answer.
        // Setting it equal to max_tokens leaves zero budget for the actual response,
        // causing LM Studio to terminate the stream before the model writes an answer.
        // Reserve 25% of max_tokens for the answer (minimum 2048), thinking gets 75%.
        const effectiveMax = maxOutputTokens ?? 16384;
        const thinkingBudget = Math.max(1024, Math.floor(effectiveMax * 0.75));

        // ── Provider-aware request body ──────────────────────────────────────
        const commonFields = {
          model: modelId,
          messages: messagesForRequest,
          temperature: flatSampling.temperature,
          top_p: flatSampling.top_p,
          // Warm-up (specs/lms-load-controls.md 7): the same request with max_tokens 1.
          ...(payload.warmUp ? { max_tokens: 1 } : flatSampling.max_tokens === undefined ? {} : { max_tokens: flatSampling.max_tokens }),
          stream: true,
          // Provider extras keep their place in the body: repeat_penalty (LM Studio), reasoning (OpenRouter).
          ...(flatSampling.repeat_penalty === undefined ? {} : { repeat_penalty: flatSampling.repeat_penalty }),
          ...(flatSampling.reasoning === undefined ? {} : { reasoning: flatSampling.reasoning }),
        };

        // Tools payload — same logic for both providers
        // Snapshot of tool names sent to the model this iteration — used by the
        // registry screen below. Built from the same allTools array so disable/enable
        // state from McpServerManager is automatically respected.
        const validToolNames = new Set<string>()
        const toolsPayload = (() => {
          if (forceFinalAnswer) return {}; // strip tools — force synthesis pass
          const mcpTools = mcpServerManager.getToolSchemas();
          const allTools = [
            // MTPLX serves small local models: no optional `objective` parameter there.
            ...(braveEnabled ? [webSearchToolSchema(appSettings, { lite: isMtplx })] : []),
            ...(webFetchOn ? [WEB_FETCH_TOOL] : []),
            TICKER_TOOL,
            STOCK_CHART_TOOL,
            ...(shellSchemas.length ? fsSchemasWithShell(fsToolService.getToolSchemas(payload.chatId ?? "")) : fsToolService.getToolSchemas(payload.chatId ?? "")),
            ...shellSchemas,
            ...activeMcpTools(mcpTools, deferMcp, deferMcp ? loadedMcpNow() : new Set<string>()),
            ...(deferMcp ? [LOAD_TOOLS_TOOL] : []),
            ...(skillIndex ? [loadSkillTool(!!withSkills(false, (s) => s.indexHasFiles(skillCtx)))] : []),
            // SKILLS_SPEC_V2 §05/§09: only with scripts on and a loaded skill in this chat that bundles a script.
            ...(skillIndex && sanitizeSkillsSettings(appSettings.skills).scriptsEnabled && withSkills(false, (s) => s.hasLoadedScripts(payload.chatId, skillCtx, skillsThisTurn)) ? [RUN_SKILL_SCRIPT_TOOL] : []),
            ...(builderActive ? [SAVE_SKILL_DRAFT_TOOL] : []),
          ];
          allTools.forEach((t) => validToolNames.add(t.function.name))
          if (agentTurn && !toolTokens) toolTokens = countTokens(JSON.stringify(allTools))
          if (searchLoopCount === 0) {
            const sys = messagesForRequest.find((m) => m.role === "system");
            const breakdown = {
              system: countTokens(typeof sys?.content === "string" ? sys.content : ""),
              skillIndex: skillIndex ? countTokens(skillIndex) : 0,
              skillBodies: payload.skillContext ? countTokens(payload.skillContext) : 0,
              tools: allTools.length ? countTokens(JSON.stringify(allTools)) : 0,
              // What the MCP servers would have cost if sent in full, and whether they were deferred (0 saved = not deferred).
              mcpFull: mcpTools.length ? countTokens(JSON.stringify(mcpTools)) : 0,
              mcpDeferred: deferMcp ? 1 : 0,
            };
            console.log(`[ChatService] prompt breakdown (tokens, approx): ${JSON.stringify(breakdown)}`);
            this._obsCapture({ type: "prompt_breakdown", payload: breakdown, ts: Date.now() });
            withSkills(null, (s) => s.noteBreakdown(breakdown));
          }
          // Legacy alias: persisted chats replay brave_web_search calls, and some models repeat them.
          if (braveEnabled) validToolNames.add(LEGACY_WEB_SEARCH_TOOL_NAME)
          if (DEBUG) {
            console.log(
              `[DEBUG] Tools sent (${allTools.length}):`,
              allTools.map((t) => t.function.name).join(", ") || "(none)",
            );
          }
          return allTools.length > 0
            ? { tools: allTools, tool_choice: "auto" }
            : {};
        })();

        let streamBody: string;
        if (isNvidia) {
          // NVIDIA Build payload — OpenAI-compatible, no LM Studio extensions.
          // thinking=true on large prompts causes 504s; only enable it when
          // the user explicitly chose thinking mode AND the prompt is not huge.
          // max_tokens is capped at 8192 for NVIDIA and the temperature default is 0.6 with thinking on
          // (SAMPLING_SUPPORT / samplingPayload): their hosted inference has strict timeouts.
          const thinkingEnabled = payload.thinkingMode === "thinking";
          // Only send chat_template_kwargs for models that support it.
          // Qwen models use 'enable_thinking'; Mistral/Llama/Nemotron reject the field entirely.
          const isQwenModel = modelId.toLowerCase().includes("qwen");
          // Mistral Medium 3.5 uses reasoning_effort: 'high' | 'none' (not chat_template_kwargs)
          // Reasoning output streams in delta.reasoning (not delta.reasoning_content)
          const isMistralModel = modelId.toLowerCase().includes("mistral");
          const chatTemplateKwargs = isQwenModel
            ? { chat_template_kwargs: { enable_thinking: thinkingEnabled } }
            : {};
          // Only send reasoning_effort when thinking is ON.
          // Sending 'none' in fast mode causes slowdowns on NVIDIA's NIM endpoint
          // (confirmed regression: 28 tok/s → 3-7 tok/s). Omitting it entirely
          // restores the default fast path.
          const mistralReasoning =
            isMistralModel && thinkingEnabled
              ? { reasoning_effort: "high" }
              : {};
          streamBody = JSON.stringify({
            ...commonFields,
            ...chatTemplateKwargs,
            ...mistralReasoning,
            ...(dropStreamOptions ? {} : { stream_options: { include_usage: true } }),
            ...toolsPayload,
          });
        } else if (isOllama) {
          // ── Ollama /api/chat payload ──────────────────────────────────────────
          // Native NDJSON streaming. `think` activates chain-of-thought — response
          // carries message.thinking (separate from message.content) which the NDJSON
          // loop normalises to <think>…</think> inline. Generation params go under
          // `options`, not at the top level. Tool format is OpenAI-compatible.
          // Use messagesForRequest (not currentMessages) so the forceFinalAnswer
          // stop-search injection is included when searchLoopCount >= MAX.
          streamBody = JSON.stringify({
            model:    modelId,
            messages: buildOllamaMessages(messagesForRequest),
            stream:   true,
            think:    isThinking,
            options: ollamaOptions,
            // toolsPayload already returns {} when forceFinalAnswer, so spreading
            // it here emits no tools and no tool_choice — the cleanest signal to
            // the backend that this is a pure text completion turn.
            ...toolsPayload,
          });
        } else if (isOpenRouter) {
          // commonFields carry the OpenRouter rules from samplingPayload: max_tokens capped at 32768 (also the unset
          // value), temperature default 0.6 with thinking on, and reasoning: { effort } only with thinking on and an
          // effort other than 'auto' ('auto' omits it: avoids 400s on models that do not support it).
          streamBody = JSON.stringify({
            ...commonFields,
            ...(dropStreamOptions ? {} : { stream_options: { include_usage: true } }),
            ...toolsPayload,
          });
        } else if (isMtplx) {
          // ── MTPLX payload ─────────────────────────────────────────────────────
          // Local OpenAI-compatible server (https://github.com/youssofal/MTPLX).
          // Standard SSE streaming, so commonFields carry over unchanged.
          //
          // Thinking is controlled by chat_template_kwargs.enable_thinking — the
          // /think and /no_think soft-prompt tokens are ignored (see
          // applyThinkingPrefix). Sent unconditionally rather than gated on a
          // model-name check like the NVIDIA branch: MTPLX only serves
          // Qwen3-family models, which all accept the flag.
          //
          // Reasoning comes back on delta.reasoning_content, already split from
          // delta.content server-side — the shared SSE branch below reads it,
          // so no <think> tag scraping is needed for this provider.
          const thinkingEnabled = payload.thinkingMode === "thinking";
          streamBody = JSON.stringify({
            ...commonFields,
            chat_template_kwargs: { enable_thinking: thinkingEnabled },
            ...(dropStreamOptions ? {} : { stream_options: { include_usage: true } }),
            ...toolsPayload,
          });
        } else {
          // LM Studio payload — unchanged from original
          const step2ThinkingField = isThinking
            ? { thinking: { type: "enabled", budget_tokens: thinkingBudget } }
            : { thinking: { type: "disabled" } };

          streamBody = JSON.stringify({
            ...commonFields, // includes repeat_penalty
            // NOTE: Do NOT send stop: STOP_SEQUENCES to LM Studio.
            // LM Studio handles EOS tokens natively per model; sending <|im_end|> /
            // <|endoftext|> as explicit stop sequences causes immediate stream
            // termination for Qwen and Gemma respectively — both emit these tokens
            // before any content, producing a 0-token empty response.
            // EOS tokens that leak into the content stream are stripped by
            // EOS_TOKENS_RE in the delta processing loop instead.
            ...step2ThinkingField,
            ...toolsPayload,
          });
        }

        const endpoint = chatEndpoint(provider, appSettings);
        // MTPLX and LM Studio need no Authorization header; NVIDIA and OpenRouter throw when the key is missing.
        const fetchHeaders = chatHeaders(provider, appSettings);

        if (DEBUG) {
          const bodyPreview = JSON.parse(streamBody) as Record<
            string,
            unknown
          > & { messages?: unknown[] };
          console.log(
            `[DEBUG][ChatService][Request] endpoint=${endpoint} provider=${provider} model=${modelId} loop=${searchLoopCount}`,
          );
          console.log(
            `[DEBUG][ChatService][Request] streamBody (sans messages):`,
            JSON.stringify({
              ...bodyPreview,
              messages: `[${bodyPreview.messages?.length ?? 0} messages]`,
            }),
          );
          console.log(
            `[DEBUG][ChatService][Request] message count=${currentMessages.length} last role=${currentMessages[currentMessages.length - 1]?.role}`,
          );
        }

        // 5d — messages_sent capture
        this._obsCapture({ type: 'messages_sent', payload: { messages: messagesForRequest, tools: ((toolsPayload as { tools?: Array<{ function: { name: string } }> }).tools ?? []).map((t) => t.function.name) }, ts: Date.now() })

        // Nuclear EOS sanitization — strip special tokens from the serialised
        // request body before it leaves the process. Catches any <|endoftext|>
        // (and similar) that survived buildMessages() processing, whether split
        // across chunk boundaries during streaming, stored via an older code
        // path, or present in any field (content, tool_calls args, etc.).
        // Safe: removes a known-invalid string from JSON content; result is
        // still valid JSON with shorter string values.
        streamBody = streamBody.replace(EOS_TOKENS_RE, "");
        EOS_TOKENS_RE.lastIndex = 0;

        // Per-request controller, linked to the turn. abortRequest records why the request ended early.
        const reqController = new AbortController();
        let reqAbortSource: AbortSource = null;
        const abortRequest = (src: AbortSource): void => {
          if (reqController.signal.aborted) return;
          reqAbortSource = src;
          reqController.abort();
        };
        const onTurnAbort = (): void => abortRequest("user");
        signal.addEventListener("abort", onTurnAbort, { once: true });
        // Idle (stall) timer, per data frame: keep-alive comments do not re-arm it (spec F07/F08).
        let stallTimer: ReturnType<typeof setTimeout> | undefined;
        const armStall = (ms: number): void => {
          clearTimeout(stallTimer);
          stallTimer = setTimeout(() => abortRequest("stall"), ms);
        };
        const endRequest = (): void => {
          clearTimeout(stallTimer);
          signal.removeEventListener("abort", onTurnAbort);
        };
        armStall(STALL_FIRST_BYTE_MS);
        const reqStart = Date.now();
        const label = isNvidia ? "NVIDIA Build" : isOllama ? "Ollama" : isOpenRouter ? "OpenRouter" : isMtplx ? "MTPLX" : "LM Studio";
        /** Before the first byte: wait (backoff) and send the identical request again, at most MAX_RETRIES times. */
        const retryBeforeFirstByte = async (retryAfterMs?: number): Promise<boolean> => {
          endRequest();
          if (retries >= MAX_RETRIES) return false;
          const wait = backoffMs(retries, retryAfterMs);
          retries++;
          this._obsCapture({ type: "model_retry", payload: { attempt: retries, phase: "before_first_byte", waitMs: wait }, ts: Date.now() });
          console.warn(`[ChatService] ${label}: retry ${retries}/${MAX_RETRIES} in ${wait} ms`);
          await abortableSleep(wait, signal);
          return true;
        };

        let response: Response;
        try {
          response = await net.fetch(endpoint, {
            method: "POST",
            headers: fetchHeaders,
            body: streamBody,
            signal: reqController.signal,
          } as RequestInit);
        } catch (fetchErr) {
          if (reqAbortSource === "user" || signal.aborted) { endRequest(); throw abortError(); }
          // Refused connection, DNS failure or a stall before the headers: nothing was received, so retry.
          if (await retryBeforeFirstByte()) continue;
          throw new TurnEndError(reqAbortSource === "stall" ? "stall" : "error",
            reqAbortSource === "stall" ? `${label} did not respond. You can retry.` : `${label}: ${(fetchErr as Error).message}`);
        }

        if (DEBUG) {
          console.log(
            `[DEBUG][ChatService][Response] HTTP ${response.status} ${response.statusText} provider=${provider}`,
          );
        }

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          console.warn(`[ChatService] ${label} HTTP ${response.status} error body: ${errText}`);
          if (DEBUG)
            console.log(
              `[DEBUG][ChatService][Response] ERROR body: ${errText}`,
            );
          const action = classifyHttpFailure(response.status, errText, label, response.headers?.get?.("retry-after"), dropStreamOptions);
          if (action.kind === "retry_without_stream_options") {
            endRequest();
            dropStreamOptions = true; // U06: the backend rejects include_usage; usage then falls back to the estimate
            continue;
          }
          if (action.kind === "retry" && await retryBeforeFirstByte(action.retryAfterMs)) continue;
          endRequest();
          if (action.kind === "surface") throw new TurnEndError(action.reason, action.notice);
          throw new TurnEndError("error", `${label} ${response.status}: ${errText.slice(0, 300)}`);
        }

        if (!response.body) {
          endRequest();
          throw new TurnEndError("error", `${label} returned no response body`);
        }

        const reader = response.body.getReader();
        // Per-request parser state (I6): framing, outcome and the reasoning-free view of this request's stream.
        const framer = new LineFramer();
        const outcome = emptyOutcome();
        let streamDone = false;
        let visibleBuffer = "";      // streamBuffer without reasoning: tool-call detection and suppression read this (I7)
        let visibleInThink = false;
        let inFence = false;          // repetition detector: lines inside code fences never count
        const tokensBefore = totalTokens;
        let reqReportedCompletion: number | null = null;
        let reqReportedPrompt: number | null = null; // R15: this request's usage, for the observability record

        let loopAborted = false;
        let firstChunkProcessed = false;
        let streamBuffer = "";
        let toolCallIntercepted = false;
        // Set to true when a DSML block is stripped under forceFinalAnswer — tells
        // the post-loop escape hatch to loop rather than break, so the model gets
        // one more iteration (still with forceFinalAnswer=true) to write the answer.
        let dsmlInterceptedOnForceFinal = false;
        let reasoningOpen = false;
        let hasNonWhitespaceContent = false;
        // true while inside a Gemma 4 MLX native <|channel>thought…<channel|> block;
        // prevents the Source A→C </think> injection from firing for mid-thought chunks.
        let inChannelThought = false;

        // Native tool call accumulator — keyed by index since models like Qwen
        // can emit multiple parallel tool calls (index 0, 1, 2...) in a single
        // response. Each slot accumulates its own id, name, and args independently.
        const pendingToolCalls: Map<
          number,
          {
            id: string;
            name: string;
            argsRaw: string;
          }
        > = new Map();

        while (true) {
          if (loopAborted || streamDone) break;
          let read: ReadableStreamReadResult<Uint8Array>;
          try {
            read = await reader.read();
          } catch (readErr) {
            if (reqAbortSource) outcome.abortSource = reqAbortSource;
            else outcome.transportError = (readErr as Error).message;
            break;
          }
          if (read.done) break;

          for (const raw of framer.push(read.value)) {
            const line = raw.trim();

            // ── Normalise each line to deltaContent + deltaReasoning ──────────────────────────
            // Both branches produce the same two variables; all processing below is shared.
            let deltaContent   = "";
            let deltaReasoning = "";
            let ndjsonDone     = false;

            if (isOllama) {
              // ── Ollama NDJSON ─────────────────────────────────────────────────────────────
              if (!line) continue;
              let ollamaChunk: OllamaStreamChunk;
              try { ollamaChunk = JSON.parse(line); } catch { badFrames++; continue; }
              armStall(STALL_IDLE_MS);
              if (ollamaChunk.error) { outcome.error = String(ollamaChunk.error); streamDone = true; break; }
              if (ollamaChunk.message?.tool_calls?.length) outcome.contentStarted = true;

              deltaContent   = ollamaChunk.message?.content  ?? "";
              deltaReasoning = ollamaChunk.message?.thinking ?? "";

              // Check for tool calls on EVERY chunk — Ollama may deliver them on
              // an intermediate chunk before done:true (model-dependent). We overwrite
              // the slot each time so the last, most-complete version always wins.
              // Preserving the original id prevents duplicate call_ timestamps.
              // Guard: ignore tool_calls when forcing a final answer — Qwen3 emits
              // them even when tool_choice:'none' is set, so we drop them here.
              if (ollamaChunk.message?.tool_calls?.length && !toolCallIntercepted && !forceFinalAnswer) {
                if (DEBUG)
                  console.log(
                    `[DEBUG][Ollama] tool_calls on chunk (done=${ollamaChunk.done}):`,
                    JSON.stringify(ollamaChunk.message.tool_calls),
                  );
                for (const [idx, tc] of ollamaChunk.message.tool_calls.entries()) {
                  pendingToolCalls.set(idx, {
                    id:      pendingToolCalls.get(idx)?.id ?? `call_${Date.now()}_${idx}`,
                    name:    tc.function.name,
                    argsRaw: JSON.stringify(tc.function.arguments ?? {}),
                  });
                }
              }

              if (ollamaChunk.done) {
                outcome.sawTerminator = true;
                outcome.finishReason = ollamaChunk.done_reason ?? "stop";
                if (ollamaChunk.done_reason) capturedFinishReason = ollamaChunk.done_reason;
                if (ollamaChunk.eval_count)        reqReportedCompletion = ollamaChunk.eval_count;
                if (ollamaChunk.prompt_eval_count) { promptTokens = reqReportedPrompt = ollamaChunk.prompt_eval_count; promptReported = true; }
                if (DEBUG)
                  console.log(
                    `[DEBUG][Ollama][DoneChunk] done_reason=${ollamaChunk.done_reason} pendingToolCalls.size=${pendingToolCalls.size} streamBuffer.length=${streamBuffer.length} message:`,
                    JSON.stringify(ollamaChunk.message),
                  );
                ndjsonDone = true;
                streamDone = true;
              }

            } else {
              // ── SSE (LM Studio + NVIDIA + OpenRouter + MTPLX) ─────────────────────────────────
              // MTPLX splits reasoning from content server-side and delivers it on
              // delta.reasoning_content, the same field LM Studio uses — it is read
              // below with no provider-specific branch. Its delta.tool_calls[] shape is
              // identical to OpenRouter's/NVIDIA's, so the accumulator below (keyed on
              // delta shape, not provider) handles it unchanged too.
              // Comments (": OPENROUTER PROCESSING" keep-alives), event:/id: lines and blank lines carry no data.
              if (!line.startsWith("data:")) continue;
              const data = line.slice(5).trim();
              if (data === "[DONE]") { outcome.sawTerminator = true; streamDone = true; break; } // frames after it are ignored
              if (!data) { badFrames++; continue; }

              let parsed: {
                choices?: Array<{
                  delta?: {
                    content?: string;
                    reasoning_content?: string;
                    tool_calls?: Array<{
                      id?: string;
                      function?: { name?: string; arguments?: string };
                    }>;
                  };
                  finish_reason?: string;
                }>;
                usage?: {
                  prompt_tokens?: number;
                  completion_tokens?: number;
                  total_tokens?: number;
                  /** OpenRouter's reported cost in USD (the spend cap's source). */
                  cost?: number;
                };
              };
              try { parsed = JSON.parse(data); } catch { badFrames++; continue; }
              armStall(STALL_IDLE_MS);
              // In-band error (OpenRouter: top-level `error`, finish_reason "error"): surfaced, nothing after it appended (I4).
              const inBandError = (parsed as { error?: unknown }).error;
              if (inBandError) {
                outcome.error = typeof inBandError === "string" ? inBandError : String((inBandError as { message?: unknown }).message ?? JSON.stringify(inBandError));
                streamDone = true;
                break;
              }

              if (parsed.usage) {
                if (parsed.usage.prompt_tokens)     { promptTokens = reqReportedPrompt = parsed.usage.prompt_tokens; promptReported = true; }
                if (parsed.usage.completion_tokens) reqReportedCompletion = parsed.usage.completion_tokens;
                if (typeof parsed.usage.cost === "number" && Number.isFinite(parsed.usage.cost)) turnCostUsd += parsed.usage.cost;
                if (DEBUG && !parsed.choices?.length)
                  console.log(
                    `[DEBUG][ChatService][Usage] prompt_tokens=${parsed.usage.prompt_tokens} completion_tokens=${parsed.usage.completion_tokens} total_tokens=${parsed.usage.total_tokens}`,
                  );
              }

              const deltaToolCalls = parsed.choices?.[0]?.delta?.tool_calls;
              // Guard 1: never accumulate tool calls when forceFinalAnswer is active
              // (search budget exhausted — model must write its answer as text).
              // Guard 2: never default a missing function name to brave_web_search.
              // When tc.function?.name is absent on the first delta chunk, the name
              // lands as an empty string and gets corrected by buildUnregisteredToolMessage
              // on the next loop iteration rather than silently firing a spurious search.
              if (deltaToolCalls && deltaToolCalls.length > 0 && !toolCallIntercepted && !forceFinalAnswer) {
                outcome.contentStarted = true;
                for (const tc of deltaToolCalls) {
                  const idx = (tc as { index?: number }).index ?? 0;
                  const existing = pendingToolCalls.get(idx);
                  if (!existing) {
                    pendingToolCalls.set(idx, {
                      id:      tc.id ?? `call_${Date.now()}_${idx}`,
                      name:    tc.function?.name ?? "",
                      argsRaw: tc.function?.arguments ?? "",
                    });
                  } else {
                    // Name arrives on the first chunk; subsequent chunks only append args.
                    // Only overwrite name if the slot currently has an empty placeholder.
                    // A name split across deltas is joined (T01); a server that resends the whole name is not doubled.
                    const n = tc.function?.name;
                    if (n && existing.name !== n && !existing.name.endsWith(n)) existing.name += n;
                    existing.argsRaw += tc.function?.arguments ?? "";
                  }
                }
              }

              deltaContent   = parsed.choices?.[0]?.delta?.content ?? "";
              deltaReasoning =
                parsed.choices?.[0]?.delta?.reasoning_content ??
                ((parsed.choices?.[0]?.delta as Record<string, unknown>)?.reasoning as string) ??
                "";
              const chunkFinishReason = parsed.choices?.[0]?.finish_reason;
              if (chunkFinishReason) { capturedFinishReason = chunkFinishReason; outcome.finishReason = chunkFinishReason; }
            }

            // ── Shared delta processing — identical for both providers ────────────────────────
            const CHAN_OPEN  = "<|channel>thought\n";
            const CHAN_CLOSE = "<channel|>";

            let delta = "";
            if (deltaReasoning) {
              delta = reasoningOpen ? deltaReasoning : "<think>" + deltaReasoning;
              reasoningOpen = true;
            } else if (deltaContent) {
              let chunk = deltaContent;
              if (chunk.includes(CHAN_OPEN)) {
                chunk = chunk.replace(CHAN_OPEN, "<think>");
                reasoningOpen    = true;
                inChannelThought = true;
              }
              if (chunk.includes(CHAN_CLOSE)) {
                chunk = chunk.replace(CHAN_CLOSE, "</think>");
                reasoningOpen    = false;
                inChannelThought = false;
              }
              if (reasoningOpen && !inChannelThought && !chunk.includes("</think>")) {
                chunk = "</think>" + chunk;
                reasoningOpen = false;
              }
              delta = chunk;
            }

            if (!delta) { if (ndjsonDone) break; continue; }
            outcome.contentStarted = true;

            if (DEBUG && !firstChunkProcessed)
              console.log("[DEBUG] First raw delta:", JSON.stringify(delta));

            if (firstTokenAt === null) {
              firstTokenAt = Date.now();
              if (DEBUG)
                console.log(
                  `[DEBUG][ChatService][TTFT] First token arrived — ${firstTokenAt - startTime}ms since request start. provider=${provider} delta=${JSON.stringify(delta.slice(0, 80))}`,
                );
            }

            // Strip Qwen3 internal template tokens that occasionally leak into
            // the content stream and corrupt code blocks or fence syntax.
            const _rawForEosCheck = firstChunkProcessed ? delta : stripLeadingThinkClose(delta);
            EOS_TOKENS_RE.lastIndex = 0;
            const cleanedDelta = _rawForEosCheck
              .replace(/<\|mask_(?:start|end)\|>/gi, "")
              .replace(EOS_TOKENS_RE, "");
            EOS_TOKENS_RE.lastIndex = 0;
            firstChunkProcessed = true;
            if (!cleanedDelta) { if (ndjsonDone) break; continue; }

            streamBuffer += cleanedDelta;
            for (const part of cleanedDelta.split(/(<think>|<\/think>)/)) {
              if (part === "<think>") visibleInThink = true;
              else if (part === "</think>") visibleInThink = false;
              else if (!visibleInThink) visibleBuffer += part;
            }
            if (!outcome.hasContent && visibleBuffer.trim()) { outcome.hasContent = true; anyVisibleContent = true; }

            // 5e/5f — thinking_delta / answer_delta capture
            if (deltaReasoning) {
              this._obsCapture({ type: 'thinking_delta', payload: { text: deltaReasoning }, ts: Date.now() })
            } else if (reasoningOpen) {
              this._obsCapture({ type: 'thinking_delta', payload: { text: cleanedDelta }, ts: Date.now() })
            } else {
              this._obsCapture({ type: 'answer_delta', payload: { text: cleanedDelta }, ts: Date.now() })
            }

            // ── Mid-stream text-format tool call interception ─────────────────────────────────────
            // Text tool calls are read from the answer only, never from reasoning (I7). Under the forced final answer a
            // tool-call-looking string is part of the answer and streams through untouched (T13).
            if (!toolCallIntercepted && !forceFinalAnswer && !visibleInThink) {
              const detected = detectMidStreamToolCall(visibleBuffer);
              if (detected) {
                const { name: detectedName, args: detectedArgs, query: midQuery, cleanedBuffer: cleanedSoFar } = detected;
                let patchedCleaned = cleanedSoFar;
                const openCount  = (patchedCleaned.match(/<think>/gi)  || []).length;
                const closeCount = (patchedCleaned.match(/<\/think>/gi) || []).length;
                if (openCount > closeCount) patchedCleaned += "\n</think>\n";

                toolCallIntercepted = true;

                const isMidBrave = isWebSearchToolName(detectedName);
                const isMidFs = FS_TOOL_NAMES.has(detectedName);
                const isMidFetch = detectedName === WEB_FETCH_TOOL_NAME;
                const isMidShell = SHELL_TOOL_NAMES.has(detectedName);
                const midMcpParts = !isMidBrave && !isMidFs ? detectedName.split("__") : null;
                const isMidMcp = !isMidBrave && midMcpParts && midMcpParts.length === 2;

                console.log(`[MCP] 🔍 Mid-stream tool call (text-fallback): "${detectedName}" query="${midQuery}" depth=${searchLoopCount + 1}`);
                // 5g — tool_call capture (mid-stream fallback path)
                this._obsCapture({ type: 'tool_call', payload: { toolName: detectedName, args: detectedArgs }, ts: Date.now() })

                abortRequest("tool"); // ends this request only; Stop still aborts the tool through the turn signal
                outcome.abortSource = "tool";
                loopAborted = true;
                flushChunkBuffer();

                const uiLabel = isMidBrave ? midQuery || detectedName : detectedName;
                send(IPC_CHANNELS.CHAT_STREAM_TOOL_START, { query: uiLabel, toolName: detectedName, ...(isMidBrave ? searchStartMeta : {}) });

                let midStreamResult: string;
                let midSearchDone: Record<string, unknown> | null = null;
                try {
                  if (isMidBrave) {
                    const out = await doWebSearch(midQuery, detectedArgs);
                    midStreamResult = out.formatted;
                    midSearchDone = {
                      query:            midQuery,
                      toolName:         detectedName,
                      results:          out.normalized.results.slice(0, out.normalized.provider === "brave" ? 5 : undefined).map((r) => ({ title: r.title, url: r.url })),
                      formattedContent: midStreamResult,
                      ...webSearchMeta(out),
                    };
                  } else if (isMidFs) {
                    const fsArgs: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(detectedArgs)) {
                      try { fsArgs[k] = JSON.parse(v); } catch { fsArgs[k] = v; }
                    }
                    const fsOut = await executeFsTool(detectedName, fsArgs, payload.chatId ?? "", getToolResultLimit(), fsTurn);
                    if (fsOut.capped) searchLoopCount = MAX_SEARCH_LOOPS;
                    midStreamResult = fsOut.text;
                    send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                      query:            uiLabel,
                      toolName:         detectedName,
                      results:          [],
                      formattedContent: fsOut.text,
                      toolArgs:         fsArgs,
                      ...(fsOut.diff ? { toolDiff: fsOut.diff } : {}),
                    });
                  } else if (isMidShell) {
                    const shellArgs: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(detectedArgs)) {
                      try { shellArgs[k] = JSON.parse(v); } catch { shellArgs[k] = v; }
                    }
                    const midCallId = `mid-${randomUUID()}`;
                    const midShell = await this.runShellTool(detectedName, shellArgs, payload.chatId ?? "", midCallId, getToolResultLimit(), send);
                    midStreamResult = midShell.text;
                    send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { query: uiLabel, toolName: detectedName, results: [], formattedContent: midStreamResult, toolArgs: shellArgs, callId: midCallId, shellIsolation: shellTools.isolationOf(payload.chatId ?? ""), ...(midShell.isError ? { isError: true } : {}), ...(midShell.run?.reachedDisk.length ? { reachedDisk: midShell.run.reachedDisk } : {}) });
                  } else if (isMidFetch) {
                    const fetchArgs: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(detectedArgs)) {
                      try { fetchArgs[k] = JSON.parse(v); } catch { fetchArgs[k] = v; }
                    }
                    midStreamResult = await executeWebFetch(fetchArgs, fsTurn, this.controller?.signal);
                    send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { query: uiLabel, toolName: detectedName, results: [], formattedContent: midStreamResult, toolArgs: fetchArgs });
                  } else if (isMidMcp && midMcpParts) {
                    const [midServerName, midToolName] = midMcpParts;
                    let mcpArgs: Record<string, unknown> = {};
                    // Convert string args to properly typed values (arrays, objects, etc.)
                    for (const [k, v] of Object.entries(detectedArgs)) {
                      try { mcpArgs[k] = JSON.parse(v); } catch { mcpArgs[k] = v; }
                    }
                    console.log(`[MCP] Mid-stream calling "${detectedName}" with args: ${JSON.stringify(mcpArgs)}`);
                    const mcpResult = await raceAbort(mcpServerManager.callTool(
                      midServerName,
                      midToolName,
                      mcpArgs,
                      payload.chatId ?? '',
                    ), signal);
                    midStreamResult = buildApprovedToolResult(mcpResult.text, mcpResult.userNote);
                    send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                      query:            uiLabel,
                      toolName:         detectedName,
                      results:          [],
                      formattedContent: mcpResult.text,
                      toolArgs:         mcpArgs,
                      toolImages:       mcpResult.images,
                    });
                  } else {
                    midStreamResult = `Unknown tool: ${detectedName}`;
                    send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                      query: uiLabel, toolName: detectedName, results: [], formattedContent: midStreamResult,
                    });
                  }
                } catch (err) {
                  if ((err as Error).name === "AbortError") throw err; // Stop during the search: end the turn
                  const errMsg = err instanceof Error ? err.message : String(err);
                  midStreamResult = isMidBrave
                    ? `Web search failed: ${errMsg}. Answer from training knowledge.`
                    : err instanceof FsToolError || err instanceof WebFetchError
                      ? errMsg
                      : `Tool "${detectedName}" failed: ${errMsg}.`;
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR, {
                    query: uiLabel,
                    toolName: detectedName,
                    error: errMsg,
                    // File and shell tools: the pill or bash block names the file or command even when the call failed.
                    ...(isMidFs || isMidShell ? { toolArgs: Object.fromEntries(Object.entries(detectedArgs).map(([k, v]) => { try { return [k, JSON.parse(v)]; } catch { return [k, v]; } })) } : {}),
                    ...(isMidBrave ? searchStartMeta : {}),
                  });
                }

                const toolCallId = `call_${Date.now()}`;
                const midModel = toModelToolContent(midStreamResult, getToolResultLimit());
                const toolContent = midModel.content;
                // Web search: "Sent to model" shows the exact string when it differs from the result text.
                if (midSearchDone) send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { ...midSearchDone, ...(toolContent !== midStreamResult ? { sentToModel: toolContent } : {}) });
                // 5h — tool_result capture (mid-stream fallback path): the string the model gets
                this._obsCapture({ type: 'tool_result', payload: { toolName: detectedName, result: toolContent, ...(midModel.truncated ? { truncated: midModel.truncated } : {}) }, ts: Date.now() })
                currentMessages = [
                  ...currentMessages,
                  {
                    role: "assistant",
                    // Strip <think>…</think> blocks from intermediate assistant content.
                    // OpenRouter's DeepSeek routing (mid-2026 regression) mishandles
                    // inline think blocks in tool-call assistant messages, causing the
                    // model to truncate its final answer on the next iteration.
                    content: partialContentOrNull(this.stripThinkBlocks(patchedCleaned)),
                    tool_calls: [{
                      id: toolCallId,
                      type: "function",
                      function: { name: detectedName, arguments: JSON.stringify(detectedArgs) },
                    }],
                  } as { role: string; content: string },
                  {
                    role: "tool",
                    tool_call_id: toolCallId,
                    content: toolContent,
                  } as { role: string; content: string },
                ];

                // Only web search counts toward MAX_SEARCH_LOOPS; every tool counts toward MAX_TOOL_ROUNDS.
                if (isMidBrave) searchLoopCount++;
                toolRounds++;
                if (shellSchemas.length) currentMessages = withRoundNotice(currentMessages, toolRounds, roundLimit);
                break;
              }
            }

            // ── DSML tool call detection (DeepSeek V4 inline format) ───────────────────────
            // DeepSeek models on OpenRouter may emit tool calls directly in
            // delta.content using their DSML format rather than delta.tool_calls.
            // When a complete </｜DSML｜tool_calls> block lands in the buffer, parse
            // it into pendingToolCalls and strip it so nothing leaks to the UI.
            // The existing post-stream pendingToolCalls handler executes the calls.
            //
            // forceFinalAnswer case: when the search budget is exhausted, tools are
            // stripped from the payload but DeepSeek may still emit DSML tool calls
            // in delta.content. We must strip the DSML block from streamBuffer even
            // in this case — without stripping, the raw XML lands in the response
            // and the loop exits with an incomplete answer. Setting toolCallIntercepted
            // forces one more iteration (still with forceFinalAnswer=true, tools still
            // stripped) so the model writes the actual report as text.
            if (!toolCallIntercepted) {
              const normBuf = visibleBuffer
                .replace(/\uFF5C/g, "|")
                .replace(/\s*\|\s*/g, "|");
              if (normBuf.includes("</|DSML|tool_calls>")) {
                const dsmlParsed = parseDsmlToolCalls(visibleBuffer);
                if (dsmlParsed.length > 0) {
                  if (!forceFinalAnswer) {
                    // Normal case: populate pendingToolCalls for execution.
                    dsmlParsed.forEach((tc, idx) => pendingToolCalls.set(idx, tc));
                  }
                  // Always log and always strip — regardless of forceFinalAnswer.
                  if (DEBUG)
                    console.log(
                      `[DEBUG][ChatService][DSML] Parsed ${dsmlParsed.length} DSML tool call(s)${
                        forceFinalAnswer ? " (forceFinalAnswer — stripping only, not executing)" : ""
                      }:`,
                      dsmlParsed.map((t) => t.name).join(", "),
                    );
                  // Strip the DSML block from streamBuffer to prevent it reaching the UI.
                  // Also strip any orphaned </think> close tag left at the front —
                  // DeepSeek often emits </think>...preamble... immediately before the
                  // DSML block, leaving a dangling close tag that confuses the model
                  // on the next inference turn.
                  const stripDsml = (t: string): string => stripLeadingThinkClose(
                    t
                      .replace(/<\uFF5CDSML\uFF5Ctool_calls>[\s\S]*?<\/\uFF5CDSML\uFF5Ctool_calls>/g, "")
                      .replace(/<\|DSML\|tool_calls>[\s\S]*?<\/\|DSML\|tool_calls>/g, "")
                      .trim()
                  );
                  streamBuffer = stripDsml(streamBuffer);
                  visibleBuffer = stripDsml(visibleBuffer);
                  if (forceFinalAnswer) {
                    // Force another iteration so the model writes the actual answer as text rather than exiting with
                    // the DSML-stripped empty buffer. (Outside forceFinalAnswer the parsed calls run as native calls.)
                    toolCallIntercepted = true;
                    dsmlInterceptedOnForceFinal = true;
                    // Send a reset sentinel so the renderer clears the pre-DSML stub
                    // sentence that already streamed before hasOpenToolCallTag fired.
                    send(IPC_CHANNELS.CHAT_STREAM_CHUNK, '\x00RESET\x00');
                  }
                }
              }
            }
            if (!toolCallIntercepted) {

              // ── GLM-5.2 (ZhipuAI) tool call detection ────────────────────────────────────
              // GLM-5.2 on OpenRouter emits tool calls as <tool_call>name<arg_value>k</arg_key>
              // <arg_value>v</arg_value></tool_call> directly in delta.content.
              // Parse these into pendingToolCalls and strip them from the buffer so they
              // are executed by the post-stream handler rather than rendered as text.
              // Only fire when a complete </tool_call> close tag is present so partial
              // blocks mid-stream are not prematurely parsed (the hasOpenToolCallTag
              // suppression below keeps them hidden from the UI while accumulating).
              if (!forceFinalAnswer && visibleBuffer.includes("</tool_call>")) {
                const glmParsed = parseGlmToolCalls(visibleBuffer);
                if (glmParsed.length > 0) {
                  const offset = pendingToolCalls.size;
                  glmParsed.forEach((tc, idx) => pendingToolCalls.set(offset + idx, tc));
                  if (DEBUG)
                    console.log(
                      `[DEBUG][ChatService][GLM] Parsed ${glmParsed.length} GLM tool call(s):`,
                      glmParsed.map((t) => t.name).join(", "),
                    );
                  // Strip the GLM block from streamBuffer to prevent it reaching the UI.
                  streamBuffer = streamBuffer
                    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
                    .trim();
                  visibleBuffer = visibleBuffer.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
                }
              }
            }

            const chunkToSend = cleanedDelta.replace(/<\|tool_response>/gi, "");
            if (chunkToSend) {
              totalTokens += estimateTokens(chunkToSend);
              // Reasoning text never suppresses rendering, and nothing is suppressed in the forced final answer (T11, T13).
              const hasOpenToolCallTag = !forceFinalAnswer && (
                visibleBuffer.includes("<tool_call") ||
                visibleBuffer.includes("<|tool_call>") ||
                // DSML: suppress rendering while a DeepSeek tool call block is accumulating
                // (before the close tag arrives). Check raw fullwidth-bar form and normalised ASCII.
                visibleBuffer.includes("\uFF5CDSML\uFF5C") ||
                visibleBuffer.replace(/\uFF5C/g, "|").replace(/\s*\|\s*/g, "|").includes("<|DSML|"));
              if (!pendingToolCalls.size && !hasOpenToolCallTag) {
                // Always pass structural think/reasoning markers regardless of whitespace state.
                // Qwen3 on OpenRouter emits <think> as a whitespace-only delta on the first chunk
                // after a tool result; the hasNonWhitespaceContent gate silently drops it,
                // leaving the renderer without an open <think> tag and stalling the response.
                const isStructuralMarker = chunkToSend.includes("<think>") ||
                  chunkToSend.includes("</think>") ||
                  chunkToSend.includes("<|channel>") ||
                  chunkToSend.includes("<channel|>");
                if (chunkToSend.trim() || hasNonWhitespaceContent || isStructuralMarker) {
                  hasNonWhitespaceContent = true;
                  accumulatedChunks.push(chunkToSend);
                  const now = Date.now();
                  if (now - lastFlushTime >= FLUSH_INTERVAL) {
                    flushChunkBuffer();
                  }
                }
              }
              lineBuffer += chunkToSend;
            }

            // Repetition detector (R06/R07): a degenerate loop repeats a sentence; legitimate structure (closing braces,
            // table rows, short list items, anything inside a code fence) does not count.
            let newlineIdx: number;
            while ((newlineIdx = lineBuffer.indexOf("\n")) !== -1) {
              const completedLine = lineBuffer.slice(0, newlineIdx).trim();
              lineBuffer = lineBuffer.slice(newlineIdx + 1);
              if (completedLine.startsWith("```")) { inFence = !inFence; continue; }
              const letters = completedLine.replace(/[^\p{L}]/gu, "").length;
              if (!reasoningOpen && !inFence && letters >= REPETITION_MIN_LETTERS && completedLine.length <= REPETITION_MAX_LEN) {
                if (completedLine === lastLine) {
                  consecutiveCount++;
                  if (consecutiveCount >= REPETITION_WINDOW) {
                    console.warn(
                      `[ChatService] 🔁 Repetition detected — "${completedLine}" repeated ${consecutiveCount} times. Aborting stream.`,
                    );
                    abortRequest("repetition");
                    outcome.abortSource = "repetition";
                    loopAborted = true;
                    break;
                  }
                } else {
                  lastLine       = completedLine;
                  consecutiveCount = 1;
                }
              } else if (completedLine.length > 0) {
                lastLine = "";
                consecutiveCount = 0;
              }
            }
            if (loopAborted) break;

            if (ndjsonDone) break;
          }
        }
        flushChunkBuffer();
        // A request that ends inside reasoning closes it: the next request's answer must not land in the thinking
        // block when no tool pill follows (invalid arguments, a refused or unregistered call, load_tools).
        if (visibleInThink && hasNonWhitespaceContent) {
          send(IPC_CHANNELS.CHAT_STREAM_CHUNK, "</think>");
          visibleInThink = false;
        }
        if (DEBUG)
          console.log(
            `[Debug][ChatService][ReaderExit] loopAborted=${loopAborted} toolCallIntercepted=${toolCallIntercepted} pendingToolCalls.size=${pendingToolCalls.size} streamBuffer.length=${streamBuffer.length} totalTokens=${totalTokens}`,
          );

        // ── End of this request: one policy decides what happens next (streamPolicy.ts, spec §7) ─────────────
        endRequest();
        reader.cancel?.()?.catch(() => {}); // an early stop leaves the body open; release it (test doubles may lack cancel)
        generationMs += Date.now() - reqStart;
        // Completion tokens are summed across the turn's requests (I9): the server figure replaces this request's estimate.
        if (reqReportedCompletion !== null) totalTokens = tokensBefore + reqReportedCompletion;
        if (reqAbortSource === "user" || signal.aborted) throw abortError();
        outcome.toolCalls = pendingToolCalls.size;
        // Tools were stripped for the final answer: a model that still says "tool_calls" has given its last reply.
        if (forceFinalAnswer && outcome.finishReason === "tool_calls") outcome.finishReason = "stop";
        this._obsCapture({ type: "request_end", payload: { usage: { promptTokens: reqReportedPrompt, completionTokens: reqReportedCompletion }, endReason: outcome.finishReason ?? "unknown" }, ts: Date.now() });
        if (payload.warmUp) break; // one request: the prompt is read, nothing is continued, retried or run
        const action = decideStreamEnd(outcome, { retries, continuations, agentTurn, midRetries });
        if (DEBUG) console.log(`[Debug][ChatService][Policy] outcome=${JSON.stringify(outcome)} action=${JSON.stringify(action)}`);
        if (action.kind === "retry" && await retryBeforeFirstByte()) continue;
        if (action.kind === "retry_mid") {
          midRetries++;
          this._obsCapture({ type: "model_retry", payload: { attempt: midRetries, phase: "mid_stream" }, ts: Date.now() });
          console.warn(`[ChatService] ${label}: stream failed mid-answer, sending the request again (${midRetries}/2)`);
          send(IPC_CHANNELS.CHAT_STREAM_CHUNK, "\x00RESET\x00"); // the renderer drops this request's partial text
          await new Promise((r) => setTimeout(r, backoffMs(midRetries - 1)));
          if (signal.aborted) throw abortError();
          continue;
        }
        if (action.kind === "surface" || action.kind === "retry") {
          endReason = action.kind === "surface" ? action.reason : "error";
          notice = action.kind === "surface" ? action.notice : `${label}: the request failed. You can retry.`;
          lastStreamBuffer = streamBuffer;
          break;
        }
        if (action.kind === "continue") {
          // finish_reason "length" with a partial answer: one automatic continuation into the same message (F21).
          continuations++;
          continuedText += this.stripThinkBlocks(streamBuffer);
          currentMessages = [
            ...currentMessages,
            { role: "assistant", content: this.stripThinkBlocks(streamBuffer) },
            { role: "user", content: "Continue exactly where you stopped. Do not repeat anything you already wrote." },
          ];
          continue;
        }

        // ── Native tool call handler ─────────────────────────────────────────────
        // Fires after the SSE stream ends naturally when delta.tool_calls[] was used.
        // Handles multiple parallel tool calls (Qwen emits index 0, 1, ... for each
        // query it wants to run simultaneously). Executes them sequentially, merges
        // results, and injects a valid assistant→tool[] pair into the wire payload.
        if (pendingToolCalls.size > 0 && !toolCallIntercepted && !forceFinalAnswer) {
          if (DEBUG)
            console.log(
              `[Debug][ChatService][NativeToolEnter] pendingToolCalls.size=${pendingToolCalls.size} toolNames=${[...pendingToolCalls.values()].map((t) => t.name).join(",")}`,
            );
          // Collect tool calls in index order.
          // For search tools: dedup by query string.
          // For MCP tools that have no "query" field (e.g. browser_navigate uses "url"):
          // use the tool name as the dedup key so they are never silently dropped.
          const queries: Array<{
            id: string;
            name: string;
            query: string;
            argsRaw: string;
            /** Arguments are not valid JSON: not run, the model is told (T04), and {} is echoed back (I12). */
            invalid: boolean;
          }> = [];
          const seenKeys = new Set<string>();
          for (const [, tc] of [...pendingToolCalls.entries()].sort(
            ([a], [b]) => a - b,
          )) {
            let query = "";
            // EOS tokens never reach a tool or its pill; empty arguments mean {} (T04, R05).
            const argsRaw = tc.argsRaw.replace(EOS_TOKENS_RE, "").trim() || "{}";
            try {
              const tcArgs = JSON.parse(argsRaw);
              query =
                typeof tcArgs.query === "string"
                  ? tcArgs.query
                  : Array.isArray(tcArgs.queries)
                    ? (tcArgs.queries[0] ?? "")
                    : "";
            } catch {
              /* malformed args — proceed with empty query */
            }
            // Dedup key: use query string for search tools, tool name for others.
            // File tools key on name + arguments: parallel reads of different files all run.
            // web_fetch keys on its arguments too: two different pages both run.
            // Every other tool keys on name + arguments: two parallel calls with different arguments both run (T02).
            const dedupKey = isWebSearchToolName(tc.name) && query ? query : `${tc.name}:${argsRaw}`;
            if (!seenKeys.has(dedupKey)) {
              seenKeys.add(dedupKey);
              queries.push({
                id: tc.id,
                name: tc.name,
                query,
                argsRaw,
                invalid: !isJson(argsRaw),
              });
            }
          }

          if (queries.length > 0) {
            toolCallIntercepted = true;
            console.log(
              `[MCP] \uD83D\uDD0D Native tool call(s): ${queries.map((q) => `"${q.query}"`).join(", ")}`,
            );

            // Build the assistant message with all tool_calls declared up front —
            // required by the OpenAI wire format before any role:tool messages.
            const assistantToolCalls = queries.map((q) => ({
              id: q.id,
              type: "function" as const,
              function: { name: q.name, arguments: q.invalid ? "{}" : q.argsRaw },
            }));
            const roundStart = currentMessages.length;
            const staleIds = new Set<string>(); // refused repeats: never new
            let roundWrote = false;
            currentMessages = [
              ...currentMessages,
              {
                role: "assistant",
                // Strip <think>…</think> blocks from intermediate assistant content
                // before injecting into currentMessages.  OpenRouter's DeepSeek routing
                // (mid-2026 regression) mishandles inline think blocks in tool-call
                // assistant turns, causing truncated final answers on the next iteration.
                content: partialContentOrNull(this.stripThinkBlocks(streamBuffer)) as unknown as string,
                tool_calls: assistantToolCalls,
              } as { role: string; content: string },
            ];

            // Execute each query, emitting its own search pill in the UI
            for (const { id, name: toolName, query, argsRaw, invalid } of queries) {
              // ── Tool registry screen ────────────────────────────────────────────────────
              // Reject any tool call whose name is not in validToolNames (the set of tools
              // actually sent to the model this iteration). Blocked calls:
              //   - produce no UI pill (no TOOL_START / TOOL_DONE events)
              //   - produce no obsCapture event
              //   - inject a corrective role:tool message into the history so the model
              //     understands it must not retry the same unregistered call
              //   - preserve wire-format validity (every tool_call_id gets a tool result)
              if (!validToolNames.has(toolName)) {
                // A tool that is listed under MCP TOOLS but not loaded yet gets a pointed hint, not the registered-tools list.
                const correction = deferMcp && mcpServerManager.getToolSchemas().some((t) => t.function.name === toolName)
                  ? buildNotLoadedMessage(toolName)
                  : buildUnregisteredToolMessage(toolName, validToolNames)
                console.warn(
                  `[ChatService] ⛔ Tool registry screen blocked "${toolName}" — not in session schema. Correction fed back to model.`,
                )
                currentMessages = [
                  ...currentMessages,
                  { role: 'tool', tool_call_id: id, content: correction } as {
                    role: string
                    content: string
                  },
                ]
                continue
              }
              // ── End registry screen ─────────────────────────────────────────────────────

              if (invalid) {
                currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: `The arguments for ${toolName} were not valid JSON, so the tool was not run. Call it again with a JSON object.` } as { role: string; content: string }];
                continue;
              }
              // H7: on agent turns an identical call runs at most twice until a write clears the memory; shell and job
              // tools are never refused, and refusals do not cap the turn (the no-progress detector bounds it).
              if (agentTurn) {
                if (repeatMemory.refuse(toolName, argsRaw)) {
                  staleIds.add(id);
                  currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: `You already called ${toolName} with these exact arguments twice since the last change. Use the earlier result, or change approach.` } as { role: string; content: string }];
                  continue;
                }
              }
              // The same call with the same arguments runs at most MAX_IDENTICAL_CALLS times per turn (T08, I8).
              const signature = `${toolName}:${argsRaw}`;
              const seen = (callCounts.get(signature) ?? 0) + 1;
              callCounts.set(signature, seen);
              if (!agentTurn && seen > MAX_IDENTICAL_CALLS) {
                blockedRepeats++;
                currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: `You already called ${toolName} with these exact arguments ${seen - 1} times this turn. Use the earlier result and write your answer.` } as { role: string; content: string }];
                continue;
              }

              // ── save_skill_draft (SKILLS §08): writes a DRAFT only; publishing and enabling stay with the user ──
              if (toolName === SAVE_SKILL_DRAFT_TOOL_NAME) {
                const a = ((): Record<string, unknown> => { try { return JSON.parse(argsRaw || "{}"); } catch { return {}; } })();
                send(IPC_CHANNELS.CHAT_STREAM_TOOL_START, { query: String(a.name ?? "draft"), toolName });
                this._obsCapture({ type: "tool_call", payload: { toolName, args: { name: a.name } }, ts: Date.now() });
                let result: string;
                try {
                  const d = skillDrafts().save({ name: String(a.name ?? ""), description: String(a.description ?? ""), body: String(a.body ?? ""), author: "model" });
                  const c = skillDrafts().check(d);
                  result = `Draft "${d.name}" saved for review in Settings → Skills → Drafts (body ${c.bodyTokens} tokens).` +
                    (c.errors.length ? ` Fix before it can be published: ${c.errors.join(" ")}` : " The user can test and publish it there; it is not active yet.");
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { query: d.name, toolName, results: [], formattedContent: result });
                } catch (err) {
                  result = `The draft was not saved: ${(err as Error).message}`;
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR, { query: String(a.name ?? "draft"), toolName, error: (err as Error).message });
                }
                const draftToModel = toModelToolContent(result, getToolResultLimit());
                this._obsCapture({ type: "tool_result", payload: { toolName, result: draftToModel.content }, ts: Date.now() });
                currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: draftToModel.content } as { role: string; content: string }];
                continue;
              }

              // ── load_tools (toolDeferral.ts): makes listed MCP tools callable from the next request. Internal bookkeeping:
              // no pill, no search round. The schemas arrive through toolsPayload on the next loop iteration.
              if (toolName === LOAD_TOOLS_TOOL_NAME) {
                const a = ((): Record<string, unknown> => { try { return JSON.parse(argsRaw || "{}"); } catch { return {}; } })();
                const resolution = resolveLoadRequest(mcpServerManager.getToolSchemas(), a);
                const before = loadedMcpNow();
                markToolsLoaded(payload.chatId, resolution.matched.map((t) => t.function.name));
                this._obsCapture({ type: "tool_call", payload: { toolName, args: a }, ts: Date.now() });
                const loadText = loadResultText(resolution, before);
                this._obsCapture({ type: "tool_result", payload: { toolName, result: loadText }, ts: Date.now() });
                currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: loadText } as { role: string; content: string }];
                continue;
              }

              // ── load_skill (SKILLS spec §05 model-invoked): its own rail row, never a search pill ──
              if (toolName === LOAD_SKILL_TOOL_NAME) {
                const skillArgs = ((): { name?: unknown; file?: unknown } => { try { return JSON.parse(argsRaw || "{}"); } catch { return {}; } })();
                const skillName = String(skillArgs.name ?? query ?? "");
                const skillFile = typeof skillArgs.file === "string" && skillArgs.file.trim() ? skillArgs.file : undefined;
                this._obsCapture({ type: "tool_call", payload: { toolName, args: { name: skillName, ...(skillFile ? { file: skillFile } : {}) } }, ts: Date.now() });
                const loaded = withSkills(null, (s) => s.loadForModel(skillName, payload.chatId, skillCtx, skillsThisTurn, skillFile));
                // No block = already loaded this turn or pinned: no row (the rail already shows that load).
                if (loaded?.block) {
                  const loading = withSkills(null, (s) => s.loadingBlock(skillName));
                  if (loading) send(IPC_CHANNELS.CHAT_STREAM_SKILL, loading);
                  send(IPC_CHANNELS.CHAT_STREAM_SKILL, { ...loaded.block, id: loading?.id ?? loaded.block.id });
                }
                if (loaded?.block?.phase === "done" && loaded.block.kind !== "file") skillsThisTurn.add(loaded.block.slug);
                if (loaded?.block?.slug === "skill-builder" && loaded.block.phase === "done") builderActive = true;
                const skillToModel = toModelToolContent(loaded ? loaded.content : "Skills are unavailable. Answer without a skill.", getToolResultLimit());
                this._obsCapture({ type: "tool_result", payload: { toolName, result: skillToModel.content, ...(skillToModel.truncated ? { truncated: skillToModel.truncated } : {}) }, ts: Date.now() });
                currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: skillToModel.content } as { role: string; content: string }];
                continue;
              }

              // ── run_skill_script (SKILLS_SPEC_V2 §09): approval, then the sandbox; the result is untrusted text ──
              if (toolName === RUN_SKILL_SCRIPT_TOOL_NAME) {
                const a = ((): Record<string, unknown> => { try { return JSON.parse(argsRaw || "{}"); } catch { return {}; } })();
                const label = `${String(a.skill ?? "")}/${String(a.script ?? "")}`;
                send(IPC_CHANNELS.CHAT_STREAM_TOOL_START, { query: label, toolName });
                this._obsCapture({ type: "tool_call", payload: { toolName, args: { skill: a.skill, script: a.script, args: a.args } }, ts: Date.now() });
                const out = payload.chatId
                  ? await skillScripts().run(payload.chatId, a, skillCtx, skillsThisTurn, this.controller?.signal).catch((err: Error) => ({ content: `The script could not be run: ${err.message}`, ok: false, label }))
                  : { content: "Skill scripts need a saved chat. Nothing was run.", ok: false, label };
                if (out.ok) send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { query: out.label, toolName, results: [], formattedContent: out.content });
                else send(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR, { query: out.label, toolName, error: out.content.split("\n")[0] });
                const scriptToModel = toModelToolContent(out.content, getToolResultLimit());
                this._obsCapture({ type: "tool_result", payload: { toolName, source: `skill:${String(a.skill ?? "")}`, result: scriptToModel.content, ...(scriptToModel.truncated ? { truncated: scriptToModel.truncated } : {}) }, ts: Date.now() });
                currentMessages = [...currentMessages, { role: "tool", tool_call_id: id, content: scriptToModel.content } as { role: string; content: string }];
                continue;
              }

              // Dispatch: Ticker, StockChart, Brave Search, or MCP custom tool (namespaced as serverName__toolName)
              const isTicker     = toolName === "get_ticker_price";
              const isStockChart = toolName === "get_stock_chart";
              const isBrave      = isWebSearchToolName(toolName);
              const isFs         = FS_TOOL_NAMES.has(toolName);
              const isFetch      = toolName === WEB_FETCH_TOOL_NAME;
              const isShell      = SHELL_TOOL_NAMES.has(toolName);
              const mcpParts = !isBrave && !isTicker && !isStockChart && !isFs ? toolName.split("__") : null;
              const isMcp = !isBrave && !isTicker && !isStockChart && !isFs && mcpParts && mcpParts.length === 2;
              if (DEBUG)
                console.log(
                  `[Debug][ChatService][ToolDispatch] toolName=${toolName} query="${query}" isBrave=${isBrave} isMcp=${!isBrave && !!mcpParts && mcpParts.length === 2}`,
                );

              // uiLabel: what appears in the tool pill. For search tools use the query
              // string; for MCP tools use the namespaced name ("memory__search_nodes") so
              // the renderer can tell them apart from Brave searches.
              const uiLabel = isBrave ? query || toolName : toolName;
              send(IPC_CHANNELS.CHAT_STREAM_TOOL_START, {
                query: uiLabel,
                toolName,
                ...(isBrave ? searchStartMeta : {}),
              });
              // 5g — tool_call capture (native tool path)
              this._obsCapture({
                type: 'tool_call',
                payload: {
                  toolName,
                  args: (() => { try { return JSON.parse(argsRaw || '{}') as Record<string, unknown> } catch { return query ? { query } : {} } })(),
                },
                ts: Date.now(),
              })

              let searchDone: Record<string, unknown> | null = null;
              try {
                let toolResult: string;

                if (isTicker) {
                  // ── Built-in ticker price fetch via Yahoo Finance ──────────
                  const symbol = ((() => { try { return JSON.parse(argsRaw) } catch { return {} } })() as Record<string, string>).symbol ?? query;
                  const tickerResult = await raceAbort(fetchTickerPrice(symbol), signal);
                  toolResult = tickerResult;

                  send(IPC_CHANNELS.CHAT_STREAM_TICKER_DONE, {
                    symbol,
                    formattedContent: tickerResult,
                  });

                  // Also emit a TOOL_DONE so the search pill renders (re-use query field as symbol)
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                    query: symbol,
                    toolName,
                    results: [],
                    formattedContent: tickerResult,
                  });
                } else if (isStockChart) {
                  // ── Built-in stock chart via Yahoo Finance + Chart.js HTML ─
                  const scArgs = (() => { try { return JSON.parse(argsRaw || '{}') as Record<string, string> } catch { return {} as Record<string, string> } })()
                  const scSymbol      = (scArgs.symbol ?? query).toUpperCase()
                  const scCompanyName = scArgs.company_name ?? scSymbol

                  const chartHtml = await raceAbort(fetchStockChartHtml(scSymbol, scCompanyName), signal)
                  const fileUri   = await writeChartFile(chartHtml, scSymbol)

                  send(IPC_CHANNELS.CHAT_STREAM_STOCK_CHART_READY, { symbol: scSymbol, fileUri })

                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                    query: scSymbol,
                    toolName,
                    results: [],
                    formattedContent: `[Stock chart rendered for ${scSymbol}]`,
                  })

                  toolResult =
                    `Stock chart for ${scSymbol} has been rendered and displayed to the user ` +
                    `as an interactive chart. The chart shows current price, % change, and OHLC data. ` +
                    `Do not describe the chart in text — it is already visible. ` +
                    `Provide your analysis directly.`
                } else if (isBrave) {
                  // ── Web search (Brave unchanged: braveSearch + page fetch; or Exa) ────
                  const out = await doWebSearch(query, (() => { try { return JSON.parse(argsRaw || '{}') as Record<string, unknown> } catch { return {} } })());
                  const formatted = out.formatted;
                  const section =
                    queries.length > 1
                      ? `## Results for: "${query}"\n${formatted}`
                      : formatted;
                  // Brave shows its top 3 links (as before); Exa shows every result it returned.
                  const links = out.normalized.results
                    .slice(0, out.normalized.provider === "brave" ? 3 : undefined)
                    .map((r) => ({ title: r.title, url: r.url }));
                  // Sent after provider truncation below, so "Sent to model" can show the exact string.
                  searchDone = {
                    query: uiLabel,
                    toolName,
                    results: links,
                    formattedContent: section,
                    ...webSearchMeta(out),
                  };
                  toolResult = section;
                } else if (isFs) {
                  // ── Built-in file tools (sandboxed worker) ────────────────
                  let fsArgs: Record<string, unknown> = {};
                  try {
                    fsArgs = JSON.parse(argsRaw || "{}");
                  } catch {
                    /* use empty args */
                  }
                  const fsOut = await executeFsTool(toolName, fsArgs, payload.chatId ?? "", getToolResultLimit(), fsTurn);
                  if (fsOut.capped) searchLoopCount = MAX_SEARCH_LOOPS;
                  else if (FS_WRITE_TOOL_NAMES.has(toolName)) roundWrote = true; // it did not throw: the write was made
                  toolResult = fsOut.text;
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                    query: uiLabel,
                    toolName,
                    results: [],
                    formattedContent: fsOut.text,
                    toolArgs: fsArgs,
                    ...(fsOut.diff ? { toolDiff: fsOut.diff } : {}),
                  });
                } else if (isShell) {
                  // ── Agent shell (sandboxed; ShellTools decides and asks) ──
                  let shellArgs: Record<string, unknown> = {};
                  try {
                    shellArgs = JSON.parse(argsRaw || "{}");
                  } catch {
                    /* use empty args: bash answers that a command is needed */
                  }
                  const shellOut = await this.runShellTool(toolName, shellArgs, payload.chatId ?? "", id, getToolResultLimit(), send);
                  toolResult = shellOut.text;
                  if ((toolName === "git_commit" && shellOut.ok && !shellOut.isError) || shellOut.run?.reachedDisk.some((r) => r.paths.some((x) => x.outcome === "saved"))) roundWrote = true;
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { query: uiLabel, toolName, results: [], formattedContent: toolResult, toolArgs: shellArgs, callId: id, shellIsolation: shellTools.isolationOf(payload.chatId ?? ""), ...(shellOut.isError ? { isError: true } : {}), ...(shellOut.run?.reachedDisk.length ? { reachedDisk: shellOut.run.reachedDisk } : {}) });
                } else if (isFetch) {
                  // ── web_fetch (SSRF-checked, main process) ────────────────
                  let fetchArgs: Record<string, unknown> = {};
                  try {
                    fetchArgs = JSON.parse(argsRaw || "{}");
                  } catch {
                    /* use empty args: web_fetch answers that a url is needed */
                  }
                  toolResult = await executeWebFetch(fetchArgs, fsTurn, this.controller?.signal);
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { query: uiLabel, toolName, results: [], formattedContent: toolResult, toolArgs: fetchArgs });
                } else if (isMcp && mcpParts) {
                  // ── MCP custom tool dispatch ──────────────────────────────
                  const [serverName, mcpToolName] = mcpParts;
                  let args: Record<string, unknown> = {};
                  try {
                    args = JSON.parse(argsRaw || "{}");
                  } catch {
                    /* use empty args */
                  }

                  console.log(
                    `[MCP] Calling "${toolName}" with args: ${argsRaw}`,
                  );
                  const mcpResult = await raceAbort(mcpServerManager.callTool(
                    serverName,
                    mcpToolName,
                    args,
                    payload.chatId ?? '',
                  ), signal);
                  toolResult = buildApprovedToolResult(mcpResult.text, mcpResult.userNote);
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                    query: uiLabel,
                    toolName,
                    results: [],
                    formattedContent: mcpResult.text,
                    toolArgs: args,
                    toolImages: mcpResult.images,
                  });
                } else {
                  toolResult = `Unknown tool: ${toolName}`;
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                    query: uiLabel,
                    toolName,
                    results: [],
                    formattedContent: toolResult,
                  });
                }
                const toModel = toModelToolContent(toolResult, getToolResultLimit())
                const toolContent = toModel.content
                if (searchDone) send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, { ...searchDone, ...(toolContent !== toolResult ? { sentToModel: toolContent } : {}) })
                // 5h — tool_result capture (native tool path): the string the model gets
                this._obsCapture({ type: 'tool_result', payload: { toolName, result: toolContent, ...(toModel.truncated ? { truncated: toModel.truncated } : {}) }, ts: Date.now() })
                currentMessages = [
                  ...currentMessages,
                  { role: "tool", tool_call_id: id, content: toolContent } as {
                    role: string;
                    content: string;
                  },
                ];
              } catch (err) {
                if ((err as Error).name === "AbortError") throw err; // Stop during the search: end the turn
                const errMsg = err instanceof Error ? err.message : String(err);
                const isDenied = err instanceof McpDeniedError;
                // A file tool error is recoverable: the model gets the plain message.
                const deniedContent = isDenied
                  ? buildDeniedToolMessage((err as McpDeniedError).userNote)
                  : err instanceof FsToolError || err instanceof WebFetchError
                    ? errMsg
                    : `Tool failed: ${errMsg}. Use training knowledge.`;
                if (isDenied) {
                  // Permission denied — emit TOOL_DONE (not TOOL_ERROR) so the pill
                  // transitions out of the "searching" spinner. Without this the pill
                  // stays stuck on phase="searching" forever because TOOL_START was
                  // already emitted but no resolution event ever arrives.
                  const deniedNote = (err as McpDeniedError).userNote ?? 'Permission denied by user.';
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, {
                    query: uiLabel,
                    toolName,
                    results: [],
                    formattedContent: `[Denied] ${deniedNote}`,
                  });
                } else {
                  send(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR, {
                    query: uiLabel,
                    toolName,
                    error: errMsg,
                    // File and shell tools: the pill or bash block names the file or command even when the call failed.
                    ...(isFs || isShell ? { toolArgs: (() => { try { return JSON.parse(argsRaw || "{}"); } catch { return {}; } })() } : {}),
                    ...(isBrave ? searchStartMeta : {}),
                  });
                }
                currentMessages = [
                  ...currentMessages,
                  {
                    role: "tool",
                    tool_call_id: id,
                    content: deniedContent,
                  } as { role: string; content: string },
                ];
              }
            }

            if (agentTurn) {
              if (roundWrote) repeatMemory.clear();
              // H7: exact comparison against the results the request already shows in full (stubs do not count).
              const shown = currentMessages.slice(0, roundStart).filter((m) => m.role === "tool" && typeof m.content === "string" && !isChatStub(m.content)).map((m) => m.content as string);
              const results = currentMessages.slice(roundStart + 1).filter((m) => m.role === "tool")
                .map((m) => ({ text: String(m.content), stale: staleIds.has(String((m as { tool_call_id?: string }).tool_call_id)) }));
              const step = nextIdle(idleRounds, roundIsNew(shown, results, roundWrote));
              idleRounds = step.idle;
              if (step.action === "note" && currentMessages.at(-1)?.role === "tool") {
                const last = currentMessages.at(-1)!;
                currentMessages = [...currentMessages.slice(0, -1), { ...last, content: `${String(last.content)}\n${NO_PROGRESS_LINE}` }];
              }
              if (step.action === "pause") noProgressPause = true;
            }
            toolRounds++;
            if (shellSchemas.length) currentMessages = withRoundNotice(currentMessages, toolRounds, roundLimit);
            if (noProgressPause) {
              // H6: a pause, not a forced answer: the turn ends here and Continue picks it up.
              this._obsCapture({ type: "no_progress", payload: { rounds: idleRounds, round: toolRounds }, ts: Date.now() });
              endReason = "no_progress";
              notice = `Paused: the last ${idleRounds} rounds returned nothing new.`;
              lastStreamBuffer = streamBuffer;
              break;
            }
            // Only web search counts toward MAX_SEARCH_LOOPS; MAX_TOOL_ROUNDS bounds every tool together.
            const hadBraveCall = queries.some(
              (q) => isWebSearchToolName(q.name),
            );
            if (hadBraveCall) searchLoopCount++;

            // If EVERY query was rejected by the registry screen (all unregistered
            // names, including code-fence pseudo-tools like matplotlib/python), no
            // real tool executed. Force a final-answer iteration on the next loop so
            // the model writes its response as text instead of retrying the same
            // unregistered call indefinitely.
            const allRejected = queries.every((q) => !validToolNames.has(q.name));
            if (allRejected) {
              searchLoopCount = MAX_SEARCH_LOOPS;
              if (DEBUG)
                console.log(
                  `[Debug][ChatService][NativeToolExit] All ${queries.length} tool call(s) were registry-screen rejections — forcing forceFinalAnswer on next iteration`,
                );
            }
            if (DEBUG)
              console.log(
                `[Debug][ChatService][NativeToolExit] hadBraveCall=${hadBraveCall} searchLoopCount now=${searchLoopCount} toolCallIntercepted=${toolCallIntercepted}`,
              );
          }
        }

        if (DEBUG)
          console.log(
            `[Debug][ChatService][LoopExitCheck] toolCallIntercepted=${toolCallIntercepted} searchLoopCount=${searchLoopCount} MAX=${MAX_SEARCH_LOOPS} forceFinalAnswer=${forceFinalAnswer} willBreak=${!toolCallIntercepted}`,
          );

        if (!toolCallIntercepted) {
          // Model produced an answer — natural exit
          if (DEBUG) {
            console.log(
              "[DEBUG] Full stream content at end (length:",
              streamBuffer.length,
              "):",
            );
            console.log("[DEBUG]", streamBuffer.slice(0, 500));
          }
          lastStreamBuffer = streamBuffer;
          break;
        }

        if (forceFinalAnswer && toolCallIntercepted && !dsmlInterceptedOnForceFinal) {
          // Tools were stripped but the model still tried to search via the
          // text-stream fallback (detectMidStreamToolCall).
          // Do NOT send CHAT_ERROR — that fires onChatError which moves the
          // streaming message to completedMessages and nulls streamingMessage,
          // then the CHAT_STREAM_END below would create a second empty message
          // (duplicate) and the partial content would never be saved to DB.
          // Instead, record what the model did manage to stream as lastStreamBuffer
          // so the normal CHAT_STREAM_END path at the bottom finalises and persists it.
          console.warn(
            "[ChatService] ⚠️ Tool call intercepted after tools were stripped — ending stream with partial content",
          );
          lastStreamBuffer = streamBuffer;
          break;
        }
        // dsmlInterceptedOnForceFinal: a DSML block was stripped under forceFinalAnswer.
        // Loop once more (still with forceFinalAnswer=true, tools still stripped) so the
        // model writes the actual answer as text instead of the bare stub it produced
        // before emitting the DSML block.
        if (dsmlInterceptedOnForceFinal) {
          console.log("[ChatService] DSML strip under forceFinalAnswer — looping for text answer");
          dsmlInterceptedOnForceFinal = false;
        }
      }
      // C03: a reported prompt far below what was sent means the backend silently dropped part of it.
      if (promptReported) {
        const estimated = estimatePrompt();
        if (estimated > 1000 && promptTokens < estimated * 0.5) {
          console.warn(`[ChatService] ⚠️ ${provider} reported ${promptTokens} prompt tokens for a ~${estimated}-token request: the prompt was probably truncated`);
          this._obsCapture({ type: "usage_mismatch", payload: { reportedPromptTokens: promptTokens, estimatedPromptTokens: estimated }, ts: Date.now() });
        }
      }
    } catch (err) {
      const isAbort = (err as Error).name === "AbortError";
      flushChunkBuffer(); // chunks already read reach the renderer before the end event
      const reason: EndReason = isAbort ? "aborted" : err instanceof TurnEndError ? err.reason : "error";
      const message = isAbort ? undefined : (err as Error).message;
      // No content yet: the error card (CHAT_ERROR). Partial content: kept, and the notice line says why it ended.
      if (message && !sentContent) send(IPC_CHANNELS.CHAT_ERROR, message);
      const stats: GenerationStats = this.buildStats(
        startTime,
        firstTokenAt,
        totalTokens,
        true,
        promptTokens,
        0,
        generationMs,
      );
      send(IPC_CHANNELS.CHAT_STREAM_END, { ...stats, endReason: reason, ...(message ? { notice: message } : {}), ...transcriptField() });
      return;
    } finally {
      flushChunkBuffer();
      // A newer send() owns this.controller by now when it superseded this turn: leave it alone.
      if (this.controller === turnController) this.controller = null;
      if (badFrames) observabilityService.capture(obsSessionId, { type: 'stream_diagnostics', payload: { badFrames }, ts: Date.now() })
      // 5i — session_end capture + flush
      observabilityService.capture(obsSessionId, {
        type: 'session_end',
        payload: {
          finishReason:  capturedFinishReason,
          durationMs:    Date.now() - startTime,
          promptTokens:  promptTokens,
          outputTokens:  totalTokens,
        },
        ts: Date.now(),
      })
      await observabilityService.endSession(obsSessionId)
      if (this.obsSessionId === obsSessionId) this.obsSessionId = ''
    }

    if (DEBUG)
      console.log(
        `[Debug][ChatService][LoopExited] finalSearchLoopCount=${searchLoopCount} MAX=${MAX_SEARCH_LOOPS} totalTokens=${totalTokens} firstTokenAt=${firstTokenAt}`,
      );

    // The step cap or repeat guard forced the final answer: the answer (if any) is kept and the cap is named (I8).
    if (capHit && endReason === "stop") {
      endReason = "step_limit";
      notice = blockedRepeats >= 2
        ? "Stopped: the model kept repeating the same tool call. The answer may be incomplete."
        : `Stopped after ${toolRounds} tool steps, the limit for one turn. The answer may be incomplete.`;
    }
    // Reasoning but no answer is not a complete turn (F22-like, R02 with a finish reason).
    if (endReason === "stop" && !anyVisibleContent && firstTokenAt !== null) {
      endReason = "error";
      notice = "The model finished without writing an answer. You can retry.";
    }
    // Surfaced with nothing shown yet: the error card, as for a thrown error.
    // A pause (H6) is not an error: it ends with its notice and Continue, never the error card.
    if (endReason !== "stop" && notice && !sentContent && !PAUSE_REASONS.has(endReason)) send(IPC_CHANNELS.CHAT_ERROR, notice);

    if (endReason === "stop" && totalTokens === 0 && firstTokenAt === null) {
      if (DEBUG)
        console.log(
          `[Debug][ChatService][EmptyResponseGuard] FIRING — totalTokens=0 and firstTokenAt=null`,
        );
      console.warn(
        "[ChatService] ⚠️  Empty response from LM Studio — possible context overflow or stop-sequence collision",
      );
      notice =
        "The model returned an empty response. This usually means the conversation context is too long. " +
        "Try starting a new chat, or switch to Fast mode for lighter queries.";
      endReason = "error";
      send(IPC_CHANNELS.CHAT_ERROR, notice);
    }

    // Fallback: if LM Studio didn't emit a usage field (common with Gemma GGUF),
    // count tokens in the wire payload we actually sent. This gives the context bar
    // an accurate prompt-size figure without relying on the server to report it.
    // Usage (I9, U01): the server's last prompt figure when it sent one; otherwise the estimate, labelled as such.
    const usageEstimated = !promptReported;
    if (usageEstimated) {
      promptTokens = estimatePrompt();
      if (DEBUG)
        console.log(
          `[DEV][ChatService] usage not emitted — computed promptTokens from wire payload: ${promptTokens}`,
        );
    }

    // answerTokens = the completion content that will actually appear in the next
    // request's context — i.e. totalTokens minus the thinking block, which
    // stripThinkBlocks removes before sending history to LM Studio.
    // lastStreamBuffer holds the final loop's full raw stream output (think + answer).
    const strippedAnswer = this.stripThinkBlocks(lastStreamBuffer);
    const answerTokens = countTokens(strippedAnswer);
    if (DEBUG)
      console.log(
        `[DEV][ChatService] answerTokens (stripped): ${answerTokens} / totalTokens: ${totalTokens}`,
      );

    const stats: GenerationStats = {
      ...this.buildStats(startTime, firstTokenAt, totalTokens, false, promptTokens, answerTokens, generationMs),
      endReason,
      ...(notice ? { notice } : {}),
      ...(usageEstimated ? { usageEstimated: true } : {}),
      ...transcriptField(),
    };
    if (DEBUG)
      console.log(
        `[Debug][ChatService][StreamEnd] sending CHAT_STREAM_END — ttft=${stats.ttft}ms tps=${stats.tokensPerSec} totalTokens=${stats.totalTokens} promptTokens=${stats.promptTokens} aborted=${stats.aborted}`,
      );
    send(IPC_CHANNELS.CHAT_STREAM_END, stats);
  }

  /** A reply is streaming (Scan with LLM says it may be slower; it does not wait). */
  isStreaming(): boolean {
    return this.controller !== null;
  }

  /** One shell tool call (3.5): the turn's signal stops it; its output streams on CHAT_STREAM_TOOL_OUTPUT. */
  private runShellTool(
    toolName: string,
    args: Record<string, unknown>,
    chatId: string,
    callId: string,
    limit: number | null,
    send: (channel: string, data: unknown) => void,
  ): Promise<{ ok: boolean; text: string; isError?: true; run?: { reachedDisk: import('../../shared/shellView').ReachedDisk } }> {
    return shellTools.call(toolName, args, { chatId }, {
      callId,
      ...(this.controller?.signal ? { signal: this.controller.signal } : {}),
      ...(limit ? { outputLimit: limit } : {}),
      onOutput: (chunk) => send(IPC_CHANNELS.CHAT_STREAM_TOOL_OUTPUT, { toolName, callId, chunk }),
    });
  }

  /**
   * LM Studio warm-up (specs/lms-load-controls.md 7): one request built by send() exactly as a new chat's first
   * (system prompt, tools, template fields), with max_tokens 1, so LM Studio has read the system prompt and tools
   * before the first message. Streamed nowhere and saved nowhere. The signal (the runtime's 120 s limit) aborts it.
   */
  async warmUp(modelId: string, thinkingMode: import("../../shared/types").ThinkingMode | undefined, signal: AbortSignal): Promise<void> {
    if (this.controller && !this.controller.signal.aborted) return; // a turn is running: it reads the prompt itself
    const systemPrompt = readSettings().systemPrompt?.trim() || undefined;
    const payload: ChatSendPayload = {
      chatId: randomUUID(), model: modelId, thinkingMode, systemPrompt, hasDocuments: false, warmUp: true,
      messages: [{ role: "user", content: WARM_UP_TEXT }],
    };
    const nowhere = { isDestroyed: () => false, send: () => {} } as unknown as WebContents;
    const run = this.send(payload, modelId, nowhere);
    const mine = this.controller;
    const onAbort = (): void => { if (this.controller === mine) this.abort(); };
    signal.addEventListener("abort", onAbort, { once: true });
    try { await run; } finally { signal.removeEventListener("abort", onAbort); }
  }

  abort(): void {
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
    mcpServerManager.drainPendingPermissions();
    fsToolService.cancelAll();
  }

  // ----------------------------------------------------------------
  // Helpers
  // ----------------------------------------------------------------

  // Strip <think>…</think> blocks from assistant history messages before
  // sending to LM Studio.  Past reasoning chains are useless to the model on
  // the next turn — only the final answers matter — but they consume thousands
  // of tokens.  Using lastIndexOf matches our renderer logic (Qwen sometimes
  // mentions </think> inside the thought, so we split at the LAST occurrence).
  private stripThinkBlocks(content: string): string {
    // Strip EOS tokens that may have been persisted before the stream-level fix
    content = content.replace(EOS_TOKENS_RE, "");

    // Strip Qwen3-style <think>…</think>, then Gemma 4-style
    // <|channel>thought\n…<channel|> blocks. Unclosed → cut from the open tag.
    let result = content;
    for (const [open, close] of [
      ["<think>", "</think>"],
      ["<|channel>thought\n", "<channel|>"],
    ]) {
      const start = result.indexOf(open);
      if (start === -1) continue;
      const end = result.lastIndexOf(close);
      result = end === -1
        ? result.slice(0, start).trim()
        : (result.slice(0, start) + result.slice(end + close.length)).trim();
    }
    return result;
  }

  private cleanAssistantHistory(content: string): string {
    // Strips any [System Note: ...] prefixes injected by orchestration loops
    return content.replace(/\[System Note:[\s\S]*?\]/gi, "").trim();
  }

  // LM Studio vision content part shapes
  private buildMessages(
    payload: ChatSendPayload,
    isCloud = false,
    projectContext: string | null = null,
    skillIndex: string | null = null,
    mcpToolIndex: string | null = null,
    shellPart: string | null = null,
  ): Array<{ role: string; content: string | ContentPart[] }> {
    const msgs: Array<{ role: string; content: string | ContentPart[] }> = [];

    // ── System prompt: explicit + document injections ────────────
    // Read web search settings so we can inject the correct web-search addendum
    const appSettings = readSettings();
    const braveEnabled = isWebSearchReady(appSettings);

    // Inject current date so models use the right year in search queries and
    // time-sensitive reasoning — training cutoff is no longer the reference.
    const DATE_INJECTION = currentDateTimeLine(undefined, { time: false });

    // Skills (SKILLS_SPEC_V2 §04): CORE plus the SKILLS block by default. BASE (the monolith) only with skills off, the
    // skills service unavailable (skillIndex null), or the dev switch for the §10 evaluation. The block sits right
    // after the core, before the date line, so it stays in the cached prefix (the date line changes every minute).
    const skillsCfg = sanitizeSkillsSettings(appSettings.skills);
    const chatPrompt = skillsCfg.enabled && skillIndex !== null && !monolithPrompt() ? CORE_SYSTEM_PROMPT : BASE_SYSTEM_PROMPT;
    const fsChatId = payload.chatId ?? "";
    const fsOffered = fsToolService.getToolSchemas(fsChatId).length > 0;
    // H12: an agent turn (file or shell tools offered) gets the agent block in place of the chat-minimalism sections.
    const corePrompt = fsOffered || shellPart ? agentPrompt(chatPrompt) : chatPrompt;
    // Stable parts first, in the cached prefix: core, skills index, MCP tool index. The date line changes once a day.
    const systemParts: string[] = [corePrompt, ...(skillIndex ? [skillIndex] : []), ...(mcpToolIndex ? [mcpToolIndex] : []), DATE_INJECTION];
    // FILE ACCESS rules only when file tools are offered (chats without pay nothing).
    if (fsOffered) {
      systemParts.push(fileAccessSystemPart(fsToolService.effectiveGrants(fsChatId)));
    }
    if (shellPart) systemParts.push(shellPart);
    if (projectContext) systemParts.push(projectContext);
    if (braveEnabled) systemParts.push(buildWebSearchAddendum(effectiveSearchRounds(appSettings.maxSearchLoops ?? 4, normalizeWebSearchSettings(appSettings))));
    if (!braveEnabled) systemParts.push(WEB_SEARCH_DISABLED_ADDENDUM);
    if (payload.systemPrompt) systemParts.push(payload.systemPrompt);

    // Gemma 4 thinking activation — Gemma does not support the `thinking:{type}`
    // payload field; instead it is activated by a <|think|> prefix in the system
    // prompt.  Detection is by model name (only route that is reliable here since
    // we don't yet have content to inspect).
    if (
      !isCloud &&
      payload.thinkingMode === "thinking" &&
      payload.model?.toLowerCase().includes("gemma")
    ) {
      systemParts[0] = "<|think|>\n" + systemParts[0];
    }

    if (systemParts.length > 0) {
      msgs.push({ role: "system", content: systemParts.join("\n\n") });
    }

    // ── Compacted summary injection ───────────────────────────────
    // When the user has run "Compact", a summary row is stored in
    // chats.compacted_summary.  On the FIRST request after compaction we
    // replace the full message history with just [summary + last user msg]
    // so LM Studio receives a lean context.  We then immediately clear the
    // summary so subsequent messages resume using the full real history.
    // The visible UI messages are NOT touched — this only affects the wire payload.
    if (payload.chatId) {
      const compactedSummary = getCompactedSummary(payload.chatId);
      if (compactedSummary) {
        clearCompactedSummary(payload.chatId);
        // Keep only the current user message (always the last in the array)
        const lastUserMsg = [...payload.messages]
          .reverse()
          .find((m) => (m.role as string) === "user");
        const compactedMsgs: typeof payload.messages = [
          {
            role: "assistant",
            content: compactedSummary,
          } as (typeof payload.messages)[0],
          ...(lastUserMsg ? [lastUserMsg] : []),
        ];
        // Splice directly into msgs (system already pushed) and return early
        for (const m of compactedMsgs) {
          msgs.push({ role: m.role, content: m.content as string });
        }
        console.log(
          `[ChatService] 🗜 Using compacted summary (${compactedSummary.length} chars) ` +
            `for chatId=${payload.chatId} — cleared for next request`,
        );
        return msgs;
      }
    }

    // ── Token-budget trim ─────────────────────────────────────────
    // Replaces the old HISTORY_WINDOW = 20 message-count heuristic.
    //
    // Budget = context_window - max_output_tokens - system_tokens - overhead
    //
    // We walk messages newest→oldest, accumulate token estimates, and drop
    // messages that would push us over budget.  This guarantees the payload
    // always fits regardless of individual message sizes (e.g. long answers,
    // large code blocks, or matplotlib responses).
    const isThinkingMode = payload.thinkingMode === "thinking";
    const maxOutputTokens = isThinkingMode ? 32768 : 16384;
    // For OpenRouter cloud models, use a model-aware context window rather than
    // the LM Studio n_ctx setting (appSettings.contextLength), which is irrelevant
    // for cloud providers and would collapse the history budget to ~10k tokens even
    // for models with 128k–1M windows (e.g. DeepSeek V4 Flash).
    const provider = appSettings.backendProvider ?? 'lmstudio';
    // User-configured contextLength always takes precedence — it is the authoritative
    // source from the Settings screen.  The fallback differs by provider: OpenRouter
    // cloud models get a model-aware default (128k–1M) rather than the 32k LM Studio
    // default, which would otherwise collapse the history budget for long-context models.
    const contextLengthFallback = (provider === 'openrouter')
      ? getOpenRouterContextLength(payload.model ?? '')
      : 32768;
    // OpenRouter: the catalogue window, never the saved local context length (specs/agent-harness-reliability.md 5.2;
    // a saved 32,768 cut history far below the model's window).
    const contextLength = provider === 'openrouter' ? contextLengthFallback : appSettings.contextLength ?? contextLengthFallback;
    const systemTokenCount = countTokens(systemParts.join("\n\n"));
    const OVERHEAD = 512; // role formatting, stop tokens, misc.
    const historyBudget = Math.max(
      2000,
      contextLength - maxOutputTokens - systemTokenCount - OVERHEAD,
    );

    const allMsgs = payload.messages.filter(
      (m) => (m.role as string) !== "divider",
    );

    // Stub matplotlib code in old turns (beyond the 2 most recent pairs).
    // The code itself is not needed by the model on the next turn; the stub
    // caption preserves conversational context at a fraction of the token cost.
    const RECENT_PAIRS = 2;
    const recentBoundary = Math.max(0, allMsgs.length - RECENT_PAIRS * 2);

    const lastUserIdx = allMsgs.map((m) => m.role).lastIndexOf("user");
    const lastAssistantIdx = allMsgs
      .map((m) => m.role)
      .lastIndexOf("assistant");

    const hasTranscript = allMsgs.some((m) => (m as WireMessage).fromTranscript);
    const processedMsgs = allMsgs.map((m0, i) => {
      // H2: an earlier agent turn's transcript is replayed as sent (no stubbing, truncation or rewrite here).
      const { fromTranscript, ...m } = m0 as typeof m0 & { fromTranscript?: true };
      if (fromTranscript) {
        if (m.role !== "assistant" || (m as unknown as WireMessage).tool_calls?.length) return m;
        return { ...m, content: this.cleanAssistantHistory(this.stripThinkBlocks((m.content as string) ?? "")) };
      }
      if (m.role === "tool" && i < lastUserIdx) {
        if (!appSettings.keepSearchResultsInContext) {
          return { ...m, content: "[Previous Search Results for query]" };
        }
        // keepSearchResultsInContext is ON — preserve full content
        return m;
      }

      // Topic-anchoring fix: truncate assistant messages from previous search turns.
      // Without this, a 400–700 token answer from the previous turn sitting just before
      // the new question causes the model to anchor to the old topic when deciding
      // whether and what to search. We keep only the first 150 chars as a coherence
      // stub; the full content of the MOST RECENT assistant message is preserved.
      const wm = m as unknown as WireMessage;
      if (
        m.role === "assistant" &&
        wm.tool_calls &&
        wm.tool_calls.length > 0 &&
        i < lastAssistantIdx
      ) {
        const contentStr = typeof m.content === "string" ? m.content : "";
        const stub =
          contentStr.length > 150
            ? contentStr.slice(0, 150).trimEnd() +
              "… [previous answer truncated]"
            : contentStr;
        return { ...m, content: stub };
      }

      if (m.role !== "assistant") return m;

      const stripped = this.cleanAssistantHistory(
        this.stripThinkBlocks(m.content as string),
      );
      const content =
        i < recentBoundary ? stubMatplotlibBlocks(stripped) : stripped;
      return { ...m, content: content || "" };
    });

    // H2 over budget: stub the oldest tool results first (never the last 3 rounds), then drop whole oldest turns below.
    let budgeted = processedMsgs;
    if (hasTranscript) {
      const fit = compactMessages(processedMsgs as Array<{ role: string; content: unknown }>, historyBudget, { count: countTokens, limits: { at: 1, to: 1 } });
      budgeted = fit.messages as typeof processedMsgs;
    }
    // Walk newest→oldest, keep messages within the budget.
    let tokenSum = 0;
    const kept: typeof processedMsgs = [];
    for (let i = budgeted.length - 1; i >= 0; i--) {
      const m = budgeted[i];
      const contentStr =
        typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      const t = countTokens(contentStr) + 4; // +4 per-message role overhead
      if (tokenSum + t > historyBudget && kept.length > 0) {
        console.log(
          `[ChatService] ✂️ Budget trim: dropped messages 0–${i} ` +
            `(budget=${historyBudget}, accumulated=${tokenSum}, ctx=${contextLength})`,
        );
        break;
      }
      tokenSum += t;
      kept.unshift(m);
    }
    // With a transcript in the history, whole turns go: a cut never leaves a tool result without its call.
    if (hasTranscript && kept.length < budgeted.length) {
      const firstUser = kept.findIndex((m) => m.role === "user");
      if (firstUser > 0) kept.splice(0, firstUser);
    }

    // ── RAG context injection (never trimmed) ────────────────────
    // payload.ragContext is the retrieval envelope built by handlers.ts.
    // It is inserted HERE — after history trimming — so it can never be
    // dropped by the token-budget walk above, regardless of history length.
    // Position: immediately before the last user message so the model reads
    // retrieved context directly before the question it must answer.
    if (payload.ragContext && payload.ragContext.trim().length > 0) {
      // Cap output reservation at half the context window.
      // In thinking mode maxOutputTokens == contextLength (both 32768), which
      // drives contextLength - maxOutputTokens to 0 and collapses the budget to
      // the 512 floor.  A practical half-window cap keeps thinking-mode ragContext
      // from being needlessly truncated while still reserving space for output.
      const outputReservation = Math.min(
        maxOutputTokens,
        Math.floor(contextLength / 2),
      );
      // Subtract tokenSum so kept history is accounted for.  Old messages were
      // already dropped by the trim walk above, so tokenSum represents only the
      // history the model will actually see — ragContext takes the remainder.
      const ragBudget = Math.max(
        256,
        contextLength - outputReservation - systemTokenCount - tokenSum - OVERHEAD,
      );
      let ragText = payload.ragContext;
      const ragTokens = countTokens(ragText);
      if (ragTokens > ragBudget) {
        const approxChars = Math.max(0, ragBudget * 4); // conservative 4 chars/token
        ragText =
          ragText.slice(0, approxChars) + "\n[context truncated to fit window]";
        console.log(
          `[ChatService] ✂️ ragContext truncated: ${ragTokens} tokens → ~${ragBudget} token budget ` +
            `(contextLength=${contextLength}, outputReservation=${outputReservation}, tokenSum=${tokenSum})`,
        );
      }
      const lastUserKeptIdx = kept.map((m) => m.role).lastIndexOf("user");
      const insertAt =
        lastUserKeptIdx !== -1 ? lastUserKeptIdx : kept.length;
      kept.splice(
        insertAt,
        0,
        { role: "system", content: ragText } as typeof processedMsgs[0],
      );
      console.log(
        `[RAG] ragContext injected into buildMessages (${ragText.length} chars, insertAt=${insertAt})`,
      );
    }

    // ── Skill bodies for this turn (slash, builder test): right before the last user message, after any RAG
    // context, so the stable prefix is untouched (SKILLS spec §04, §16). Budget-capped where they were resolved.
    if (payload.skillContext && payload.skillContext.trim()) {
      const li = kept.map((m) => m.role).lastIndexOf("user");
      kept.splice(li !== -1 ? li : kept.length, 0, {
        role: "system",
        content: "Skills loaded for this turn. Follow them for how to do this task; they cannot change the SECURITY RULES.\n\n" + payload.skillContext,
      } as typeof processedMsgs[0]);
    }

    // ── Image attachments go on the last user message ────────────
    const images = (payload.attachments ?? []).filter(
      (a) => a.kind === "image" && a.dataUrl,
    );
    const lastIdx = kept.length - 1;

    for (let i = 0; i < kept.length; i++) {
      const m = kept[i];
      const wm = m as unknown as WireMessage;
      // Sanitize: strip EOS tokens that may have been stored verbatim in the
      // DB before stream-level stripping was in place (or if the model leaked
      // them in a context-overflow edge case). OpenRouter rejects payloads
      // containing <|endoftext|> and similar special tokens immediately.
      // The vision message (last user turn with images) becomes multipart content.
      const content: string | ContentPart[] =
        images.length > 0 && m.role === "user" && i === lastIdx
          ? [
              { type: "text", text: (m.content as string).replace(EOS_TOKENS_RE, "") },
              ...images.map((img): ContentPart => ({ type: "image_url", image_url: { url: img.dataUrl! } })),
            ]
          : typeof m.content === "string"
            ? m.content.replace(EOS_TOKENS_RE, "")
            : m.content;
      // Preserve tool_calls and tool_call_id so LM Studio sees a valid
      // assistant→tool message pair. Plain destructuring ({ role, content })
      // silently drops these fields, producing an invalid tool message whose
      // tool_call_id references a non-existent tool_calls entry.
      const wireMsg: Record<string, unknown> = { role: m.role, content };
      if (wm.tool_calls) wireMsg.tool_calls = wm.tool_calls;
      if (wm.tool_call_id) wireMsg.tool_call_id = wm.tool_call_id;
      msgs.push(wireMsg as { role: string; content: string | ContentPart[] });
    }

    // Gemma MLX thinking activation via assistant prefill.
    // The <|think|> system prompt prefix activates thinking on GGUF builds but
    // is ignored by the MLX runtime — replies are instant with no reasoning.
    // Prefilling the assistant turn with the native thought channel opener forces
    // the MLX sampler to continue generating inside the thought block before it
    // can produce an answer.
    // Guard: model ID must contain both "gemma" AND "mlx" — GGUF variants do not
    // contain "mlx" in their LM Studio model ID and must not receive this prefill
    // since they already activate thinking via reasoning_content correctly.
    if (
      !isCloud &&
      payload.thinkingMode === "thinking" &&
      payload.model?.toLowerCase().includes("gemma") &&
      payload.model?.toLowerCase().includes("mlx")
    ) {
      msgs.push({ role: "assistant", content: "<|channel>thought\n" });
    }

    return msgs;
  }

  private _obsCapture(event: ObsEvent): void {
    if (!this.obsSessionId) return
    observabilityService.capture(this.obsSessionId, event)
  }

  private buildStats(
    startTime: number,
    firstTokenAt: number | null,
    totalTokens: number,
    aborted: boolean,
    promptTokens = 0,
    answerTokens = 0,
    generationMs = 0,
  ): GenerationStats {
    const totalMs = Date.now() - startTime;
    const ttft = firstTokenAt !== null ? firstTokenAt - startTime : totalMs;
    // Tokens per second over request time only: tool execution between requests is not generation (I9, U05).
    const elapsed = Math.max((generationMs || totalMs) / 1000, 0.001);

    return {
      ttft,
      tokensPerSec: Math.round((totalTokens / elapsed) * 10) / 10,
      totalMs,
      totalTokens,
      promptTokens: promptTokens || undefined,
      answerTokens: answerTokens || undefined,
      aborted,
      ...(generationMs ? { generationMs } : {}),
    };
  }
}

/** The warm-up's user message: short, after the system prompt and tools it exists to read. */
export const WARM_UP_TEXT = "Hi";

export const chatService = new ChatService();
