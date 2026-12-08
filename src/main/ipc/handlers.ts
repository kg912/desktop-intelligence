import { ipcMain, shell, WebContents, app, dialog, BrowserWindow, Notification } from 'electron'
import { notifyNeedsYou } from '../services/multiAgentNotify'
import { join, isAbsolute } from 'path'
import fs from 'fs'
import { is } from '@electron-toolkit/utils'
import { IPC_CHANNELS, providerToSave } from '../../shared/types'
import { modelConnectionManager, mtplxConnectionManager } from '../managers/ModelConnectionManager'
import { lmsDaemonManager, findLmsBinary } from '../managers/LMSDaemonManager'
import { mtplxDaemonManager } from '../managers/MTPLXDaemonManager'
import { describeUnsafePort, portFromUrl } from '../../shared/unsafePorts'
import { agentRoundLimit, agentSpendCap } from '../../shared/agentLimits'
import { findLocalServers } from '../services/mtplxDiscovery'
import { chatService } from '../services/ChatService'
import { processFile } from '../services/FileProcessorService'

import { pythonWorker } from '../services/PythonWorkerService'
import { savePlot, searchPlots } from '../services/PlotStore'
import { observabilityService } from '../services/ObservabilityService'
import { evidenceFromLog, withRecoveredClaims } from '../services/multiAgentClaimRecovery'
import { getSandboxStatus } from '../services/sandbox/sandboxStatus'
import type { DebugPrefs } from '../services/ObservabilityService'
import {
  getDB,
  getAllChats,
  createChat,
  claimChatMode,
  getChatMessages,
  saveMessage,
  deleteChatById,
  renameChatById,
  setCompactedSummary,
  getChatSystemInstructions,
  setChatSystemInstructions,
  starChatById,
  listMultiAgentRunHistory,
} from '../services/DatabaseService'
import { retrieve as ragRetrieve, buildContextEnvelope } from '../services/rag/RagRetrievalService'
import type {
  ConnectionState,
  DaemonState,
  ChatSendPayload,
  AttachmentFilePayload,
  ProcessedAttachment,
  Chat,
  StoredMessage,
  ModelConfig,
  ReloadModelPayload,
  ReloadResult,
  GenerationSettings,
  AvailableModel,
  AppInitPayload,
  StorePlotPayload,
  CompactPayload,
  CompactResult,
  ExportChatPdfResult,
  MultiAgentStartPayload,
  SidecarStatus,
  MultiAgentConfig,
  HitlResponse,
} from '../../shared/types'
import { DEFAULT_SIDECAR_PORT, multiAgentSidecar } from '../services/MultiAgentSidecarManager'
import { getMultiAgentCoordinator } from '../services/multiAgentRuntime'
import { getOpenRouterCatalogue } from '../services/OpenRouterCatalogue'
import { migrateMultiAgentRounds, sanitizeMultiAgentConfig } from '../../shared/multiAgentModels'
import type { OpenRouterModelInfo } from '../../shared/multiAgentModels'
import { DEFAULT_MODEL_ID } from '../../shared/types'
import type { AgentStep } from '../../shared/types'
import { exaUsageSummary, resetExaUsage, setExaStartingCredit } from '../services/search/ExaUsageLedger'
import { parseStartingCredit } from '../../shared/webSearch'
import { foldSnippets } from '../../shared/snippets'
import { withSkills, skillDrafts } from '../services/skills/skillServiceInstance'
import type { SkillBlock } from '../../shared/skills'
import { randomUUID } from 'crypto'
import { cloudModelState, daemonReady, definedOnly, sanitizeGenerationPatch, stripEosFromMessages, sanitizeWebSearchPatch, webSearchSettingsPayload } from './handlerHelpers'
import type { WebSearchSettingsPayload } from '../../shared/webSearch'
import { readSettings, writeSettings } from '../services/SettingsStore'
import { normalizeMtplxBaseUrl } from '../services/providerEndpoint'
import { fetchLmsModels, lmsModelInfo, lmsRuntime, setLmsServerStart, setLmsWarmUp } from '../services/lms'
import type { ThinkingMode } from '../../shared/types'
import { findModel, sanitizeLmsLoadSettings, sanitizeModelLoadSettings } from '../../shared/lmsLoad'
import { mcpServerManager } from '../services/McpServerManager'

// ── Settings helpers (module-level, used by the two Settings handlers) ──────

/**
 * Spawn `lms <args>` and resolve with stdout when the process exits cleanly.
 * Rejects on non-zero exit or timeout.
 */
async function runLmsArgs(bin: string, args: string[], timeoutMs = 10_000): Promise<string> {
  const { spawn } = await import('child_process')
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
    const out: string[] = []
    const err: string[] = []

    proc.stdout.on('data', (d: Buffer) => out.push(d.toString()))
    proc.stderr.on('data', (d: Buffer) => {
      const line = d.toString().trim()
      if (line) {
        err.push(line)
        console.log(`[Settings/lms] ${line}`)
      }
    })

    const timer = setTimeout(() => {
      proc.kill('SIGTERM')
      reject(new Error(`lms ${args[0]} timed out after ${timeoutMs / 1000}s`))
    }, timeoutMs)

    proc.on('close', (code: number | null) => {
      clearTimeout(timer)
      if (code === 0 || code === null) resolve(out.join(''))
      else reject(new Error(`lms ${args[0]} exited ${code}: ${err.join(' ').slice(0, 200)}`))
    })

    proc.on('error', (e: Error) => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

/**
 * Parse model ID and context length from `lms ps` stdout.
 * Uses conservative regex — only matches unambiguous context-size fields.
 * Does NOT match token-usage counts (e.g. "4096 ctx used").
 */
function parseLmsPs(output: string): { modelId: string | null; contextLength: number | null } {
  console.log('[Settings] lms ps raw output:', output)

  // Context length patterns — ordered from most specific to least.
  // IMPORTANT: pattern 3 was removed because "/(\d{4,6})\s*(?:tokens?|ctx)/i" also
  // matches token-usage counts like "4096 ctx" and "4096 tokens used", which
  // incorrectly returns the session's used-tokens value instead of the max context.
  const ctxPatterns: RegExp[] = [
    // "context length: 65536", "context_size: 65536" — named field with keyword
    /context[_\s-](?:length|size|window)\s*[:\s]+(\d{4,})/i,
    // "n_ctx: 65536"
    /n_ctx\s*[:\s]+(\d{4,})/i,
    // "context: 65536" but NOT "context: 4096 / 65536" (used/total — skip)
    /context\s*:\s*(\d{4,})(?!\s*\/)/i,
    // table cell with ≥5 digits (65536, 131072) — avoids 4-digit usage counts
    /\|\s*(\d{5,6})\s*\|/,
  ]
  let contextLength: number | null = null
  for (const re of ctxPatterns) {
    const m = output.match(re)
    if (m) {
      contextLength = parseInt(m[1], 10)
      break
    }
  }

  // Extract model identifier — covers "Identifier: qwen3.5-35b-a3b", HuggingFace paths, etc.
  // NOTE: removed /model[:\s]+/ pattern — it matched table headers ("MODEL   STATUS")
  // and placeholder text ("lms load <model path>") producing "status" or "path".
  const idPatterns: RegExp[] = [
    /identifier[:\s]+([a-z0-9][a-z0-9._/-]+)/i,
    /(mlx-community\/[\w.-]+)/i,
    /(qwen[\w.-]+)/i,
    /(lmstudio-community\/[\w.-]+)/i,
    /(bartowski\/[\w.-]+)/i,
  ]
  let modelId: string | null = null
  for (const re of idPatterns) {
    const m = output.match(re)
    if (m) {
      modelId = m[1].trim()
      break
    }
  }

  console.log(`[Settings] lms ps parsed: modelId="${modelId}" contextLength=${contextLength}`)
  return { modelId, contextLength }
}

/**
 * Returns true when the user message plausibly references a previously
 * generated chart — triggers Image RAG plot retrieval.
 */
function referencesPlot(msg: string): boolean {
  return /\b(chart|graph|plot|visuali[sz]|figure|fig|earlier|previous|that\s+one|last\s+chart|earlier\s+chart|old\s+chart|the\s+one|showed?\s+me|made?\s+(a|that)|generated)\b/i.test(msg)
}

/**
 * registerIpcHandlers
 * All ipcMain.handle / ipcMain.on calls live here — nowhere else.
 */
/** Spec B 7d: the edited plan from pre-flight, shape-checked (the sidecar validates dependencies, cycles and limits). */
function editedSteps(steps: unknown): AgentStep[] | undefined {
  if (!Array.isArray(steps)) return undefined
  return steps.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object').slice(0, 20).map((s) => ({
    id: String(s.id ?? '').slice(0, 20), label: String(s.label ?? '').slice(0, 200), stage: 'worker' as const, role: String(s.role ?? 'Researcher').slice(0, 60),
    model: String(s.model ?? '').slice(0, 120), phase: Number(s.phase) || 1,
    dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String).slice(0, 20) : [],
    ...(typeof s.task === 'string' && s.task.trim() ? { task: s.task.slice(0, 1_000) } : {}),
    ...(typeof s.condition === 'string' && s.condition.trim() ? { condition: s.condition.slice(0, 300) } : {}),
    ...(Array.isArray(s.covers) ? { covers: s.covers.map(String).slice(0, 25) } : {}),
    ...(typeof s.budgetUsd === 'number' && s.budgetUsd >= 0 ? { budgetUsd: s.budgetUsd } : {}),
  }))
}

/** The thinking mode of the last chat send, for the warm-up's template fields (the renderer starts in thinking). */
let lastThinkingMode: ThinkingMode | undefined = 'thinking'

export function registerIpcHandlers(webContents: () => WebContents | null): void {
  const send = (channel: string, payload: unknown): void => {
    const wc = webContents()
    if (wc && !wc.isDestroyed()) wc.send(channel, payload)
  }

  const CLOUD_PROVIDERS: readonly string[] = ['nvidia', 'ollama', 'openrouter']
  const isCloud = (bp: string): boolean => CLOUD_PROVIDERS.includes(bp)

  /**
   * True for every backend whose model loading is NOT driven by the `lms` CLI.
   * Cloud providers load nothing locally; MTPLX loads models through its own
   * app/CLI config, which DI does not drive. Running `lms load` for any of them
   * would reach into LM Studio, which is not the active backend.
   */
  const skipsLmsCli = (bp: string): boolean => isCloud(bp) || bp === 'mtplx'

  /** The connection poller that watches whichever local backend is active. */
  const activeConnectionManager = (bp: string) =>
    bp === 'mtplx' ? mtplxConnectionManager : modelConnectionManager

  // ── Model Connection ────────────────────────────────────────
  ipcMain.handle(IPC_CHANNELS.MODEL_GET_STATUS, async (): Promise<ConnectionState> => {
    const s = readSettings()
    const bp = s.backendProvider ?? 'lmstudio'
    if (isCloud(bp)) return cloudModelState(s, bp)
    return activeConnectionManager(bp).getState()
  })

  ipcMain.handle(IPC_CHANNELS.MODEL_FORCE_POLL, async (): Promise<ConnectionState> => {
    const s = readSettings()
    const bp = s.backendProvider ?? 'lmstudio'
    if (isCloud(bp)) return cloudModelState(s, bp)
    return activeConnectionManager(bp).forcePoll()
  })

  // Only one poller is ever started (see src/main/index.ts), so the inactive
  // manager never emits — subscribing to both is safe and avoids a provider check.
  modelConnectionManager.on('statusChange', (state: ConnectionState) =>
    send(IPC_CHANNELS.MODEL_STATUS_CHANGE, state)
  )
  mtplxConnectionManager.on('statusChange', (state: ConnectionState) =>
    send(IPC_CHANNELS.MODEL_STATUS_CHANGE, state)
  )

  // ── Daemon ──────────────────────────────────────────────────
  // These report the LM STUDIO daemon only. MTPLX gets its own channels below —
  // when MTPLX is active the LM Studio daemon is never started, so a synthetic
  // 'ready' is returned rather than a permanently-idle real state.
  ipcMain.handle(IPC_CHANNELS.DAEMON_GET_STATE, async (): Promise<DaemonState> => {
    if (skipsLmsCli(readSettings().backendProvider ?? 'lmstudio')) {
      return daemonReady()
    }
    return lmsDaemonManager.getState()
  })

  ipcMain.handle(IPC_CHANNELS.DAEMON_RETRY, async (): Promise<DaemonState> => {
    if (skipsLmsCli(readSettings().backendProvider ?? 'lmstudio')) {
      return daemonReady()
    }
    await lmsDaemonManager.retry()
    return lmsDaemonManager.getState()
  })

  lmsDaemonManager.on('stateChange', (state: DaemonState) =>
    send(IPC_CHANNELS.DAEMON_STATE_CHANGE, state)
  )

  // ── LM Studio load state, readiness, load settings (specs/lms-load-controls.md) ──
  // The poller's model list drives the state between loads; a finished load re-polls so the status follows at once.
  modelConnectionManager.on('models', (models) => lmsRuntime.observe(models))
  setLmsWarmUp((signal, modelKey) => chatService.warmUp(modelKey, lastThinkingMode, signal))
  setLmsServerStart(() => lmsDaemonManager.ensureServer())
  lmsRuntime.on('state', (state) => {
    send(IPC_CHANNELS.LMS_LOAD_STATE_CHANGE, state)
    if (state.phase === 'loaded' || state.phase === 'failed') modelConnectionManager.pollNow().catch(() => { /* non-fatal */ })
  })
  ipcMain.handle(IPC_CHANNELS.LMS_LOAD_STATE_GET, async () => lmsRuntime.getState())
  // Start or join the one load (a queued message, Retry). Resolves when ready or failed.
  ipcMain.handle(IPC_CHANNELS.LMS_ENSURE_READY, async () => lmsRuntime.ensureReady())
  // Persist only (trust boundary: key and settings sanitised). The reload that applies them is settings:reloadModel.
  ipcMain.handle(IPC_CHANNELS.LMS_SAVE_MODEL_SETTINGS, async (_, modelKey: unknown, settings: unknown) => {
    if (typeof modelKey !== 'string' || !modelKey.trim() || modelKey.length > 512) throw new Error('Invalid model key')
    const map = { ...sanitizeLmsLoadSettings(readSettings().lmsLoadSettings) }
    const one = sanitizeModelLoadSettings(settings)
    if (Object.keys(one).length) map[modelKey] = one
    else delete map[modelKey]
    writeSettings({ lmsLoadSettings: map })
    return map
  })
  ipcMain.handle(IPC_CHANNELS.LMS_MODEL_INFO, async (_, modelKey: unknown) =>
    typeof modelKey === 'string' && modelKey ? lmsModelInfo(modelKey) : { format: null, tableBytes: null })

  // ── MTPLX daemon ────────────────────────────────────────────
  // Independent of the LM Studio daemon above — separate channels so both can
  // report state without one overwriting the other.
  ipcMain.handle(IPC_CHANNELS.MTPLX_DAEMON_GET_STATE, async (): Promise<DaemonState> => {
    if ((readSettings().backendProvider ?? 'lmstudio') !== 'mtplx') {
      return daemonReady()
    }
    return mtplxDaemonManager.getState()
  })

  ipcMain.handle(IPC_CHANNELS.MTPLX_DAEMON_RETRY, async (): Promise<DaemonState> => {
    if ((readSettings().backendProvider ?? 'lmstudio') !== 'mtplx') {
      return daemonReady()
    }
    await mtplxDaemonManager.retry()
    return mtplxDaemonManager.getState()
  })

  // Where is MTPLX actually listening? Used by the offline screen when the saved address is wrong.
  ipcMain.handle(IPC_CHANNELS.MTPLX_FIND_SERVERS, async () => {
    const saved = readSettings().mtplxBaseUrl
    return findLocalServers((saved ? portFromUrl(saved) : null) ?? undefined)
  })

  ipcMain.handle(IPC_CHANNELS.MTPLX_LIST_MODELS, async () => ({
    ...(await mtplxDaemonManager.listInstalledModels()),
    selected: readSettings().mtplxServeModel || null,
  }))

  mtplxDaemonManager.on('stateChange', (state: DaemonState) =>
    send(IPC_CHANNELS.MTPLX_DAEMON_STATE_CHANGE, state)
  )

  // ── File processing ─────────────────────────────────────────
  ipcMain.handle(
    IPC_CHANNELS.FILE_PROCESS,
    async (_, filePayload: AttachmentFilePayload): Promise<ProcessedAttachment> => {
      return processFile(filePayload)
    }
  )

  // ── Chat — streaming ────────────────────────────────────────
  /**
   * chat:send
   *
   * Enrichment pipeline before forwarding to ChatService:
   *   1. Routing guard — does this chat have documents? (sets hasDocuments)
   *   2. v2 RAG envelope — inline docs + hybrid retrieval, passed as ragContext
   *   3. Plot image RAG — past charts the user refers to, as image attachments
   *   4. EOS sanitise — strip special tokens from message content
   *   5. chatService.send()
   */
  ipcMain.handle(IPC_CHANNELS.CHAT_SEND, async (_, payload: ChatSendPayload): Promise<void> => {
    const wc = webContents()
    if (!wc || wc.isDestroyed()) return
    // Mode lock: an agent chat never takes a regular send.
    const modeError = payload.chatId ? claimChatMode(payload.chatId, 'single') : null
    if (modeError) throw new Error(modeError)
    const settings = readSettings()

    // Model is dictated by the frontend (ModelStore). Fall back to DEFAULT_MODEL_ID
    // if the payload field is absent (e.g. during browser mock / unit tests).
    const modelId       = payload.model ?? DEFAULT_MODEL_ID
    const lastUserMsg   = [...payload.messages].reverse().find((m) => m.role === 'user')
    const userMessageText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : ''

    // BASE_SYSTEM_PROMPT and date injection are assembled by ChatService.buildMessages().
    // handlers.ts must NOT add them here — they would be duplicated in every request.
    const systemParts: string[] = []
    // Custom instructions have one owner: the renderer merges the saved global prompt and the chat's own and sends them
    // in payload.systemPrompt (specs/agent-harness-reliability.md 5.11, F11: adding the saved one here sent it twice).
    // A payload without instructions (a caller other than the chat) still gets the saved prompt.
    if (payload.systemPrompt) systemParts.push(payload.systemPrompt)
    else if (settings.systemPrompt?.trim()) systemParts.push(settings.systemPrompt.trim())

    // ── 1. Routing guard: check if this chat has local documents ──
    // If the chat has files ingested into the vector DB, SKIP web search
    // entirely — the local RAG pipeline is always preferred over a network
    // call that may timeout and delay the response.
    let chatHasDocuments = false
    let ragContextEnvelope: string | undefined
    if (payload.chatId) {
      try {
        const db  = getDB()
        const row = db
          .prepare('SELECT COUNT(*) AS n FROM documents WHERE chat_id = ?')
          .get(payload.chatId) as { n: number }
        chatHasDocuments = row.n > 0
        console.log(`[Routing] chatId=${payload.chatId} hasDocuments=${chatHasDocuments} (${row.n} doc(s))`)
      } catch (err) {
        console.error('[Routing] document check failed:', err)
      }
    }



    // ── 3. v2 RAG context retrieval + envelope ──────────────────────────────
    // Builds ONE structured context envelope containing inline docs (full text)
    // and/or retrieved passages from indexed docs, then splices it as a single
    // system message immediately before the last user turn.
    // Doc-free chats: zero queries, zero added messages.
    if (payload.chatId) {
      try {
        const db = getDB()

        // Resolve current context window for inline truncation cap
        const { contextLength } = settings
        const contextWindow = typeof contextLength === 'number' && contextLength > 0 ? contextLength : 32768

        // ── Inline documents: small docs stored in full ──────────────────────
        const inlineRows = db.prepare(
          `SELECT d.name AS doc_name, it.text
           FROM   doc_inline_text it
           JOIN   documents d ON d.id = it.doc_id
           WHERE  d.chat_id = ?`
        ).all(payload.chatId) as Array<{ doc_name: string; text: string }>

        const inlineTexts = inlineRows.map(r => ({ docName: r.doc_name, text: r.text }))

        // ── Indexed documents: hybrid retrieval ──────────────────────────────
        const hasIndexed = (db.prepare(
          `SELECT COUNT(*) AS n FROM documents WHERE chat_id = ? AND mode = 'indexed'`
        ).get(payload.chatId) as { n: number }).n > 0

        let ragResult: Awaited<ReturnType<typeof ragRetrieve>> | null = null
        if (hasIndexed && lastUserMsg) {
          try {
            const _ragVerbose = settings.ragVerboseTrace ?? false
            ragResult = await ragRetrieve(userMessageText, payload.chatId,
              undefined, undefined, { captureTrace: _ragVerbose })
          } catch (err) {
            console.error('[RAG] retrieve() failed:', err)
          }
        }

        // ── Observability trace ──────────────────────────────────────────────
        if (ragResult) {
          const { lexicalCount, vectorCount, fusedCount, hits, tokensUsed, degradedMode, noHit } = ragResult
          console.log(
            `[RAG] query="${userMessageText.slice(0, 80)}" ` +
            `lex=${lexicalCount} vec=${vectorCount} fused=${fusedCount} ` +
            `final=${hits.length} tokens=${tokensUsed} ` +
            `degraded=${degradedMode} noHit=${noHit}`
          )
          if (ragResult.trace) {
            observabilityService.emitRagEvent({ type: 'rag_query', ts: Date.now(), payload: ragResult.trace as unknown as Record<string, unknown> })
          } else {
            observabilityService.emitRagEvent({
              type: 'rag_query', ts: Date.now(),
              payload: { query: userMessageText, chatId: payload.chatId, lexicalCount, vectorCount, fusedCount, hitsCount: hits.length, tokensUsed, degradedMode, noHit, rerankUsed: ragResult.rerankUsed },
            })
          }
        }

        // ── Build envelope and pass via ragContext ───────────────────────────
        // The envelope is NOT spliced into the messages here — instead it is
        // carried as payload.ragContext so buildMessages() can insert it as an
        // untrimmed system message (immune to token-budget trim) immediately
        // before the last user turn.
        const hasContent = inlineTexts.length > 0 || (ragResult !== null)
        if (hasContent) {
          const envelope = buildContextEnvelope({
            passages:        ragResult?.hits ?? [],
            noHit:           ragResult?.noHit ?? false,
            inlineTexts,
            indexedDocNames: ragResult?.docNames ?? [],
            contextWindow,
          })

          if (envelope) {
            ragContextEnvelope = envelope
            console.log(
              `[RAG] CONTEXT ENVELOPE READY — passing via ragContext field ` +
              `(chatId=${payload.chatId}, ${envelope.length} chars): ` +
              envelope.slice(0, 120).replace(/\n/g, ' ') + '…'
            )
          }
        }
      } catch (ragErr) {
        console.error('[RAG] v2 retrieval block failed (non-fatal):', ragErr)
      }
    }

    // ── 7. Image RAG — retrieve stored plots if user references a past chart ──
    // When the user's message contains phrases like "that chart", "earlier graph",
    // "the MSFT visualization", etc., we search the PlotStore for matching charts
    // and inject them as vision image_url attachments on the current turn.
    // Old chart turns in history are already stubbed by ChatService.buildMessages().
    let enrichedPayload: ChatSendPayload = {
      ...payload,
      warmUp:       undefined,   // main process only
      messages:     payload.messages,
      systemPrompt: systemParts.join('\n\n') || undefined,
      hasDocuments: chatHasDocuments,   // suppresses web search Step 1 when RAG docs are present
      ...(ragContextEnvelope ? { ragContext: ragContextEnvelope } : {}),
    }

    if (payload.chatId && referencesPlot(userMessageText)) {
      try {
        const plots = searchPlots(payload.chatId, userMessageText)
        if (plots.length > 0) {
          console.log(
            `[PlotRAG] 🖼  Found ${plots.length} relevant plot(s): ` +
            plots.map((p) => `"${p.caption}"`).join(', ')
          )
          const { readFileSync } = await import('fs')
          const plotAttachments: ProcessedAttachment[] = plots
            .map((p): ProcessedAttachment | null => {
              try {
                const imgBuf  = readFileSync(p.imagePath)
                const dataUrl = `data:image/png;base64,${imgBuf.toString('base64')}`
                return { id: p.id, name: p.caption || 'chart', kind: 'image', dataUrl, inject: null }
              } catch {
                console.warn(`[PlotRAG] Could not read plot file: ${p.imagePath}`)
                return null
              }
            })
            .filter((a): a is ProcessedAttachment => a !== null)

          if (plotAttachments.length > 0) {
            enrichedPayload = {
              ...enrichedPayload,
              attachments: [...(enrichedPayload.attachments ?? []), ...plotAttachments],
            }
            console.log(`[PlotRAG] ✅ Injected ${plotAttachments.length} retrieved chart(s) as vision attachments`)
          }
        }
      } catch (err) {
        console.warn('[PlotRAG] searchPlots failed (non-fatal):', err)
      }
    }

    // ── Skills: /skill-name commands, this turn only (SKILLS spec §05, §16) ──
    // Resolved on the TYPED text before snippets are folded in, so pasted text can never trigger a skill. Loaded
    // commands are stripped from what the model receives (the bubble keeps them); bodies ride as skillContext.
    {
      const msgs = enrichedPayload.messages
      const li = msgs.map((m) => m.role).lastIndexOf('user')
      const typed = li >= 0 ? msgs[li].content : null
      const ctx = { provider: settings.backendProvider ?? 'lmstudio' }
      const text = typeof typed === 'string' ? typed : ''
      const contexts: string[] = []
      if (text.includes('/')) {
        const r = withSkills(null, (s) => s.resolveSlash(text, payload.chatId, ctx))
        if (r) {
          for (const b of r.blocks) send(IPC_CHANNELS.CHAT_STREAM_SKILL, b)
          if (r.text !== text) enrichedPayload = { ...enrichedPayload, messages: msgs.map((m, i) => (i === li ? { ...m, content: r.text } : m)) }
          if (r.context) contexts.push(r.context)
        }
      }
      // Builder "Test in chat" (§08): the draft is forced active for this turn, exactly as it would be injected.
      if (payload.testSkillDraftId) {
        const t = withSkills(null, () => {
          const dr = skillDrafts().get(payload.testSkillDraftId!)
          if (!dr) return null
          const c = skillDrafts().check(dr)
          return { dr, c }
        })
        if (t) {
          const block: SkillBlock = { id: randomUUID(), type: 'skill', slug: t.dr.name || 'untitled', origin: 'created', tier: 'unscanned', trigger: 'slash', phase: 'done', contentHash: '', files: [{ path: 'SKILL.md', tokens: t.c.bodyTokens }], tokens: t.c.bodyTokens, description: t.dr.description, draft: true }
          send(IPC_CHANNELS.CHAT_STREAM_SKILL, block)
          contexts.push(t.c.injected)
        }
      }
      if (contexts.length) enrichedPayload = { ...enrichedPayload, skillContext: contexts.join('\n\n') }
    }

    // ── Pasted-text snippets → untrusted [Document: …] blocks (spec INPUT_BOX §6) ──
    // Folded here, after userMessageText (RAG query, routing) was taken from the typed text alone,
    // and before the EOS strip below, so snippet text is sanitised like every other content field.
    enrichedPayload = { ...enrichedPayload, messages: foldSnippets(enrichedPayload.messages) }

    // ── DEBUG: log what the model will actually receive ──────────────────────
    console.log(`\n${'='.repeat(80)}`)
    console.log(`🔍 FINAL WIRE PAYLOAD DEBUG — chatId=${enrichedPayload.chatId ?? 'none'}`)
    console.log(`Total messages in wire: ${enrichedPayload.messages?.length ?? 0}`)
    for (let _di = 0; _di < (enrichedPayload.messages?.length ?? 0); _di++) {
      const _dm = enrichedPayload.messages[_di]
      const _content = typeof _dm.content === 'string' ? _dm.content : JSON.stringify(_dm.content)
      console.log(`  [${_di}] role=${_dm.role} chars=${_content.length} preview="${_content.slice(0, 120).replace(/\n/g, '↵')}…"`)
    }
    console.log(`Attachments in payload: ${enrichedPayload.attachments?.length ?? 0}`)
    for (const _da of (enrichedPayload.attachments ?? [])) {
      console.log(`  attachment: name="${_da.name}" kind=${_da.kind} injectChars=${_da.inject?.length ?? 0} hasDataUrl=${!!_da.dataUrl}`)
    }
    if (enrichedPayload.ragContext) {
      console.log(`ragContext: ${enrichedPayload.ragContext.length} chars — preview="${enrichedPayload.ragContext.slice(0, 120).replace(/\n/g, '↵')}…"`)
    } else {
      console.log(`ragContext: (none)`)
    }
    console.log(`${'='.repeat(80)}\n`)

    // ── EOS sanitise ──────────────────────────────────────────────────────
    // Strip special tokens from message content before ChatService sees them.
    // Tool results can carry HuggingFace tokenizer JSON ("pad_token":"<|endoftext|>"),
    // and this strip lives here (not only in ChatService) because a Vite
    // recompilation quirk once left ChatService's own strip not firing.
    enrichedPayload = { ...enrichedPayload, messages: stripEosFromMessages(enrichedPayload.messages) }

    // LM Studio (specs/lms-load-controls.md 6, 7): no chat request before the selected model is loaded and warmed up.
    // Starts or joins the one load, so just-in-time loading (after an idle unload too) can never start a second one.
    const ready = await lmsRuntime.ensureReady()
    if (!ready.ok) throw new Error(`The model did not load: ${ready.error ?? 'unknown error'}`)
    lastThinkingMode = payload.thinkingMode ?? lastThinkingMode

    try {
      await chatService.send(enrichedPayload, modelId, wc)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(`[Chat] chatService.send() threw: ${msg}`)
      send(IPC_CHANNELS.CHAT_ERROR, msg)
    }
  })

  /**
   * chat:abort — fire-and-forget from renderer
   */
  ipcMain.on(IPC_CHANNELS.CHAT_ABORT, () => {
    chatService.abort()
  })


  // ── Matplotlib rendering ─────────────────────────────────────
  /**
   * python:render
   *
   * Delegates to PythonWorkerService — a persistent python3 process that
   * pre-imports matplotlib/numpy/scipy once at startup, cutting per-render
   * latency from ~3-4s (cold spawn) to ~200ms (warm worker).
   * Falls back to one-shot spawn automatically if the worker is not ready.
   */
  ipcMain.handle(
    IPC_CHANNELS.PYTHON_RENDER,
    async (_evt, userCode: string): Promise<{ success: boolean; imageBase64?: string; error?: string }> => {
      console.log('[Python] Rendering chart via persistent worker…')
      const result = await pythonWorker.render(userCode)
      if (result.success) {
        console.log(`[Python] ✅ Chart rendered (${result.imageBase64?.length ?? 0} base64 chars)`)
      } else {
        console.error('[Python] ❌ Chart render failed:', result.error)
      }
      return result
    }
  )

  /**
   * plot:store
   *
   * Called by MatplotlibBlock in the renderer after a successful render.
   * Saves the chart PNG to disk and inserts a metadata row into plot_store
   * so the model can retrieve and re-display it in future turns via Image RAG.
   */
  ipcMain.handle(
    IPC_CHANNELS.PLOT_STORE,
    (_evt, payload: StorePlotPayload): { id: string } => {
      const { chatId, code, imageBase64, caption } = payload
      const id = savePlot(chatId, code, imageBase64, caption)
      return { id }
    }
  )

  // ── Chat History (SQLite) ───────────────────────────────────

  ipcMain.handle(IPC_CHANNELS.DB_GET_CHATS, (): Chat[] =>
    getAllChats()
  )

  ipcMain.handle(IPC_CHANNELS.DB_GET_MESSAGES, (_, chatId: string): StoredMessage[] =>
    getChatMessages(chatId)
  )

  ipcMain.handle(IPC_CHANNELS.DB_NEW_CHAT, (_, id: string, title: string, mode?: string): Chat =>
    createChat(id, title, mode === 'multi-agent' ? 'multi-agent' : 'single')
  )

  ipcMain.handle(IPC_CHANNELS.DB_DELETE_CHAT, async (_, chatId: string): Promise<void> => {
    deleteChatById(chatId)
    // A deleted chat loses its file-access grants, denials and read ledger.
    const { forgetFsChat } = await import('../services/fs/fsAccessInstance')
    forgetFsChat(chatId)
    // Its shell, jobs and working copies end with it (specs/agent-shell-and-parity.md 3.5).
    const { shellService, shellTools, shellViews } = await import('../services/shell/shellInstance')
    shellTools.forgetChat(chatId)
    await shellService.cancelChat(chatId)
    await shellViews.removeChat(chatId) // v3 V13: its runs' worker shell views
  })

  ipcMain.handle(IPC_CHANNELS.DB_RENAME_CHAT, (_, chatId: string, title: string): void =>
    renameChatById(chatId, title)
  )

  ipcMain.handle(
    IPC_CHANNELS.DB_SAVE_MESSAGE,
    (_, chatId: string, id: string, role: string, content: string, attachmentsJson?: string, toolCallJson?: string, blocksJson?: string, transcriptJson?: string): void =>
      saveMessage(chatId, id, role, content, attachmentsJson ?? null, toolCallJson ?? null, blocksJson ?? null, transcriptJson ?? null)
  )

  ipcMain.handle(IPC_CHANNELS.DB_STAR_CHAT, (_, chatId: string, starred: boolean): void =>
    starChatById(chatId, starred)
  )

  /**
   * chat:exportPdf
   *
   * Renders a chat to PDF via a hidden BrowserWindow loading the same app
   * bundle with `?print=<chatId>` — App.tsx swaps in PrintChatView, which
   * mounts every message unvirtualized (real Mermaid/ECharts renders, not a
   * DOM screenshot of whatever happened to be scrolled into view).
   */
  ipcMain.handle(
    IPC_CHANNELS.CHAT_EXPORT_PDF,
    async (event, chatId: string): Promise<ExportChatPdfResult> => {
      const parentWindow = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getAllWindows()[0]

      const chat = getAllChats().find((c) => c.id === chatId)
      const titleSlug = (chat?.title ?? 'chat')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'chat'
      const dateStr = new Date().toISOString().slice(0, 10)

      const saveResult = await dialog.showSaveDialog(parentWindow, {
        title: 'Export Chat as PDF',
        defaultPath: join(app.getPath('downloads'), `${titleSlug}-${dateStr}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      })
      if (saveResult.canceled || !saveResult.filePath) {
        return { success: false }
      }

      let printWindow: BrowserWindow | null = null
      try {
        printWindow = new BrowserWindow({
          show: false,
          backgroundColor: '#0f0f0f',
          webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            webSecurity: true,
          },
        })
        const printWebContents = printWindow.webContents

        // Wait for PrintChatView's explicit readiness signal (all messages
        // mounted + Mermaid/ECharts settled), with a hard fallback so a
        // malformed chat can never hang the export indefinitely.
        const readyPromise = new Promise<void>((resolve) => {
          let settled = false
          const finish = (): void => {
            if (settled) return
            settled = true
            ipcMain.removeListener(IPC_CHANNELS.CHAT_EXPORT_PDF_READY, onReady)
            resolve()
          }
          const onReady = (readyEvent: Electron.IpcMainEvent): void => {
            if (readyEvent.sender !== printWebContents) return
            finish()
          }
          ipcMain.on(IPC_CHANNELS.CHAT_EXPORT_PDF_READY, onReady)
          setTimeout(finish, 4000)
        })

        if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
          const url = new URL(process.env['ELECTRON_RENDERER_URL'])
          url.searchParams.set('print', chatId)
          await printWindow.loadURL(url.toString())
        } else {
          await printWindow.loadFile(join(__dirname, '../renderer/index.html'), {
            query: { print: chatId },
          })
        }

        await readyPromise

        const pdfBuffer = await printWebContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
        })

        await fs.promises.writeFile(saveResult.filePath, pdfBuffer)
        return { success: true, path: saveResult.filePath }
      } catch (err) {
        console.error('[Export] PDF export failed:', err)
        return { success: false, error: err instanceof Error ? err.message : String(err) }
      } finally {
        if (printWindow && !printWindow.isDestroyed()) printWindow.destroy()
      }
    }
  )

  // ── Settings: model config via lms CLI ─────────────────────────
  //
  // The LM Studio /api/v0/models/load and /api/v0/models/unload REST
  // endpoints do not exist in all versions (they return 200 with body
  // {"error":"Unexpected endpoint or method."}).
  //
  // Instead we use the `lms` CLI — the same binary already used by
  // LMSDaemonManager:
  //   • `lms ps`                              → reads loaded model + context
  //   • `lms unload --all`                    → unloads whatever is running
  //   • `lms load <id> --context-length <N>`  → loads with new n_ctx
  //
  // Helpers (runLmsArgs, parseLmsPs) are defined at module scope above
  // registerIpcHandlers; findLmsBinary comes from LMSDaemonManager.

  // ── Fallback helper: parse a /api/v0/models entry ───────────────
  // Used when lms ps is unavailable or returns no context info.
  function extractModelConfig(entry: Record<string, unknown>): { modelId: string; contextLength: number } {
    console.log('[Settings] Raw model entry from LM Studio:', JSON.stringify(entry, null, 2))

    const modelId =
      (entry.id         as string | undefined) ??
      (entry.modelKey   as string | undefined) ??
      (entry.identifier as string | undefined) ??
      DEFAULT_MODEL_ID

    const cfg = (entry.config ?? entry.configuration ?? entry.loadedModelInfo ?? {}) as Record<string, unknown>

    const contextLength: number =
      (entry.loaded_context_length as number | undefined) ??
      (entry.loadedContextLength   as number | undefined) ??
      (entry.contextLength         as number | undefined) ??
      (entry.context_length        as number | undefined) ??
      (cfg.contextLength           as number | undefined) ??
      (cfg.context_length          as number | undefined) ??
      (cfg.nCtx                    as number | undefined) ??
      (cfg.n_ctx                   as number | undefined) ??
      32768   // do NOT fall back to max_context_length — that's the model cap, not n_ctx

    console.log(`[Settings] Resolved: modelId="${modelId}" contextLength=${contextLength}`)
    return { modelId, contextLength }
  }

  // ── settings:getModelConfig ──────────────────────────────────────
  //
  // Source-of-truth priority:
  //   1. SettingsStore (app-settings.json) — written by us on every reload,
  //      so it always reflects what context length WE loaded the model with.
  //      This is the most reliable source and avoids all lms ps parsing bugs.
  //   2. lms ps — only used on first launch (before any preference is saved).
  //      Parsing is conservative; falls through if no unambiguous value found.
  //   3. /api/v0/models GET — last resort.
  //   4. Hard-coded 32768 default.
  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_GET_MODEL,
    async (): Promise<ModelConfig> => {
      // ── 1. SettingsStore — ground truth once a preference exists ──
      // modelId and contextLength are written here on every APP_INITIALIZE / SETTINGS_RELOAD,
      // so this is the most reliable source — no lms ps parsing needed.
      const s = readSettings()
      if (s.contextLength && s.contextLength > 0) {
        const modelId = s.modelId ?? DEFAULT_MODEL_ID
        console.log(`[Settings] From SettingsStore: modelId="${modelId}" contextLength=${s.contextLength}`)
        return {
          modelId,
          contextLength:          s.contextLength,
          temperature:            s.temperature      ?? 0.7,
          topP:                   s.topP             ?? 0.95,
          maxOutputTokens:        s.maxOutputTokens  ?? 16384,
          repeatPenalty:          s.repeatPenalty    ?? 1.1,
          systemPrompt:           s.systemPrompt     ?? '',
          gpuOffload:             s.gpuOffload       ?? false,
          unlimitedOutputTokens:  s.unlimitedOutputTokens ?? false,
          lmsLoadSettings:        sanitizeLmsLoadSettings(s.lmsLoadSettings),
        }
      }

      // ── 2. lms ps — first-launch fallback (no pref saved yet) ────
      try {
        const lmsBin = findLmsBinary()
        if (lmsBin) {
          const psOut = await runLmsArgs(lmsBin, ['ps'], 5_000)
          const { modelId: psModelId, contextLength: psCtx } = parseLmsPs(psOut)
          if (psCtx && psCtx > 0) {
            return { modelId: psModelId ?? DEFAULT_MODEL_ID, contextLength: psCtx }
          }
          console.warn('[Settings] lms ps returned no context length — trying REST API')
        }
      } catch (err) {
        console.warn('[Settings] lms ps failed:', (err as Error).message)
      }

      // ── 3. /api/v0/models GET — last resort ───────────────────────
      // Prefer the loaded model; if none, return the first available one.
      try {
        const res     = await fetch('http://localhost:1234/api/v0/models')
        const raw     = await res.text()
        console.log('[Settings] GET /api/v0/models raw response:', raw)
        const json    = JSON.parse(raw) as { data?: Record<string, unknown>[] }
        const entries = json.data ?? []
        const loaded  = entries.find((m) => String(m.state ?? '') === 'loaded')
        const target  = loaded ?? entries[0]
        if (target) return extractModelConfig(target)
      } catch (err) {
        console.error('[Settings] getModelConfig REST fallback failed:', err)
      }

      // ── 4. Hard default ────────────────────────────────────────────
      console.warn('[Settings] All sources failed — returning default 32768')
      return { modelId: DEFAULT_MODEL_ID, contextLength: 32768 }
    }
  )

  // ── settings:reloadModel ─────────────────────────────────────────
  // Uses lms CLI: unload --all → load <id> --context-length <N> → ps to confirm.
  // Concurrency lock: if a reload is already in-flight, reject immediately.
  // This prevents double-loading (RAM spike) if the user triggers TopBar reload
  // concurrently with a settings reload.
  let reloadInFlight = false
  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_RELOAD,
    async (_, payload: ReloadModelPayload): Promise<ReloadResult> => {
      if (reloadInFlight) {
        console.warn('[Settings] Reload already in-flight — rejecting concurrent request')
        return { success: false, error: 'A model reload is already in progress. Please wait.' }
      }
      reloadInFlight = true
      try {
      const { modelId, contextLength, gpuOffload } = payload
      console.log(`[Settings] Reloading "${modelId}" → contextLength=${contextLength} gpuOffload=${gpuOffload ?? false}`)

      // ── Non-LM-Studio guard: skip lms CLI entirely, just persist params ─────
      // Covers cloud providers and MTPLX — none of them load models via `lms`.
      const currentSettings = readSettings()
      if (skipsLmsCli(currentSettings.backendProvider ?? 'lmstudio')) {
        writeSettings(definedOnly({
          temperature:           payload.temperature,
          topP:                  payload.topP,
          maxOutputTokens:       payload.maxOutputTokens,
          repeatPenalty:         payload.repeatPenalty,
          systemPrompt:          payload.systemPrompt,
          contextLength:         payload.contextLength,
          unlimitedOutputTokens: payload.unlimitedOutputTokens,
        }))
        console.log(`[Settings] Non-LM-Studio provider (${currentSettings.backendProvider}) — skipped lms CLI, params saved to SettingsStore`)
        return { success: true, confirmedCtx: payload.contextLength }
      }

      // ── LM Studio: the one loader (specs/lms-load-controls.md 4) ───
      // LmsRuntime.load → LMSModelLoader: an instance with a matching config is kept; otherwise the loaded models are
      // unloaded and the model is loaded with the saved per-model load settings. Nothing is persisted on failure.
      try {
        const r = await lmsRuntime.load({ force: true, override: { modelId, contextLength, gpuOffload: gpuOffload ?? currentSettings.gpuOffload } })
        if (!r.ok) {
          console.error('[Settings] reload error:', r.error)
          return { success: false, error: r.error ?? 'The model did not load.' }
        }

        // ── Verify: the context the loaded instance reports ─────────
        let confirmedCtx: number | undefined
        try {
          const ctx = findModel(await fetchLmsModels(), modelId)?.loaded_instances?.[0]?.config?.context_length
          if (typeof ctx === 'number' && ctx > 0) confirmedCtx = ctx
        } catch (err) {
          console.warn('[Settings] model list check failed (non-fatal):', (err as Error).message)
        }

        // ── Persist the preference for the next load ────────────────
        try {
          writeSettings({
            contextLength: confirmedCtx ?? contextLength,
            modelId,
            ...definedOnly({
              temperature:           payload.temperature,
              topP:                  payload.topP,
              maxOutputTokens:       payload.maxOutputTokens,
              repeatPenalty:         payload.repeatPenalty,
              systemPrompt:          payload.systemPrompt,
              gpuOffload:            payload.gpuOffload,
              unlimitedOutputTokens: payload.unlimitedOutputTokens,
            }),
          })
        } catch { /* non-fatal */ }

        modelConnectionManager.pollNow().catch(() => { /* non-fatal */ })

        console.log(
          `[Settings] ✅ Reload complete — requested=${contextLength} confirmed=${confirmedCtx ?? 'unknown'} gpuOffload=${gpuOffload ?? false}`
        )
        return { success: true, confirmedCtx }
      } catch (err) {
        const msg = (err as Error).message
        console.error('[Settings] reload error:', msg)
        return { success: false, error: msg }
      }
      } finally {
        reloadInFlight = false
      }
    }
  )

  // ── settings:saveGeneration ──────────────────────────────────────
  // Persist only (specs/provider-settings.md 4.3): the generation fields are read per request, so saving them never
  // runs `lms` and never takes the reloadInFlight lock. Returns the generation values as now stored.
  ipcMain.handle(IPC_CHANNELS.SETTINGS_SAVE_GENERATION, async (_, patch: unknown): Promise<GenerationSettings> => {
    writeSettings(sanitizeGenerationPatch(patch))
    return sanitizeGenerationPatch(readSettings())
  })

  // ── app:isFirstLaunch ────────────────────────────────────────────
  // Returns true when no modelId has been saved yet (no settings file,
  // or settings file exists but modelId was never written).
  ipcMain.handle(IPC_CHANNELS.APP_IS_FIRST_LAUNCH, async (): Promise<boolean> => {
    const { modelId } = readSettings()
    return !modelId
  })

  // ── settings:getAvailableModels ──────────────────────────────────
  // Fetches the list of downloaded models from LM Studio's /api/v0/models endpoint.
  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_GET_AVAILABLE_MODELS,
    async (): Promise<AvailableModel[]> => {
      try {
        const res  = await fetch('http://localhost:1234/api/v0/models')
        const json = await res.json() as { data?: Record<string, unknown>[] }
        return (json.data ?? [])
          .map((m) => {
            const id = String(m.id ?? m.modelKey ?? m.identifier ?? '')
            const raw = id.split('/').pop() ?? id
            const displayName = raw.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
            return { id, displayName, state: String(m.state ?? 'unknown') }
          })
          .filter((m) => m.id.length > 0)
      } catch {
        return []
      }
    }
  )

  // ── app:initialize ───────────────────────────────────────────────
  // Called by FirstLaunchModal after the user picks a model.
  // Saves settings and loads the model (LmsRuntime → LMSModelLoader).
  ipcMain.handle(
    IPC_CHANNELS.APP_INITIALIZE,
    async (_, payload: AppInitPayload): Promise<ReloadResult> => {
      const { modelId, contextLength } = payload
      console.log(`[App] Initializing: model="${modelId}" contextLength=${contextLength}`)

      writeSettings({ modelId, contextLength })

      // ── Non-LM-Studio guard: skip lms CLI, settings already saved above ─────
      // Covers cloud providers and MTPLX — none of them load models via `lms`.
      const _initSettings = readSettings()
      if (skipsLmsCli(_initSettings.backendProvider ?? 'lmstudio')) {
        console.log(`[App] Non-LM-Studio provider (${_initSettings.backendProvider}) — skipping lms CLI`)
        return { success: true, confirmedCtx: contextLength }
      }

      // ── LM Studio: the one loader (specs/lms-load-controls.md 4) ───
      const r = await lmsRuntime.load({ force: true })
      if (!r.ok) {
        console.error('[App] initialize failed:', r.error)
        return { success: false, error: r.error ?? 'The model did not load.' }
      }
      console.log('[App] ✅ Model loaded successfully')
      modelConnectionManager.pollNow().catch(() => { /* non-fatal */ })
      return { success: true, confirmedCtx: contextLength }
    }
  )

  // ── MCP Settings ─────────────────────────────────────────────────
  ipcMain.handle(IPC_CHANNELS.MCP_GET_SETTINGS, async () => webSearchSettingsPayload(readSettings()))

  ipcMain.handle(
    IPC_CHANNELS.MCP_SAVE_SETTINGS,
    // Validated and clamped here; only defined fields are written (undefined would erase a key).
    async (_, patch: Partial<WebSearchSettingsPayload>) => writeSettings(sanitizeWebSearchPatch(patch ?? {}))
  )

  // Exa Usage (Settings > Web Search): spend recorded by DI; Exa has no balance API for a normal key.
  ipcMain.handle(IPC_CHANNELS.EXA_USAGE_GET, () => exaUsageSummary())
  ipcMain.handle(IPC_CHANNELS.EXA_USAGE_RESET, () => { resetExaUsage(); return exaUsageSummary() })
  ipcMain.handle(IPC_CHANNELS.EXA_USAGE_SET_CREDIT, (_, usd: unknown) => {
    if (usd === null) setExaStartingCredit(null)
    else {
      const n = parseStartingCredit(usd)
      if (n === null) throw new Error('Starting credit must be a positive amount')
      setExaStartingCredit(n)
    }
    return exaUsageSummary()
  })

  ipcMain.handle(IPC_CHANNELS.MCP_GET_ENV_KEY_STATUS, () => ({
    hasEnvKey: !!(process.env.BRAVE_SEARCH_API_KEY?.trim()),
  }))

  // ── settings:getSuggestions / settings:saveSuggestions ───────────
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_SUGGESTIONS, async (): Promise<string[]> => {
    const s = readSettings()
    return s.suggestionCards ?? []   // [] means "use client-side defaults"
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_SAVE_SUGGESTIONS,
    async (_, cards: string[]): Promise<void> => {
      // Only persist non-empty, trimmed strings — max 4
      const clean = cards
        .filter((c) => typeof c === 'string' && c.trim().length > 0)
        .slice(0, 4)
      writeSettings({ suggestionCards: clean })
    }
  )

  // ── settings:getBackend / settings:saveBackend ────────────────────
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_BACKEND, async () => {
    const s = readSettings()
    return {
      provider:          s.backendProvider  ?? 'lmstudio',
      nvidiaApiKey:      s.nvidiaApiKey     ?? '',
      nvidiaModel:       s.nvidiaModel      ?? 'mistralai/mistral-medium-3.5-128b',
      ollamaApiKey:      s.ollamaApiKey     ?? '',
      ollamaModel:       s.ollamaModel      ?? '',
      ollamaBaseUrl:     s.ollamaBaseUrl    ?? 'https://ollama.com',
      openrouterApiKey:            s.openrouterApiKey            ?? '',
      openrouterModel:              s.openrouterModel             ?? 'anthropic/claude-sonnet-4',
      openrouterReasoningEffort:    s.openrouterReasoningEffort   ?? 'auto',
      mtplxBaseUrl:      s.mtplxBaseUrl     ?? 'http://localhost:8000',
      mtplxModel:        s.mtplxModel       ?? '',
      mtplxBinaryPath:   s.mtplxBinaryPath  ?? '',
      mtplxServeModel:   s.mtplxServeModel  ?? '',
      // H5: the Agent limits card (saved through settings:saveGeneration).
      agentMaxToolRounds: agentRoundLimit(s.agentMaxToolRounds),
      agentTurnBudgetUsd: agentSpendCap(s.agentTurnBudgetUsd),
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_SAVE_BACKEND,
    async (_, patch: { provider?: string; nvidiaApiKey?: string; nvidiaModel?: string; ollamaApiKey?: string; ollamaModel?: string; ollamaBaseUrl?: string; openrouterApiKey?: string; openrouterModel?: string; openrouterReasoningEffort?: string; mtplxBaseUrl?: string; mtplxModel?: string; mtplxBinaryPath?: string; mtplxServeModel?: string }) => {
      // A hidden provider (DISABLED_PROVIDERS) is never saved as the selection; its key and model fields are kept.
      const chosen = providerToSave(patch.provider)
      if (chosen.rejected) console.warn(`[Settings] provider "${patch.provider}" is not available — selection unchanged`)
      writeSettings(definedOnly({
        backendProvider:           chosen.save,
        nvidiaApiKey:              patch.nvidiaApiKey,
        nvidiaModel:               patch.nvidiaModel,
        ollamaApiKey:              patch.ollamaApiKey,
        ollamaModel:               patch.ollamaModel,
        ollamaBaseUrl:             patch.ollamaBaseUrl,
        openrouterApiKey:          patch.openrouterApiKey,
        openrouterModel:           patch.openrouterModel,
        openrouterReasoningEffort: patch.openrouterReasoningEffort,
        mtplxBaseUrl:              patch.mtplxBaseUrl === undefined ? undefined : normalizeMtplxBaseUrl(patch.mtplxBaseUrl),
        mtplxModel:                patch.mtplxModel,
        mtplxBinaryPath:           patch.mtplxBinaryPath,
        mtplxServeModel:           patch.mtplxServeModel,
      }) as Parameters<typeof writeSettings>[0])
    },
  )

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_OLLAMA_MODELS, async (_, baseUrl?: string, apiKey?: string) => {
    const s = readSettings()
    const url = (baseUrl ?? s.ollamaBaseUrl ?? 'https://ollama.com').replace(/\/$/, '')
    const key = apiKey ?? s.ollamaApiKey ?? ''
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (key) headers['Authorization'] = `Bearer ${key}`
      const res = await fetch(`${url}/api/tags`, { headers, signal: AbortSignal.timeout(8000) })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return { models: [], error: `HTTP ${res.status}: ${body.slice(0, 120)}` }
      }
      const data = await res.json() as { models?: Array<{ name: string }> }
      return { models: (data.models ?? []).map((m) => m.name), error: null }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { models: [], error: msg }
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_MTPLX_MODELS, async (_, baseUrl?: string) => {
    const s = readSettings()
    const url = normalizeMtplxBaseUrl(baseUrl ?? s.mtplxBaseUrl)

    // Checked before the request: fetch refuses blocked ports outright, and its
    // failure ("fetch failed" / cause "bad port") gives the user nothing to act
    // on. Catching it here turns a dead-end into an instruction.
    const unsafe = describeUnsafePort(url, 'MTPLX')
    if (unsafe) {
      console.warn(`[MTPLX] Refusing to fetch models from ${url} — ${unsafe}`)
      return { models: [], error: unsafe }
    }

    try {
      // MTPLX is a local server with no auth — no Authorization header needed.
      const res = await fetch(`${url}/v1/models`, {
        headers: { 'Content-Type': 'application/json' },
        signal:  AbortSignal.timeout(8000),
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        console.warn(`[MTPLX] GET ${url}/v1/models → HTTP ${res.status}`)
        return { models: [], error: `HTTP ${res.status}: ${body.slice(0, 120)}` }
      }
      // Structurally identical to LM Studio's /v1/models — { data: [{ id, ... }] }.
      const data = await res.json() as { data?: Array<{ id: string }> }
      const models = (data.data ?? []).map((m) => m.id).filter((id) => typeof id === 'string' && id.length > 0)
      console.log(`[MTPLX] GET ${url}/v1/models → ${models.length} model(s): ${models.join(', ') || '(none)'}`)
      return { models, error: null }
    } catch (err: unknown) {
      // undici reports every connection-level failure as the generic "fetch
      // failed" and hangs the real reason (ECONNREFUSED, ENOTFOUND, bad port…)
      // off err.cause. Without unwrapping it there is nothing to diagnose from.
      const msg   = err instanceof Error ? err.message : String(err)
      const cause = (err as { cause?: unknown }).cause
      const causeMsg = cause instanceof Error
        ? `${(cause as NodeJS.ErrnoException).code ?? ''} ${cause.message}`.trim()
        : cause !== undefined ? String(cause) : ''
      console.error(`[MTPLX] Model fetch failed for ${url}/v1/models: ${msg}`)
      if (causeMsg) console.error(`[MTPLX]   cause: ${causeMsg}`)
      return { models: [], error: causeMsg ? `${msg} (${causeMsg})` : msg }
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_OPENROUTER_MODELS, async (_, apiKey?: string) => {
    const s = readSettings()
    const key = apiKey ?? s.openrouterApiKey ?? ''
    if (!key) return { models: [], modalities: {}, error: 'No API key configured' }
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models', {
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return { models: [], modalities: {}, pricing: {}, error: `HTTP ${res.status}: ${body.slice(0, 120)}` }
      }
      const data = await res.json() as { data?: Array<{ id: string; architecture?: { input_modalities?: string[] }; pricing?: { prompt?: string; completion?: string; cache_read?: string; input_cache_read?: string } }> }
      const models = (data.data ?? [])
        .map((m) => m.id)
        .filter((id) => typeof id === 'string' && id.length > 0)
        .sort()
      const modalities: Record<string, string[]> = {}
      const pricing: Record<string, { prompt: number | null; completion: number | null; cacheRead: number | null }> = {}
      for (const m of (data.data ?? [])) {
        if (m.id && m.architecture?.input_modalities) {
          modalities[m.id] = m.architecture.input_modalities
        }
        if (m.id && m.pricing) {
          const toNum = (v?: string) => {
            const n = parseFloat(v ?? '')
            return isNaN(n) ? null : n
          }
          pricing[m.id] = {
            prompt:     toNum(m.pricing.prompt),
            completion: toNum(m.pricing.completion),
            cacheRead:  toNum((m.pricing as Record<string, string>).input_cache_read ?? (m.pricing as Record<string, string>).cache_read),
          }
        }
      }
      return { models, modalities, pricing, error: null }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { models: [], modalities: {}, pricing: {}, error: msg }
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_OPENROUTER_STATS, async (_, apiKey?: string) => {
    const s = readSettings()
    const key = apiKey ?? s.openrouterApiKey ?? ''
    if (!key) return { credits: null, activity: null, error: 'No API key' }
    try {
      const res = await fetch('https://openrouter.ai/api/v1/credits', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`Credits API returned ${res.status}`)
      const json = await res.json() as { data: { total_credits: number; total_usage: number } }
      return { credits: json.data, activity: null, error: null }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { credits: null, activity: null, error: msg }
    }
  })

  // ── chat:compact — manual context compaction ─────────────────────
  // Summarises the current chat via a local LM Studio call, replaces
  // all non-system messages with a single dense assistant summary row,
  // and returns the before/after token delta.
  ipcMain.handle(
    IPC_CHANNELS.CHAT_COMPACT,
    async (_, payload: CompactPayload): Promise<CompactResult> => {
      const COMPACT_PROMPT =
        `You are a context compaction assistant. Below is a conversation history between a user and an AI assistant.\n` +
        `Produce a dense, structured summary written in first person from the assistant's perspective (e.g. "The user and I discussed..."). Preserve ALL of the following without omission:\n\n` +
        `Every factual claim, decision, or conclusion reached\n` +
        `All code discussed, file names, function names, error messages\n` +
        `The user's stated goals, preferences, and constraints\n` +
        `Any unresolved questions or next steps\n\n` +
        `This summary will REPLACE the full conversation history. The assistant reading it must be able to continue the conversation seamlessly. Be thorough — do not omit technical details. Do not add preamble or postamble.\n` +
        `CONVERSATION TO SUMMARISE:\n`

      const { countTokens } = await import('../services/tokenUtils')
      const { net } = await import('electron')

      // 1. Load all non-system messages
      const allMessages = getChatMessages(payload.chatId)
      const messages    = allMessages.filter((m) => m.role !== 'system')

      // 2. Count tokens before
      const transcript    = messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n')
      const tokensBefore  = countTokens(transcript)

      console.log(`[Compact] chatId=${payload.chatId} — ${messages.length} messages, ~${tokensBefore} tokens`)

      // 3. Build summarisation payload — one user message with the full transcript
      const requestBody = {
        model:      payload.model,
        stream:     false,
        max_tokens: 2048,
        messages:   [
          {
            role:    'user',
            content: COMPACT_PROMPT + transcript,
          },
        ],
      }

      // 4. Call LM Studio (non-streaming)
      const resp = await net.fetch('http://localhost:1234/v1/chat/completions', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(requestBody),
      })

      if (!resp.ok) {
        const errText = await resp.text().catch(() => resp.statusText)
        throw new Error(`LM Studio returned ${resp.status}: ${errText}`)
      }

      const json        = await resp.json() as { choices?: Array<{ message?: { content?: string } }> }
      const summaryContent = json.choices?.[0]?.message?.content?.trim()
      if (!summaryContent) {
        throw new Error('LM Studio returned an empty summary')
      }

      // 5. Store summary in chats.compacted_summary (does NOT delete message rows).
      // The UI keeps showing the full history; only the LM Studio wire payload changes.
      setCompactedSummary(payload.chatId, summaryContent)

      // 6. Count tokens after
      const tokensAfter = countTokens(summaryContent)

      // 7. Detect whether this chat has attached documents (RAG context re-injects regardless)
      let hasDocuments = false
      try {
        const docRow = getDB()
          .prepare('SELECT COUNT(*) AS n FROM documents WHERE chat_id = ?')
          .get(payload.chatId) as { n: number }
        hasDocuments = docRow.n > 0
      } catch { /* non-fatal */ }

      console.log(`[Compact] ✅ Done — ${tokensBefore} → ${tokensAfter} tokens hasDocuments=${hasDocuments}`)

      return { tokensBefore, tokensAfter, hasDocuments }
    }
  )

  // ── MCP Custom Servers ────────────────────────────────────────────
  //
  // These handlers manage the lifecycle and config of user-defined MCP servers.
  // McpServerManager owns the child processes; handlers are thin pass-throughs.

  ipcMain.handle(IPC_CHANNELS.MCP_LIST_CUSTOM_SERVERS, async () => {
    return mcpServerManager.readConfig()
  })

  ipcMain.handle(
    IPC_CHANNELS.MCP_SAVE_CUSTOM_SERVERS,
    async (_, settings) => {
      await mcpServerManager.writeConfig(settings)
    }
  )

  ipcMain.handle(IPC_CHANNELS.MCP_GET_SERVER_STATUS, async () => {
    return mcpServerManager.getServerStatus()
  })

  ipcMain.handle(IPC_CHANNELS.MCP_RESTART_SERVER, async (_, name: string) => {
    await mcpServerManager.restartServer(name)
  })

  ipcMain.handle(IPC_CHANNELS.MCP_REMOVE_SERVER, async (_, name: string) => {
    await mcpServerManager.removeServer(name)
  })

  ipcMain.handle(
    IPC_CHANNELS.MCP_SET_TOOL_ENABLED,
    async (_, { serverName, toolName, enabled }: { serverName: string; toolName: string; enabled: boolean }) => {
      await mcpServerManager.setToolEnabled(serverName, toolName, enabled)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.MCP_TOOL_PERMISSION_RESPONSE,
    async (_, response: import('../../shared/types').McpToolPermissionResponse) => {
      mcpServerManager.resolvePermission(response)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.MCP_BYPASS_PERMISSIONS_CHANGED,
    async (_, bypass: boolean) => {
      mcpServerManager.setBypassPermissions(bypass)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.MCP_SET_SERVER_APPROVAL_MODE,
    async (_, { serverName, requiresApproval }: { serverName: string; requiresApproval: boolean }) => {
      mcpServerManager.setServerApprovalMode(serverName, requiresApproval)
    }
  )

  // ── Observability ─────────────────────────────────────────────────

  ipcMain.handle(IPC_CHANNELS.OBS_GET_PREFS, (): DebugPrefs =>
    observabilityService.getPrefs()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_SET_PREFS, (_, patch: Partial<DebugPrefs>): void =>
    observabilityService.setPrefs(patch)
  )

  ipcMain.handle(IPC_CHANNELS.OBS_LIST_SESSIONS, async () =>
    observabilityService.listSessions()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_OPEN_SESSION, async (_, sessionIdOrPath: string): Promise<void> => {
    // If passed an absolute path (e.g. the logs directory itself), open it directly.
    if (isAbsolute(sessionIdOrPath)) {
      await shell.openPath(sessionIdOrPath)
      return
    }
    const sessions = await observabilityService.listSessions()
    const entry = sessions.find((s) => s.sessionId === sessionIdOrPath)
    if (entry) await shell.openPath(entry.filePath)
  })

  ipcMain.handle(IPC_CHANNELS.OBS_DELETE_SESSION, async (_, sessionId: string): Promise<void> =>
    observabilityService.deleteSession(sessionId)
  )

  ipcMain.handle(IPC_CHANNELS.OBS_CLEAR_ALL, async (): Promise<void> =>
    observabilityService.clearAllSessions()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_GET_LOGS_DIR, (): string =>
    observabilityService.getLogsDir()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_TOTAL_SIZE, async (): Promise<number> =>
    observabilityService.getTotalSizeBytes()
  )

  ipcMain.handle(
    IPC_CHANNELS.OBS_CAPTURE_ARTIFACT,
    (_, event: import('../services/ObservabilityService').ObsEvent): void => {
      observabilityService.captureArtifact(event)
    }
  )

  // ── Sandbox violations — observability panel (Phase 3) ──────────
  ipcMain.handle(IPC_CHANNELS.OBS_LIST_SANDBOX_VIOLATIONS, async () =>
    observabilityService.listSandboxViolations()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_CLEAR_SANDBOX_VIOLATIONS, async (): Promise<void> =>
    observabilityService.clearSandboxViolations()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_OPEN_SANDBOX_VIOLATIONS_FILE, async (): Promise<void> =>
    observabilityService.openSandboxViolationsFile()
  )

  ipcMain.handle(IPC_CHANNELS.SANDBOX_GET_STATUS, async () => getSandboxStatus())

  ipcMain.handle(IPC_CHANNELS.OBS_LIST_MULTI_AGENT_EVENTS, async () =>
    observabilityService.listMultiAgentEvents()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_CLEAR_MULTI_AGENT_EVENTS, async (): Promise<void> =>
    observabilityService.clearMultiAgentEvents()
  )

  ipcMain.handle(IPC_CHANNELS.OBS_OPEN_MULTI_AGENT_EVENTS_FILE, async (): Promise<void> =>
    observabilityService.openMultiAgentEventsFile()
  )

  // ── Per-run multi-agent logs (observability spec §5) ────────────
  ipcMain.handle(IPC_CHANNELS.OBS_LIST_MULTI_AGENT_RUNS, async () =>
    observabilityService.listMultiAgentRunLogs(listMultiAgentRunHistory())
  )
  ipcMain.handle(IPC_CHANNELS.OBS_GET_MULTI_AGENT_RUN, async (_e, chatId: string, runId: string) =>
    observabilityService.getMultiAgentRunDetail(String(chatId), String(runId))
  )
  ipcMain.handle(IPC_CHANNELS.OBS_LIST_MULTI_AGENT_RUN_EVENTS, async (_e, chatId: string, runId: string, offset: number, limit: number) =>
    observabilityService.listMultiAgentRunEvents(String(chatId), String(runId), Math.max(0, Number(offset) || 0), Math.min(500, Math.max(1, Number(limit) || 25)))
  )
  ipcMain.handle(IPC_CHANNELS.OBS_OPEN_MULTI_AGENT_RUN_FILE, async (_e, chatId: string, runId: string, file?: string) =>
    observabilityService.openMultiAgentRunFile(String(chatId), String(runId), file === undefined ? undefined : String(file))
  )
  ipcMain.handle(IPC_CHANNELS.OBS_REVEAL_MULTI_AGENT_RUN, async (_e, chatId: string, runId: string): Promise<void> =>
    observabilityService.revealMultiAgentRun(String(chatId), String(runId))
  )
  ipcMain.handle(IPC_CHANNELS.OBS_MULTI_AGENT_REPLAY_COMMAND, async (_e, chatId: string, runId: string): Promise<string> =>
    observabilityService.multiAgentReplayCommand(String(chatId), String(runId))
  )
  ipcMain.handle(IPC_CHANNELS.OBS_DELETE_MULTI_AGENT_RUN, async (_e, chatId: string, runId: string) =>
    observabilityService.deleteMultiAgentRun(String(chatId), String(runId))
  )

  // ── Per-chat system instructions ────────────────────────────────
  ipcMain.handle('chat:get-system-instructions', (_event, chatId: string) => {
    return getChatSystemInstructions(chatId)
  })

  ipcMain.handle('chat:set-system-instructions', (_event, chatId: string, text: string) => {
    setChatSystemInstructions(chatId, text)
  })

  // ── Multi-Agent Orchestration ──────────────────────────────────────────────
  // MULTI_AGENT_EVENT is a push channel (main → renderer), sent by the
  // MultiAgentRunCoordinator. Worker tool pauses are answered in main only.

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_START, (_, payload: MultiAgentStartPayload) =>
    getMultiAgentCoordinator().start({
      chatId: String(payload.chatId),
      task: String(payload.task),
      config: sanitizeMultiAgentConfig(payload.config),
    })
  )

  // The renderer may only answer the pre-flight plan approval; tool results
  // come exclusively from McpServerManager, so any `result` here is ignored.
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_HITL_RESPOND, (_, r: Pick<HitlResponse, 'runId' | 'approved'> & { steps?: unknown }) =>
    getMultiAgentCoordinator().respondToPlan(String(r.runId), r.approved === true, editedSteps(r.steps))
  )
  // Spec B 7e: the renderer says when a run needs the user; main shows it only while the window is unfocused.
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_NOTIFY, (_, p: { title: string; body: string; chatId: string }) => {
    const wc = webContents()
    return notifyNeedsYou({ window: wc ? BrowserWindow.fromWebContents(wc) : null, Notification },
      { title: String(p.title ?? '').slice(0, 120), body: String(p.body ?? '').slice(0, 300), chatId: String(p.chatId ?? '') })
  })
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_STEER, (_, p: { runId: string; agentId: string; message: string }) =>
    getMultiAgentCoordinator().steer(String(p.runId), String(p.agentId), String(p.message ?? '').slice(0, 2_000))
  )

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_ABORT, (_, runId: string) =>
    getMultiAgentCoordinator().abort(String(runId))
  )

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_QUICK_PLAN, (_, runId: string) =>
    getMultiAgentCoordinator().quickPlan(String(runId))
  )

  // Spec B Phase 5: interrupted runs (Resume / Discard), step re-runs and locks. The API key comes from Settings in main.
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_RESUMABLE, () => getMultiAgentCoordinator().resumable())
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_RESUME, (_, p: { runId: string; chatId: string; config: MultiAgentConfig }) =>
    getMultiAgentCoordinator().resume(String(p.runId), String(p.chatId), sanitizeMultiAgentConfig(p.config))
  )
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_DISCARD, (_, runId: string) => getMultiAgentCoordinator().discard(String(runId)))
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_RERUN_STEP, (_, p: { runId: string; chatId: string; stepId: string; config: MultiAgentConfig; model?: string; withDependents?: boolean }) =>
    getMultiAgentCoordinator().rerunStep(String(p.runId), String(p.chatId), String(p.stepId), sanitizeMultiAgentConfig(p.config), {
      ...(typeof p.model === 'string' && p.model.trim() ? { model: p.model.trim() } : {}),
      withDependents: p.withDependents === true,
    })
  )
  // Spec B 7b: the assess card (renderer-owned, like the plan pre-flight).
  const assessSteps = (steps: unknown): Array<{ id: string; label?: string; task?: string }> | undefined =>
    Array.isArray(steps)
      ? steps.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string')
          .map((s) => ({ id: String(s.id), ...(typeof s.label === 'string' ? { label: s.label } : {}), ...(typeof s.task === 'string' ? { task: s.task } : {}) }))
      : undefined
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_ASSESS_RUN_FOLLOWUP, (_, p: { runId: string; steps?: unknown }) =>
    getMultiAgentCoordinator().respondAssess(String(p.runId), { kind: 'run', steps: assessSteps(p.steps) })
  )
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_ASSESS_FINISH, (_, p: { runId: string }) =>
    getMultiAgentCoordinator().respondAssess(String(p.runId), { kind: 'finish' })
  )
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_ASSESS_ANSWER, (_, p: { runId: string; answer: string }) =>
    getMultiAgentCoordinator().respondAssess(String(p.runId), { kind: 'answer', answer: String(p.answer ?? '') })
  )
  // Rectification R4: runs whose sidecar state is gone (older runs) still have their tool results in the run log.
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_GET_EVIDENCE, async (_, p: { runId: string; agentId: string; callId: string }) => {
    const live = await getMultiAgentCoordinator().getEvidence(String(p.runId), String(p.agentId), String(p.callId))
    if (live) return live
    const dir = await observabilityService.findMultiAgentRunDir(String(p.runId))
    return dir ? evidenceFromLog(dir, String(p.agentId), String(p.callId)) : null
  })
  // Unused by UI since rectification R3; kept for old runs (step_locked events, `locked` in saved state).
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_LOCK_STEP, (_, p: { runId: string; stepId: string; locked: boolean; chatId?: string }) =>
    getMultiAgentCoordinator().lockStep(String(p.runId), String(p.stepId), p.locked === true, p.chatId ? String(p.chatId) : undefined)
  )

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_SIDECAR_STATUS, () =>
    multiAgentSidecar.getStatus()
  )

  // Enabling Multi-Agent mode starts the sidecar (and, on first use, its
  // private venv install) in the background so the first run doesn't wait.
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_WARM_UP, async (): Promise<SidecarStatus> => {
    if (readSettings().backendProvider !== 'openrouter') return multiAgentSidecar.getStatus()
    multiAgentSidecar.start().catch((err: Error) => console.warn('[Sidecar] warm-up failed:', err.message))
    return multiAgentSidecar.getStatus()
  })

  // Rectification R4: runs recorded before claims were stored on the gates get them from their run log.
  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_GET_RUN, async (_, chatId: string, runId?: string) => {
    const record = getMultiAgentCoordinator().getRun(String(chatId), typeof runId === 'string' ? runId : undefined)
    const id = record?.runId ?? record?.executionTrace[0]?.runId
    return record && id ? withRecoveredClaims(record, observabilityService.multiAgentRunDir(String(chatId), id)) : record
  })

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_GET_CATALOGUE, async (): Promise<{ models: OpenRouterModelInfo[]; error: string | null }> => {
    const key = readSettings().openrouterApiKey ?? ''
    if (!key) return { models: [], error: 'No OpenRouter API key configured' }
    try {
      return { models: await getOpenRouterCatalogue(key), error: null }
    } catch (err) {
      return { models: [], error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_GET_CONFIG, async (): Promise<MultiAgentConfig & { sidecarPort: number }> => {
    const migration = migrateMultiAgentRounds(readSettings()) // H5: a saved 12 becomes the new default, once
    if (migration) writeSettings(migration as Parameters<typeof writeSettings>[0])
    const settings = readSettings()
    return {
      ...sanitizeMultiAgentConfig(settings.multiAgentConfig),
      sidecarPort: settings.multiAgentSidecarPort ?? DEFAULT_SIDECAR_PORT,
    }
  })

  ipcMain.handle(IPC_CHANNELS.MULTI_AGENT_SAVE_CONFIG, async (_, config: MultiAgentConfig & { sidecarPort?: number }): Promise<void> => {
    const port = Math.trunc(Number(config.sidecarPort))
    writeSettings({
      multiAgentConfig: sanitizeMultiAgentConfig(config),
      ...(port >= 1024 && port <= 65535 ? { multiAgentSidecarPort: port } : {}),
    })
  })

}
