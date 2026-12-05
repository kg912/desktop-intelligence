/**
 * Preload — contextBridge surface exposed as window.api
 * Every method typed; no raw ipcRenderer exposed.
 */
import { contextBridge, ipcRenderer, shell, webUtils, webFrame } from 'electron'
import { IPC_CHANNELS } from '../shared/types'
import type { OpenRouterModelInfo } from '../shared/multiAgentModels'
import type { ExaUsageSummary, WebSearchMeta, WebSearchSettingsPayload } from '../shared/webSearch'
import type { FsAccessRequestEvent, FsAccessResponse, FsAccessSettings, FsChatGrantView, FsFileChange, FsPickResult, FsRevertResult, FsSaveResult, FsSettingsView } from '../shared/fsAccess'
import type { AgentToolsSettings, ShellToolingSettings } from '../shared/agentTools'
import type { SkillBlock, SkillCommandRow, SkillFileInfo, SkillImportChoice, SkillDraft, SkillImportPreview, SkillScanFinding, SkillScanProgress, SkillScanView, SkillSummary, SkillsSettings, ScreenerStatus, LlmPreflight } from '../shared/skills'
import type {
  ConnectionState,
  DaemonState,
  MtplxInstalledModel,
  ChatSendPayload,
  GenerationStats,
  AttachmentFilePayload,
  ProcessedAttachment,
  Chat,
  ChatMode,
  StoredMessage,
  ModelConfig,
  LmsModelInfo,
  ReloadModelPayload,
  ReloadResult,
  AvailableModel,
  AppInitPayload,
  CompactPayload,
  CompactResult,
  McpServerSettings,
  McpServerRuntimeInfo,
  McpToolPermissionRequest,
  BackendSettings,
  GenerationSettings,
  ExportChatPdfResult,
  SandboxViolationTraceEvent,
  SandboxStatusInfo,
  SandboxViolationLogEntry,
  MultiAgentStartPayload,
  StartRunResult,
  SidecarStatus,
  MultiAgentRunRecord,
  AgentEvent,
  MultiAgentConfig,
  ResumableRun,
  EvidenceRecord,
  AgentStep,
} from '../shared/types'
import type { ShellCallView } from '../shared/shellView'
import type { LmsLoadSettingsMap, LmsLoadState, LmsModelLoadSettings } from '../shared/lmsLoad'
import type { DebugPrefs, SessionEntry, ObsEvent, MultiAgentTraceLogEntry } from '../main/services/ObservabilityService'
import type { RunDetail, RunListRow } from '../main/services/MultiAgentRunLogger'

const api = {
  // ── Model Connection ────────────────────────────────────────
  getModelStatus: (): Promise<ConnectionState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MODEL_GET_STATUS),

  forcePoll: (): Promise<ConnectionState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MODEL_FORCE_POLL),

  onModelStatusChange: (cb: (s: ConnectionState) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, s: ConnectionState): void => cb(s)
    ipcRenderer.on(IPC_CHANNELS.MODEL_STATUS_CHANGE, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MODEL_STATUS_CHANGE, h)
  },

  // ── Daemon ──────────────────────────────────────────────────
  getDaemonState: (): Promise<DaemonState> =>
    ipcRenderer.invoke(IPC_CHANNELS.DAEMON_GET_STATE),

  retryDaemon: (): Promise<DaemonState> =>
    ipcRenderer.invoke(IPC_CHANNELS.DAEMON_RETRY),

  onDaemonStateChange: (cb: (s: DaemonState) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, s: DaemonState): void => cb(s)
    ipcRenderer.on(IPC_CHANNELS.DAEMON_STATE_CHANGE, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.DAEMON_STATE_CHANGE, h)
  },

  // ── LM Studio load state (specs/lms-load-controls.md) ─────────
  getLmsLoadState: (): Promise<LmsLoadState> =>
    ipcRenderer.invoke(IPC_CHANNELS.LMS_LOAD_STATE_GET),

  onLmsLoadStateChange: (cb: (s: LmsLoadState) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, s: LmsLoadState): void => cb(s)
    ipcRenderer.on(IPC_CHANNELS.LMS_LOAD_STATE_CHANGE, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.LMS_LOAD_STATE_CHANGE, h)
  },

  ensureLmsReady: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.LMS_ENSURE_READY),

  saveLmsModelSettings: (modelKey: string, settings: LmsModelLoadSettings): Promise<LmsLoadSettingsMap> =>
    ipcRenderer.invoke(IPC_CHANNELS.LMS_SAVE_MODEL_SETTINGS, modelKey, settings),

  getLmsModelInfo: (modelKey: string): Promise<LmsModelInfo> =>
    ipcRenderer.invoke(IPC_CHANNELS.LMS_MODEL_INFO, modelKey),

  // ── MTPLX daemon ────────────────────────────────────────────
  // Separate from the LM Studio daemon above — the two are independent.
  getMtplxDaemonState: (): Promise<DaemonState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MTPLX_DAEMON_GET_STATE),

  retryMtplxDaemon: (): Promise<DaemonState> =>
    ipcRenderer.invoke(IPC_CHANNELS.MTPLX_DAEMON_RETRY),

  findMtplxServers: (): Promise<Array<{ port: number; baseUrl: string; models: string[]; command: string; likelyMtplx: boolean; unsafePort: boolean }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.MTPLX_FIND_SERVERS),

  /** Model packs on disk (`mtplx models --json`), and the one the app starts `mtplx serve` with. */
  listMtplxModels: (): Promise<{ models: MtplxInstalledModel[]; selected: string | null; error: string | null }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MTPLX_LIST_MODELS),

  onMtplxDaemonStateChange: (cb: (s: DaemonState) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, s: DaemonState): void => cb(s)
    ipcRenderer.on(IPC_CHANNELS.MTPLX_DAEMON_STATE_CHANGE, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MTPLX_DAEMON_STATE_CHANGE, h)
  },

  // ── Chat ────────────────────────────────────────────────────
  sendChatMessage: (payload: ChatSendPayload): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.CHAT_SEND, payload),

  abortChat: (): void => ipcRenderer.send(IPC_CHANNELS.CHAT_ABORT),

  onChatStreamChunk: (cb: (chunk: string) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, c: string): void => cb(c)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_CHUNK, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_CHUNK, h)
  },

  onChatStreamEnd: (cb: (stats: GenerationStats) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, s: GenerationStats): void => cb(s)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_END, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_END, h)
  },

  onChatStreamToolStart: (cb: (payload: { query: string; toolName?: string } & WebSearchMeta) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: { query: string; toolName?: string } & WebSearchMeta): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_TOOL_START, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_TOOL_START, h)
  },

  /** Web search adds provider metadata, and sentToModel when the model got a different string (truncation, EOS strip). */
  onChatStreamToolDone: (cb: (payload: { query: string; results: Array<{ title: string; url: string }>; formattedContent: string; sentToModel?: string } & WebSearchMeta) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: { query: string; results: Array<{ title: string; url: string }>; formattedContent: string; sentToModel?: string } & WebSearchMeta): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_TOOL_DONE, h)
  },

  /** Agent shell: output of the running command, as it arrives (spec 3.5). */
  onChatStreamToolOutput: (cb: (payload: { toolName: string; callId: string; chunk: string }) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: { toolName: string; callId: string; chunk: string }): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_TOOL_OUTPUT, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_TOOL_OUTPUT, h)
  },

  onChatStreamToolError: (cb: (payload: { query: string; error: string } & WebSearchMeta) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: { query: string; error: string } & WebSearchMeta): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_TOOL_ERROR, h)
  },

  onChatError: (cb: (msg: string) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, m: string): void => cb(m)
    ipcRenderer.on(IPC_CHANNELS.CHAT_ERROR, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_ERROR, h)
  },

  onChatStreamStockChartReady: (cb: (payload: { symbol: string; fileUri: string }) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: { symbol: string; fileUri: string }): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_STOCK_CHART_READY, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_STOCK_CHART_READY, h)
  },

  // ── File processing ──────────────────────────────────────────
  processFile: (payload: AttachmentFilePayload): Promise<ProcessedAttachment> =>
    ipcRenderer.invoke(IPC_CHANNELS.FILE_PROCESS, payload),

  // ── Matplotlib rendering ─────────────────────────────────────
  renderMatplotlib: (code: string): Promise<{ success: boolean; imageBase64?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PYTHON_RENDER, code),

  // ── Image RAG — plot persistence ─────────────────────────────
  storePlot: (payload: {
    chatId:      string
    code:        string
    imageBase64: string
    caption:     string
  }): Promise<{ id: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLOT_STORE, payload),

  // ── Model settings (context length via /api/v0) ──────────────
  getModelConfig: (): Promise<ModelConfig> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_MODEL),

  reloadModel: (payload: ReloadModelPayload): Promise<ReloadResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_RELOAD, payload),

  // ── First-launch onboarding ───────────────────────────────────
  isFirstLaunch: (): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_IS_FIRST_LAUNCH),

  getAvailableModels: (): Promise<AvailableModel[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_AVAILABLE_MODELS),

  initializeApp: (payload: AppInitPayload): Promise<ReloadResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_INITIALIZE, payload),

  // ── MCP / Tool settings ──────────────────────────────────────────
  mcpGetSettings: (): Promise<WebSearchSettingsPayload> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_SETTINGS),

  mcpSaveSettings: (patch: Partial<WebSearchSettingsPayload>): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SAVE_SETTINGS, patch),

  exaUsageGet: (): Promise<ExaUsageSummary> =>
    ipcRenderer.invoke(IPC_CHANNELS.EXA_USAGE_GET),

  exaUsageReset: (): Promise<ExaUsageSummary> =>
    ipcRenderer.invoke(IPC_CHANNELS.EXA_USAGE_RESET),

  /** null removes the starting credit. */
  exaUsageSetCredit: (usd: number | null): Promise<ExaUsageSummary> =>
    ipcRenderer.invoke(IPC_CHANNELS.EXA_USAGE_SET_CREDIT, usd),

  mcpGetEnvKeyStatus: (): Promise<{ hasEnvKey: boolean }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_ENV_KEY_STATUS),

  // ── Backend provider settings ─────────────────────────────────────
  getBackendSettings: (): Promise<BackendSettings> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_BACKEND),

  /** Persist-only save of sampling, system prompt and reasoning effort (no reload, no restart). */
  saveGenerationSettings: (patch: GenerationSettings): Promise<GenerationSettings> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE_GENERATION, patch),
  saveBackendSettings: (patch: Partial<BackendSettings>): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE_BACKEND, patch),

  getOllamaModels: (baseUrl?: string, apiKey?: string): Promise<{ models: string[]; error: string | null }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_OLLAMA_MODELS, baseUrl, apiKey),

  // No apiKey parameter — MTPLX is a local server with no auth.
  getMtplxModels: (baseUrl?: string): Promise<{ models: string[]; error: string | null }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_MTPLX_MODELS, baseUrl),

  getOpenRouterModels: (apiKey?: string): Promise<{ models: string[]; modalities: Record<string, string[]>; pricing: Record<string, { prompt: number | null; completion: number | null; cacheRead: number | null }>; error: string | null }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_OPENROUTER_MODELS, apiKey),

  getOpenRouterStats: (apiKey?: string): Promise<{
    credits:  { total_credits: number; total_usage: number } | null
    activity: { usage: number; requests: number; prompt_tokens: number; completion_tokens: number } | null
    error:    string | null
  }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_OPENROUTER_STATS, apiKey),

  restartApp: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_RESTART),

  // ── Context compaction ───────────────────────────────────────
  compactChat: (payload: CompactPayload): Promise<CompactResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.CHAT_COMPACT, payload),

  // ── MCP Custom Servers ───────────────────────────────────────────
  mcpListCustomServers: (): Promise<McpServerSettings> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_LIST_CUSTOM_SERVERS),

  mcpSaveCustomServers: (s: McpServerSettings): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SAVE_CUSTOM_SERVERS, s),

  mcpGetServerStatus: (): Promise<McpServerRuntimeInfo[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_SERVER_STATUS),

  mcpRestartServer: (name: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_RESTART_SERVER, name),

  mcpRemoveServer: (name: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_REMOVE_SERVER, name),

  mcpRespondToPermission: (r: import('../shared/types').McpToolPermissionResponse): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_TOOL_PERMISSION_RESPONSE, r),

  setBypassPermissions: (bypass: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_BYPASS_PERMISSIONS_CHANGED, bypass),

  setServerApprovalMode: (serverName: string, requiresApproval: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SET_SERVER_APPROVAL_MODE, { serverName, requiresApproval }),

  mcpSetToolEnabled: (serverName: string, toolName: string, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_SET_TOOL_ENABLED, { serverName, toolName, enabled }),

  onMcpServerStatusChanged: (cb: (info: McpServerRuntimeInfo) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, info: McpServerRuntimeInfo): void => cb(info)
    ipcRenderer.on(IPC_CHANNELS.MCP_SERVER_STATUS_CHANGED, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MCP_SERVER_STATUS_CHANGED, h)
  },

  onMcpToolPermissionRequest: (cb: (req: McpToolPermissionRequest) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, req: McpToolPermissionRequest): void => cb(req)
    ipcRenderer.on(IPC_CHANNELS.MCP_TOOL_PERMISSION_REQUEST, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MCP_TOOL_PERMISSION_REQUEST, h)
  },

  /** A pending permission dialog was auto-denied (timeout) or its run ended. */
  onMcpToolPermissionExpired: (cb: (requestId: string) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, requestId: string): void => cb(requestId)
    ipcRenderer.on(IPC_CHANNELS.MCP_TOOL_PERMISSION_EXPIRED, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MCP_TOOL_PERMISSION_EXPIRED, h)
  },

  // ── Built-in file system access ───────────────────────────────
  fsGetSettings: (): Promise<FsSettingsView> => ipcRenderer.invoke(IPC_CHANNELS.FS_GET_SETTINGS),
  fsSaveSettings: (settings: FsAccessSettings): Promise<FsSaveResult> => ipcRenderer.invoke(IPC_CHANNELS.FS_SAVE_SETTINGS, settings),
  agentToolsGetSettings: (): Promise<AgentToolsSettings> => ipcRenderer.invoke(IPC_CHANNELS.AGENT_TOOLS_GET_SETTINGS),
  agentToolsSaveSettings: (settings: AgentToolsSettings): Promise<AgentToolsSettings> => ipcRenderer.invoke(IPC_CHANNELS.AGENT_TOOLS_SAVE_SETTINGS, settings),
  shellGetSettings: (): Promise<ShellToolingSettings> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_GET_SETTINGS),
  shellSaveSettings: (settings: ShellToolingSettings): Promise<ShellToolingSettings> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_SAVE_SETTINGS, settings),
  shellVmStatus: (): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_VM_STATUS),
  shellVmCheck: (): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_VM_CHECK),
  shellVmSetup: (): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_VM_SETUP),
  onShellVmProgress: (cb: (line: string) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, line: string): void => cb(line)
    ipcRenderer.on(IPC_CHANNELS.SHELL_VM_PROGRESS, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SHELL_VM_PROGRESS, h)
  },
  shellTestCommand: (command: string): Promise<{ action: 'deny' | 'ask' | 'allow'; reason: string; commands: string[] | null; unparsed?: string }> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TEST_COMMAND, command),
  shellChatChanges: (chatId: string): Promise<FsFileChange[]> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_CHAT_CHANGES, chatId),
  shellRevertCommand: (chatId: string, callId: string): Promise<FsRevertResult> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_REVERT_COMMAND, { chatId, callId }),
  shellRevertChat: (chatId: string, paths?: string[]): Promise<FsRevertResult> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_REVERT_CHAT, { chatId, ...(paths ? { paths } : {}) }),
  shellJobs: (chatId: string): Promise<Array<{ id: string; command: string; state: string; startedAt: number }>> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_JOBS, chatId),
  /** v3 3.8: a run's changes panel plan (null with the shell off) and its Commit…. */
  runCommitPlan: (chatId: string, runId: string): Promise<{ saved: { path: string; agents: string[] }[]; notSaved: { path: string; agentId: string; why: string }[]; commit: { ok: true; branch: string; repo: string } | { ok: false; text: string } } | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.RUN_COMMIT_PLAN, { chatId, runId }),
  runCommit: (chatId: string, runId: string, message: string): Promise<{ ok: boolean; text: string }> => ipcRenderer.invoke(IPC_CHANNELS.RUN_COMMIT, { chatId, runId, message }),
  /** v3 V13: a run's stored worker shell views, and live ones as calls finish. */
  shellCallViews: (chatId: string, runId: string): Promise<Array<{ agentId: string; view: ShellCallView }>> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_CALL_VIEWS, { chatId, runId }),
  onShellCallView: (cb: (p: { chatId: string; runId: string; agentId: string; callId: string; view: ShellCallView }) => void): (() => void) => {
    const handler = (_e: unknown, p: { chatId: string; runId: string; agentId: string; callId: string; view: ShellCallView }) => cb(p)
    ipcRenderer.on(IPC_CHANNELS.SHELL_CALL_VIEW, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SHELL_CALL_VIEW, handler)
  },
  shellKillJob: (chatId: string, jobId: string): Promise<{ ok: boolean; text: string }> => ipcRenderer.invoke(IPC_CHANNELS.SHELL_KILL_JOB, { chatId, jobId }),

  // ── Agent Skills (SKILLS spec §11) ─────────────────────────────
  skillsList: (): Promise<SkillSummary[]> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_LIST),
  skillsGet: (slug: string): Promise<SkillSummary | null> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_GET, slug),
  skillsFiles: (slug: string): Promise<SkillFileInfo[]> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_FILES, slug),
  skillsFileText: (slug: string, path: string): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_FILE_TEXT, slug, path),
  skillsSetEnabled: (slug: string, enabled: boolean): Promise<SkillSummary> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SET_ENABLED, slug, enabled),
  skillsOverride: (slug: string): Promise<SkillSummary> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_OVERRIDE, slug),
  skillsRemove: (slug: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_REMOVE, slug),
  skillsCommandList: (): Promise<SkillCommandRow[]> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_RESOLVE_COMMAND),
  skillsPromptBreakdown: (): Promise<Record<string, number>> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_PROMPT_BREAKDOWN),
  skillsBudget: (): Promise<{ indexTokens: number; indexCap: number; indexEntries: number }> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_BUDGET),
  skillsGetSettings: (): Promise<SkillsSettings> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_GET_SETTINGS),
  skillsSaveSettings: (s: SkillsSettings): Promise<SkillsSettings> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SAVE_SETTINGS, s),
  skillsSetPinned: (slug: string, pinned: boolean): Promise<SkillSummary> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SET_PINNED, slug, pinned),
  skillsVersionState: (items: Array<{ slug: string; contentHash: string }>): Promise<Array<'current' | 'earlier' | 'removed'>> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_VERSION_STATE, items),
  /** Folder and zip open the native picker in main (null when cancelled). */
  skillsImportPreview: (src: { kind: 'folder' | 'zip' | 'paste' | 'github'; text?: string; url?: string }): Promise<SkillImportPreview | null> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_IMPORT_PREVIEW, src),
  skillsImportCommit: (importId: string, choices: Record<string, SkillImportChoice>): Promise<SkillSummary[]> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_IMPORT_COMMIT, importId, choices),
  skillsImportCancel: (importId: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_IMPORT_CANCEL, importId),
  skillsCheckUpdate: (slug: string): Promise<{ updateAvailable: boolean; currentRef: string; latestRef: string; url: string }> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_CHECK_UPDATE, slug),
  /** sel: the composer's { provider, model }, so the status says whether Scan with LLM can run with it. */
  skillsScreenerStatus: (sel?: { provider: string; model: string }): Promise<ScreenerStatus> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCREENER_STATUS, sel),
  skillsScan: (slug: string, mode: 'rules' | 'jev' | 'llm', opts?: { provider: string; model: string; rememberThisMachine?: boolean }): Promise<SkillScanView | null> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCAN, slug, mode, opts),
  /** sel: the composer's selection, so an LLM layer from another model reads as stale. */
  skillsScanResult: (slug: string, sel?: { provider: string; model: string }): Promise<SkillScanView | null> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCAN_RESULT, slug, sel),
  skillsScanCancel: (slug: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCAN_CANCEL, slug),
  skillsLlmPreflight: (slug: string, sel: { provider: string; model: string }): Promise<LlmPreflight> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_LLM_PREFLIGHT, slug, sel),
  /** The raw drawer: exact request bodies (no headers) and response texts of the newest scan of a layer. */
  skillsScanRaw: (slug: string, layer: 'jev' | 'llm'): Promise<Array<{ index: number; file: string; request: string; response: string }>> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCAN_RAW, slug, layer),
  skillsScreenerConsent: (): Promise<ScreenerStatus> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SCREENER_CONSENT),
  onSkillsScanProgress: (cb: (p: SkillScanProgress) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: SkillScanProgress): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.SKILLS_SCAN_PROGRESS, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SKILLS_SCAN_PROGRESS, h)
  },
  skillsDrafts: (): Promise<SkillDraft[]> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_DRAFTS),
  skillsSaveDraft: (d: { id?: string; name: string; description: string; body: string; fromSlug?: string }): Promise<SkillDraft> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_SAVE_DRAFT, d),
  skillsCheckDraft: (d: { name: string; description: string; body: string; fromSlug?: string }): Promise<{ errors: string[]; lint: Array<{ ok: boolean; text: string }>; indexTokens: number; bodyTokens: number; injected: string }> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_CHECK_DRAFT, d),
  skillsDeleteDraft: (id: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_DELETE_DRAFT, id),
  skillsPublishDraft: (id: string): Promise<SkillSummary> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_PUBLISH_DRAFT, id),
  skillsDraftFrom: (slug: string, mode: 'edit' | 'duplicate'): Promise<SkillDraft> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_DRAFT_FROM, slug, mode),
  skillsDraftRules: (d: { name: string; description: string; body: string }): Promise<{ tier: SkillSummary['tier']; findings: SkillScanFinding[]; hosts: string[] }> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_DRAFT_RULES, d),
  /** Opens a save dialog in main; resolves to the file name, or null when cancelled. */
  skillsExport: (slug: string): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.SKILLS_EXPORT, slug),
  onSkillsChanged: (cb: () => void): (() => void) => {
    const h = (): void => cb()
    ipcRenderer.on(IPC_CHANNELS.SKILLS_CHANGED, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SKILLS_CHANGED, h)
  },
  onChatStreamSkill: (cb: (block: SkillBlock) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, b: SkillBlock): void => cb(b)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_SKILL, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_SKILL, h)
  },
  fsPickFolder: (purpose: 'settings' | 'request'): Promise<FsPickResult> => ipcRenderer.invoke(IPC_CHANNELS.FS_PICK_FOLDER, purpose),
  fsListChatGrants: (): Promise<FsChatGrantView[]> => ipcRenderer.invoke(IPC_CHANNELS.FS_LIST_CHAT_GRANTS),
  fsRevokeChatGrant: (chatId: string, path: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.FS_REVOKE_CHAT_GRANT, chatId, path),
  fsRespondAccess: (response: FsAccessResponse): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.FS_ACCESS_RESPONSE, response),
  fsRunChanges: (runId: string): Promise<FsFileChange[]> => ipcRenderer.invoke(IPC_CHANNELS.FS_RUN_CHANGES, runId),
  fsRevertRun: (runId: string, paths?: string[]): Promise<FsRevertResult> => ipcRenderer.invoke(IPC_CHANNELS.FS_REVERT_RUN, { runId, ...(paths ? { paths } : {}) }),
  onFsRunChanged: (cb: (e: { runId: string }) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: { runId: string }): void => cb(payload)
    ipcRenderer.on(IPC_CHANNELS.FS_RUN_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.FS_RUN_CHANGED, handler)
  },
  onFsAccessRequest: (cb: (req: FsAccessRequestEvent) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, req: FsAccessRequestEvent): void => cb(req)
    ipcRenderer.on(IPC_CHANNELS.FS_ACCESS_REQUEST, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.FS_ACCESS_REQUEST, h)
  },
  onFsAccessExpired: (cb: (requestId: string) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, requestId: string): void => cb(requestId)
    ipcRenderer.on(IPC_CHANNELS.FS_ACCESS_EXPIRED, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.FS_ACCESS_EXPIRED, h)
  },

  // ── Sandbox violations (Phase 2) ──────────────────────────────
  onSandboxViolationAlert: (cb: (violation: SandboxViolationTraceEvent) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, violation: SandboxViolationTraceEvent): void => cb(violation)
    ipcRenderer.on(IPC_CHANNELS.SANDBOX_VIOLATION_ALERT, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SANDBOX_VIOLATION_ALERT, h)
  },

  // ── Observability ────────────────────────────────────────────
  obsGetPrefs: (): Promise<DebugPrefs> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_GET_PREFS),

  obsSetPrefs: (patch: Partial<DebugPrefs>): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_SET_PREFS, patch),

  obsListSessions: (): Promise<SessionEntry[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_LIST_SESSIONS),

  obsOpenSession: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_OPEN_SESSION, sessionId),

  obsDeleteSession: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_DELETE_SESSION, sessionId),

  obsClearAll: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_CLEAR_ALL),

  obsGetLogsDir: (): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_GET_LOGS_DIR),

  obsTotalSize: (): Promise<number> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_TOTAL_SIZE),

  obsCaptureArtifact: (event: ObsEvent): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_CAPTURE_ARTIFACT, event),

  // ── Sandbox violations — observability panel (Phase 3) ────────
  obsListSandboxViolations: (): Promise<SandboxViolationLogEntry[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_LIST_SANDBOX_VIOLATIONS),

  obsClearSandboxViolations: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_CLEAR_SANDBOX_VIOLATIONS),

  obsOpenSandboxViolationsFile: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_OPEN_SANDBOX_VIOLATIONS_FILE),

  getSandboxStatus: (): Promise<SandboxStatusInfo> =>
    ipcRenderer.invoke(IPC_CHANNELS.SANDBOX_GET_STATUS),

  obsListMultiAgentEvents: (): Promise<MultiAgentTraceLogEntry[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_LIST_MULTI_AGENT_EVENTS),

  obsClearMultiAgentEvents: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_CLEAR_MULTI_AGENT_EVENTS),

  obsOpenMultiAgentEventsFile: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_OPEN_MULTI_AGENT_EVENTS_FILE),

  obsListMultiAgentRuns: (): Promise<RunListRow[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_LIST_MULTI_AGENT_RUNS),

  obsGetMultiAgentRun: (chatId: string, runId: string): Promise<RunDetail | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_GET_MULTI_AGENT_RUN, chatId, runId),

  obsListMultiAgentRunEvents: (chatId: string, runId: string, offset: number, limit: number): Promise<{ total: number; entries: MultiAgentTraceLogEntry[] }> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_LIST_MULTI_AGENT_RUN_EVENTS, chatId, runId, offset, limit),

  /** Resolves to '' on success, else the OS error (shell.openPath). */
  obsOpenMultiAgentRunFile: (chatId: string, runId: string, file?: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_OPEN_MULTI_AGENT_RUN_FILE, chatId, runId, file),

  obsRevealMultiAgentRun: (chatId: string, runId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_REVEAL_MULTI_AGENT_RUN, chatId, runId),

  /** Spec B Phase 6: the dev command that replays this run's judge stage from its logs. */
  obsMultiAgentReplayCommand: (chatId: string, runId: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_MULTI_AGENT_REPLAY_COMMAND, chatId, runId),

  obsDeleteMultiAgentRun: (chatId: string, runId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.OBS_DELETE_MULTI_AGENT_RUN, chatId, runId),

  // ── Suggestion cards ─────────────────────────────────────────
  getSuggestions: (): Promise<string[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_SUGGESTIONS),

  saveSuggestions: (cards: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE_SUGGESTIONS, cards),

  // ── Per-chat system instructions ─────────────────────────────
  getChatSystemInstructions: (chatId: string): Promise<string | null> =>
    ipcRenderer.invoke('chat:get-system-instructions', chatId),

  setChatSystemInstructions: (chatId: string, text: string): Promise<void> =>
    ipcRenderer.invoke('chat:set-system-instructions', chatId, text),

  // ── RAG v2 settings (Phase 3+4) ─────────────────────────────
  ragGetSettings: (): Promise<{ rerankEnabled: boolean; ragVerboseTrace: boolean }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_RAG),

  ragSaveSettings: (patch: { rerankEnabled?: boolean; ragVerboseTrace?: boolean }): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE_RAG, patch),

  // ── RAG v2 diagnostics (Phase 4) ────────────────────────────
  ragListDocs: (chatId: string): Promise<Array<{ docId: string; docName: string; mode: string; tokenCount: number; chunkCount: number }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_LIST_DOCS, chatId),

  ragExportChunks: (docId: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_EXPORT_CHUNKS, docId),

  ragRunEval: (opts: { filePath: string; chatId: string }): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_RUN_EVAL, opts),

  ragPickEvalFile: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_PICK_EVAL_FILE),

  // ── RAG v2 diagnostics (Phase 5 — chat selector + config) ───────
  ragListDocChats: (): Promise<Array<{
    chatId: string; title: string; docCount: number; indexedDocCount: number; totalChunks: number
  }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_LIST_DOC_CHATS),

  ragGetConfig: (): Promise<{
    CHUNK_TOKENS: number; CHUNK_OVERLAP_TOKENS: number
    FINAL_K: number; FINAL_K_RERANKED: number
    K_LEXICAL: number; K_VECTOR: number; RRF_K: number
    VEC_DISTANCE_FLOOR: number; CONTEXT_TOKEN_BUDGET: number
    EMBEDDING_MODEL_ID: string; EMBEDDING_DIM: number
    RERANKER_MODEL_ID: string
  }> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_GET_CONFIG),

  // ── Multi-Agent Orchestration ──────────────────────────────────────────────
  startMultiAgentRun: (payload: MultiAgentStartPayload): Promise<StartRunResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_START, payload),

  /** Pre-flight plan approval only — worker tool pauses are answered in main. */
  respondMultiAgentPlan: (runId: string, approved: boolean, steps?: AgentStep[]): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_HITL_RESPOND, { runId, approved, ...(steps ? { steps } : {}) }),

  /** Spec B 7d: a message for a running agent, delivered at its next round. */
  steerMultiAgent: (runId: string, agentId: string, message: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_STEER, { runId, agentId, message }),

  abortMultiAgentRun: (runId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_ABORT, runId),

  /** Slow-plan escape hatch: use the quick fallback plan instead of waiting for the orchestrator. */
  useQuickMultiAgentPlan: (runId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_QUICK_PLAN, runId),

  // Spec B Phase 5: interrupted runs, step re-runs and locks.
  listResumableMultiAgentRuns: (): Promise<ResumableRun[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_RESUMABLE),

  resumeMultiAgentRun: (payload: { runId: string; chatId: string; config: MultiAgentConfig }): Promise<StartRunResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_RESUME, payload),

  discardMultiAgentRun: (runId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_DISCARD, runId),

  rerunMultiAgentStep: (payload: { runId: string; chatId: string; stepId: string; config: MultiAgentConfig; model?: string; withDependents?: boolean }): Promise<StartRunResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_RERUN_STEP, payload),

  /** Spec B 7b: the assess card's buttons and the ask_user answer. */
  runAssessFollowUp: (runId: string, steps?: Array<{ id: string; label?: string; task?: string }>): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_ASSESS_RUN_FOLLOWUP, { runId, steps }),
  finishAssess: (runId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_ASSESS_FINISH, { runId }),
  answerAssess: (runId: string, answer: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_ASSESS_ANSWER, { runId, answer }),

  /** Spec B 7a: a cited tool result for the evidence drawer; null = not stored (older runs). */
  getMultiAgentEvidence: (runId: string, agentId: string, callId: string): Promise<EvidenceRecord | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_GET_EVIDENCE, { runId, agentId, callId }),

  // Unused by UI since rectification R3 (Lock was removed); kept with its IPC so old runs and their step_locked events load.
  lockMultiAgentStep: (payload: { runId: string; stepId: string; locked: boolean; chatId?: string }): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_LOCK_STEP, payload),

  getMultiAgentSidecarStatus: (): Promise<SidecarStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_SIDECAR_STATUS),

  warmUpMultiAgent: (): Promise<SidecarStatus> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_WARM_UP),

  getMultiAgentConfig: (): Promise<MultiAgentConfig & { sidecarPort: number }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_GET_CONFIG),

  saveMultiAgentConfig: (config: MultiAgentConfig & { sidecarPort?: number }): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_SAVE_CONFIG, config),

  getMultiAgentRun: (chatId: string, runId?: string): Promise<MultiAgentRunRecord | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_GET_RUN, chatId, runId),

  getMultiAgentCatalogue: (): Promise<{ models: OpenRouterModelInfo[]; error: string | null }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_GET_CATALOGUE),

  /** Spec B 7e: a system notification when a run needs the user (shown only while the window is unfocused). */
  notifyMultiAgent: (payload: { title: string; body: string; chatId: string }): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTI_AGENT_NOTIFY, payload),

  /** The notification was clicked: open this chat's run. */
  onMultiAgentFocusRun: (cb: (chatId: string) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, chatId: string): void => cb(chatId)
    ipcRenderer.on(IPC_CHANNELS.MULTI_AGENT_FOCUS_RUN, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MULTI_AGENT_FOCUS_RUN, h)
  },

  onMultiAgentEvent: (cb: (e: AgentEvent) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, e: AgentEvent): void => cb(e)
    ipcRenderer.on(IPC_CHANNELS.MULTI_AGENT_EVENT, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MULTI_AGENT_EVENT, h)
  },

  // ── Shell utilities ──────────────────────────────────────────
  openExternal: (url: string): Promise<void> => shell.openExternal(url),

  // ── Window state ─────────────────────────────────────────────
  isFullscreen: (): Promise<boolean> =>
    ipcRenderer.invoke('window:isFullscreen'),

  onFullscreenChange: (cb: (isFullscreen: boolean) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, val: boolean): void => cb(val)
    ipcRenderer.on('window:fullscreenChange', h)
    return () => ipcRenderer.removeListener('window:fullscreenChange', h)
  },

  // Electron 32+ removed File.path from the renderer — use webUtils.getPathForFile
  // bridged through the preload instead. Called synchronously before IPC send.
  getFilePath: (file: File): string => webUtils.getPathForFile(file),

  // ── RAG (Phase 5 stubs) ──────────────────────────────────────
  ingestFile: (filePath: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.RAG_INGEST_FILE, filePath),

  onIngestProgress: (cb: (p: unknown) => void): (() => void) => {
    const h = (_: Electron.IpcRendererEvent, p: unknown): void => cb(p)
    ipcRenderer.on(IPC_CHANNELS.RAG_INGEST_PROGRESS, h)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.RAG_INGEST_PROGRESS, h)
  },

  // ── Chat History (SQLite) ────────────────────────────────────
  getChats: (): Promise<Chat[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_GET_CHATS),

  getChatMessages: (chatId: string): Promise<StoredMessage[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_GET_MESSAGES, chatId),

  newChat: (id: string, title: string, mode?: ChatMode): Promise<Chat> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_NEW_CHAT, id, title, mode),

  deleteChat: (chatId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_DELETE_CHAT, chatId),

  renameChat: (chatId: string, title: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_RENAME_CHAT, chatId, title),

  starChat: (chatId: string, starred: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_STAR_CHAT, chatId, starred),

  saveMessage: (
    chatId:           string,
    id:               string,
    role:             string,
    content:          string,
    attachmentsJson?: string | null,
    toolCallJson?:    string | null,
    blocksJson?:      string | null,
    transcriptJson?:  string | null,
  ): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_SAVE_MESSAGE, chatId, id, role, content, attachmentsJson, toolCallJson, blocksJson, transcriptJson),

  // ── Chat PDF export ───────────────────────────────────────────
  exportChatPdf: (chatId: string): Promise<ExportChatPdfResult> =>
    ipcRenderer.invoke(IPC_CHANNELS.CHAT_EXPORT_PDF, chatId),

  // One-way — used only inside the hidden print window to signal that
  // all messages (including async Mermaid/ECharts renders) have settled.
  notifyPrintReady: (): void =>
    ipcRenderer.send(IPC_CHANNELS.CHAT_EXPORT_PDF_READY),
  // ── Zoom Utilities ───────────────────────────────────────────
  getZoomLevel: (): number => webFrame.getZoomLevel(),
  setZoomLevel: (level: number): void => webFrame.setZoomLevel(level),
}

contextBridge.exposeInMainWorld('api', api)

export type ElectronAPI = typeof api
