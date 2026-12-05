/**
 * SettingsStore
 *
 * Lightweight JSON persistence for user preferences that must survive
 * app restarts.  Stored in app.getPath('userData') alongside the SQLite
 * database so it is never bundled into the asar archive.
 *
 * Currently tracks:
 *   - contextLength  → n_ctx passed to `lms load` on every startup
 *
 * Designed to be synchronous (readFileSync / writeFileSync) so callers
 * don't need to await before using the value.
 */

import { app } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { DISABLED_PROVIDERS, type BackendProvider, type MultiAgentConfig } from '../../shared/types'
import type { FsAccessSettings } from '../../shared/fsAccess'
import type { AgentToolsSettings, ShellToolingSettings } from '../../shared/agentTools'
import type { ExaContentMode, ExaFreshness, ExaSearchType, ExaStartingCredit, WebSearchProvider } from '../../shared/webSearch'
import type { LmsLoadSettingsMap } from '../../shared/lmsLoad'

export interface AppSettings {
  /** Context length (n_ctx) to use when loading the model. */
  contextLength?: number
  /** LM Studio model identifier chosen by the user (e.g. "mlx-community/Qwen3.5-35B-A3B-6bit"). */
  modelId?: string
  /** Whether web search is enabled (either provider; the name predates Exa and is kept to avoid a migration). */
  braveSearchEnabled?: boolean
  /** User-entered Brave Search API key (superseded by BRAVE_SEARCH_API_KEY env var). */
  braveSearchApiKey?:  string
  /** Web search provider. Default: 'brave' (normalizeWebSearchSettings fills the Exa defaults). */
  webSearchProvider?: WebSearchProvider
  /** Exa API key. */
  exaApiKey?: string
  /** Exa search type. Default: 'auto' */
  exaSearchType?: ExaSearchType
  /** What Exa returns per result. Default: 'highlights' */
  exaContentMode?: ExaContentMode
  /** Text mode only: characters per page, 1000–10000. Default: 3000 */
  exaMaxCharacters?: number
  /** Results per Exa search, 3–10. Default: 5 */
  exaNumResults?: number
  /** contents.maxAgeHours: 'default' sends none, '24h' → 24, 'always' → 0. Ignored for lite. */
  exaFreshness?: ExaFreshness
  /** Optional starting credit for the Usage estimate (the spend itself lives in exa-usage.json). */
  exaStartingCredit?: ExaStartingCredit
  /** Maximum number of mid-stream search rounds before forcing a final answer. Default: 4. */
  maxSearchLoops?: number
  /** When true, previous tool (search result) messages are kept verbatim in context. Default: false. */
  keepSearchResultsInContext?: boolean
  /** LM Studio generation temperature (0–2). Default: 0.7 */
  temperature?: number
  /** Nucleus sampling top-p (0–1). Default: 0.95 */
  topP?: number
  /** Max output tokens for Step 2 stream body. Default: 16384 */
  maxOutputTokens?: number
  /** When true, max_tokens / num_predict is omitted from the API payload entirely. Default: false */
  unlimitedOutputTokens?: boolean
  /** H5 (specs/agent-harness-reliability.md 5.6): tool rounds per agent turn, 10..200; null = Unlimited; absent = 100. */
  agentMaxToolRounds?: number | null
  /** H5: spend cap per agent turn in USD on OpenRouter (reported cost); null or absent = no cap. */
  agentTurnBudgetUsd?: number | null
  /** H5: the one-time move of a saved multi-agent maxToolRounds of 12 (the old default) to 100 has run. */
  multiAgentRoundsMigrated?: boolean
  /** Repetition penalty (1.0–1.5). Default: 1.1 */
  repeatPenalty?: number
  /** Global system prompt prepended to every request. Default: '' */
  systemPrompt?: string
  /** When true, the model is loaded with gpu ratio max. Default: false */
  gpuOffload?: boolean
  /** LM Studio load settings per model key; absent = LM Studio default (specs/lms-load-controls.md D1, D2). */
  lmsLoadSettings?: LmsLoadSettingsMap
  /** Active inference backend. Default: 'lmstudio' */
  backendProvider?: BackendProvider
  /** NVIDIA Build API key (nvapi-…). Only used when backendProvider === 'nvidia' */
  nvidiaApiKey?: string
  /** NVIDIA Build model identifier e.g. "deepseek-ai/deepseek-v4-pro" */
  nvidiaModel?: string
  /** Ollama API key — required for Ollama Cloud, omit for local instances */
  ollamaApiKey?: string
  /** Ollama model identifier e.g. "qwen3:32b" */
  ollamaModel?: string
  /** Ollama base URL. Defaults to https://ollama.com. Use http://localhost:11434 for local. */
  ollamaBaseUrl?: string
  /** OpenRouter API key (sk-or-…). Only used when backendProvider === 'openrouter' */
  openrouterApiKey?: string
  /** OpenRouter model slug e.g. "anthropic/claude-sonnet-4" */
  openrouterModel?:  string
  /** OpenRouter reasoning effort level for extended thinking. Default: 'auto' (no reasoning param sent) */
  openrouterReasoningEffort?: string
  /** MTPLX base URL. Defaults to http://localhost:8000 — the port is user-configurable in MTPLX. */
  mtplxBaseUrl?: string
  /** Absolute path to the `mtplx` command. Optional override for when it is installed somewhere the app cannot find. */
  mtplxBinaryPath?: string
  /** MTPLX model identifier e.g. "Qwen3-30B-A3B-MLX-4bit" */
  mtplxModel?: string
  /** Model pack `mtplx serve --model` loads (a repo id from `mtplx models`). Unset = MTPLX's own default. */
  mtplxServeModel?: string
  /** When true, full session logs are captured to disk. Default: false */
  observabilityEnabled?: boolean
  /** When true, rendered charts/images are embedded in log folders. Default: false */
  includeImages?: boolean
  /** Multi-agent run log directories kept; the oldest beyond this are deleted. Default: 50 */
  multiAgentRunLogsKept?: number
  /** User-customised suggestion cards shown on the empty-chat welcome screen (1–4 strings). */
  suggestionCards?: string[]
  /**
   * When true, the cross-encoder reranker (RerankerService) re-scores the top RRF candidates
   * before budget allocation. Requires a one-time model download (~7 MB). Default: false.
   */
  rerankEnabled?: boolean
  /**
   * When true, rag_query observability events include full retrieved chunk text
   * (contentPreview + finalPassages). When false, text fields are omitted to keep
   * events lightweight. Default: false.
   */
  ragVerboseTrace?: boolean
  /** Persistent defaults for OpenRouter multi-agent runs. */
  multiAgentConfig?: MultiAgentConfig
  /** Preferred loopback port for the multi-agent sidecar (spec default 7823; busy → free port). */
  multiAgentSidecarPort?: number
  /** Built-in file system access (sanitizeFsAccessSettings fills defaults). */
  fsAccess?: FsAccessSettings
  /** Project instructions and web_fetch (sanitizeAgentToolsSettings fills defaults: both on). */
  agentTools?: AgentToolsSettings
  /** Shell Tooling (sanitizeShellToolingSettings fills defaults: off). */
  shellTooling?: ShellToolingSettings
  /**
   * MCP tool deferral (toolDeferral.ts): 'auto' (default) sends only a name index plus load_tools when the MCP schemas
   * would cost more than ~1,500 tokens; 'on' always defers; 'off' sends every schema every request (the old behaviour).
   */
  mcpToolDeferral?: 'auto' | 'on' | 'off'
  /** Agent Skills framework (sanitizeSkillsSettings fills defaults). */
  skills?: import('../../shared/skills').SkillsSettings
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'app-settings.json')
}

/**
 * Read the persisted settings file.
 * Returns an empty object if the file is missing or unreadable.
 */
export function readSettings(): AppSettings {
  try {
    const p = settingsPath()
    if (existsSync(p)) {
      return withSelectableProvider(JSON.parse(readFileSync(p, 'utf8')) as AppSettings)
    }
  } catch (err) {
    console.warn('[SettingsStore] read failed (using defaults):', err)
  }
  return {}
}

/**
 * A stored provider that is disabled (DISABLED_PROVIDERS) reads as "no provider configured", so every reader falls
 * back to FALLBACK_PROVIDER exactly as on a fresh install. Its key and model fields are left untouched.
 */
export function withSelectableProvider(s: AppSettings): AppSettings {
  if (!s.backendProvider || !DISABLED_PROVIDERS.has(s.backendProvider)) return s
  const { backendProvider: _hidden, ...rest } = s
  void _hidden
  return rest
}

/**
 * Startup migration: if the file names a disabled provider, rewrite it without one (the app then runs the fallback,
 * as when nothing is configured). Returns the provider that was migrated away from, or null.
 */
export function migrateDisabledProvider(): BackendProvider | null {
  try {
    const p = settingsPath()
    if (!existsSync(p)) return null
    const raw = JSON.parse(readFileSync(p, 'utf8')) as AppSettings
    if (!raw.backendProvider || !DISABLED_PROVIDERS.has(raw.backendProvider)) return null
    writeFileSync(p, JSON.stringify(withSelectableProvider(raw), null, 2), 'utf8')
    console.log(`[SettingsStore] Provider "${raw.backendProvider}" is not available; migrated to the default provider`)
    return raw.backendProvider
  } catch (err) {
    console.warn('[SettingsStore] provider migration skipped:', err)
    return null
  }
}

/**
 * Merge `patch` into the current settings and write to disk.
 */
export function writeSettings(patch: Partial<AppSettings>): void {
  try {
    const current = readSettings()
    const next    = { ...current, ...patch }
    writeFileSync(settingsPath(), JSON.stringify(next, null, 2), 'utf8')
    console.log('[SettingsStore] Saved:', redactSettings(next))
  } catch (err) {
    console.error('[SettingsStore] write failed:', err)
  }
}

/** Key fields shown as [redacted] (writeSettings used to print every key on each save). */
export function redactSettings(s: AppSettings): AppSettings {
  const out: Record<string, unknown> = { ...s }
  for (const k of ['braveSearchApiKey', 'exaApiKey', 'nvidiaApiKey', 'ollamaApiKey', 'openrouterApiKey'] as const) {
    if (out[k]) out[k] = '[redacted]'
  }
  return out as AppSettings
}

