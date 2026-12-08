// ============================================================
// Shared Types — single source of truth for the IPC contract
// ============================================================

import type { RunWebSearch, WorkerSearchInfo } from './webSearch'
import type { LmsLoadSettingsMap, LmsModelFormat } from './lmsLoad'

// --- Model / Daemon Status ---
export type ModelStatus =
  | 'loading'
  | 'connecting'
  | 'ready'
  /** LM Studio is reachable but the selected model has no loaded instance (specs/lms-load-controls.md 6). Not a
   *  reason for the offline overlay: sending starts the load. */
  | 'not-loaded'
  | 'offline'
  | 'error'

export interface ModelInfo {
  id: string
  object: string
  created: number
  owned_by: string
}

export interface ConnectionState {
  status:         ModelStatus
  modelInfo:      ModelInfo | null
  lastChecked:    number | null
  error:          string | null
  pollIntervalMs: number
}

// --- Daemon lifecycle ---
export type DaemonPhase =
  | 'idle'
  | 'preflight'
  | 'starting-server'
  | 'loading-model'
  | 'ready'
  | 'error'

export interface DaemonState {
  phase:  DaemonPhase
  error:  string | null
  stderr: string | null
  /** The model the app asked for (lms load) or the server reported (mtplx serve). */
  model?:   string | null
  /** The last command the app ran, e.g. "mtplx serve --port 8000 --no-stats-footer". */
  command?: string | null
  /** Recent stdout+stderr lines (ANSI stripped, capped), shown on the offline / connecting screen. */
  log?:     string[]
  /** 0..1 while an LM Studio model loads (the SDK's onProgress). */
  progress?: number | null
}

// --- Chat ---
export interface ChatMessage {
  id:        string
  role:      'user' | 'assistant' | 'system'
  content:   string
  createdAt: number
}

export interface Chat {
  id:                 string
  title:              string
  createdAt:          number
  updatedAt:          number
  systemInstructions: string | null
  starred:            boolean
  /** Locked once the chat has messages: regular and agent chats never cross over. */
  mode?:              ChatMode
}

export type ChatMode = 'single' | 'multi-agent'

/**
 * Wire message shape sent over IPC — lean, no id/timestamp overhead.
 */
export interface WireMessage {
  role:    'user' | 'assistant' | 'system' | 'tool'
  content: string
  /**
   * Pasted-text snippets of a user turn (shared/snippets.ts). Renderer → main only: CHAT_SEND folds them
   * into content as untrusted [Document: pasted-text-N.txt] blocks and removes the field before ChatService.
   */
  snippets?: string[]
  tool_call_id?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
  /**
   * Part of an earlier agent turn's transcript (specs/agent-harness-reliability.md H2), replayed as sent. Renderer →
   * main only: ChatService skips the legacy history rewrites for it and removes the field before the request.
   */
  fromTranscript?: true
}

/**
 * Message shape returned by getChatMessages — extends WireMessage with
 * serialised attachment metadata so the UI can re-render file pills when
 * loading historical conversations.
 */
export interface StoredMessage extends WireMessage {
  /** JSON-encoded MessageAttachment[] or null when no files were attached */
  attachmentsJson: string | null
  /** JSON-encoded { query, results } for web-search notifications, or null */
  toolCallJson:    string | null
  /** JSON-encoded MessageBlock[] for the v2.1 append-only block architecture, or null */
  blocksJson:      string | null
  /** JSON-encoded WireMessage[]: an agent turn's transcript (H2), or null/absent */
  transcriptJson?: string | null
}

// --- File Attachments ---

/** Sent by renderer to main to request file processing */
export interface AttachmentFilePayload {
  filePath: string
  fileName: string
  mimeType: string
  size:     number
  /** Active chat session — stored with the document so RAG retrieval can be scoped per-chat */
  chatId?:  string
}

export type AttachmentKind = 'image' | 'document'

/** Processed file ready to be included in a chat request */
export interface ProcessedAttachment {
  id:      string
  name:    string
  kind:    AttachmentKind
  /** base64 data URL for images; null for documents */
  dataUrl: string | null
  /** system-prompt text to inject for documents; null for images */
  inject:  string | null
}

// --- Web Search ---

export interface WebSearchStatus {
  phase:             'searching' | 'done' | 'error'
  query:             string
  resultCount?:      number
  results?:          Array<{ title: string; url: string }>
  formattedContent?: string   // full augmented text for wire message context
  error?:            string
}

// --- Message Blocks (v2.1.0 append-only architecture) ---

export type MessageBlock =
  | {
      id:               string
      type:             'search'
      query:            string
      /** Namespaced tool name e.g. "memory__search_nodes" or "brave_web_search".
       *  Absent on old persisted blocks — fall back to query-based detection. */
      toolName?:        string
      results?:         Array<{ title: string; url: string }>
      formattedContent?: string
      /** Arguments the model passed to the MCP tool (non-Brave only) */
      toolArgs?:        Record<string, unknown>
      /** Image outputs returned by the tool (e.g. Puppeteer screenshots) */
      toolImages?:      Array<{ mimeType: string; data: string }>
      /** Unified diff of a built-in file edit (fs_edit / fs_write); renderer only, never sent to the model */
      toolDiff?:        string
      phase:            'searching' | 'done' | 'error'
      error?:           string
      /** Web search only (optional; older blocks have none and render as before). */
      provider?:        import('./webSearch').WebSearchProvider
      mode?:            import('./webSearch').ExaSearchType
      contentMode?:     import('./webSearch').ExaContentMode
      searchTimeMs?:    number
      costDollars?:     number
      synthesis?:       { text: string; citations?: Array<{ title: string; url: string }> }
      /** The exact tool text the model got, when it differs from formattedContent (provider truncation). */
      sentToModel?:     string
      /** Agent shell (U22): the call id (Undo this command), output streamed while it runs, and its timing. */
      callId?:          string
      liveOutput?:      string
      shellIsolation?:  'vm' | 'seatbelt'
      /** v3 V2: a change the command made was refused, failed or declined (the block shows its failed state). */
      shellError?:      boolean
      /** v3 3.1: per root, what reached the user's folder (the pane's per-file list). */
      shellReachedDisk?: import('./shellView').ReachedDisk
      startedAt?:       number
      endedAt?:         number
    }
  | {
      id:      string
      type:    'thinking'
      content: string
      /** When the block opened and closed (ms). Optional: older chats have neither and show "Thought Process". */
      startedAt?: number
      endedAt?:   number
    }
  | {
      id:          string
      type:        'answer'
      content:     string
      isStreaming: boolean
    }
  | {
      id:      string
      type:    'stock_chart'
      symbol:  string
      fileUri: string          // file:// path to the self-contained HTML chart
      phase:   'loading' | 'ready' | 'error'
      error?:  string
    }
  | {
      /** Why an assistant turn ended early (the end payload's notice), shown as one line and saved with the message. */
      id:        string
      type:      'notice'
      endReason: string
      text:      string
    }
  | import('./skills').SkillBlock

export type ThinkingMode = 'thinking' | 'fast'

export type BackendProvider = 'lmstudio' | 'nvidia' | 'ollama' | 'openrouter' | 'mtplx'

/** Every provider the code has an adapter for, in display order. */
export const ALL_PROVIDERS: readonly BackendProvider[] = ['lmstudio', 'ollama', 'mtplx', 'openrouter', 'nvidia']
/**
 * The single gate for hidden providers: they are left out of every list and picker, refused as a selection, and a
 * stored selection is migrated to FALLBACK_PROVIDER. Their adapters (ChatService, Scan with LLM) stay in place.
 * To bring one back, remove it from this set.
 */
export const DISABLED_PROVIDERS: ReadonlySet<BackendProvider> = new Set<BackendProvider>(['nvidia'])
/** The providers a user can choose or see. */
export const SELECTABLE_PROVIDERS: readonly BackendProvider[] = ALL_PROVIDERS.filter((p) => !DISABLED_PROVIDERS.has(p))
/** What the app runs when no provider is configured (`backendProvider ?? 'lmstudio'` throughout). */
export const FALLBACK_PROVIDER: BackendProvider = 'lmstudio'
export const isSelectableProvider = (p: unknown): p is BackendProvider => typeof p === 'string' && SELECTABLE_PROVIDERS.includes(p as BackendProvider)
/**
 * settings:saveBackend: the provider to store from a patch. A hidden or unknown provider is rejected (undefined, so the
 * stored selection is unchanged); absent stays absent.
 */
export const providerToSave = (p: unknown): { save?: BackendProvider; rejected: boolean } =>
  p === undefined ? { rejected: false } : isSelectableProvider(p) ? { save: p, rejected: false } : { rejected: true }

// ── RAG v2 types (Phase 1) ────────────────────────────────────────────────────

/** Whether a document was stored inline (full text, small docs) or indexed (chunked + embedded). */
export type RagDocumentMode = 'inline' | 'indexed'

/** A single chunk stored in rag_chunks / chunks_fts / chunks_vec. */
export interface RagChunk {
  /** Auto-assigned INTEGER PRIMARY KEY (aligns across rag_chunks, chunks_fts, chunks_vec). */
  id:           number
  docId:        string
  chatId:       string
  docName:      string
  chunkIndex:   number
  sectionTitle: string | null
  content:      string
}

/** One passage included in a retrieval result (may be original winner or stitched neighbour). */
export interface RagPassage {
  rowid:        number
  docId:        string
  docName:      string
  chunkIndex:   number
  sectionTitle: string | null
  content:      string
  /** true when this chunk was added via ±1 stitch, not a direct retrieval winner */
  stitched:     boolean
  rrfScore?:    number
  /** Cross-encoder score assigned by the reranker (only present when rerankEnabled=true) */
  rerankScore?: number
}

/** Return type of RagRetrievalService.retrieve(). */
export interface RagRetrievalResult {
  hits:          RagPassage[]
  /** true when both lexical and vector candidate lists were empty after filtering */
  noHit:         boolean
  /** true when the embed call failed; retrieval ran on FTS5 only */
  degradedMode:  boolean
  lexicalCount:  number
  vectorCount:   number
  fusedCount:    number
  tokensUsed:    number
  /** Names of all indexed documents in this chat (used for no-hit message) */
  docNames:      string[]
  /** true when the cross-encoder reranker was applied this turn */
  rerankUsed:    boolean
  /** Wall-clock ms spent in the reranker (only present when rerankUsed=true) */
  rerankMs?:     number
  /** Full retrieval trace (only populated when captureTrace=true in retrieve() options) */
  trace?:        RagQueryTrace
}

export interface ChatSendPayload {
  messages:       WireMessage[]
  systemPrompt?:  string
  attachments?:   ProcessedAttachment[]
  /** Active chat session — used to scope RAG retrieval to this chat only */
  chatId?:        string
  /** LM Studio model identifier chosen by the frontend; falls back to DEFAULT_MODEL_ID */
  model?:         string
  /** Controls whether the model reasons before answering (Section 5 of CLAUDE.md) */
  thinkingMode?:  ThinkingMode
  /** True when the chat has RAG documents; suppresses web search Step 1 round */
  hasDocuments?:  boolean
  /**
   * RAG/inline context envelope built by handlers.ts retrieval block.
   * Carried as a first-class field so buildMessages() can insert it as an
   * untrimmed system message immediately before the last user turn — it is
   * NEVER subject to the token-budget trim that applies to conversation history.
   */
  ragContext?:    string
  /** Skill bodies loaded for this turn (slash, builder test), set by handlers.ts; injected before the last user turn. */
  skillContext?:  string
  /** Builder "Test in chat": force this unpublished draft active for the turn (SKILLS §08). */
  testSkillDraftId?: string
  /** Main process only (specs/lms-load-controls.md 7): the LM Studio warm-up request, max_tokens 1, one request,
   *  sent nowhere and saved nowhere. Never set by the renderer (chat:send drops it). */
  warmUp?: boolean
}

export interface GenerationStats {
  ttft:          number   // ms to first token
  tokensPerSec:  number   // tokens / sec
  totalMs:       number   // total wall time
  totalTokens:   number   // estimated output tokens
  promptTokens?: number   // server-reported prompt+output token count from usage field
  answerTokens?: number   // completion tokens excluding the think block (what goes into context next turn)
  aborted?:      boolean
  /** How the turn ended (specs/agent-loop-fault-harness.md §7). Absent on old payloads = a normal end. */
  endReason?:    'stop' | 'length' | 'error' | 'stall' | 'aborted' | 'step_limit' | 'no_progress' | 'spend_cap' | 'context'
  /** One line for the user when the turn did not end normally. */
  notice?:       string
  /** promptTokens is the local estimate: the backend reported no usage. */
  usageEstimated?: boolean
  /** Time spent in requests (tool execution excluded); tokensPerSec divides by this. */
  generationMs?: number
  /** Agent turns only (H2): every tool call of the turn with its real arguments and result as sent, then the final text. */
  transcript?: WireMessage[]
}

/**
 * The default model identifier used by the frontend store and the daemon startup.
 * Single source of truth shared between renderer and main process — changing this
 * string is the only edit needed to switch the default target model.
 */
export const DEFAULT_MODEL_ID = 'mlx-community/Qwen3.5-35B-A3B-6bit'

// ── RAG v2 Phase 4 — observability traces ────────────────────────────────────

/** One lexical (FTS5) candidate captured in a trace. */
export interface RagTraceLexicalEntry {
  rowid:          number
  rank:           number
  docName:        string
  chunkIndex:     number
  contentPreview: string   // first 200 chars
}

/** One vector (KNN) candidate captured in a trace. */
export interface RagTraceVectorEntry {
  rowid:          number
  distance:       number
  cosineSim:      number   // 1 − distance²/2
  docName:        string
  chunkIndex:     number
  contentPreview: string   // first 200 chars
  /** true when this candidate exceeded VEC_DISTANCE_FLOOR and was dropped before fusion */
  dropped:        boolean
}

/** One RRF-fused candidate. */
export interface RagTraceFusedEntry {
  rowid:     number
  rrfScore:  number
  inLexical: boolean
  inVector:  boolean
}

/** One cross-encoder rerank entry. */
export interface RagTraceRerankEntry {
  rowid:       number
  rerankScore: number
}

export type RagAllocationDecision =
  | 'admitted'
  | 'skipped_too_big'
  | 'not_reached'
  | 'stitched'
  | 'stitch_rejected_budget'

/** Budget allocation decision for one rowid. */
export interface RagTraceAllocationEntry {
  rowid:    number
  decision: RagAllocationDecision
  tokens:   number
}

/**
 * Full retrieval trace produced when captureTrace=true in retrieve().
 * When ragVerboseTrace is false, contentPreview / finalPassages text is omitted.
 */
export interface RagQueryTrace {
  query:              string
  sanitizedFtsQuery:  string
  chatId:             string
  timestamp:          string
  mode:               'lexical' | 'vector' | 'hybrid'
  rerankUsed:         boolean
  lexical:            RagTraceLexicalEntry[]
  vector:             RagTraceVectorEntry[]
  fused:              RagTraceFusedEntry[]
  rerank:             RagTraceRerankEntry[] | null
  rerankMs?:          number
  allocation:         RagTraceAllocationEntry[]
  /** Full decoded content of every admitted passage — only populated when ragVerboseTrace=true */
  finalPassages:      string[]
  envelopeTokens:     number
}

// --- IPC Channel Names ---
export const IPC_CHANNELS = {
  MODEL_GET_STATUS:    'model:getStatus',
  MODEL_STATUS_CHANGE: 'model:statusChange',
  MODEL_FORCE_POLL:    'model:forcePoll',

  DAEMON_GET_STATE:    'daemon:getState',
  DAEMON_STATE_CHANGE: 'daemon:stateChange',
  DAEMON_RETRY:        'daemon:retry',

  // LM Studio load controls, readiness and warm-up (specs/lms-load-controls.md).
  LMS_LOAD_STATE_GET:       'lms:getLoadState',
  LMS_LOAD_STATE_CHANGE:    'lms:loadStateChange',
  /** Start or join the one load (and its warm-up); resolves when the model is ready or the load failed. */
  LMS_ENSURE_READY:         'lms:ensureReady',
  LMS_SAVE_MODEL_SETTINGS:  'lms:saveModelSettings',
  LMS_MODEL_INFO:           'lms:modelInfo',

  // MTPLX runs its own daemon, independent of the LM Studio one. Both may be
  // reporting state to the UI at the same time, so they get separate channels.
  MTPLX_DAEMON_GET_STATE:    'mtplxDaemon:getState',
  MTPLX_DAEMON_STATE_CHANGE: 'mtplxDaemon:stateChange',
  MTPLX_DAEMON_RETRY:        'mtplxDaemon:retry',
  /** Look for a running MTPLX (or other OpenAI-compatible) server on this machine when the saved address is wrong. */
  MTPLX_FIND_SERVERS:        'mtplx:findServers',
  /** Model packs MTPLX has on disk, and which one the app starts it with. */
  MTPLX_LIST_MODELS:         'mtplx:listModels',

  CHAT_SEND:              'chat:send',
  CHAT_STREAM_CHUNK:      'chat:streamChunk',
  CHAT_STREAM_END:        'chat:streamEnd',
  CHAT_STREAM_TOOL_START: 'chat:streamToolStart',
  CHAT_STREAM_TOOL_DONE:  'chat:streamToolDone',
  /** Agent shell (specs/agent-shell-and-parity.md 3.2B Streaming): a command's output as it arrives, append-only. */
  CHAT_STREAM_TOOL_OUTPUT: 'chat:streamToolOutput',
  CHAT_STREAM_TOOL_ERROR: 'chat:streamToolError',
  CHAT_STREAM_TICKER_DONE: 'chat:streamTickerDone',
  CHAT_STREAM_STOCK_CHART_READY: 'chat:streamStockChartReady',
  CHAT_ABORT:             'chat:abort',
  CHAT_ERROR:             'chat:error',

  RAG_INGEST_FILE:     'rag:ingestFile',
  RAG_INGEST_PROGRESS: 'rag:ingestProgress',

  WEB_SEARCH:          'web:search',
  WEB_SEARCH_STATUS:   'web:searchStatus',

  FILE_PROCESS:        'file:process',

  DB_GET_CHATS:        'db:getChats',
  DB_GET_MESSAGES:     'db:getMessages',
  DB_NEW_CHAT:         'db:newChat',
  DB_DELETE_CHAT:      'db:deleteChat',
  DB_RENAME_CHAT:      'db:renameChat',
  DB_SAVE_MESSAGE:     'db:saveMessage',
  DB_STAR_CHAT:        'db:starChat',

  PYTHON_RENDER:       'python:render',

  SETTINGS_GET_MODEL:  'settings:getModelConfig',
  SETTINGS_RELOAD:     'settings:reloadModel',

  APP_IS_FIRST_LAUNCH:           'app:isFirstLaunch',
  SETTINGS_GET_AVAILABLE_MODELS: 'settings:getAvailableModels',
  APP_INITIALIZE:                'app:initialize',

  MCP_GET_SETTINGS:    'mcp:getSettings',
  MCP_SAVE_SETTINGS:   'mcp:saveSettings',
  MCP_GET_ENV_KEY_STATUS: 'mcp:getEnvKeyStatus',
  EXA_USAGE_GET:       'exaUsage:get',
  EXA_USAGE_RESET:     'exaUsage:reset',
  EXA_USAGE_SET_CREDIT: 'exaUsage:setCredit',

  PLOT_STORE:          'plot:store',

  CHAT_COMPACT:          'chat:compact',
  CHAT_COMPACT_PROGRESS: 'chat:compactProgress',

  // ── MCP Custom Servers ─────────────────────────────────────────
  MCP_LIST_CUSTOM_SERVERS:      'mcp:listCustomServers',
  MCP_SAVE_CUSTOM_SERVERS:      'mcp:saveCustomServers',
  MCP_GET_SERVER_STATUS:        'mcp:getServerStatus',
  MCP_RESTART_SERVER:           'mcp:restartServer',
  MCP_REMOVE_SERVER:            'mcp:removeServer',
  MCP_TOOL_PERMISSION_REQUEST:  'mcp:toolPermissionRequest',   // main→renderer
  MCP_TOOL_PERMISSION_RESPONSE: 'mcp:toolPermissionResponse',  // renderer→main
  MCP_TOOL_PERMISSION_EXPIRED:  'mcp:toolPermissionExpired',   // main→renderer (timed out / run ended)
  MCP_BYPASS_PERMISSIONS_CHANGED: 'mcp:bypassPermissionsChanged',
  MCP_SET_SERVER_APPROVAL_MODE:   'mcp:setServerApprovalMode',
  MCP_SERVER_STATUS_CHANGED:    'mcp:serverStatusChanged',     // main→renderer push

  // ── Observability ──────────────────────────────────────────
  OBS_GET_PREFS:      'obs:getPrefs',
  OBS_SET_PREFS:      'obs:setPrefs',
  OBS_LIST_SESSIONS:  'obs:listSessions',
  OBS_OPEN_SESSION:   'obs:openSession',
  OBS_DELETE_SESSION: 'obs:deleteSession',
  OBS_CLEAR_ALL:      'obs:clearAll',
  OBS_GET_LOGS_DIR:   'obs:getLogsDir',
  OBS_TOTAL_SIZE:          'obs:totalSize',
  OBS_CAPTURE_ARTIFACT:    'obs:captureArtifact',
  MCP_SET_TOOL_ENABLED:        'mcp:setToolEnabled',          // renderer→main

  SETTINGS_GET_BACKEND:  'settings:getBackend',
  SETTINGS_SAVE_BACKEND: 'settings:saveBackend',
  /** Persist-only save of the generation fields (sampling, system prompt, reasoning effort): never reloads or restarts. */
  SETTINGS_SAVE_GENERATION: 'settings:saveGeneration',
  APP_RESTART: 'app:restart',
  SETTINGS_GET_OLLAMA_MODELS: 'settings:getOllamaModels',
  SETTINGS_GET_MTPLX_MODELS: 'settings:getMtplxModels',
  SETTINGS_GET_OPENROUTER_MODELS: 'settings:getOpenRouterModels',
  SETTINGS_GET_OPENROUTER_STATS:  'settings:getOpenRouterStats',

  // ── Suggestion cards ───────────────────────────────────────────
  SETTINGS_GET_SUGGESTIONS:  'settings:getSuggestions',
  SETTINGS_SAVE_SUGGESTIONS: 'settings:saveSuggestions',

  // ── Per-chat system instructions ───────────────────────────────
  CHAT_GET_SYSTEM_INSTRUCTIONS: 'chat:get-system-instructions',
  CHAT_SET_SYSTEM_INSTRUCTIONS: 'chat:set-system-instructions',

  // ── RAG v2 settings ────────────────────────────────────────────
  SETTINGS_GET_RAG:  'settings:getRag',
  SETTINGS_SAVE_RAG: 'settings:saveRag',

  // ── RAG v2 diagnostics (Phase 4) ──────────────────────────────────────────────
  RAG_EXPORT_CHUNKS:    'rag:export-chunks',
  RAG_RUN_EVAL:         'rag:run-eval',
  RAG_LIST_DOCS:        'rag:list-docs',

  // ── RAG v2 diagnostics (Phase 5 — chat selector + config) ────────────────────
  RAG_LIST_DOC_CHATS:   'rag:list-doc-chats',
  RAG_GET_CONFIG:       'rag:get-config',

  // ── RAG v2 diagnostics (Phase 6 — eval file picker) ──────────────────────────
  RAG_PICK_EVAL_FILE:   'rag:pick-eval-file',

  // ── Chat PDF export ────────────────────────────────────────────
  CHAT_EXPORT_PDF:       'chat:exportPdf',
  CHAT_EXPORT_PDF_READY: 'chat:exportPdfReady',

  // ── Sandbox violations (Phase 2) ──────────────────────────────────────────────
  /** main→renderer push, credential-path denials only (see SrtBackend.subscribeToViolations) */
  SANDBOX_VIOLATION_ALERT: 'sandbox:violationAlert',
  SANDBOX_GET_STATUS: 'sandbox:getStatus',
  // Built-in file system access (specs/builtin-file-system-access.md 2.9)
  FS_GET_SETTINGS:      'fs:getSettings',
  FS_SAVE_SETTINGS:     'fs:saveSettings',
  // Agent tool settings (specs/agent-parity-part-2.md 3.1)
  AGENT_TOOLS_GET_SETTINGS:  'agentTools:getSettings',
  AGENT_TOOLS_SAVE_SETTINGS: 'agentTools:saveSettings',
  // Shell Tooling settings (specs/agent-shell-and-parity.md Phase 2)
  SHELL_GET_SETTINGS:  'shell:getSettings',
  SHELL_SAVE_SETTINGS: 'shell:saveSettings',
  /** VM readiness (3.2.3): status, a fresh check, first-enable setup and its progress lines. */
  SHELL_VM_STATUS:   'shell:vmStatus',
  SHELL_VM_CHECK:    'shell:vmCheck',
  SHELL_VM_SETUP:    'shell:vmSetup',
  SHELL_VM_PROGRESS: 'shell:vmProgress',
  SHELL_TEST_COMMAND:   'shell:testCommand',
  SHELL_CHAT_CHANGES:   'shell:chatChanges',
  SHELL_REVERT_COMMAND: 'shell:revertCommand',
  SHELL_REVERT_CHAT:    'shell:revertChat',
  SHELL_JOBS:           'shell:jobs',
  SHELL_KILL_JOB:       'shell:killJob',
  /** v3 V13: a worker shell call's structured view (main→renderer), and a run's stored views (renderer asks). */
  SHELL_CALL_VIEW:      'shell:callView',
  SHELL_CALL_VIEWS:     'shell:callViews',
  /** v3 3.8: the run's changes panel (what reached the folder, per agent) and its Commit… */
  RUN_COMMIT_PLAN:      'shell:runCommitPlan',
  RUN_COMMIT:           'shell:runCommit',
  // Agent Skills (specs/SKILLS_FRAMEWORK_SPEC.html §11)
  SKILLS_LIST:             'skills:list',
  SKILLS_GET:              'skills:get',
  SKILLS_FILES:            'skills:files',
  SKILLS_FILE_TEXT:        'skills:file-text',
  SKILLS_SET_ENABLED:      'skills:set-enabled',
  SKILLS_OVERRIDE:         'skills:override',
  SKILLS_REMOVE:           'skills:remove',
  SKILLS_RESOLVE_COMMAND:  'skills:resolve-command',
  SKILLS_CHANGED:          'skills:changed',          // main→renderer
  SKILLS_PROMPT_BREAKDOWN: 'skills:prompt-breakdown',
  SKILLS_GET_SETTINGS:     'skills:get-settings',
  SKILLS_SAVE_SETTINGS:    'skills:save-settings',
  SKILLS_SET_PINNED:       'skills:set-pinned',
  SKILLS_VERSION_STATE:    'skills:version-state',
  SKILLS_BUDGET:           'skills:budget',
  CHAT_STREAM_SKILL:       'chat:streamSkill',        // main→renderer: a whole skill block (upsert by id)
  SKILLS_IMPORT_PREVIEW:   'skills:import-preview',
  SKILLS_IMPORT_COMMIT:    'skills:import-commit',
  SKILLS_IMPORT_CANCEL:    'skills:import-cancel',
  SKILLS_CHECK_UPDATE:     'skills:check-update',
  SKILLS_SCREENER_STATUS:  'skills:screener-status',
  SKILLS_SCAN:             'skills:scan',
  SKILLS_SCAN_RESULT:      'skills:scan-result',
  SKILLS_SCAN_RAW:         'skills:scan-raw',
  SKILLS_SCAN_CANCEL:      'skills:scan-cancel',
  SKILLS_LLM_PREFLIGHT:    'skills:llm-scan-preflight',
  SKILLS_SCAN_PROGRESS:    'skills:scan-progress',     // main→renderer
  SKILLS_SCREENER_CONSENT: 'skills:screener-consent',
  SKILLS_DRAFTS:           'skills:drafts',
  SKILLS_SAVE_DRAFT:       'skills:save-draft',
  SKILLS_CHECK_DRAFT:      'skills:check-draft',
  SKILLS_DELETE_DRAFT:     'skills:delete-draft',
  SKILLS_PUBLISH_DRAFT:    'skills:publish-draft',
  SKILLS_DRAFT_FROM:       'skills:draft-from',
  SKILLS_DRAFT_RULES:      'skills:draft-rules',
  SKILLS_EXPORT:           'skills:export',
  FS_PICK_FOLDER:       'fs:pickFolder',
  FS_LIST_CHAT_GRANTS:  'fs:listChatGrants',
  FS_REVOKE_CHAT_GRANT: 'fs:revokeChatGrant',
  FS_ACCESS_REQUEST:    'fs:accessRequest',   // main→renderer
  FS_ACCESS_RESPONSE:   'fs:accessResponse',  // renderer→main
  FS_ACCESS_EXPIRED:    'fs:accessExpired',   // main→renderer (timed out / chat aborted)
  FS_RUN_CHANGES:       'fs:runChanges',      // multi-agent run: files it changed (change journal)
  FS_REVERT_RUN:        'fs:revertRun',
  FS_RUN_CHANGED:       'fs:runChanged',      // main→renderer: a run's journal changed

  // ── Sandbox violations — observability panel (Phase 3) ────────
  OBS_LIST_SANDBOX_VIOLATIONS:  'obs:listSandboxViolations',
  OBS_CLEAR_SANDBOX_VIOLATIONS: 'obs:clearSandboxViolations',
  OBS_OPEN_SANDBOX_VIOLATIONS_FILE: 'obs:openSandboxViolationsFile',
  OBS_LIST_MULTI_AGENT_EVENTS: 'obs:listMultiAgentEvents',
  OBS_CLEAR_MULTI_AGENT_EVENTS: 'obs:clearMultiAgentEvents',
  OBS_OPEN_MULTI_AGENT_EVENTS_FILE: 'obs:openMultiAgentEventsFile',
  OBS_LIST_MULTI_AGENT_RUNS:   'obs:listMultiAgentRuns',
  OBS_GET_MULTI_AGENT_RUN:     'obs:getMultiAgentRun',
  OBS_LIST_MULTI_AGENT_RUN_EVENTS: 'obs:listMultiAgentRunEvents',
  OBS_OPEN_MULTI_AGENT_RUN_FILE: 'obs:openMultiAgentRunFile',
  OBS_REVEAL_MULTI_AGENT_RUN:  'obs:revealMultiAgentRun',
  OBS_DELETE_MULTI_AGENT_RUN:  'obs:deleteMultiAgentRun',
  OBS_MULTI_AGENT_REPLAY_COMMAND: 'obs:multiAgentReplayCommand',

  // ── Multi-Agent Orchestration ──────────────────────────────────────────────
  MULTI_AGENT_START:          'multi-agent:start',
  MULTI_AGENT_HITL_RESPOND:   'multi-agent:hitl-respond',
  MULTI_AGENT_ABORT:          'multi-agent:abort',
  MULTI_AGENT_QUICK_PLAN:     'multi-agent:quick-plan',
  MULTI_AGENT_SIDECAR_STATUS: 'multi-agent:sidecar-status',
  MULTI_AGENT_GET_CONFIG: 'multi-agent:get-config',
  MULTI_AGENT_SAVE_CONFIG: 'multi-agent:save-config',
  MULTI_AGENT_EVENT:          'multi-agent:event',   // main → renderer push (AgentEvent)
  MULTI_AGENT_GET_RUN:        'multi-agent:get-run',
  MULTI_AGENT_GET_CATALOGUE:  'multi-agent:get-catalogue',
  MULTI_AGENT_WARM_UP:        'multi-agent:warm-up',
  // Spec B Phase 5: runs a sidecar restart interrupted, and step re-runs / locks.
  MULTI_AGENT_RESUMABLE:      'multi-agent:resumable',
  MULTI_AGENT_RESUME:         'multi-agent:resume',
  MULTI_AGENT_DISCARD:        'multi-agent:discard',
  MULTI_AGENT_RERUN_STEP:     'multi-agent:rerun-step',
  MULTI_AGENT_LOCK_STEP:      'multi-agent:lock-step',  // unused by UI since rectification R3; kept so old runs' locks still apply
  MULTI_AGENT_GET_EVIDENCE:   'multi-agent:get-evidence',
  MULTI_AGENT_STEER:          'multi-agent:steer',
  // Spec B 7e: a system notification when a run needs the user (renderer → main), and its click (main → renderer).
  MULTI_AGENT_NOTIFY:         'multi-agent:notify',
  MULTI_AGENT_FOCUS_RUN:      'multi-agent:focus-run',
  // Spec B 7b: the assess card's buttons and the ask_user answer.
  MULTI_AGENT_ASSESS_RUN_FOLLOWUP: 'assess:run-followup',
  MULTI_AGENT_ASSESS_FINISH:  'assess:finish',
  MULTI_AGENT_ASSESS_ANSWER:  'assess:answer',

} as const

export type IpcChannel = typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS]

// ── Multi-Agent Orchestration ─────────────────────────────────────────────────

export type ConversationMode = 'single' | 'multi-agent'

export type RunStatus = 'idle' | 'running' | 'paused_hitl' | 'completed' | 'failed'

export type AgentStageType = 'orchestrator' | 'worker' | 'reflection' | 'synthesizer'

export interface AgentStep {
  id:    string          // e.g. "1.1", "1.2", "2.1"
  label: string          // human-readable, e.g. "Market research"
  stage: AgentStageType
  role:  string          // display role for workers; same as stage for fixed roles
  model: string          // OpenRouter model id
  /** Ids this step needs the output of; it starts once all have passed. Absent on pre-graph traces. */
  dependsOn?: string[]
  /** Display only: longest dependency depth + 1 (steps with no dependencies are phase 1). */
  phase: number
  /** Spec A Phase 10: how the planner sliced this step, and the condition on another step's answer, if any. */
  axis?: 'entity' | 'topic'
  condition?: string
  /** Spec B Phase 1: the checklist requirements this step answers. */
  covers?: string[]
  /** Spec B Phase 2: the research wave that added the step (absent = 1) and a follow-up step's full task. */
  wave?: number
  task?: string
  /** Spec B Phase 4: "global" lets the step read every step's evidence, not only its dependencies'. */
  evidence?: 'global'
  /** Spec B 7d: the step's own spend limit, set in pre-flight; once spent, its next round is the wrap-up. */
  budgetUsd?: number
  /** Multi-agent file access (spec 3.5): absolute files or folders this step may modify ([] / absent: read-only). */
  writes?: string[]
  /** Agent shell (3.4): the planner's declared shell access; absent = write when `writes` is set, else read. */
  shell?: 'none' | 'read' | 'write'
  /** Declared entries the sidecar refused (not absolute, a pattern, "..", outside every write grant, past 8). */
  writesDropped?: string[]
  /** Why a dependency was added after planning, e.g. "edits files that 1.1 also edits". */
  chainReason?: string
}

/** One requirement of the planner's acceptance checklist (spec B Phase 1). scope: the step it belongs to, or "global". */
export interface ChecklistItem {
  id:    string
  text:  string
  scope: string
  /** Spec B 7b: what the same requirement is called across steps ("Baggage allowance"): a coverage-matrix row. */
  topic?: string
}

export type LedgerStatus = 'verified' | 'unverified' | 'conflicted' | 'missing' | 'pending'

/** A requirement's status, computed in the sidecar from claim statuses with no model call. claimIds: "<agentId> <claimId>". */
export interface LedgerEntry {
  status:   LedgerStatus
  claimIds: string[]
  /** Two verified claims of different agents that disagree. Heuristic: "possible conflict" until the assess call confirms it. */
  conflict?: { claimIds: string[]; confirmed: boolean }
}

export interface MultiAgentConfig {
  maxAgents:               number
  /** Tool rounds per worker attempt, 1–50; the last one is a forced wrap-up with tools off. null = unlimited (no forced round). */
  maxToolRounds:           number | null
  budgetCapUsd:            number
  models: {
    orchestrator: string
    worker:       string
    reflection:   string
    synthesizer:  string
    /** Runs a worker's attempts from the second repair on (spec A Phase 5). Absent or '' = the worker model. */
    escalation?:  string
    /** Spec B Phase 2 / 7f: decides whether the run is done (and checks conditions). Absent or '' = the reflection model. */
    assess?:      string
  }
  reflectionPassThreshold: number   // 1–5, min score to pass without retry
  maxRetriesPerAgent:      number
  hitlTimeoutMs:           number
  requirePermissions:      boolean  // HITL default for multi-agent runs
  /** OpenRouter `reasoning.effort` for worker requests; 'off' sends none. */
  reasoningEffort:         ReasoningEffort
  /** When an agent's retries run out: 'degrade' passes its best attempt on with its open issues; 'fail' fails the step. */
  onRetryExhausted:        'degrade' | 'fail'
  /** 'snippet': claims cite [S<call>.<n>] snippet ids and the sidecar fills the quote; 'legacy': claims carry callId + quote. */
  claimFormat:             'snippet' | 'legacy'
  /** 'excerpts': the judge sees ±250 chars around each cited quote; 'full': every tool result when it fits (spec A Phase 3). */
  judgeEvidenceMode:       'excerpts' | 'full'
  /** OpenRouter provider.data_collection for every request: 'deny' uses only providers that do not store prompts. */
  dataCollection:          'allow' | 'deny'
  /** Spec B Phase 2 / 7f: research waves including the first, 1–3 (1 = no follow-ups); follow-ups estimated at or
   *  below followUpAutoUsd run without asking (0 = always ask). Optional so configs saved earlier still load. */
  maxWaves?:               number
  followUpAutoUsd?:        number
  /** Spec B 7e: a system notification when a run needs the user while the window is in the background (default on). */
  notifyNeedsYou?:         boolean
  /** Config-file only overrides by role (spec A Phase 8): planner | worker | judge | synthesizer. */
  maxTokensByRole?:        Partial<Record<MultiAgentRole, number>>
  /** Planner, judge and synthesizer efforts (the workers' is reasoningEffort). */
  reasoningByRole?:        Partial<Record<Exclude<MultiAgentRole, 'worker'>, ReasoningEffort>>
  /** Extra OpenRouter `provider` fields merged per role, e.g. { judge: { sort: 'latency' } }. */
  providerPrefs?:          Partial<Record<MultiAgentRole, Record<string, unknown>>>
}

export type MultiAgentRole = 'planner' | 'worker' | 'judge' | 'synthesizer'

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'

/**
 * Multi-agent workers never create a sandbox themselves. This documents the
 * Electron-owned boundary used for every proxied MCP tool request.
 */
export interface SandboxConfig {
  backend: 'sandbox-service'
  allowedDomains: string[]
  allowWrite: string[]
}

/**
 * Spec §04/§06 role defaults. An empty slot (and any id missing from the live
 * OpenRouter catalogue at run start) falls back to the active OpenRouter model.
 */
export const DEFAULT_ORCHESTRATOR_MODEL = 'meta-llama/llama-3.3-70b-instruct'
export const DEFAULT_SYNTHESIZER_MODEL = 'qwen/qwen3-235b-a22b-2507'

export const DEFAULT_MULTI_AGENT_CONFIG: MultiAgentConfig = {
  maxAgents:               4,
  maxToolRounds:           100,
  budgetCapUsd:            0.5,
  models: {
    orchestrator: DEFAULT_ORCHESTRATOR_MODEL,
    worker:       '',
    reflection:   DEFAULT_ORCHESTRATOR_MODEL,
    synthesizer:  DEFAULT_SYNTHESIZER_MODEL,
  },
  reflectionPassThreshold: 3,
  maxRetriesPerAgent:      2,
  hitlTimeoutMs:           300000,
  requirePermissions:      true,
  reasoningEffort:         'low',
  onRetryExhausted:        'degrade',
  claimFormat:             'snippet',
  judgeEvidenceMode:       'excerpts',
  dataCollection:          'allow',
  maxWaves:                2,
  followUpAutoUsd:         0.15,
  notifyNeedsYou:          true,
}

/** Cumulative spend for the whole run, as observed from OpenRouter usage. */
export interface RunTotals {
  costUsd:       number
  tokens:        number
  /** True once no further paid work may start (spend + synthesis reserve ≥ cap). */
  budgetReached: boolean
  /** Prompt tokens served from the provider's cache so far, where OpenRouter reported them (spec A Phase 8). */
  cachedTokens?: number
}

// AgentEvent base envelope — every event carries these so the trace can be ordered and replayed.
export interface AgentEventBase {
  runId: string
  seq:   number   // monotonically increasing per run, assigned by the sidecar
  ts:    number   // epoch ms
  /** Monotonic ms since the run started (sidecar clock); absent on older traces. */
  elapsedMs?: number
  /** Attached by the sidecar to every event after its first paid request. */
  runTotals?: RunTotals
}

/** Agent-scoped events carry the 0-based attempt so a retry's trace stays separate. Absent on older traces. */
interface AgentAttempt {
  attempt?: number
}

export interface OrchestratorPlanEvent extends AgentEventBase {
  type:  'orchestrator_plan'
  steps: AgentStep[]
  /** The planner never returned a usable plan; these are the sidecar's built-in steps. */
  fallback?: boolean
  /** Why the fallback was used (planner error, no usable plan, or the user chose the quick plan). */
  fallbackReason?: string
  /** The model OpenRouter actually answered with, when it reported one (may differ from the one requested). */
  modelServed?: string
  /** Spec B Phase 1: the planner's acceptance checklist. Absent: no ledger, no assess step. */
  checklist?: ChecklistItem[]
  /** Spec B 7d: the plan as the user edited it in pre-flight (sent after approval, replacing the planner's). */
  edited?: boolean
  /** R14 (H11): the task asked for a commit; the run's Commit… dialog opens with this message when the run ends. */
  commit?: { message: string }
}

/** Spec B 7d: a steer message for a running agent: queued when sent, delivered as a user turn at its next round. */
export interface SteerEvent extends AgentEventBase {
  type: 'steer'
  agentId: string
  message: string
  status: 'queued' | 'delivered'
  round?: number
  attempt?: number
}

/** Spec B 7d: a step was locked (its claims and evidence are reused unchanged) or unlocked. */
export interface StepLockedEvent extends AgentEventBase {
  type: 'step_locked'
  agentId: string
  locked: boolean
}

/** The coverage ledger after a step ended (spec B Phase 1). */
export interface LedgerUpdateEvent extends AgentEventBase {
  type:   'ledger_update'
  ledger: Record<string, LedgerEntry>
  counts: Record<LedgerStatus, number>
}

/** Spec B Phase 2: the stop-rule table the assess node checked (every rule is enforced in code). */
export interface AssessRules {
  checklist: { open: number; total: number }
  waves:     { used: number; max: number }
  budget:    { spentUsd: number; capUsd: number }
  /** Open requirements versus the previous assessment. */
  progress:  'first' | 'improved' | 'none'
  /** Whether the proposed steps' tools are available: n/a when nothing was proposed. */
  tools:     'all' | 'partly' | 'none' | 'n/a'
}

export interface UnclosableGap { checklistId: string; reason: string }

/** Which stop rule ended the run's research, when one did. */
export type AssessStop = 'wave_cap' | 'no_progress' | 'budget' | 'no_capable_tool' | 'ask_user_timeout' | 'finished_by_user'

export interface AssessStartEvent extends AgentEventBase {
  type: 'assess_start'
  wave: number
  open: number
}

export interface AssessDecisionEvent extends AgentEventBase {
  type: 'assess_decision'
  wave: number
  decision: 'done' | 'follow_up' | 'ask_user'
  reason: string
  /** Follow-up steps, already validated like the planner's (ids, dependsOn, covers, wave). */
  steps: AgentStep[]
  unclosable: UnclosableGap[]
  /** The assess call's cost and time; 0 and model '' when a stop rule or the fast path decided without a call. */
  costUsd: number
  durationMs: number
  model: string
  rules: AssessRules
  forced?: AssessStop
  estimatedUsd?: number
  /** Follow-ups estimated at or below followUpAutoUsd run without asking. */
  autoRun?: boolean
  question?: string
}

/** Spec B Phase 3: a conditional step was not run. basis: the yes/no check said no ("condition"), or its dependencies
 *  made no claims to judge it by ("no_basis"). Dependants treat it as done. */
/** Spec B Phase 5: the sidecar resumed a run a restart interrupted. Finished steps keep their results; steps that were
 *  running start again. */
export interface RunResumedEvent extends AgentEventBase {
  type: 'run_resumed'
  finishedSteps: string[]
  wave: number
}

/** Spec B Phase 5: a step of a finished run is being re-run (with its dependents when asked); a new synthesis follows. */
export interface RerunStartEvent extends AgentEventBase {
  type: 'rerun_start'
  stepId: string
  withDependents: boolean
  /** Every step that runs again. */
  steps: string[]
  model?: string
  /** Dependents left as they were, now built on an earlier output. */
  stale: string[]
}

/** A dependent of a re-run step that was not re-run itself. */
export interface AgentStaleEvent extends AgentEventBase {
  type: 'agent_stale'
  agentId: string
  reason: string
}

/** Spec B 7b: the answer to an assess pause. run: start the follow-up (optionally with edited steps: proposed ids only);
 *  finish: finish now; answer: the user's reply to an ask_user question. */
export type AssessAction =
  | { kind: 'run'; steps?: Array<{ id: string; label?: string; task?: string }> }
  | { kind: 'finish' }
  | { kind: 'answer'; answer: string }

/** A run the sidecar can resume (MULTI_AGENT_RESUMABLE). */
export interface ResumableRun {
  runId: string
  chatId: string
  task: string
  wave: number
  finishedSteps: string[]
  totalSteps: number
}

export interface AgentSkippedEvent extends AgentEventBase {
  type: 'agent_skipped'
  agentId: string
  reason: string
  condition: string
  basis: 'condition' | 'no_basis'
}

export interface WaveStartEvent extends AgentEventBase {
  type: 'wave_start'
  n: number
  steps: AgentStep[]
}

export interface AgentStartEvent extends AgentEventBase, AgentAttempt {
  type:    'agent_start'
  agentId: string
  role:    string
  model:   string
}

export interface AgentTokenEvent extends AgentEventBase, AgentAttempt {
  type:    'agent_token'
  agentId: string
  token:   string
}

export interface AgentCompleteEvent extends AgentEventBase, AgentAttempt {
  type:       'agent_complete'
  agentId:    string
  output:     string
  /** This agent's cumulative OpenRouter usage across all attempts and tool rounds. */
  tokenCount: number
  costUsd:    number
  /** finish_reason "length": the answer was cut off by this limit. */
  truncated?: OutputLimit
  /** The answer came from the forced wrap-up round (tools off) after maxToolRounds. */
  stoppedAtToolLimit?: boolean
  /** The model OpenRouter actually answered with, when it reported one (may differ from the one requested). */
  modelServed?: string
  /** Rectification R4: this answer's claims as verified, and their statuses, on every path (the gate may never come:
   *  budget reached). Absent on runs from older sidecars. */
  claims?: ClaimView[]
  claimStatuses?: Record<string, string>
}

/** Which limit ended a generation early: the run's budget cap, the model's context window, or the role's
 *  max_tokens cap (spec A Phase 8). */
export type OutputLimit = 'budget' | 'context' | 'max_tokens'

/**
 * One agent failed (retry limit, HITL timeout, model error, budget). The run
 * continues with the other agents and synthesizes on partial output —
 * task_failed is reserved for the run as a whole.
 */
export interface AgentFailedEvent extends AgentEventBase, AgentAttempt {
  type:    'agent_failed'
  agentId: string
  reason:  string
}

export interface ReflectionStartEvent extends AgentEventBase, AgentAttempt {
  type:    'reflection_start'
  agentId: string
}

export interface ReflectionResultEvent extends AgentEventBase, AgentAttempt {
  type:    'reflection_result'
  agentId: string
  /** 0 = no verdict ("gate unavailable"). */
  score:   number
  passed:  boolean
  reason:  string
  /** Judge: the reflection model id, or "deterministic precheck". */
  model?:  string
  rubric?: string[]
  /** Specific problems to fix; injected into the retry. */
  issues?: string[]
  /** The model OpenRouter actually answered with, when it reported one (may differ from the one requested). */
  modelServed?: string
  /** How the judge saw the tool results: all of them, or excerpts around each cited quote. Absent when no judge ran. */
  evidenceMode?: 'full' | 'excerpts'
  /** Characters of the judge's input (system + user). Absent when no judge ran. */
  judgeInputChars?: number
  /** Claims that cite a tool call (quote-checked), and how many of all claims failed the mechanical check. */
  claimsChecked?: number
  claimsFailed?: number
  /** Claim id → check status (see AgentDegradedEvent.claimStatuses). */
  claimStatuses?: Record<string, string>
  /** Failing claims only: claim id → ellipsis_fragment_missing | wrong_call | mismatch | too_short | too_long | call_failed. */
  claimFailureClasses?: Record<string, string>
  /** Spec B 7a: the claims themselves, as the check left them (quote filled in from snippets, callId after a re-point). */
  claims?: ClaimView[]
}

/** One claim of a worker's claims block, for chips and the evidence drawer (spec B 7a). */
export interface ClaimView {
  id: string
  claim: string
  req?: string | string[]
  snippets?: string[]
  callId?: string
  quote?: string
  unverified?: boolean
  source?: string
  repointedFrom?: string
}

/** One tool result in full, fetched for the evidence drawer (MULTI_AGENT_GET_EVIDENCE). null = not stored (older runs). */
export interface EvidenceRecord {
  agentId: string
  callId: string
  name: string
  args: string
  ok: boolean
  result: string
  snippets: Record<string, string>
}

/**
 * What the run actually used, emitted once right after orchestrator_plan and
 * stored with the trace. `sources` per role: saved | default | active (blank
 * slot follows the active model). catalogueChecked=false: the catalogue could
 * not be fetched and configured ids were used unverified.
 */
export interface RunConfigEvent extends AgentEventBase {
  type:                    'run_config'
  models:                  MultiAgentConfig['models']
  sources:                 Record<keyof MultiAgentConfig['models'], 'saved' | 'default' | 'active'>
  catalogueChecked:        boolean
  maxAgents:               number
  budgetCapUsd:            number
  reflectionPassThreshold: number
  maxRetriesPerAgent:      number
  /** null = unlimited. Absent on older traces. */
  maxToolRounds?:          number | null
  reasoningEffort:         ReasoningEffort
  /** Tool names offered to every worker (e.g. builtin__brave_web_search). Absent on older traces. */
  tools?:                  string[]
  /** Running MCP servers left out of the worker tools, and why (e.g. "sandbox bypassed"). Absent on older traces. */
  excludedServers?:        { server: string; reason: string }[]
  /** Added by Electron: the web search provider snapshot taken at run start (null = no web search). Absent on older traces. */
  webSearch?:              RunWebSearch | null
}

/** Streamed reasoning text — never part of the agent's output. */
export interface AgentReasoningEvent extends AgentEventBase {
  type:    'agent_reasoning'
  agentId: string
  attempt: number
  token:   string
}

export interface ToolStartEvent extends AgentEventBase {
  type:        'tool_start'
  agentId:     string
  attempt:     number
  callId:      string
  tool:        string
  server:      string
  /** ≤ 400 chars. */
  argsPreview: string
}

export interface ToolDoneEvent extends AgentEventBase {
  type:          'tool_done'
  agentId:       string
  attempt:       number
  callId:        string
  ok:            boolean
  durationMs:    number
  /** ≤ 1,200 chars; denied/rejected calls carry the reason. */
  resultPreview: string
  resultChars:   number
  /** Spec A Phase 9 (worker tool calls): how it was approved, the person's wait, the tool's own time. Absent on older runs. */
  approvalMode?: 'trusted' | 'asked' | 'auto'
  waitMs?:       number
  toolMs?:       number
  /** Added by Electron for a worker web search: its search_call record, summarised. Absent on older traces. */
  search?:       WorkerSearchInfo
  /** Added by Electron for a worker file tool: the target path and, for an edit or write, the line counts. */
  fs?:           { path: string; added?: number; removed?: number }
}

export interface RetryEvent extends AgentEventBase {
  type:    'retry'
  agentId: string
  attempt: number
  reason:  string
  /** This attempt runs on the escalation model (spec A Phase 5). */
  escalated?: boolean
  model?:     string
}

/**
 * Retries ran out and onRetryExhausted is 'degrade': the best attempt (highest score, ties to the latest)
 * is passed downstream with its open issues instead of failing the step. `unreviewed`: the judge returned
 * no usable verdict, so the answer was accepted unreviewed (score 0).
 */
export interface AgentDegradedEvent extends AgentEventBase {
  type:          'agent_degraded'
  agentId:       string
  /** The attempt whose output is passed on. */
  attempt:       number
  score:         number
  issues:        string[]
  /** Claim id → verified | verified_fragments | verified_repointed | verified_fragments_repointed | unverified_declared | source
   *  | quote_not_found | quote_found_elsewhere | call_not_found | call_failed | quote_too_short | quote_too_long. */
  claimStatuses: Record<string, string>
  /** Failing claims only: claim id → ellipsis_fragment_missing | wrong_call | mismatch | too_short | too_long | call_failed. */
  claimFailureClasses?: Record<string, string>
  /** Why retrying stopped (e.g. "reflection retry limit exceeded (…)", "gate unavailable"). */
  reason?:       string
  unreviewed?:   boolean
}

/** The worker's history would not fit the model's context window: the oldest tool results were
 *  replaced by stubs, just enough to fit (the evidence store keeps them in full). */
export interface ContextCompactedEvent extends AgentEventBase {
  type:        'context_compacted'
  agentId:     string
  attempt:     number
  /** Tool results replaced by a stub in this event. */
  stubbed:     number
  tokensFreed: number
}

/** H4 (specs/agent-harness-reliability.md 5.3): a model call failed transiently and is being sent again. The failed
 *  try's partial text is cleared from the card; its estimated cost was charged. agentId is the step id, or the role
 *  ("planner", "synthesis", …) for calls that belong to no step. */
export interface ModelRetryEvent extends AgentEventBase {
  type:       'model_retry'
  agentId:    string
  role:       string
  attempt:    number
  toolRound:  number
  /** 1 for the first retry, up to 3. */
  try:        number
  reason:     string
  chargedUsd: number
}

export interface HitlPauseEvent extends AgentEventBase, AgentAttempt {
  type:       'hitl_pause'
  agentId:    string
  role:       string
  toolName:   string
  serverName: string
  args:       Record<string, unknown>
  /** Model of the requesting agent — shown on the approval popup. */
  model?:     string
  /** The worker's tool call id and round (absent on older traces); Electron files its search record under them. */
  callId?:    string
  toolRound?: number
}

export interface MultiAgentToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface HitlResumeEvent extends AgentEventBase, AgentAttempt {
  type:     'hitl_resume'
  agentId:  string
  approved: boolean
  /** Spec A Phase 9 (worker tool calls): how it was approved, the person's wait, the tool's own time. Absent on older runs. */
  approvalMode?: 'trusted' | 'asked' | 'auto'
  waitMs?:       number
  toolMs?:       number
}

export interface SynthesisStartEvent extends AgentEventBase {
  type: 'synthesis_start'
}

export interface SynthesisTokenEvent extends AgentEventBase {
  type:  'synthesis_token'
  token: string
}

export interface TaskCompleteEvent extends AgentEventBase {
  type:         'task_complete'
  finalOutput:  string
  totalCostUsd: number
  totalTokens:  number
  /** The synthesis was cut off by this limit. */
  truncated?:   OutputLimit
  /** The model OpenRouter actually answered with, when it reported one (may differ from the one requested). */
  modelServed?: string
}

export interface TaskFailedEvent extends AgentEventBase {
  type:             'task_failed'
  reason:           string
  partialOutputs?:  Record<string, string>
}

// ── Plan streaming (UI Goal 5): the orchestrator's plan as it is written ─────

export type PlanStage = 'reading' | 'splitting' | 'assigning' | 'wiring'

export interface PlanStartedEvent extends AgentEventBase {
  type: 'plan_started'
  maxAgents: number
}

export interface PlanStageChangedEvent extends AgentEventBase {
  type: 'plan_stage_changed'
  stage: PlanStage
  /** Planner attempt (0-based); a re-plan restarts the draft. */
  attempt: number
}

/** One complete subtask parsed out of the planner's streaming JSON. Draft only: orchestrator_plan is authoritative. */
export interface PlanSubtaskAddedEvent extends AgentEventBase {
  type: 'plan_subtask_added'
  attempt: number
  index: number
  step: { id: string; label: string; role: string; dependsOn: string[] }
}

/** The planner's final merge step was dropped before the plan was shown: the synthesizer merges (spec A Phase 4). */
export interface PlanStepRemovedEvent extends AgentEventBase {
  type: 'plan_step_removed'
  stepId: string
  label: string
  reason: string
}

/** Orchestrator reasoning, when the model streams it. */
export interface PlanReasoningEvent extends AgentEventBase {
  type: 'plan_reasoning'
  token: string
}

export type AgentEvent =
  | PlanStartedEvent
  | PlanStageChangedEvent
  | PlanSubtaskAddedEvent
  | PlanStepRemovedEvent
  | PlanReasoningEvent
  | OrchestratorPlanEvent
  | LedgerUpdateEvent
  | AssessStartEvent
  | AssessDecisionEvent
  | WaveStartEvent
  | AgentSkippedEvent
  | RunResumedEvent
  | RerunStartEvent
  | AgentStaleEvent
  | SteerEvent
  | StepLockedEvent
  | RunConfigEvent
  | AgentStartEvent
  | AgentTokenEvent
  | AgentReasoningEvent
  | ToolStartEvent
  | ToolDoneEvent
  | AgentCompleteEvent
  | AgentFailedEvent
  | ReflectionStartEvent
  | ReflectionResultEvent
  | RetryEvent
  | ContextCompactedEvent
  | ModelRetryEvent
  | AgentDegradedEvent
  | HitlPauseEvent
  | HitlResumeEvent
  | SynthesisStartEvent
  | SynthesisTokenEvent
  | TaskCompleteEvent
  | TaskFailedEvent

/** A chat's persisted multi-agent run, for review (MULTI_AGENT_GET_RUN). */
export interface MultiAgentRunRecord {
  mode: 'single' | 'multi-agent'
  runStatus: RunStatus
  agentGraph: AgentStep[]
  executionTrace: AgentEvent[]
  /** Set once the chat has run history (multi_agent_runs): this run's id. */
  runId?: string
  /** Every run of the chat, oldest first. */
  runIds?: string[]
  task?: string
}

// Outbound type — Electron → sidecar HITL response
export interface HitlResponse {
  runId:    string
  agentId:  string
  approved: boolean
  /** Electron-owned MCP result; never supplied by the renderer. */
  result?: string
  /** Spec A Phase 9: how a worker tool call was approved, the person's wait, and the tool's own time. */
  approvalMode?: 'trusted' | 'asked' | 'auto'
  waitMs?: number
  toolMs?: number
  /** Multi-agent file access: the tool ran and failed recoverably; `result` is its plain message (not a denial). */
  toolError?: boolean
  /** H7: a shell command's changes reached the folder (the sidecar's no-progress detector counts it as progress). */
  wrote?: boolean
}

export type SidecarStatus = 'stopped' | 'starting' | 'running' | 'error'

export interface MultiAgentStartPayload {
  chatId: string
  task:   string
  config: MultiAgentConfig
  /** Electron supplies only currently-running MCP tool schemas. */
  tools?: MultiAgentToolDefinition[]
}

// Phase 1 always returns the failure branch (sidecar not built yet).
export type StartRunResult =
  | { ok: true;  runId: string; /** Role models as resolved by main (catalogue fallback applied). */ config?: MultiAgentConfig; /** The chat's runs, oldest first, this one last. */ runIds?: string[]; /** Observability was on at start: this run gets a log folder. Decided once per run. */ recorded?: boolean; /** Running MCP servers workers were not offered, and why. */ excludedServers?: { server: string; reason: string }[] }
  | { ok: false; reason: string }

// --- LM Studio API shapes ---
export interface LMStudioModelsResponse {
  object: 'list'
  data: ModelInfo[]
}

// --- Settings: model config ---
export interface ModelConfig {
  modelId:                string   // e.g. "mlx-community/Qwen3.5-35B-A3B-6bit"
  contextLength:          number   // current n_ctx
  temperature?:           number
  topP?:                  number
  maxOutputTokens?:       number
  repeatPenalty?:         number
  systemPrompt?:          string
  /** When true, --gpu max is passed to every lms load call */
  gpuOffload?:            boolean
  /** When true, max_tokens / num_predict is omitted from the API payload entirely. */
  unlimitedOutputTokens?: boolean
  /** LM Studio load settings per model key (specs/lms-load-controls.md 5). */
  lmsLoadSettings?:       LmsLoadSettingsMap
}

/** lms:modelInfo — the selected model's format and the file-based recommendation (specs/lms-load-controls.md 5). */
export interface LmsModelInfo {
  format:     LmsModelFormat | null
  /** Size of the on-disk lookup table when it is above the recommendation threshold, else null. */
  tableBytes: number | null
  /** The file carries a draft (MTP) head (specs/lms-mtp.md 5). Absent or false: no suggestion. */
  mtpHead?:   boolean
}

export interface ReloadModelPayload {
  modelId:                string
  contextLength:          number
  temperature?:           number
  topP?:                  number
  maxOutputTokens?:       number
  repeatPenalty?:         number
  systemPrompt?:          string
  /** When true, --gpu max is passed to lms load */
  gpuOffload?:            boolean
  /** When true, max_tokens / num_predict is omitted from the API payload entirely. */
  unlimitedOutputTokens?: boolean
}

/** settings:saveGeneration payload and result: the fields read per request (shared/restartRequirements GENERATION_FIELDS). */
export interface GenerationSettings {
  temperature?:               number
  topP?:                      number
  maxOutputTokens?:           number
  unlimitedOutputTokens?:     boolean
  repeatPenalty?:             number
  systemPrompt?:              string
  openrouterReasoningEffort?: OpenRouterReasoningEffort
  /** H5: tool rounds per agent turn (10..200); null = Unlimited. */
  agentMaxToolRounds?:        number | null
  /** H5: spend cap per agent turn in USD (OpenRouter); null = no cap. */
  agentTurnBudgetUsd?:        number | null
}

export interface ReloadResult {
  success:        boolean
  error?:         string
  /** Context length confirmed by re-reading /api/v0/models after reload */
  confirmedCtx?:  number
}

// --- Chat PDF export ---
export interface ExportChatPdfResult {
  success: boolean
  path?:   string
  error?:  string
}

/** Controls extended thinking / reasoning on OpenRouter.
 *  'auto'   — let OpenRouter decide (sends no reasoning param; default)
 *  'high'   — reasoning: { effort: 'high' }
 *  'medium' — reasoning: { effort: 'medium' }
 *  'low'    — reasoning: { effort: 'low' }
 */
export type OpenRouterReasoningEffort = 'auto' | 'high' | 'medium' | 'low'

export interface BackendSettings {
  provider:                   BackendProvider
  nvidiaApiKey:               string
  nvidiaModel:                string
  ollamaApiKey:               string
  ollamaModel:                string
  ollamaBaseUrl:              string
  openrouterApiKey:           string
  openrouterModel:            string
  /** Reasoning effort for OpenRouter models that support extended thinking. Default: 'auto' */
  openrouterReasoningEffort?: OpenRouterReasoningEffort
  /** H5: tool rounds per agent turn (null = Unlimited) and spend cap in USD (null = none), as the turn uses them. */
  agentMaxToolRounds?:        number | null
  agentTurnBudgetUsd?:        number | null
  /** MTPLX base URL. Default http://localhost:8000 — port is user-configurable in the MTPLX app. */
  mtplxBaseUrl:               string
  /** Optional absolute path to the `mtplx` command, for installs the app cannot find on its own. */
  mtplxBinaryPath?:           string
  /** MTPLX model identifier as reported by GET /v1/models (Qwen3-family only). */
  mtplxModel:                 string
  /** Model pack the app starts `mtplx serve` with (repo id from `mtplx models`); '' = MTPLX's default. */
  mtplxServeModel?:           string
}

/** A model pack MTPLX has on disk (`mtplx models --json`). */
export interface MtplxInstalledModel {
  repoId: string
  sizeGb: number | null
}

// --- Model selection & first-launch onboarding ---

/** A model returned by LM Studio's /api/v0/models endpoint */
export interface AvailableModel {
  /** LM Studio short identifier e.g. "qwen3.5-35b-a3b" or full HF path */
  id:          string
  /** Friendly label derived from the id */
  displayName: string
  /** "loaded" | "not-loaded" | unknown */
  state:       string
}

/** Payload sent by the renderer when the user completes first-launch setup */
export interface AppInitPayload {
  modelId:       string
  contextLength: number
}

// --- Context Compaction ---

export interface CompactPayload {
  chatId: string
  model:  string
}

export interface CompactResult {
  tokensBefore: number
  tokensAfter:  number
  hasDocuments: boolean
}

/** Payload for persisting a rendered matplotlib chart (Image RAG) */
export interface StorePlotPayload {
  chatId:      string
  code:        string
  imageBase64: string
  caption:     string
}

// ── MCP (Model Context Protocol) ────────────────────────────────

/**
 * Stdio transport — spawns a local process.
 * Presence of `command` distinguishes this from HttpMcpServerConfig.
 */
export interface StdioMcpServerConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
  /**
   * Sandbox policy for this server's local process (Phase 1 retrofit,
   * SANDBOX_ARCHITECTURE_SPEC.html section 16). Its presence records that
   * the user reviewed the server's manifest: a stdio server WITHOUT one does
   * not start (fails closed with a review-required error) until the user
   * approves a profile in Settings — or explicitly sets bypassSandbox.
   */
  sandboxProfile?: {
    allowedDomains: string[]
    allowWrite: string[]
    bypassSandbox?: boolean
  }
  disabledTools?: string[]
  requiresApproval?: boolean
}

/**
 * HTTP/SSE transport — connects to a remote MCP endpoint.
 * No local process is spawned; the URL is the server.
 *
 * SECURITY NOTES:
 *  - Only https:// URLs are accepted at runtime (enforced in McpServerManager).
 *  - Headers are stored in mcp.json in userData (not shipped with the app).
 *  - Never put credentials in `url` query params — use `headers` (Authorization).
 */
export interface HttpMcpServerConfig {
  url: string
  headers?: Record<string, string>
  disabledTools?: string[]
  requiresApproval?: boolean
}

export type McpServerConfig = StdioMcpServerConfig | HttpMcpServerConfig

/** True when config describes an HTTP server (type guard). */
export function isHttpMcpConfig(c: McpServerConfig): c is HttpMcpServerConfig {
  return 'url' in c && typeof (c as HttpMcpServerConfig).url === 'string'
}

/** Persisted MCP server settings (mcp.json) — includes enabled flag per server */
export interface McpServerSettings {
  [serverName: string]: McpServerConfig & { enabled: boolean }
}

/** Runtime status of a running MCP server (main process only, not persisted) */
export type McpServerStatus = 'starting' | 'running' | 'error' | 'stopped'

export interface McpServerRuntimeInfo {
  name:          string
  status:        McpServerStatus
  tools:         string[]    // tool names exposed by this server
  error?:        string      // last error message if status === 'error'
  disabledTools: string[]    // currently disabled tools for this server
  requiresApproval: boolean  // whether tool calls require user approval
  /** stdio server with no reviewed sandboxProfile — it will not start until approved */
  needsSandboxReview?: boolean
}

/** Tool permission request — shown as approval dialog in renderer */
export interface McpToolPermissionRequest {
  serverName: string
  toolName:   string
  args:       Record<string, unknown>
  requestId:  string
  chatId:     string   // active chat — used for session-scoped allow list key
  /** Set when a multi-agent worker made the call (spec §07 agent identity). */
  agent?: { runId: string; agentId: string; role: string; model: string }
  /** Auto-deny deadline for this dialog. */
  timeoutMs?: number
}

export interface McpToolPermissionResponse {
  requestId:   string
  approved:    boolean
  alwaysAllow: 'session' | 'forever' | false
  userNote:    string
  /** Multi-agent only: trust or block this agent for the rest of the run. */
  agentTrust?: 'trust' | 'block'
}

// ── Sandbox violations (Phase 2, SANDBOX_ARCHITECTURE_SPEC.html section 11/16) ─

/** Sandbox health + policy summary for Settings (SANDBOX_GET_STATUS). */
export interface SandboxStatusInfo {
  /** Platform is supported by @anthropic-ai/sandbox-runtime. */
  supported: boolean
  /** Dependency check passed and the backend initialized — tool calls are sandboxed. */
  ready: boolean
  errors: string[]
  warnings: string[]
  /** Credential paths no sandboxed process can read (spec section 07). */
  baselineDenyRead: string[]
  /** One entry per live network policy host. */
  activePolicies: Array<{ allowedDomains: string[]; allowLocalBinding: boolean; leases: number }>
}

/**
 * One denied filesystem/network operation observed via the sandbox's
 * violation log monitor. Matches the RagTrace* naming/shape convention
 * (flat, one-event-per-observation) rather than the per-chat-session
 * TraceEvent union in ObservabilityService — violations aren't tied to any
 * particular chat turn, so they're logged as standalone events (same
 * pattern as rag_ingest/rag_query/rag_eval), not appended to a session's
 * trace array.
 */
export interface SandboxViolationTraceEvent {
  /** Which SrtBackend caller triggered this — e.g. 'python-worker' or 'mcp:<serverName>'. 'unknown' if unattributed. */
  source:    string
  kind:      'read' | 'write' | 'network'
  /** The denied path, domain, or resource name. */
  target:    string
  timestamp: number
}

export interface SandboxViolationLogEntry extends SandboxViolationTraceEvent {
  isCredential: boolean
}
