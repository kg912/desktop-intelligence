import type { SnippetAttachment } from '../../../../shared/snippets'
import { OPEN_SKILLS_EVENT, type SkillsBrowserTab } from '../../lib/skillHistory'
import { pendingSkillSelection } from '../settings/SkillsSettingsPanel'
import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { AnimatePresence } from 'framer-motion'
import { uuid } from '../../lib/uuid'
import { Sidebar, dockLayout } from './Sidebar'
import type { AgentRailState, DockLayout, SidebarMode } from './Sidebar'
import { SettingsPage } from '../settings/SettingsPage'
import type { SettingsTab } from '../settings/SettingsPage'
import { TopBar } from './TopBar'
import { ChatArea } from './ChatArea'
import type { ChatAreaHandle } from './ChatArea'
import { InputBar } from './InputBar'
import type { Attachment } from './InputBar'
import { useChat } from '../../hooks/useChat'
import { useModelConfig, useModelRuntime } from '../../store/ModelStore'
import { CompactingGate } from '../chat/CompactingGate'
import { McpPermissionDialog } from '../chat/McpPermissionDialog'
import { FsAccessDialog } from '../chat/FsAccessDialog'
import type { FsAccessRequestEvent, FsAccessResponse } from '../../../../shared/fsAccess'
import { SandboxViolationToast } from '../chat/SandboxViolationToast'
import { ResumeRunsBanner } from '../chat/ResumeRunsBanner'
import { LmsLoadDock } from '../chat/LmsLoadDock'
import { useLmsLoadState } from '../../hooks/useLmsLoad'
import { useQueuedSend } from '../../hooks/useQueuedSend'
import { ClaimsDrawer } from '../chat/ClaimsDrawer'
import { ShellPaneHost } from '../chat/ShellPane'
import { layerProps } from '../chat/zLayers'
import type { ClaimTarget } from '../chat/ClaimsDrawer'
import { ClaimLinksContext } from '../chat/ClaimLinks'
import { RunActionsContext } from '../chat/RunActions'
import { needsYou, nextNotification } from '../../lib/needsYou'
import type { NeedsYou } from '../../lib/needsYou'
import type { RunActions } from '../chat/RunActions'
import type { ClaimLinks } from '../chat/ClaimLinks'
import { FinalSynthesis, MultiAgentSidebarView } from '../chat/MultiAgentSidebarView'
import { AgentFocusView } from '../chat/AgentFocusView'
import { approvalQueues } from '../../lib/approvalQueue'
import { useMultiAgentRun } from '../../hooks/useMultiAgentRun'
import { inputLockMessage, isRunActive, pausedAgents, reduceRunEvents } from '../../lib/multiAgentRunState'
import type { RunView } from '../../lib/multiAgentRunState'
import type { TopBarRun } from './MultiAgentModeIndicator'
import { estimateRunCost } from '../../../../shared/multiAgentModels'
import type { Chat, McpToolPermissionResponse, ProcessedAttachment, StoredMessage, McpToolPermissionRequest, SandboxViolationTraceEvent } from '../../../../shared/types'
import { DEFAULT_MULTI_AGENT_CONFIG } from '../../../../shared/types'
import type { Message } from '../chat/MessageBubble'

export function Layout() {
  const { setThinkingMode, setIsMultiAgentRunning, multiAgentMode, setMultiAgentMode } = useModelConfig()
  const { setContextUsage, isReloading } = useModelRuntime()
  const [sidebarMode,          setSidebarMode]          = useState<SidebarMode | null>('chat')
  const [settingsOpen,         setSettingsOpen]         = useState(false)
  const [settingsTab,          setSettingsTab]          = useState<SettingsTab>('provider')
  const [mcpPermissionRequests, setMcpPermissionRequests] = useState<McpToolPermissionRequest[]>([])
  // fs_request_access dialogs (main sends at most one per chat at a time)
  const [fsAccessRequests, setFsAccessRequests] = useState<FsAccessRequestEvent[]>([])
  const [mcpActivity,          setMcpActivity]          = useState<{ serverName: string; toolName: string } | null>(null)
  // The multi-agent run lives in the sidebar, widened ('agents' mode) — no separate pane.
  const [focusAgentId,   setFocusAgentId]   = useState<string | null>(null)
  // Agent focus view (full-screen layer over the run page); a view only, never touches the agent.
  const [focusViewAgent, setFocusViewAgent] = useState<string | null>(null)
  const [reviewableChat, setReviewableChat] = useState<string | null>(null)
  // The active chat's latest saved run, for the top bar while the dock has not loaded it.
  const [savedRun, setSavedRun] = useState<{ chatId: string; view: RunView; runIds?: string[] } | null>(null)
  const [isOpenRouter,   setIsOpenRouter]   = useState(false)
  // The dock pushes the chat and shrinks with the window; it overlays only when the chat would drop below MIN_CHAT_WIDTH.
  // List | Graph run view, remembered per chat (Goal 6). Graph may widen the dock.
  const [agentView, setAgentViewState] = useState<AgentViewMode>('list')
  const dock            = useDockLayout(agentView === 'graph')
  const chatAreaRef     = useRef<ChatAreaHandle>(null)
  const lastSidebarMode = useRef<SidebarMode>('chat')

  // Track last non-null mode so the TopBar toggle can reopen the right panel
  useEffect(() => {
    if (sidebarMode !== null) lastSidebarMode.current = sidebarMode
  }, [sidebarMode])

  useEffect(() => {
    window.api.getBackendSettings?.()
      .then((s) => setIsOpenRouter(s.provider === 'openrouter'))
      .catch(() => { /* rail button stays hidden */ })
  }, [])

  // ── Chat history list (sidebar) ───────────────────────────────
  const [chats,        setChats]        = useState<Chat[]>([])
  const [activeChatId, setActiveChatId] = useState<string | null>(null)

  // ── Skills: chat rows open the browser (lib/skillHistory event) ──
  useEffect(() => {
    const open = (e: Event): void => {
      pendingSkillSelection.value = (e as CustomEvent<{ slug?: string; tab?: SkillsBrowserTab }>).detail ?? null
      setSettingsTab('skills')
      setSettingsOpen(true)
    }
    const close = (): void => setSettingsOpen(false)
    window.addEventListener(OPEN_SKILLS_EVENT, open)
    window.addEventListener('di:close-settings', close)
    return () => { window.removeEventListener(OPEN_SKILLS_EVENT, open); window.removeEventListener('di:close-settings', close) }
  }, [])

  // Load chat list on mount
  useEffect(() => {
    window.api.getChats()
      .then(setChats)
      .catch((err) => console.warn('[DB] getChats failed:', err))
  }, [])

  const refreshChats = useCallback(async () => {
    try {
      setChats(await window.api.getChats())
    } catch (err) {
      console.warn('[DB] refreshChats failed:', err)
    }
  }, [])

  // Called by useChat when it auto-creates a new chat row.
  // Optimistic prepend is sufficient — the refreshChats() that fires when
  // isStreaming → false canonically syncs from DB after all messages are saved.
  // The previous fire-and-forget getChats() here raced against in-flight
  // saveMessage calls and could overwrite chats state with stale data, causing
  // starred chats to reorder unexpectedly.
  const handleChatCreated = useCallback((chat: Chat) => {
    setActiveChatId(chat.id)
    setChats((prev) => [chat, ...prev.filter((c) => c.id !== chat.id)])
  }, [])

  // ── Mode lock: regular and agent chats never cross over ──────
  // A listed chat has been sent to, so its mode is fixed; a new chat (no id) may choose.
  const chatMode = chats.find((c) => c.id === activeChatId)?.mode ?? null
  const useAgents = chatMode ? chatMode === 'multi-agent' : multiAgentMode
  // The toggle follows the destination chat, never the previous chat's value.
  useEffect(() => {
    setMultiAgentMode(chatMode === 'multi-agent')
  }, [activeChatId, chatMode, setMultiAgentMode])
  // A chat's saved List/Graph choice; a chat with none keeps the current one (e.g. a chat just created from a new one).
  useEffect(() => {
    const saved = activeChatId ? readAgentView(activeChatId) : null
    if (saved) setAgentViewState(saved)
  }, [activeChatId])

  // ── useChat (streaming + DB persistence) ─────────────────────
  const {
    isStreaming,
    sendMessage,
    abort,
    loadMessages,
    clearMessages,
    chatSystemInstructions,
    updateChatSystemInstructions,
  } = useChat({ chatId: activeChatId, onChatCreated: handleChatCreated })

  // Stable refs so handleSend/handleSuggest never need to be recreated when
  // sendMessage/abort change identity (e.g. after a useChat internal update).
  // This prevents handleSend's useCallback from invalidating InputBar's memo.
  const sendMessageRef = useRef(sendMessage)
  useEffect(() => { sendMessageRef.current = sendMessage }, [sendMessage])
  const abortRef = useRef(abort)
  useEffect(() => { abortRef.current = abort }, [abort])
  const handleAbort = useCallback(() => abortRef.current(), [])

  // ── Load a chat's stored messages into the chat view ─────────
  const loadChatMessages = useCallback(async (chatId: string) => {
    try {
      const stored: StoredMessage[] = await window.api.getChatMessages(chatId)
      const msgs: Message[] = stored.map((wm) => ({
        id:          uuid(),
        role:        wm.role as 'user' | 'assistant',
        content:     wm.content,
        // Restore attachment pills from serialised metadata (null → undefined)
        attachments: wm.attachmentsJson ? JSON.parse(wm.attachmentsJson) : undefined,
        // Restore web-search notification (null → undefined, legacy path)
        toolCall:    wm.toolCallJson    ? JSON.parse(wm.toolCallJson)    : undefined,
        // Restore v2.1 block list (null → undefined — falls back to legacy path)
        blocks:      wm.blocksJson      ? JSON.parse(wm.blocksJson)      : undefined,
        // An agent turn's calls and results (H2), replayed on the next turn
        ...(wm.transcriptJson ? { transcript: JSON.parse(wm.transcriptJson) } : {}),
        stats:       null,
        isThinking:  false,
        isStreaming:  false,
        isSearching:  false,
        error:       null,
      }))
      loadMessages(msgs)
      // Scroll to the bottom after load so the most recent message is visible,
      // matching every other chat app. Double-rAF ensures this fires after React
      // has committed the new messages AND the virtualizer has had one frame to
      // measure item heights, so scrollHeight is fully accurate.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          chatAreaRef.current?.scrollToBottom()
        })
      })
    } catch (err) {
      console.warn('[DB] getChatMessages failed:', err)
    }
  }, [loadMessages])

  // ── Multi-agent run (live or under review) ────────────────────
  const activeChatIdRef = useRef(activeChatId)
  activeChatIdRef.current = activeChatId
  const handleRunFinished = useCallback((chatId: string) => {
    void refreshChats()
    // The coordinator saved the final answer as an assistant message.
    if (activeChatIdRef.current === chatId) void loadChatMessages(chatId)
  }, [loadChatMessages])
  const multiAgent = useMultiAgentRun(handleRunFinished)
  const shownRun = multiAgent.run && multiAgent.run.chatId === activeChatId ? multiAgent.run : null
  const shownRunActive = !!shownRun && !shownRun.review && isRunActive(shownRun.view)

  // Navigation lock: while a run is live (planning, plan approval, running, tool
  // approvals, synthesis) the user cannot leave its chat; any terminal event unlocks.
  const navLocked = !!multiAgent.run && !multiAgent.run.review && isRunActive(multiAgent.run.view)
  useEffect(() => {
    setIsMultiAgentRunning(navLocked)
  }, [navLocked, setIsMultiAgentRunning])

  // Warm the sidecar as soon as the mode is switched on.
  useEffect(() => {
    if (multiAgentMode) window.api.warmUpMultiAgent?.().catch(() => { /* reported at run start */ })
  }, [multiAgentMode])

  const estimate = useMemo(() => {
    if (!shownRun || shownRun.view.steps.length === 0 || Object.keys(multiAgent.pricing).length === 0) return null
    return estimateRunCost({ task: shownRun.task, steps: shownRun.view.steps, config: shownRun.config, pricing: multiAgent.pricing })
  }, [shownRun, multiAgent.pricing])

  const dockOpen = sidebarMode === 'agents'
  // Locked, leaving the dock collapses it rather than switching to the chat list.
  const leaveDock: SidebarMode | null = navLocked ? null : 'chat'
  const closeDock = useCallback(() => setSidebarMode((m) => (m === 'agents' ? leaveDock : m)), [leaveDock])
  const selectAgent = useCallback((agentId: string) => {
    setSidebarMode('agents')
    setFocusAgentId(null)
    requestAnimationFrame(() => setFocusAgentId(agentId))
  }, [])

  const closeFocusView = useCallback(() => setFocusViewAgent(null), [])
  // Switching views keeps every run state (both views stay mounted); picking one opens the dock if there is a run to show.
  const setAgentView = useCallback((mode: AgentViewMode) => {
    setAgentViewState(mode)
    if (activeChatId) writeAgentView(activeChatId, mode)
    if (shownRun || reviewableChat === activeChatId) setSidebarMode('agents')
  }, [activeChatId, shownRun, reviewableChat])
  // A different chat or run has nothing to focus on.
  useEffect(() => { setFocusViewAgent(null) }, [activeChatId, shownRun?.view.runId])

  // With the dock open, the active chat's saved run is loaded into it (read-only).
  const { review: reviewRun } = multiAgent
  const runChatId = multiAgent.run?.chatId
  const activeTitle = chats.find((c) => c.id === activeChatId)?.title ?? ''
  useEffect(() => {
    if (dockOpen && activeChatId && reviewableChat === activeChatId && runChatId !== activeChatId) {
      void reviewRun(activeChatId, activeTitle)
    }
  }, [dockOpen, activeChatId, reviewableChat, runChatId, reviewRun, activeTitle])

  // The agents rail button is always there on OpenRouter, but only usable in an agent chat.
  const railEnabled = chatMode === 'multi-agent' || !!shownRun
  const agentRail = useMemo((): AgentRailState => {
    const run = shownRun && !shownRun.review ? shownRun.view : null
    const waiting = run ? pausedAgents(run).length : 0
    const working = run ? Object.values(run.agents).filter((a) => ['running', 'reflecting', 'retrying', 'paused'].includes(a.status)).length : 0
    return {
      visible: isOpenRouter,
      disabled: !railEnabled,
      state: run && isRunActive(run) ? (waiting ? 'approval' : 'live') : run ? 'done' : 'idle',
      count: waiting || working,
    }
  }, [shownRun, isOpenRouter, railEnabled])
  // Leaving an agent chat for a regular one closes the dock: it has nothing to show there.
  useEffect(() => {
    if (!railEnabled && dockOpen) setSidebarMode('chat')
  }, [railEnabled, dockOpen])

  // ── Sidebar: select an existing chat ─────────────────────────
  const handleSelectChat = useCallback(async (chatId: string) => {
    if (isStreaming || navLocked) return

    // Set the active ID immediately so useChat's ref is updated on the
    // next render before any messages are loaded.
    setActiveChatId(chatId)
    // A finished run belongs to its own chat; leave its view when navigating away.
    if (multiAgent.run && multiAgent.run.chatId !== chatId && (multiAgent.run.review || !isRunActive(multiAgent.run.view))) {
      multiAgent.dismiss()
    }
    await loadChatMessages(chatId)
  }, [isStreaming, navLocked, loadChatMessages, multiAgent])

  // Offer "View agent run" for chats that hold a persisted multi-agent trace.
  useEffect(() => {
    setReviewableChat(null)
    setSavedRun(null)
    if (!activeChatId) return
    let cancelled = false
    window.api.getMultiAgentRun(activeChatId)
      .then((record) => {
        if (!cancelled && record?.mode === 'multi-agent' && record.executionTrace.length > 0) {
          setReviewableChat(activeChatId)
          // Same record and reducer the dock's review() uses, so the two cannot disagree.
          setSavedRun({ chatId: activeChatId, view: reduceRunEvents(record.executionTrace[0].runId, record.executionTrace), runIds: record.runIds })
        }
      })
      .catch(() => { /* non-fatal */ })
    return () => { cancelled = true }
  }, [activeChatId, multiAgent.run])

  // What the top bar's mode pill and hover card show: the run on screen, else the saved one.
  const topBarRun = useMemo((): TopBarRun | null => {
    if (shownRun) {
      return {
        view: shownRun.view, runIds: shownRun.runIds, live: !shownRun.review && isRunActive(shownRun.view),
        budgetCapUsd: shownRun.review ? undefined : shownRun.config.budgetCapUsd,
      }
    }
    return savedRun && savedRun.chatId === activeChatId ? { view: savedRun.view, runIds: savedRun.runIds, live: false } : null
  }, [shownRun, savedRun, activeChatId])

  // Spec B 7a: claim chips anywhere the run's text is shown open the evidence drawer.
  const [claimTarget, setClaimTarget] = useState<ClaimTarget | null>(null)
  const claimView = topBarRun?.view ?? null
  useEffect(() => { setClaimTarget(null) }, [claimView?.runId])
  const claimLinks = useMemo((): ClaimLinks | null => (claimView ? { view: claimView, open: setClaimTarget, onSelectAgent: selectAgent } : null), [claimView, selectAgent])

  // Spec B 7d: the pre-flight editor and the step controls act on the run on screen.
  const runActions = useMemo((): RunActions | null => {
    if (!claimView || !activeChatId) return null
    const config = shownRun?.config ?? DEFAULT_MULTI_AGENT_CONFIG
    const runConfigModels = claimView.runConfig?.models ?? config.models
    return {
      models: [...new Set(Object.values(runConfigModels).filter((m): m is string => !!m))],
      estimateFor: (steps) => (Object.keys(multiAgent.pricing).length ? estimateRunCost({ task: shownRun?.task ?? '', steps, config, pricing: multiAgent.pricing }) : null),
      steer: (agentId, message) => window.api.steerMultiAgent(claimView.runId, agentId, message),
      rerun: (stepId, options) => multiAgent.continueRun(activeChatId, claimView.runId, { stepId, ...options }),
      // The coordinator only continues a chat's latest run (its trace lives in that row): say so before anyone clicks.
      rerunUnavailable: topBarRun?.runIds && topBarRun.runIds.at(-1) !== claimView.runId ? 'Re-run is only available for the latest run of this chat' : null,
    }
  }, [claimView, activeChatId, shownRun, multiAgent, topBarRun])

  // Spec B 7e: a system notification for the first "Needs you" item of a batch or an assess question (main shows it
  // only while the window is unfocused); clicking it opens that chat's run.
  const needsYouPrev = useRef<NeedsYou>({ count: 0 })
  useEffect(() => {
    const run = multiAgent.run
    const now = run ? needsYou(run.view, mcpPermissionRequests, run.review) : { count: 0 }
    const note = nextNotification(needsYouPrev.current, now)
    needsYouPrev.current = now
    if (note && run && run.config.notifyNeedsYou !== false) void window.api.notifyMultiAgent?.({ ...note, chatId: run.chatId })?.catch(() => {})
  }, [multiAgent.run, mcpPermissionRequests])
  useEffect(() => window.api.onMultiAgentFocusRun?.((chatId) => {
    void handleSelectChat(chatId).then(() => setSidebarMode('agents'))
  }), [handleSelectChat])

  // ── Sidebar: new chat ─────────────────────────────────────────
  const handleNewChat = useCallback(() => {
    if (navLocked) return
    clearMessages()
    setActiveChatId(null)
    if (multiAgent.run && (multiAgent.run.review || !isRunActive(multiAgent.run.view))) multiAgent.dismiss()
  }, [clearMessages, multiAgent, navLocked])

  // ── Sidebar: rename a chat ────────────────────────────────────
  const handleRenameChat = useCallback(async (chatId: string, title: string) => {
    // Optimistic update so the sidebar reflects the new name immediately
    setChats((prev) => prev.map((c) => c.id === chatId ? { ...c, title } : c))
    try {
      await window.api.renameChat(chatId, title)
    } catch (err) {
      console.warn('[DB] renameChat failed:', err)
      // Revert on failure
      await refreshChats()
    }
  }, [refreshChats])

  // ── Sidebar: delete a chat ────────────────────────────────────
  const handleDeleteChat = useCallback(async (chatId: string) => {
    try {
      await window.api.deleteChat(chatId)
    } catch (err) {
      console.warn('[DB] deleteChat failed:', err)
    }
    if (activeChatId === chatId) handleNewChat()
    await refreshChats()
  }, [activeChatId, handleNewChat, refreshChats])

  // ── Sidebar: star / unstar a chat ────────────────────────────
  const handleStarChat = useCallback(async (chatId: string, starred: boolean) => {
    setChats((prev) => prev.map((c) => c.id === chatId ? { ...c, starred } : c))
    try {
      await window.api.starChat(chatId, starred)
    } catch (err) {
      console.warn('[DB] starChat failed:', err)
      await refreshChats()
    }
  }, [refreshChats])

  // Refresh sidebar after each stream completes so the chat's
  // updated_at timestamp sorts it back to the top of the list.
  useEffect(() => {
    if (!isStreaming) {
      refreshChats().catch(() => {/* already logged inside */})
    }
  }, [isStreaming, refreshChats])

  // ── MCP permission dialog + activity indicator ────────────────
  useEffect(() => {
    const unsubPerm = window.api.onMcpToolPermissionRequest((req) => {
      setMcpPermissionRequests((current) => current.some((pending) => pending.requestId === req.requestId) ? current : [...current, req])
    })
    const unsubExpired = window.api.onMcpToolPermissionExpired((requestId) => {
      setMcpPermissionRequests((current) => current.filter((pending) => pending.requestId !== requestId))
    })
    const unsubFsRequest = window.api.onFsAccessRequest((req) => {
      setFsAccessRequests((current) => current.some((r) => r.requestId === req.requestId) ? current : [...current, req])
    })
    const unsubFsExpired = window.api.onFsAccessExpired((requestId) => {
      setFsAccessRequests((current) => current.filter((r) => r.requestId !== requestId))
    })
    const unsubStart = window.api.onChatStreamToolStart((payload) => {
      // Show activity only for MCP tools (namespaced with __)
      if (payload.query && payload.query.includes('__')) {
        const [serverName, toolName] = payload.query.split('__')
        setMcpActivity({ serverName, toolName })
      }
    })
    const unsubDone = window.api.onChatStreamToolDone(() => {
      setMcpActivity(null)
    })
    const unsubError = window.api.onChatStreamToolError(() => {
      setMcpActivity(null)
    })
    return () => { unsubPerm(); unsubExpired(); unsubFsRequest(); unsubFsExpired(); unsubStart(); unsubDone(); unsubError() }
  }, [])

  // ── Sandbox credential-path violation toast (Phase 3) ──────────
  // Top-level listener (mirrors the app-wide onDaemonStateChange in App.tsx)
  // so the alert is visible regardless of which view (chat or settings) is
  // showing — rendered outside the settingsOpen conditional below.
  const [sandboxViolationToast, setSandboxViolationToast] = useState<SandboxViolationTraceEvent | null>(null)
  useEffect(() => {
    return window.api.onSandboxViolationAlert((violation) => {
      setSandboxViolationToast(violation)
      setTimeout(() => setSandboxViolationToast(null), 5000)
    })
  }, [])

  // ── Attachment list shared between window drop zone + InputBar ──
  const [attachments, setAttachments] = useState<Attachment[]>([])

  // ── Window-level drag overlay ─────────────────────────────────
  const dragCounter  = useRef(0)
  const [isDragging, setIsDragging] = useState(false)

  useEffect(() => {
    const onEnter = (): void => {
      if (++dragCounter.current === 1) setIsDragging(true)
    }
    const onLeave = (): void => {
      if (--dragCounter.current <= 0) {
        dragCounter.current = 0
        setIsDragging(false)
      }
    }
    const onDrop = (): void => {
      dragCounter.current = 0
      setIsDragging(false)
    }
    const onDragOver = (e: DragEvent): void => { e.preventDefault() }

    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop',      onDrop)
    window.addEventListener('dragover',  onDragOver)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop',      onDrop)
      window.removeEventListener('dragover',  onDragOver)
    }
  }, [])

  // ── Handle drop on the main column ───────────────────────────
  const handleMainDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    dragCounter.current = 0
    setIsDragging(false)
    if (useAgents) return // multi-agent runs take no attachments

    const MAX_IMAGE_BYTES = 5 * 1024 * 1024

    Array.from(e.dataTransfer.files).forEach((file) => {
      const isImage = file.type.startsWith('image/')
      if (isImage && file.size > MAX_IMAGE_BYTES) return

      // file.path was removed in Electron 32 — use webUtils bridge via preload
      const filePath = window.api.getFilePath(file)
      setAttachments((prev) => {
        // Phase 8 (Bug 1): dedup — skip if a file with the same name AND size
        // is already in the list (catches re-drops of the same file).
        if (prev.some((a) => a.name === file.name && a.size === file.size)) return prev
        return [
          ...prev,
          {
            id:       `${Date.now()}-${Math.random()}`,
            name:     file.name,
            type:     isImage ? 'image' : 'document',
            size:     file.size,
            filePath,
            mimeType: file.type || 'application/octet-stream',
          },
        ]
      })
    })
  }, [useAgents])

  // ── Process attachments and send ──────────────────────────────
  const handleSend = useCallback(async (text: string, rawAttachments?: Attachment[], snippets?: SnippetAttachment[]) => {
    // Note: scrollToBottom is handled by ChatArea's useEffect that fires after
    // React commits the new user message to the DOM — calling it here (before
    // setMessages) would land at the pre-send bottom position.

    const list = rawAttachments ?? []
    if (useAgents && list.length > 0) {
      multiAgent.setStartError('Multi-agent runs do not take attachments — remove them or turn Multi-Agent mode off.')
      return
    }
    // Sending normally from a finished run view returns to the chat.
    if (!useAgents && multiAgent.run?.chatId === activeChatId && !shownRunActive) multiAgent.dismiss()

    // ── Pre-create the chat row BEFORE processFile is called ─────
    // Root-cause fix: if the user attaches a file on the very first message of a
    // new chat session, activeChatId is null.  Without a chat ID, ingestDocument
    // stores the document with chat_id = NULL.  Then sendChatMessage creates the
    // chat with a fresh UUID, and retrieveContext filters WHERE d.chat_id = <UUID>
    // → zero rows → LLM receives no RAG context.
    //
    // Fix: when there are attachments AND no active chat, pre-create the chat row
    // here (before processFile) so every document is tagged with the correct ID.
    // We then pass preChatId to sendMessage so it skips its own creation step.
    let preChatId: string | undefined
    if ((list.length > 0 || useAgents) && !activeChatId) {
      try {
        const newId = uuid()
        const title = text.slice(0, 80).trim() || 'New Chat'
        // The mode is fixed at creation: the first message locks it.
        const chat  = await window.api.newChat(newId, title, useAgents ? 'multi-agent' : 'single')
        preChatId   = chat.id
        console.log(`[Layout] Pre-created chat for file ingest: id=${chat.id}`)
        // Update the sidebar and activeChatId state immediately so subsequent
        // renders see the new chat (handleChatCreated also updates currentChatIdRef
        // via the chatId prop → useEffect in useChat).
        handleChatCreated(chat)
      } catch (err) {
        console.warn('[DB] pre-create chat for file attach failed:', err)
      }
    }

    const effectiveChatId = preChatId ?? activeChatId ?? undefined

    // Auto-switch to Thinking mode when the message includes files.
    // PDFs and images benefit significantly from the model's reasoning chain.
    // Section 5.3 of CLAUDE.md specifies this behaviour.
    if (list.length > 0) {
      setThinkingMode('thinking')
    }

    let processed: ProcessedAttachment[] = []
    if (list.length > 0) {
      const results = await Promise.allSettled(
        list.map((a) =>
          window.api.processFile({
            filePath: a.filePath,
            fileName: a.name,
            mimeType: a.mimeType,
            size:     a.size,
            // Tag each document with the chat session (now always non-null for
            // first-message file attachments thanks to the pre-creation above).
            chatId:   effectiveChatId,
          })
        )
      )
      processed = results
        .filter((r): r is PromiseFulfilledResult<ProcessedAttachment> => r.status === 'fulfilled')
        .map((r) => r.value)
    }

    setAttachments([])

    // Observability artifact capture for image attachments — fire-and-forget
    if (processed.length > 0) {
      window.api.obsGetPrefs()
        .then((prefs) => {
          if (prefs.observabilityEnabled && prefs.includeImages) {
            for (const attachment of processed) {
              if (attachment.kind === 'image' && attachment.dataUrl) {
                const base64 = attachment.dataUrl.split(',')[1] ?? ''
                const ext = attachment.name.split('.').pop() ?? 'png'
                void window.api.obsCaptureArtifact({
                  type: 'image_artifact',
                  payload: { label: attachment.name, ext, base64 },
                  ts: Date.now(),
                })
              }
            }
          }
        })
        .catch(() => { /* non-fatal */ })
    }

    if (useAgents && effectiveChatId) {
      await window.api.saveMessage(effectiveChatId, uuid(), 'user', text)
      await loadChatMessages(effectiveChatId)
      // Sending a multi-agent task opens the dock at once (planning shows while the run starts);
      // it stays open after the run ends, and closes again only if the run could not start.
      setSidebarMode('agents')
      // A new run always starts in List, batched with the dock opening so Graph never flashes.
      // Not saved: the chat's stored List/Graph choice is left as the user last picked it.
      setAgentViewState('list')
      if (!(await multiAgent.start(effectiveChatId, text))) setSidebarMode((m) => (m === 'agents' ? 'chat' : m))
      return
    }

    // Pass preChatId so useChat skips its own chat-creation step (avoiding double rows).
    sendMessageRef.current(text, processed.length ? processed : undefined, preChatId, snippets?.length ? snippets : undefined)
  }, [activeChatId, handleChatCreated, loadChatMessages, multiAgent, useAgents, shownRunActive])

  // LM Studio (specs/lms-load-controls.md D3, 6): a message sent while the model loads or warms up waits for it.
  const lmsLoad = useLmsLoadState()
  const sendWhenReady = useCallback((text: string, raw?: Attachment[], snippets?: SnippetAttachment[]) => { void handleSend(text, raw, snippets) }, [handleSend])
  const lmsQueue = useQueuedSend<Attachment[], SnippetAttachment[]>(lmsLoad.phase, sendWhenReady, useAgents)

  // Suggestion pill clicked → pre-fill and send immediately
  const lmsSubmit = lmsQueue.submit
  const handleSuggest = useCallback((text: string) => {
    lmsSubmit(text)
  }, [lmsSubmit])

  const respondToPermission = useCallback(async (response: McpToolPermissionResponse) => {
    try { await window.api.mcpRespondToPermission(response) }
    catch (err) { console.warn('[Layout] mcpRespondToPermission failed:', err) }
    finally { setMcpPermissionRequests((current) => current.filter((pending) => pending.requestId !== response.requestId)) }
  }, [])
  const respondToFsAccess = useCallback(async (response: FsAccessResponse) => {
    try { await window.api.fsRespondAccess(response) }
    catch (err) { console.warn('[Layout] fsRespondAccess failed:', err) }
    finally { setFsAccessRequests((current) => current.filter((r) => r.requestId !== response.requestId)) }
  }, [])
  const pickFsFolder = useCallback(() => window.api.fsPickFolder('request'), [])
  const modalPermissionRequests = useMemo(
    // Inline in the agent's card while the dock shows the run; modal otherwise, so it cannot be missed.
    () => mcpPermissionRequests.filter((r) => !(dockOpen && r.agent && shownRun && !shownRun.review && r.agent.runId === shownRun.view.runId)),
    [mcpPermissionRequests, shownRun, dockOpen]
  )

  // After compaction: only reset the context bar.
  // Message history in the UI is intentionally preserved — the compacted summary
  // lives in chats.compacted_summary and only affects the LM Studio wire payload.
  const handleCompactComplete = useCallback(() => {
    setContextUsage({ used: 0, total: 0 })
  }, [setContextUsage])

  return (
    <RunActionsContext.Provider value={runActions}>
    <ClaimLinksContext.Provider value={claimLinks}>
    <ShellPaneHost>
    <div className="flex h-full w-full bg-background overflow-hidden">
      {claimTarget && claimView && <ClaimsDrawer view={claimView} target={claimTarget} onSelect={setClaimTarget} onClose={() => setClaimTarget(null)} />}
      <AnimatePresence>
        {sandboxViolationToast && <SandboxViolationToast violation={sandboxViolationToast} />}
      </AnimatePresence>

      {focusViewAgent && shownRun?.view.agents[focusViewAgent] && !settingsOpen && (
        <AgentFocusView
          view={shownRun.view}
          agentId={focusViewAgent}
          task={shownRun.task}
          config={shownRun.config}
          queue={approvalQueues(mcpPermissionRequests, shownRun.view.runId).get(focusViewAgent) ?? []}
          readOnly={shownRun.review}
          onRespond={respondToPermission}
          onNavigate={setFocusViewAgent}
          onClose={closeFocusView}
          chatId={shownRun.chatId}
        />
      )}

      {settingsOpen ? (
        <SettingsPage initialTab={settingsTab} onClose={() => setSettingsOpen(false)} />
      ) : (
        <>
          {/* ── Sidebar ── */}
          <div className="relative flex-shrink-0 h-full">
            <Sidebar
              sidebarMode={sidebarMode}
              navLocked={navLocked}
              onToggleChat={() => { if (!navLocked) setSidebarMode(sidebarMode === 'chat' ? null : 'chat') }}
              onToggleStarred={() => { if (!navLocked) setSidebarMode(sidebarMode === 'starred' ? null : 'starred') }}
              onToggleAgents={() => setSidebarMode(dockOpen ? leaveDock : 'agents')}
              agentRail={agentRail}
              dockWidth={dock.dockWidth}
              overlayDock={dock.overlay}
              agentsPanel={
                shownRun ? (
                  <MultiAgentSidebarView
                    view={shownRun.view}
                    task={shownRun.task}
                    config={shownRun.config}
                    readOnly={shownRun.review}
                    estimate={estimate}
                    permissionRequests={mcpPermissionRequests}
                    onRespondPermission={respondToPermission}
                    onApprove={(steps) => multiAgent.approvePlan(true, steps)}
                    onCancel={() => multiAgent.approvePlan(false)}
                    onAbort={multiAgent.abort}
                    onQuickPlan={multiAgent.quickPlan}
                    onAssess={multiAgent.respondAssess}
                    viewMode={agentView}
                    chatId={activeChatId}
                    focusAgentId={focusAgentId}
                    onSelectAgent={selectAgent}
                    onClose={closeDock}
                    hidePlanColumn={dock.hidePlanColumn}
                    runIds={shownRun.runIds}
                    recorded={shownRun.recorded}
                    onShowRun={(runId) => { if (activeChatId) void reviewRun(activeChatId, activeTitle, runId) }}
                    onOpenAgent={setFocusViewAgent}
                  />
                ) : null
              }
              chats={chats}
              activeChatId={activeChatId}
              onSelectChat={handleSelectChat}
              onNewChat={handleNewChat}
              onDeleteChat={handleDeleteChat}
              onRenameChat={handleRenameChat}
              onStarChat={handleStarChat}
              onOpenSettings={() => { if (!isStreaming && !navLocked) { setSettingsTab('provider'); setSettingsOpen(true) } }}
            />
            {/* Streaming lock — blocks the sidebar while a single-chat response is in
                flight; never the dock, which needs Abort and Approve during a run. */}
            {isStreaming && !dockOpen && (
              <div
                className="absolute inset-0 z-40 cursor-not-allowed"
                title="Cannot switch chats while a response is streaming"
              />
            )}
          </div>

          {/* ── Main execution canvas ── */}
          <div
            className="flex-1 flex flex-col h-full min-w-0 bg-background relative"
            onDrop={handleMainDrop}
            onDragOver={(e) => e.preventDefault()}
          >
            {/* Window-level drag overlay */}
            {isDragging && (
              <div
                className="absolute inset-0 z-50 flex items-center justify-center
                           bg-black/40 border-2 border-dashed border-red-700
                           rounded-none pointer-events-none"
              >
                <p className="text-sm text-red-400 font-medium select-none">
                  Drop files to attach
                </p>
              </div>
            )}

            {/* Compaction / reload blocking overlay — isolated in its own
                signal subscriber so Layout itself is not a signal subscriber */}
            <CompactingGate isReloading={isReloading} />

            {/* MCP tool permission dialogs. Requests from agents of the run on
                screen render inline in their agent card (non-blocking, spec §07);
                everything else stays modal so it cannot be missed. */}
            {(modalPermissionRequests.length > 0 || fsAccessRequests.length > 0) && (
              <div {...layerProps('approvals')} className="absolute inset-0 flex flex-wrap content-center justify-center gap-4 overflow-y-auto bg-black/70 p-6 backdrop-blur-sm">
                {fsAccessRequests.map((request) => (
                  <FsAccessDialog key={request.requestId} request={request} onRespond={respondToFsAccess} pickFolder={pickFsFolder} />
                ))}
                {modalPermissionRequests.map((request) => (
                  <McpPermissionDialog key={request.requestId} inline request={request} onRespond={respondToPermission} />
                ))}
              </div>
            )}

            <TopBar
              activeChatId={activeChatId}
              onCompactComplete={handleCompactComplete}
              sidebarCollapsed={sidebarMode === null}
              onSidebarToggle={() => setSidebarMode(sidebarMode !== null ? null : navLocked ? 'agents' : lastSidebarMode.current)}
              chatSystemInstructions={chatSystemInstructions}
              onUpdateChatSystemInstructions={updateChatSystemInstructions}
              mode={useAgents ? 'multi-agent' : 'single'}
              agentRun={topBarRun}
              agentDockOpen={dockOpen}
              onToggleAgentDock={() => setSidebarMode(dockOpen ? leaveDock : 'agents')}
              onOpenAgentRunView={() => setSidebarMode('agents')}
              onOpenAgentSettings={() => { if (!isStreaming && !navLocked) { setSettingsTab('agents'); setSettingsOpen(true) } }}
              agentViewMode={agentView}
              onAgentViewMode={useAgents ? setAgentView : undefined}
            />

            {/* The main area stays a chat: a floating pill to the dock and, while a run is live, the synthesis.
                The pill floats over the list (no band, no reserved row); agent chats get a fixed top inset
                so nothing shifts when the pill appears. */}
            <div className="relative flex-1 flex flex-col min-h-0">
              {(shownRun || (reviewableChat === activeChatId && activeChatId)) && (
                <div className="pointer-events-none absolute inset-x-0 top-2.5 z-20 flex justify-center">
                  <button
                    data-testid="agent-run-pill"
                    onClick={() => setSidebarMode(dockOpen ? leaveDock : 'agents')}
                    className="ma-glass-pill pointer-events-auto inline-flex h-[30px] items-center gap-2 rounded-[15px] px-4 font-mono text-[13px] text-[#ff8a85]"
                  >
                    {dockOpen && shownRunActive && <span className="ma-pill-dot" />}
                    {dockOpen ? 'Viewing agent run · close' : 'View agent run'}
                  </button>
                </div>
              )}
              <ChatArea
                ref={chatAreaRef}
                activeChatId={activeChatId}
                onSuggest={handleSuggest}
                chatSystemInstructions={chatSystemInstructions}
                topInset={useAgents ? AGENT_PILL_INSET : 0}
                footer={shownRun && shownRunActive && shownRun.view.phase !== 'planning' && shownRun.view.phase !== 'preflight'
                  ? <FinalSynthesis view={shownRun.view} onSelectAgent={selectAgent} onOpenClaim={setClaimTarget} />
                  : null}
              />
            </div>

            <ResumeRunsBanner onResume={(r) => { void handleSelectChat(r.chatId).then(() => multiAgent.continueRun(r.chatId, r.runId)) }} />

            {multiAgent.startError && (
              <div className="mx-4 mb-1 flex items-start gap-2 rounded-lg border border-red-900/60 bg-red-950/30 px-3 py-2 text-xs text-red-300" role="alert">
                <span className="flex-1">{multiAgent.startError}</span>
                <button onClick={() => multiAgent.setStartError(null)} className="text-red-400 hover:text-red-200">Dismiss</button>
              </div>
            )}

            <LmsLoadDock state={lmsLoad} queued={lmsQueue.queued} onCancel={lmsQueue.cancel} onRetry={lmsQueue.retry} />

            <InputBar
              onSend={lmsQueue.submit}
              onAbort={handleAbort}
              attachments={attachments}
              onAttachments={setAttachments}
              mcpActivity={mcpActivity}
              disabled={shownRunActive}
              lockedMessage={shownRunActive && shownRun ? inputLockMessage(shownRun.view) : null}
              modeLock={chatMode}
              onOpenSearchSettings={() => { if (!isStreaming && !navLocked) { setSettingsTab('websearch'); setSettingsOpen(true) } }}
            />
          </div>
        </>
      )}
    </div>
    </ShellPaneHost>
    </ClaimLinksContext.Provider>
    </RunActionsContext.Provider>
  )
}

/** Top of the floating run pill (10px) + its height (30px) − ChatArea's own 32px start, rounded up. */
const AGENT_PILL_INSET = 16

type AgentViewMode = 'list' | 'graph' | 'gantt'
const viewKey = (chatId: string): string => `di.multiAgentView.${chatId}`
function readAgentView(chatId: string): AgentViewMode | null {
  try {
    const v = localStorage.getItem(viewKey(chatId))
    return v === 'list' || v === 'graph' || v === 'gantt' ? v : null
  } catch { return null }
}
function writeAgentView(chatId: string, mode: AgentViewMode): void {
  try { localStorage.setItem(viewKey(chatId), mode) } catch { /* a per-viewer convenience only */ }
}

const WIDTH_STEP = 16
const measureDock = (graph: boolean): DockLayout => dockLayout(Math.floor(window.innerWidth / WIDTH_STEP) * WIDTH_STEP, graph)

/** dockLayout() for the window, on a 16 px grid; Layout re-renders only when the result changes, never per pixel. */
function useDockLayout(graph: boolean): DockLayout {
  const [dock, setDock] = useState(() => measureDock(graph))
  useEffect(() => {
    const onResize = (): void => {
      const next = measureDock(graph)
      setDock((prev) => (prev.dockWidth === next.dockWidth && prev.overlay === next.overlay && prev.hidePlanColumn === next.hidePlanColumn ? prev : next))
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [graph])
  return dock
}
