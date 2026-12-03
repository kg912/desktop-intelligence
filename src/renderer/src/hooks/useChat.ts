/**
 * useChat — streaming chat state machine + SQLite persistence
 *
 * State transitions per assistant turn:
 *   idle → thinking → streaming → done
 *                               ↳ (aborted → done)
 *
 * v2.1.0: Append-only block architecture.
 *   Each assistant turn builds a `blocks` array instead of mutating a flat
 *   `content` string. Search notifications, thinking content, and answer text
 *   each become their own typed block appended in arrival order.
 *   Nothing is ever retracted — CHAT_STREAM_RETRACT is gone.
 *
 * v2.1.1: Block sequencing via chunk-buffer scan.
 *   `chunkBufferRef` accumulates raw SSE text. `processBuffer()` scans for
 *   `<think>` / `</think>` boundaries and routes tokens to the correct block
 *   type. `activeBlockIdRef` tracks which specific block is currently receiving
 *   tokens so post-search ThinkingBlocks are distinct from pre-search ones.
 *
 * v2.3.0 (Phase 1): Buffer state machine extracted to chunkBuffer.ts + wireMessages.ts
 *   for unit testability. Streaming state migrated from monolithic useState to
 *   @preact/signals-react for surgical per-component reactivity — streamingBlocks
 *   updates every rAF tick without triggering React re-renders; ChatArea scroll
 *   and InputBar send-gate subscribe to signals directly.
 *
 * ── IS_MOCK detection ────────────────────────────────────────────
 * In Electron with contextIsolation:true the global `electron` object
 * is NOT injected into window, so `'electron' in window` is always
 * false even in the real app.  The reliable signal is the Chromium
 * user-agent string which Electron always appends 'Electron/x.y.z' to.
 * In a plain browser (Vite preview) that substring is absent, so we
 * fall back to the in-memory mock that main.tsx already injected.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { isShellTool } from "../lib/shellResult";
import { useModelStore } from "../store/ModelStore";
import { uuid } from "../lib/uuid";
import type {
  Message,
  MessageAttachment,
} from "../components/chat/MessageBubble";
import type {
  Chat,
  GenerationStats,
  MessageBlock,
  ModelConfig,
  ProcessedAttachment,
} from "../../../shared/types";
import {
  processBuffer as processBufferPure,
  closeAnswerBlock as closeAnswerBlockPure,
  closeThinkingBlock,
  type BlockState,
  type BufferContext,
} from "../lib/chunkBuffer";
import type { SnippetAttachment } from "../../../shared/snippets";
import type { SkillBlock } from "../../../shared/skills";
import { getTestDraft } from "../lib/skillTestDraft";
import { buildWireMessages } from "../lib/wireMessages";
import type { WebSearchMeta } from "../../../shared/webSearch";

/** Web search metadata from a tool event, for the search block (absent fields stay absent). */
function searchMetaOf(e: WebSearchMeta & { sentToModel?: string }): Partial<MessageBlock> {
  const out: Record<string, unknown> = {};
  for (const k of ["provider", "mode", "contentMode", "searchTimeMs", "costDollars", "synthesis", "sentToModel"] as const) {
    if (e[k] !== undefined) out[k] = e[k];
  }
  return out as Partial<MessageBlock>;
}
import {
  completedMessages,
  streamingMessage,
  streamingBlocks,
  isStreamingSignal,
  allMessages,
} from "../signals/chatSignals";

// ── Environment detection ────────────────────────────────────────
const IS_BROWSER_MOCK = !navigator.userAgent.includes("Electron");

const DEBUG =
  (import.meta as Record<string, unknown> & { env?: { DEV_MODE?: boolean } })
    .env?.DEV_MODE === true;

// ── Empty assistant placeholder ──────────────────────────────────
function makeAssistant(): Message {
  return {
    id: uuid(),
    role: "assistant",
    content: "",
    stats: null,
    isThinking: true,
    isStreaming: false,
    isSearching: false,
    error: null,
    blocks: [],
  };
}

// ── Hook options ─────────────────────────────────────────────────
interface UseChatOptions {
  chatId?: string | null;
  onChatCreated?: (chat: Chat) => void;
}

export function useChat({ chatId = null, onChatCreated }: UseChatOptions = {}) {
  const { selectedModel, thinkingMode, setContextUsage } = useModelStore();

  const assistantIdRef = useRef<string | null>(null);
  /** The message chat:error finalised this turn, so the transcript on the stream end that follows can join it (H2). */
  const erroredRef = useRef<{ id: string; chatId: string | null; content: string; blocksJson: string } | null>(null);

  const currentChatIdRef = useRef<string | null>(chatId);

  // Accumulates raw streamed answer text for DB persistence at stream-end.
  const streamingContentRef = useRef<string>("");
  /** Content length when the turn's last non-text block (a tool row) was appended: the reset sentinel cuts back to it. */
  const contentMarkRef = useRef<{ id: string | null; len: number }>({ id: null, len: 0 });

  // Mirrors the current assistant message's blocks array — updated in sync with
  // every block mutation so stream-end can read it without a setMessages round-trip.
  const currentBlocksRef = useRef<MessageBlock[]>([]);

  // ── v2.1.1 block-sequencing refs ─────────────────────────────
  /** Id of the block currently receiving tokens (thinking or answer). null = no active block. */
  const activeBlockIdRef = useRef<string | null>(null);
  /** Raw SSE text not yet routed to a block. */
  const chunkBufferRef = useRef<string>("");
  /** True while inside an open <think> tag (waiting for </think>). */
  const inThinkBlockRef = useRef<boolean>(false);

  // ── rAF throttle for streaming state updates ─────────────────
  // processBuffer() mutates refs on every token but schedules at most ONE
  // signal write per animation frame via pendingRafRef. This caps per-token
  // signal updates at ~60/s without losing any tokens (refs hold latest state).
  const pendingRafRef = useRef<number | null>(null);

  // ── Cheap think-block open/close tracking ────────────────────
  const hasSeenOpenThinkRef  = useRef<boolean>(false);
  const hasSeenCloseThinkRef = useRef<boolean>(false);

  // Tracks the thinking mode used for the previous turn (divider insertion).
  const prevThinkingModeRef = useRef<"thinking" | "fast">("fast");

  // ── isStreaming React state ───────────────────────────────────
  // isStreamingSignal alone won't trigger a Layout re-render (Layout has no
  // useSignals()). This useState mirrors the signal so Layout's handleSelectChat
  // guard ('if (isStreaming) return') sees the correct value after stream end,
  // preventing the post-stream chat-switching freeze.
  const [isStreamingState, setIsStreamingState] = useState(false);

  // ── App-level settings (global system prompt) ─────────────────
  const [appSettings, setAppSettings] = useState<ModelConfig | null>(null);

  // ── Per-chat system instructions ──────────────────────────────
  const [chatSystemInstructions, setChatSystemInstructions] = useState<string | null>(null);

  useEffect(() => {
    currentChatIdRef.current = chatId;
  }, [chatId]);

  // ── Signal-based block helpers ────────────────────────────────
  // These helpers update currentBlocksRef (the ref mirror) AND write to
  // streamingMessage.value so the rendering component sees the change.
  // They replace the old setMessages(findIndex...) pattern.

  /** Append a new block to the current assistant turn. */
  const appendBlock = useCallback((block: MessageBlock) => {
    contentMarkRef.current = { id: assistantIdRef.current, len: streamingContentRef.current.length };
    currentBlocksRef.current = [...currentBlocksRef.current, block];
    streamingBlocks.value = currentBlocksRef.current;
    const cur = streamingMessage.value;
    if (cur) {
      streamingMessage.value = {
        ...cur,
        blocks: currentBlocksRef.current,
      };
    }
  }, []);

  /** Patch the last block of a given type on the current assistant turn. */
  const updateLastBlock = useCallback(
    (type: MessageBlock["type"], patch: Partial<MessageBlock>) => {
      const refBlocks = [...currentBlocksRef.current];
      let lastIdx = -1;
      for (let i = refBlocks.length - 1; i >= 0; i--) {
        if (refBlocks[i].type === type) { lastIdx = i; break; }
      }
      if (lastIdx !== -1) {
        refBlocks[lastIdx] = { ...refBlocks[lastIdx], ...patch } as MessageBlock;
        currentBlocksRef.current = refBlocks;
      }
      streamingBlocks.value = currentBlocksRef.current;
      const cur = streamingMessage.value;
      if (cur) {
        streamingMessage.value = { ...cur, blocks: currentBlocksRef.current };
      }
    },
    [],
  );

  /** Patch a specific block by id on the current assistant turn. */
  const updateBlockById = useCallback(
    (blockId: string, patch: Partial<MessageBlock>) => {
      const refBlocks = [...currentBlocksRef.current];
      const idx = refBlocks.findIndex((b) => b.id === blockId);
      if (idx !== -1) {
        refBlocks[idx] = { ...refBlocks[idx], ...patch } as MessageBlock;
        currentBlocksRef.current = refBlocks;
      }
      streamingBlocks.value = currentBlocksRef.current;
      const cur = streamingMessage.value;
      if (cur) {
        streamingMessage.value = { ...cur, blocks: currentBlocksRef.current };
      }
    },
    [],
  );

  /** Patch the current assistant message's top-level fields (isThinking, isSearching, etc.) */
  const patchAssistant = useCallback((patch: Partial<Message>) => {
    const cur = streamingMessage.value;
    if (cur) {
      streamingMessage.value = { ...cur, ...patch };
    }
  }, []);

  // ── Load global model config (once on mount) ─────────────────
  useEffect(() => {
    window.api.getModelConfig()
      .then(setAppSettings)
      .catch(() => { /* non-fatal — globalPrompt will be '' */ })
  }, [])

  // ── Load per-chat system instructions when active chat changes ─
  useEffect(() => {
    if (!chatId) {
      setChatSystemInstructions(null)
      return
    }
    window.api.getChatSystemInstructions(chatId)
      .then(setChatSystemInstructions)
      .catch(() => setChatSystemInstructions(null))
  }, [chatId])

  // ── Register demo trigger only in browser/mock mode ───────────
  useEffect(() => {
    if (!IS_BROWSER_MOCK) return;
    import("../mocks/api.mock").then(({ registerDemoTrigger }) => {
      registerDemoTrigger((text: string) => sendMessage(text));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Subscribe to streaming events from main ───────────────────
  useEffect(() => {
    // ── Buffer-processing wrapper ────────────────────────────────
    // Delegates to the pure processBufferPure() from chunkBuffer.ts.
    // Writes returned values back to refs and schedules the signal flush.

    function processBuffer(): void {
      const prevInThink = inThinkBlockRef.current;
      const result = processBufferPure(
        chunkBufferRef.current,
        {
          blocks:        currentBlocksRef.current as BlockState[],
          activeBlockId: activeBlockIdRef.current,
          inThinkBlock:  prevInThink,
        } satisfies BufferContext,
        () => uuid(),
        Date.now,
      );

      currentBlocksRef.current = result.ctx.blocks as MessageBlock[];
      activeBlockIdRef.current  = result.ctx.activeBlockId;
      inThinkBlockRef.current   = result.ctx.inThinkBlock;
      chunkBufferRef.current    = result.remaining;

      // Maintain seen-tag flags (used by the timeout guard below)
      if (result.ctx.blocks.some((b) => b.type === "thinking")) {
        hasSeenOpenThinkRef.current = true;
      }
      if (prevInThink && !result.ctx.inThinkBlock) {
        hasSeenCloseThinkRef.current = true;
      }

      if (result.mutated) {
        scheduleStateFlush();
      }
    }

    /** A tool call, a skill row or the end of the stream interrupts an open thinking block: stamp its endedAt. */
    function closeOpenThinking(): void {
      let blocks = currentBlocksRef.current as BlockState[];
      for (const b of blocks) if (b.type === "thinking" && b.endedAt === undefined) blocks = closeThinkingBlock(blocks, b.id, Date.now());
      currentBlocksRef.current = blocks as MessageBlock[];
    }

    /**
     * scheduleStateFlush — write current ref state to signals at most once per
     * animation frame. Multiple processBuffer() calls within one frame share one
     * rAF; the callback reads the latest ref values so no tokens are lost.
     *
     * Writes streamingBlocks for components subscribing to per-token updates
     * (e.g. ChatArea scroll via useSignalEffect), and also updates
     * streamingMessage so allMessages recomputes and the rendering tree refreshes.
     */
    function scheduleStateFlush(): void {
      if (pendingRafRef.current !== null) return; // already scheduled
      pendingRafRef.current = requestAnimationFrame(() => {
        pendingRafRef.current = null;
        const blocks = currentBlocksRef.current;
        streamingBlocks.value = blocks;
        const cur = streamingMessage.value;
        if (cur) {
          streamingMessage.value = {
            ...cur,
            blocks,
            content:     streamingContentRef.current,
            isThinking:  false,
            isStreaming:  true,
            isSearching:  false,
          };
        }
      });
    }

    /**
     * Flush current ref state to signals immediately (no rAF).
     * Called before appendBlock so block-list mutations are visible when the
     * signal update for the new block fires.
     */
    function commitBlocksToState(): void {
      streamingBlocks.value = currentBlocksRef.current;
      const cur = streamingMessage.value;
      if (cur) {
        streamingMessage.value = { ...cur, blocks: currentBlocksRef.current };
      }
    }

    // ── Chunk: buffer and route to the correct block type ─────────
    const unsubChunk = window.api.onChatStreamChunk((chunk: string) => {
      // DSML strip sentinel: ChatService sends this when it strips a DSML tool call
      // block that appeared mid-stream under forceFinalAnswer. The pre-DSML stub
      // sentence ("Now let me pull the data...") already reached us before hasOpenToolCallTag
      // could suppress it. Reset both buffers so that stub is erased before the
      // real answer starts streaming on the next loop iteration.
      // Also sent before a mid-stream retry on an agent turn (specs/agent-harness-reliability.md 5.3). Either way only
      // the text since the last tool row is dropped: earlier rounds' text and tool rows stay.
      if (chunk === '\x00RESET\x00') {
        const mark = contentMarkRef.current.id === assistantIdRef.current ? contentMarkRef.current.len : 0;
        streamingContentRef.current = streamingContentRef.current.slice(0, mark);
        chunkBufferRef.current = '';
        let keep = currentBlocksRef.current.length;
        while (keep > 0 && (currentBlocksRef.current[keep - 1].type === 'answer' || currentBlocksRef.current[keep - 1].type === 'thinking')) keep--;
        currentBlocksRef.current = currentBlocksRef.current.slice(0, keep);
        activeBlockIdRef.current = null;
        inThinkBlockRef.current = false;
        hasSeenOpenThinkRef.current = false;
        hasSeenCloseThinkRef.current = false;
        commitBlocksToState();
        if (DEBUG) console.log('[Debug][useChat][StreamReset] received DSML strip reset sentinel — clearing streaming buffers');
        return;
      }
      streamingContentRef.current += chunk;
      chunkBufferRef.current += chunk;

      if (DEBUG) console.log(`[Debug][useChat][ChunkReceived] chunkLen=${chunk.length} totalBuffered=${chunkBufferRef.current.length} chunk="${chunk.slice(0,40)}"`);
      processBuffer();
      // No wall-clock limit here: a live stream is never cut while chunks keep arriving. A stalled stream is ended by
      // the per-chunk idle timer in the main process (ChatService, STALL_IDLE_MS), which reports it on stream end.
    });

    // ── Tool start: flush buffer, close active block, append search block ──
    const unsubToolStart = window.api.onChatStreamToolStart(
      (event: { query: string; toolName?: string } & WebSearchMeta) => {
        const { query, toolName } = event;
        // Flush any buffered text before the search begins
        processBuffer();
        closeOpenThinking();

        // Close and deactivate the currently active block (pure — updates ref)
        if (activeBlockIdRef.current) {
          const closed = closeAnswerBlockPure(
            currentBlocksRef.current as BlockState[],
            activeBlockIdRef.current,
          );
          currentBlocksRef.current = closed as MessageBlock[];
        }
        activeBlockIdRef.current = null;
        inThinkBlockRef.current  = false;
        chunkBufferRef.current   = "";

        // Commit closed-block ref state to signals before appendBlock fires
        commitBlocksToState();

        if (DEBUG) console.log(`[Debug][useChat][ToolStart] query="${query}" toolName=${toolName ?? 'brave_web_search'}`);
        appendBlock({ id: uuid(), type: "search", query, toolName, phase: "searching", ...(isShellTool(toolName) ? { startedAt: Date.now() } : {}), ...searchMetaOf(event) } as MessageBlock);
        patchAssistant({ isSearching: true, isThinking: false });
      },
    );

    // ── Tool done: update last search block with results ──────────
    const unsubToolDone = window.api.onChatStreamToolDone(
      (event: {
        query: string;
        toolName?: string;
        results: Array<{ title: string; url: string }>;
        formattedContent: string;
        toolArgs?: Record<string, unknown>;
        toolImages?: Array<{ mimeType: string; data: string }>;
        toolDiff?: string;
        sentToModel?: string;
      } & WebSearchMeta) => {
        const { query, toolName, results, formattedContent, toolArgs, toolImages, toolDiff } = event;
        const { callId, shellIsolation, isError, reachedDisk } = event as { callId?: string; shellIsolation?: 'vm' | 'seatbelt'; isError?: boolean; reachedDisk?: import('../../../shared/shellView').ReachedDisk };
        if (DEBUG) console.log(`[Debug][useChat][ToolDone] query="${query}" toolName=${toolName ?? 'brave_web_search'} resultsCount=${results.length} formattedLen=${formattedContent.length}`);
        updateLastBlock("search", {
          phase: "done",
          results,
          formattedContent,
          ...(toolName   ? { toolName }   : {}),
          ...(toolArgs   ? { toolArgs }   : {}),
          ...(toolImages ? { toolImages } : {}),
          ...(toolDiff   ? { toolDiff }   : {}),
          ...(callId     ? { callId, endedAt: Date.now(), liveOutput: undefined, ...(shellIsolation ? { shellIsolation } : {}), ...(isError ? { shellError: true } : {}), ...(reachedDisk ? { shellReachedDisk: reachedDisk } : {}) } : {}),
          ...searchMetaOf(event),
        } as Partial<MessageBlock>);
        patchAssistant({ isSearching: false });
      },
    );

    // ── Agent shell: the running command's output streams into its block (kept to the last 64 KB here) ──
    const unsubToolOutput = window.api.onChatStreamToolOutput?.((event) => {
      const blocks = currentBlocksRef.current;
      for (let i = blocks.length - 1; i >= 0; i--) {
        const b = blocks[i];
        if (b.type !== "search") continue;
        if (b.phase !== "searching" || !isShellTool(b.toolName)) return;
        updateLastBlock("search", { liveOutput: ((b.liveOutput ?? "") + event.chunk).slice(-65_536) } as Partial<MessageBlock>);
        return;
      }
    }) ?? (() => {});

    // ── Tool error: mark last search block as error ───────────────
    const unsubToolError = window.api.onChatStreamToolError(
      (event: { query: string; toolName?: string; error: string; toolArgs?: Record<string, unknown> } & WebSearchMeta) => {
        const { query: _q, toolName: _tn, error, toolArgs } = event;
        if (DEBUG) console.log(`[Debug][useChat][ToolError] query="${_q}" toolName=${_tn ?? 'unknown'} error="${error}"`);
        updateLastBlock("search", {
          phase: "error",
          error,
          ...(toolArgs ? { toolArgs } : {}),
          ...searchMetaOf(event),
        } as Partial<MessageBlock>);
        patchAssistant({ isSearching: false });
      },
    );

    // ── Skill rows (SKILLS spec §05): the whole block arrives each time; upsert by id ──
    const unsubSkill = window.api.onChatStreamSkill((block: SkillBlock) => {
      if (!assistantIdRef.current) return;
      if (currentBlocksRef.current.some((b) => b.id === block.id)) {
        updateBlockById(block.id, block as Partial<MessageBlock>);
        return;
      }
      processBuffer();
      closeOpenThinking();
      if (activeBlockIdRef.current) {
        currentBlocksRef.current = closeAnswerBlockPure(currentBlocksRef.current as BlockState[], activeBlockIdRef.current) as MessageBlock[];
      }
      activeBlockIdRef.current = null;
      inThinkBlockRef.current  = false;
      chunkBufferRef.current   = "";
      commitBlocksToState();
      appendBlock(block as MessageBlock);
    });

    // ── Stream end ────────────────────────────────────────────────
    const unsubEnd = window.api.onChatStreamEnd((fullStats: GenerationStats) => {
      // H2: an agent turn's transcript rides on the end event; it lives on the message, not in its stats.
      const { transcript, ...stats } = fullStats;
      // chat:error already finalised (and saved) this turn: the end that follows must not add a second message,
      // but what the turn ran still goes with the message it made (specs/agent-harness-reliability.md 5.2).
      if (assistantIdRef.current === null && streamingMessage.value === null) {
        const errored = erroredRef.current;
        erroredRef.current = null;
        if (errored && transcript?.length) {
          completedMessages.value = completedMessages.value.map((m) => (m.id === errored.id ? { ...m, transcript } : m));
          if (errored.chatId)
            window.api
              .saveMessage(errored.chatId, errored.id, "assistant", errored.content, undefined, null, errored.blocksJson, JSON.stringify(transcript))
              .catch((err) => console.warn("[DB] save transcript failed:", err));
        }
        return;
      }
      erroredRef.current = null;
      const assistantMsgId   = assistantIdRef.current;
      const assistantContent = streamingContentRef.current;
      const activeChatId     = currentChatIdRef.current;

      if (DEBUG) {
        console.log(
          "[DEBUG useChat streamEnd] contentLen:",
          assistantContent.length,
          "| hasThinkOpen:",
          assistantContent.includes("<think>"),
          "| hasThinkClose:",
          assistantContent.includes("</think>"),
          "| lastCloseIdx:",
          assistantContent.lastIndexOf("</think>"),
          "| first200:",
          assistantContent.slice(0, 200),
        );
        console.log("[DEV][useChat] stream-end stats:", JSON.stringify(stats));
      }

      if (DEBUG) console.log(`[Debug][useChat][StreamEnd] contentLen=${assistantContent.length} blocks=${currentBlocksRef.current.length} stats=${JSON.stringify(stats)}`);
      // Flush any remaining buffered content before finalising
      processBuffer();
      closeOpenThinking();

      // Clear in-flight refs before any async work
      assistantIdRef.current        = null;
      streamingContentRef.current   = "";
      activeBlockIdRef.current      = null;
      chunkBufferRef.current        = "";
      inThinkBlockRef.current       = false;
      hasSeenOpenThinkRef.current   = false;
      hasSeenCloseThinkRef.current  = false;
      if (pendingRafRef.current !== null) {
        cancelAnimationFrame(pendingRafRef.current);
        pendingRafRef.current = null;
      }

      // Finalise blocks: mark all answer blocks isStreaming: false; a non-normal end adds its notice (saved with it).
      const finalizedBlocks = [
        ...currentBlocksRef.current.map((b) => (b.type === "answer" ? { ...b, isStreaming: false } : b)),
        ...(stats.notice && stats.endReason && stats.endReason !== "stop" && stats.endReason !== "aborted"
          ? [{ id: uuid(), type: "notice", endReason: stats.endReason, text: stats.notice }]
          : []),
      ] as MessageBlock[];
      currentBlocksRef.current = finalizedBlocks;

      // Move the streaming message into the completed list
      const cur = streamingMessage.value;
      const finalizedMsg: Message = {
        ...(cur ?? makeAssistant()),
        id:          assistantMsgId ?? (cur?.id ?? uuid()),
        blocks:      finalizedBlocks,
        isThinking:  false,
        isStreaming:  false,
        isSearching:  false,
        stats,
        ...(transcript?.length ? { transcript } : {}),
      };
      completedMessages.value = [...completedMessages.value, finalizedMsg];
      streamingMessage.value  = null;
      streamingBlocks.value   = [];
      isStreamingSignal.value = false;
      setIsStreamingState(false);

      // Context utilisation bar — preserve exact existing logic
      if (stats.promptTokens) {
        window.api
          .getModelConfig()
          .then((config) => {
            if (DEBUG)
              console.log(
                "[DEV][useChat] setContextUsage ->",
                stats.promptTokens,
                "+",
                stats.answerTokens ?? stats.totalTokens,
                "/",
                config.contextLength,
              );
            setContextUsage({
              used:
                stats.promptTokens! +
                (stats.answerTokens ?? stats.totalTokens ?? 0),
              total: config.contextLength,
            });
          })
          .catch(() => {
            /* non-fatal */
          });
      } else if (DEBUG) {
        console.log(
          "[DEV][useChat] promptTokens missing/falsy — skipping setContextUsage. stats:",
          JSON.stringify(stats),
        );
      }

      // Persist assistant message to SQLite
      if (activeChatId && assistantMsgId && (assistantContent || transcript?.length)) {
        const blocksJson = finalizedBlocks.length
          ? JSON.stringify(finalizedBlocks)
          : null;
        const doneBlock = finalizedBlocks
          .slice()
          .reverse()
          .find(
            (b): b is Extract<MessageBlock, { type: "search" }> =>
              b.type === "search" && b.phase === "done",
          );
        const toolCallJson = doneBlock
          ? JSON.stringify({
              query:            doneBlock.query,
              results:          doneBlock.results ?? [],
              formattedContent: doneBlock.formattedContent ?? "",
            })
          : null;

        window.api
          .saveMessage(
            activeChatId,
            assistantMsgId,
            "assistant",
            assistantContent,
            undefined,
            toolCallJson,
            blocksJson,
            transcript?.length ? JSON.stringify(transcript) : null,
          )
          .catch((err) => console.warn("[DB] save assistant msg failed:", err));
      }
    });

    // ── Stock chart ready: replace spinner block, append chart block ─
    const unsubStockChart = window.api.onChatStreamStockChartReady(
      ({ symbol, fileUri }: { symbol: string; fileUri: string }) => {
        updateLastBlock('search', {
          phase: 'done',
          formattedContent: `[Stock chart: ${symbol}]`,
        } as Partial<MessageBlock>)
        appendBlock({
          id:      uuid(),
          type:    'stock_chart',
          symbol,
          fileUri,
          phase:   'ready',
        })
      },
    )

    const unsubErr = window.api.onChatError((msg: string) => {
      if (DEBUG) console.log(`[Debug][useChat][ChatError] msg="${msg}"`);
      processBuffer();
      closeOpenThinking();
      const assistantMsgId = assistantIdRef.current;
      const partialContent = streamingContentRef.current;
      const errorBlocks = [
        ...currentBlocksRef.current.map((b) => (b.type === "answer" ? { ...b, isStreaming: false } : b)),
        { id: uuid(), type: "notice", endReason: "error", text: msg },
      ] as MessageBlock[];
      // The transcript follows on the stream end; it is saved with this message then (H2).
      if (assistantMsgId) erroredRef.current = { id: assistantMsgId, chatId: currentChatIdRef.current, content: partialContent, blocksJson: JSON.stringify(errorBlocks) };
      // Partial content before the error is kept after reload, marked by the notice block (I3).
      if (currentChatIdRef.current && assistantMsgId && partialContent) {
        window.api
          .saveMessage(currentChatIdRef.current, assistantMsgId, "assistant", partialContent, undefined, null, JSON.stringify(errorBlocks))
          .catch((err) => console.warn("[DB] save partial assistant msg failed:", err));
      }
      assistantIdRef.current        = null;
      streamingContentRef.current   = "";
      activeBlockIdRef.current      = null;
      chunkBufferRef.current        = "";
      inThinkBlockRef.current       = false;
      hasSeenOpenThinkRef.current   = false;
      hasSeenCloseThinkRef.current  = false;
      if (pendingRafRef.current !== null) {
        cancelAnimationFrame(pendingRafRef.current);
        pendingRafRef.current = null;
      }
      const cur = streamingMessage.value;
      const errorMsg: Message = {
        ...(cur ?? makeAssistant()),
        ...(partialContent ? { blocks: errorBlocks } : {}),
        id:          assistantMsgId ?? (cur?.id ?? uuid()),
        isThinking:  false,
        isStreaming:  false,
        isSearching:  false,
        // With partial content the notice line says what happened; the error card is for turns that showed nothing.
        error:       partialContent ? null : msg,
      };
      completedMessages.value = [...completedMessages.value, errorMsg];
      // The error message took this turn's blocks; a stream end that follows must not rebuild them into a
      // second message (seen with a slash skill row before an empty response).
      currentBlocksRef.current = [];
      streamingMessage.value  = null;
      streamingBlocks.value   = [];
      isStreamingSignal.value = false;
      setIsStreamingState(false);
    });

    return () => {
      unsubChunk();
      unsubToolStart();
      unsubToolDone();
      unsubToolError();
      unsubToolOutput();
      unsubSkill();
      unsubStockChart();
      unsubEnd();
      unsubErr();
    };
  }, [appendBlock, updateLastBlock, patchAssistant]);

  // ── Send a message ────────────────────────────────────────────
  const sendMessage = useCallback(
    async (
      text: string,
      attachments?: ProcessedAttachment[],
      overrideChatId?: string,
      snippets?: SnippetAttachment[],
    ) => {
      if (isStreamingSignal.value) return;

      const allAttachments: MessageAttachment[] = [
        ...(attachments ?? []).map((a): MessageAttachment => ({ name: a.name, type: a.kind })),
        ...(snippets ?? []),
      ];
      const msgAttachments = allAttachments.length > 0 ? allAttachments : undefined;

      const userMsg: Message = {
        id:          uuid(),
        role:        "user",
        content:     text,
        stats:       null,
        isThinking:  false,
        isStreaming:  false,
        isSearching:  false,
        error:       null,
        attachments: msgAttachments,
      };

      const assistantMsg = makeAssistant();
      assistantIdRef.current        = assistantMsg.id;
      streamingContentRef.current   = "";
      currentBlocksRef.current      = [];
      activeBlockIdRef.current      = null;
      chunkBufferRef.current        = "";
      inThinkBlockRef.current       = false;
      hasSeenOpenThinkRef.current   = false;
      hasSeenCloseThinkRef.current  = false;
      if (pendingRafRef.current !== null) {
        cancelAnimationFrame(pendingRafRef.current);
        pendingRafRef.current = null;
      }

      const modeChanged = prevThinkingModeRef.current !== thinkingMode;
      prevThinkingModeRef.current = thinkingMode;

      // Snapshot pre-send history for wire building (before we mutate signals)
      const prevHistory = allMessages.value;

      const dividers: Message[] =
        modeChanged && prevHistory.length > 0
          ? [
              {
                id:          uuid(),
                role:        "divider",
                content:
                  thinkingMode === "thinking"
                    ? "— Switched to Thinking Mode —"
                    : "— Switched to Fast Mode —",
                stats:       null,
                isThinking:  false,
                isStreaming:  false,
                isSearching:  false,
                error:       null,
              },
            ]
          : [];

      // Update signals: push user message (and optional divider) to history,
      // set the in-flight assistant placeholder.
      completedMessages.value = [...completedMessages.value, ...dividers, userMsg];
      streamingMessage.value  = assistantMsg;
      streamingBlocks.value   = [];
      isStreamingSignal.value = true;
      setIsStreamingState(true);

      let activeChatId = overrideChatId ?? currentChatIdRef.current;

      if (overrideChatId && !currentChatIdRef.current) {
        currentChatIdRef.current = overrideChatId;
        console.log(`[Chat] Using pre-created chat id=${overrideChatId}`);
      } else if (!activeChatId) {
        const newId = uuid();
        const title = text.slice(0, 80).trim() || "New Chat";
        try {
          const chat = await window.api.newChat(newId, title);
          currentChatIdRef.current = chat.id;
          activeChatId = chat.id;
          console.log(
            `[Chat] Created new chat row: id=${chat.id}, title="${chat.title}"`,
          );
          onChatCreated?.(chat);
          // Persist any instructions that were set before the first message
          const pendingInstructions = chatSystemInstructions;
          if (pendingInstructions) {
            window.api.setChatSystemInstructions(chat.id, pendingInstructions).catch(console.error);
          }
        } catch (err) {
          console.warn("[DB] newChat failed:", err);
        }
      }

      const attachmentsJson = msgAttachments
        ? JSON.stringify(msgAttachments)
        : null;

      if (activeChatId) {
        window.api
          .saveMessage(activeChatId, userMsg.id, "user", text, attachmentsJson)
          .catch((err) => console.warn("[DB] save user msg failed:", err));
      }

      // Build wire messages from pre-send history + current user message.
      const wire = buildWireMessages([...prevHistory, ...dividers, userMsg]);

      const globalPrompt  = (appSettings?.systemPrompt ?? '').trim()
      const perChatPrompt = (chatSystemInstructions ?? '').trim()
      const combinedSystemPrompt = [globalPrompt, perChatPrompt]
        .filter(Boolean)
        .join('\n\n')

      try {
        await window.api.sendChatMessage({
          messages:      wire,
          systemPrompt:  combinedSystemPrompt || undefined,
          attachments:   attachments?.length ? attachments : undefined,
          chatId:        activeChatId ?? undefined,
          model:         selectedModel,
          thinkingMode,
          ...(getTestDraft() ? { testSkillDraftId: getTestDraft()!.id } : {}),
        });
      } catch (err) {
        patchAssistant({
          isThinking:  false,
          isStreaming:  false,
          isSearching:  false,
          error: err instanceof Error ? err.message : String(err),
        });
        // Move the error assistant to completed
        const cur = streamingMessage.value;
        if (cur) {
          completedMessages.value = [...completedMessages.value, { ...cur, error: err instanceof Error ? err.message : String(err), isThinking: false, isStreaming: false, isSearching: false }];
        }
        streamingMessage.value  = null;
        streamingBlocks.value   = [];
        isStreamingSignal.value = false;
        setIsStreamingState(false);
        assistantIdRef.current        = null;
        streamingContentRef.current   = "";
      }
    },
    [
      appendBlock,
      updateLastBlock,
      patchAssistant,
      onChatCreated,
      selectedModel,
      thinkingMode,
      appSettings,
      chatSystemInstructions,
    ],
  );

  // ── Abort ─────────────────────────────────────────────────────
  const abort = useCallback(() => {
    window.api.abortChat();
  }, []);

  // ── Load messages ─────────────────────────────────────────────
  const loadMessages = useCallback((msgs: Message[]) => {
    completedMessages.value = msgs;
    streamingMessage.value  = null;
    streamingBlocks.value   = [];
    isStreamingSignal.value = false;
    setIsStreamingState(false);
    assistantIdRef.current        = null;
    streamingContentRef.current   = "";
    currentBlocksRef.current      = [];
    activeBlockIdRef.current      = null;
    chunkBufferRef.current        = "";
    inThinkBlockRef.current       = false;
  }, []);

  // ── Clear conversation ────────────────────────────────────────
  const clearMessages = useCallback(() => {
    if (isStreamingSignal.value) window.api.abortChat();
    completedMessages.value = [];
    streamingMessage.value  = null;
    streamingBlocks.value   = [];
    isStreamingSignal.value = false;
    setIsStreamingState(false);
    setContextUsage({ used: 0, total: 0 });
    assistantIdRef.current        = null;
    streamingContentRef.current   = "";
    currentBlocksRef.current      = [];
    activeBlockIdRef.current      = null;
    chunkBufferRef.current        = "";
    inThinkBlockRef.current       = false;
    hasSeenOpenThinkRef.current   = false;
    hasSeenCloseThinkRef.current  = false;
    if (pendingRafRef.current !== null) {
      cancelAnimationFrame(pendingRafRef.current);
      pendingRafRef.current = null;
    }
    currentChatIdRef.current = null;
  }, [setContextUsage]);

  // ── Derive return values from signals ─────────────────────────
  // Only isStreamingSignal is read here — it changes twice per conversation
  // (stream start / stream end) so Layout re-renders exactly twice, not on
  // every token. allMessages is intentionally NOT read here: Layout does not
  // consume messages, and reading allMessages.value would subscribe Layout to
  // every rAF-tick signal update, cascading 700+ re-renders through the entire
  // tree (sidebar, table cells, everything) on every streaming token.
  // ChatArea reads completedMessages + streamingMessage signals directly.
  // isStreamingState is the React-state mirror of isStreamingSignal — the
  // signal drives reactive components (ChatArea scroll, InputBar send-gate)
  // while the state drives Layout re-renders (sidebar chat-switch guard).
  const isStreaming = isStreamingState;

  return {
    isStreaming,
    isSearching: false, // kept for API compatibility; block arch tracks this per-message
    sendMessage,
    abort,
    loadMessages,
    clearMessages,
    chatSystemInstructions,
    updateChatSystemInstructions: (text: string) => {
      setChatSystemInstructions(text || null)
      if (currentChatIdRef.current) {
        window.api.setChatSystemInstructions(currentChatIdRef.current, text).catch(console.error)
      }
    },
  };
}
