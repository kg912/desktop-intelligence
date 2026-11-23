import {
  memo,
  useRef,
  useState,
  useCallback,
  useEffect,
  type KeyboardEvent,
  type ChangeEvent,
  type DragEvent
} from 'react'
import { useSignal, useSignalEffect, useComputed } from '@preact/signals-react/runtime'
import { Paperclip, ArrowUp, Square, X, FileText, ImageIcon, AlertCircle, Zap, Brain, Plug, Shield, ShieldOff, Network } from 'lucide-react'
import { cn } from '../../lib/utils'
import { useModelStore } from '../../store/ModelStore'
import { isStreamingSignal } from '../../signals/chatSignals'
import { InputEditor } from './InputEditor'
import { SkillStatusLine } from './SkillStatusLine'
import { TestDraftChip } from './TestDraftChip'
import { COMPOSE_EVENT } from '../../lib/skillTestDraft'
import { SearchSelector } from './SearchSelector'
import { DraftSnippetCards, SnippetPreviewModal } from './SnippetTray'
import { makeSnippet, snippetRefusal, MAX_SNIPPETS, type SnippetAttachment } from '../../../../shared/snippets'
import type { ChatMode } from '../../../../shared/types'

const MAX_IMAGE_BYTES = 5 * 1024 * 1024  // 5 MB

// ----------------------------------------------------------------
// File attachment badge
// ----------------------------------------------------------------
export interface Attachment {
  id: string
  name: string
  type: 'image' | 'document'
  size: number
  filePath: string
  mimeType: string
}

function AttachmentBadge({
  attachment,
  onRemove
}: {
  attachment: Attachment
  onRemove: (id: string) => void
}) {
  const Icon = attachment.type === 'image' ? ImageIcon : FileText
  return (
    <div
      style={{ animation: 'fadeScaleIn 0.15s ease forwards' }}
      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg
                 bg-surface-DEFAULT border border-surface-border
                 text-xs text-content-secondary max-w-[180px]"
    >
      <Icon className="w-3 h-3 flex-shrink-0 text-accent-500" />
      <span className="truncate">{attachment.name}</span>
      <button
        onClick={() => onRemove(attachment.id)}
        className="flex-shrink-0 text-content-muted hover:text-content-secondary transition-colors"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  )
}

// ----------------------------------------------------------------
// Bypass permissions toggle button (exported for tests)
// ----------------------------------------------------------------
export function BypassPermissionsButton({
  active,
  onToggle,
}: {
  active: boolean
  onToggle: (next: boolean) => void
}) {
  return (
    <button
      onClick={() => onToggle(!active)}
      title={active
        ? 'Permissions bypassed — click to require'
        : 'Permissions required — click to bypass'
      }
      className={cn(
        'ib-perm flex flex-none items-center gap-1.5 px-2 py-0.5 rounded-md whitespace-nowrap',
        'text-[10px] font-medium transition-all duration-150',
        'focus:outline-none',
        active
          ? 'bg-accent-950/70 text-accent-400 border border-accent-800/50'
          : 'text-content-muted hover:text-content-secondary'
      )}
    >
      {active ? <ShieldOff className="w-3 h-3" /> : <Shield className="w-3 h-3" />}
      <span className="ib-label">{active ? 'Bypass Permissions' : 'Require Permissions'}</span>
    </button>
  )
}

// ----------------------------------------------------------------
// Multi-Agent mode toggle button (exported for tests)
// ----------------------------------------------------------------
export const MODE_LOCK_TOOLTIP: Record<ChatMode, string> = {
  single:        'This chat is a regular chat. Start a new chat to use agents.',
  'multi-agent': 'Agent chats stay in agent mode.',
}

export function MultiAgentModeButton({
  active,
  onToggle,
  locked = null,
}: {
  active:   boolean
  onToggle: (next: boolean) => void
  /** The active chat's mode once it has messages: the toggle is fixed to it. */
  locked?:  ChatMode | null
}) {
  const on = locked ? locked === 'multi-agent' : active
  return (
    <button
      // aria-disabled, not disabled: a disabled button shows no tooltip on hover.
      onClick={() => { if (!locked) onToggle(!active) }}
      aria-disabled={!!locked}
      data-active={on}
      title={locked
        ? MODE_LOCK_TOOLTIP[locked]
        : on
        ? 'Multi-agent mode on — click to disable'
        : 'Multi-agent mode off — click to enable'
      }
      className={cn(
        'ib-ma flex flex-none items-center gap-1.5 px-2 py-0.5 rounded-md whitespace-nowrap',
        'text-[10px] font-medium transition-all duration-150',
        'focus:outline-none',
        on
          ? 'bg-accent-950/70 text-accent-300 border border-accent-700'
          : 'border border-accent-900/40 text-accent-500/70',
        locked ? 'opacity-40 cursor-not-allowed' : on ? 'ma-pulse' : 'hover:text-accent-400'
      )}
    >
      <Network className="w-3 h-3" />
      <span className="ib-label">Multi-Agent</span>
    </button>
  )
}

// ----------------------------------------------------------------
// InputBar
// ----------------------------------------------------------------
export interface InputBarProps {
  /** snippets is passed only when the message has pasted-text cards. */
  onSend?: (text: string, attachments?: Attachment[], snippets?: SnippetAttachment[]) => void
  onAbort?: () => void
  disabled?: boolean
  attachments?: Attachment[]
  onAttachments?: (a: Attachment[]) => void
  mcpActivity?: { serverName: string; toolName: string } | null
  /** Shown while `disabled` — e.g. the multi-agent layout state ("Agents running…"). */
  lockedMessage?: string | null
  /** Mode of the active chat once it has messages; null for a new chat (either mode). */
  modeLock?: ChatMode | null
  /** Opens Settings > Web Search (from the search selector). */
  onOpenSearchSettings?: () => void
}

const MAX_TEXTAREA_HEIGHT = 200
const MIN_TEXTAREA_HEIGHT = 24
/** The field grows to the smaller of 200 px and 35% of the window (spec §9); innerHeight is not a layout read. */
const maxFieldHeight = () => Math.min(MAX_TEXTAREA_HEIGHT, Math.floor(window.innerHeight * 0.35))

export const InputBar = memo(function InputBar({
  onSend,
  onAbort,
  disabled = false,
  attachments: externalAttachments,
  onAttachments,
  mcpActivity = null,
  lockedMessage = null,
  modeLock = null,
  onOpenSearchSettings,
}: InputBarProps) {
  const isStreaming = isStreamingSignal.value
  const { thinkingMode, setThinkingMode, multiAgentMode, setMultiAgentMode } = useModelStore();
  const textAreaSignal = useSignal('');
  // Pasted-text cards live in their own signal — never in the text signal (spec P6, P9).
  const snippets = useSignal<SnippetAttachment[]>([])
  const [previewId, setPreviewId] = useState<string | null>(null)
  // null until the backend is known — so an unresolved probe never resets the mode.
  const [isOpenRouter, setIsOpenRouter] = useState<boolean | null>(null)
  const [localAttachments, setLocalAttachments] = useState<Attachment[]>([])
  const [isDraggingOver, setIsDraggingOver] = useState(false)
  const [sizeError, setSizeError] = useState<string | null>(null)
  const [bypassPermissions, setBypassPermissions] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // "Draft with the model" (skills builder) fills the composer; the user still presses send.
  useEffect(() => {
    const h = (e: Event): void => {
      const text = (e as CustomEvent<{ text: string }>).detail?.text ?? ''
      textAreaSignal.value = text
      requestAnimationFrame(() => { const el = textareaRef.current; if (el) { el.focus(); el.setSelectionRange(text.length, text.length) } })
    }
    window.addEventListener(COMPOSE_EVENT, h)
    return () => window.removeEventListener(COMPOSE_EVENT, h)
  }, [textAreaSignal])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const resizeRafRef = useRef<number | null>(null)
  const prevTextLengthRef = useRef(0)
  const prevNewlineCountRef = useRef(0)

  // Inject styles once
  useEffect(() => {
    if (document.querySelector('[data-inputbar-styles]')) return
    const s = document.createElement('style')
    s.setAttribute('data-inputbar-styles', 'true')
    s.textContent = `
      @keyframes fadeScaleIn {
        from { opacity: 0; transform: scale(0.85) translateY(4px); }
        to   { opacity: 1; transform: scale(1) translateY(0); }
      }
      @keyframes ma-pulse-kf {
        from { box-shadow: 0 0 0px 0px rgba(229, 57, 53, 0); }
        to   { box-shadow: 0 0 8px 2px rgba(229, 57, 53, 0.25); }
      }
      /* Multi-agent breathing glow: the shadow is painted once on a layer and
         only its opacity animates (compositor-only — no per-frame repaint). */
      @keyframes ma-breathe-kf {
        from { opacity: 0.3; }
        to   { opacity: 1; }
      }
      .ma-breathe::after {
        content: '';
        position: absolute;
        inset: -1px;
        border-radius: inherit;
        pointer-events: none;
        box-shadow: 0 0 0 1px rgba(220,38,38,0.55), 0 0 22px rgba(220,38,38,0.28);
        animation: ma-breathe-kf 2.4s ease-in-out infinite alternate;
        will-change: opacity;
      }
      @media (prefers-reduced-motion: reduce) {
        .ma-breathe::after { animation: none; opacity: 0.7; }
      }
      /* The helper row adapts to the input bar's own width, not the window's:
         the multi-agent panel narrows the chat column without resizing the window. */
      .ib-cq { container-type: inline-size; }
      /* Staged collapse of the helper row (UI_POLISH_AND_SKILLS_FIXES_SPEC §6). As the bar narrows it sheds, in order:
         the shortcut hint, then the labels of Permissions, Thinking/Fast and Multi-Agent, then the search label and
         caret, so the search provider stays readable longest. Each threshold is the container (inner) width the row
         needs at the previous stage, measured from the built buttons with the worst-case labels (Thinking, Bypass
         Permissions, Multi-Agent, Exa · key needed; the widest of every search state), plus a few px:
         Measured (inputBarNeeds in src/renderer/src/gallery/geometryGallery.tsx), inner width needed, worst case
         Exa · key needed + Thinking (Bypass on or off within 1 px): all shown 678 → hint hidden 494 → Permissions
         icon-only 389 → Thinking icon-only 341 → Multi-Agent icon-only 276 → all icon-only 173. Each threshold is the
         previous stage's need + 4 px. The old 600 / 420 px pair left 600–678 and 420–494 overflowing.
         Re-measure with the geometry test (src/tests/geometry) after changing a label, font or padding.
         A collapsed label stays in the DOM, visually hidden, as the button's accessible name; its title names the
         control and its state. */
      .ib-srch .ib-label { max-width: 15ch; overflow: hidden; text-overflow: ellipsis; } /* safety net only */
      @container (max-width: 682px) { .ib-hint { display: none; } }
      @container (max-width: 498px) { .ib-perm .ib-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; } }
      @container (max-width: 393px) { .ib-think .ib-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; } }
      @container (max-width: 345px) { .ib-ma .ib-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; } }
      @container (max-width: 280px) {
        .ib-srch .ib-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
        .ib-srch .ib-caret { display: none; }
      }
      /* Pasted-text cards (spec §6, §9): one row that scrolls sideways, never wraps. */
      .ib-snip { width: 176px; }
      .ib-snip-pv { -webkit-mask-image: linear-gradient(#000 55%, transparent); mask-image: linear-gradient(#000 55%, transparent); }
      .ib-snip-ft { background: linear-gradient(transparent, #101010 45%); }
      .ib-tray { scroll-snap-type: x proximity; scroll-padding-inline: 14px; overscroll-behavior-x: contain; }
      .ib-tray > * { scroll-snap-align: start; }
      @container (max-width: 420px) {
        .ib-snip { width: 140px; }
      }
      .ma-pulse {
        animation: ma-pulse-kf 1.8s ease-in-out infinite alternate;
      }
      @keyframes ib-revolve {
        to { transform: translate(-50%, -50%) rotate(360deg); }
      }
      .ib-glow-ring {
        border-radius: 17px;
        padding: 1px;
        position: relative;
        overflow: hidden;
      }
      .ib-glow-border {
        position: absolute;
        top: 50%;
        left: 50%;
        width: 1400px;
        height: 1400px;
        transform: translate(-50%, -50%) rotate(0deg);
        background: conic-gradient(
          from 0deg,
          transparent 0deg,
          rgba(229,57,53,0.0) 50deg,
          rgba(229,57,53,0.5) 120deg,
          rgba(229,57,53,0.75) 180deg,
          rgba(229,57,53,0.5) 240deg,
          rgba(229,57,53,0.0) 310deg,
          transparent 360deg
        );
        animation: ib-revolve 1.25s linear infinite;
        z-index: 0;
        pointer-events: none;
      }
      .ib-glow-blur {
        position: absolute;
        top: 50%;
        left: 50%;
        width: 1400px;
        height: 1400px;
        transform: translate(-50%, -50%) rotate(0deg);
        background: conic-gradient(
          from 0deg,
          transparent 0deg,
          rgba(229,57,53,0.0) 50deg,
          rgba(229,57,53,0.10) 120deg,
          rgba(229,57,53,0.20) 180deg,
          rgba(229,57,53,0.10) 240deg,
          rgba(229,57,53,0.0) 310deg,
          transparent 360deg
        );
        animation: ib-revolve 1.25s linear infinite;
        filter: blur(8px);
        z-index: 0;
        pointer-events: none;
      }
      .ib-glow-inner {
        border-radius: 16px;
        background: #141414;
        overflow: hidden;
        position: relative;
        z-index: 1;
        margin: 1px;
      }
    `
    document.head.appendChild(s)
  }, [])

  useEffect(() => {
    const getBackendSettings = window.api?.getBackendSettings
    if (!getBackendSettings) return
    getBackendSettings()
      .then((s) => setIsOpenRouter(s.provider === 'openrouter'))
      .catch(() => {/* non-fatal */})
  }, [])

  // Multi-agent is OpenRouter-only (spec D10): a stale toggle from an earlier
  // OpenRouter session must never start a run on another backend.
  useEffect(() => {
    if (isOpenRouter === false && multiAgentMode) setMultiAgentMode(false)
  }, [isOpenRouter, multiAgentMode, setMultiAgentMode])

  useEffect(() => {
    return () => {
      if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current)
    }
  }, [])

  const attachments = externalAttachments ?? localAttachments
  const setAttachments = useCallback((updater: Attachment[] | ((prev: Attachment[]) => Attachment[])) => {
    const next = typeof updater === 'function' ? updater(attachments) : updater
    if (onAttachments) onAttachments(next)
    else setLocalAttachments(next)
  }, [attachments, onAttachments])

  const canSend = useComputed(() => {
    return (textAreaSignal.value.trim().length > 0 || attachments.length > 0 || snippets.value.length > 0) && !disabled
  })

  // Multi-agent runs take no attachments; a large paste goes inline there, with a notice.
  const agentsActive = modeLock ? modeLock === 'multi-agent' : isOpenRouter === true && multiAgentMode
  const handleSnippet = useCallback((raw: string) => {
    if (agentsActive) {
      setSizeError('Pasted inline — agent runs do not take pasted-text cards.')
      return false
    }
    const refusal = snippetRefusal(snippets.peek(), raw)
    if (refusal) {
      setSizeError(refusal === 'count'
        ? `Pasted inline — a message holds up to ${MAX_SNIPPETS} pasted-text cards.`
        : 'Pasted inline — pasted-text cards in one message are limited to 1,000,000 characters.')
      return false
    }
    snippets.value = [...snippets.peek(), makeSnippet(raw, `${Date.now()}-${Math.random().toString(36).slice(2)}`)]
    return true
  }, [agentsActive])

  const removeSnippet = useCallback((id: string) => {
    snippets.value = snippets.peek().filter((s) => s.id !== id)
  }, [])

  const insertSnippetInline = useCallback((id: string) => {
    const s = snippets.peek().find((x) => x.id === id)
    if (!s) return
    const cur = textAreaSignal.peek()
    textAreaSignal.value = cur + (cur && !cur.endsWith('\n') ? '\n' : '') + s.text
    snippets.value = snippets.peek().filter((x) => x.id !== id)
    setPreviewId(null)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])
  const closePreview = useCallback(() => setPreviewId(null), [])

  const handleBypassToggle = useCallback((next: boolean) => {
    setBypassPermissions(next)
    window.api.setBypassPermissions(next).catch((err: unknown) =>
      console.warn('[InputBar] setBypassPermissions failed:', err)
    )
  }, [])

  const resize = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current)
    // The signal, not el.value: this runs from useSignalEffect as soon as the signal changes, before React
    // commits it to the controlled textarea, so el.value is still the old text after a programmatic set
    // (snippet "Insert inline", send, clear).
    const currentText = textAreaSignal.peek()
    const prevLength = prevTextLengthRef.current
    const prevNewlines = prevNewlineCountRef.current
    const newlines = (currentText.match(/\n/g) || []).length
    prevTextLengthRef.current = currentText.length
    prevNewlineCountRef.current = newlines

    // Fast Path: if already at max height and only appending text, skip measuring/resizing
    const maxHeight = maxFieldHeight()
    const isAtMaxHeight = el.style.height === `${maxHeight}px`
    const isGrowing = currentText.length >= prevLength && newlines >= prevNewlines
    if (isAtMaxHeight && isGrowing) {
      return
    }

    const needsShrinkCheck = currentText.length < prevLength || newlines < prevNewlines || currentText === ''
    resizeRafRef.current = requestAnimationFrame(() => {
      resizeRafRef.current = null
      const prevHeight = el.style.height
      if (needsShrinkCheck) el.style.height = `${MIN_TEXTAREA_HEIGHT}px`
      
      const scrollHeight = el.scrollHeight
      const targetHeightVal = Math.min(scrollHeight, maxHeight)
      const targetHeight = `${targetHeightVal}px`
      
      if (prevHeight !== targetHeight) {
        el.style.height = targetHeight
      } else if (needsShrinkCheck) {
        el.style.height = prevHeight
      }

      // Manage overflow state directly on DOM node to prevent render pipeline overhead
      const targetOverflow = scrollHeight > maxHeight ? 'auto' : 'hidden'
      if (el.style.overflowY !== targetOverflow) {
        el.style.overflowY = targetOverflow
      }
    })
  }, [])

  useSignalEffect(() => {
    // subscribing here
    textAreaSignal.value;

    resize();
  })

  const handleSend = useCallback(() => {
    if (!canSend.peek() || isStreaming) return
    const trimmed = textAreaSignal.peek().trim()
    const snips = snippets.peek()
    if (!trimmed && attachments.length === 0 && snips.length === 0) return
    if (snips.length > 0) onSend?.(trimmed, attachments, snips)
    else onSend?.(trimmed, attachments)
    textAreaSignal.value = '';
    snippets.value = []
    setAttachments([])
    setSizeError(null)
    if (textareaRef.current) textareaRef.current.style.height = `${MIN_TEXTAREA_HEIGHT}px`
  }, [isStreaming, attachments, onSend, setAttachments])

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() }
  }, [handleSend])

  const addAttachment = useCallback((file: File) => {
    const isImage = file.type.startsWith('image/')
    if (isImage && file.size > MAX_IMAGE_BYTES) {
      setSizeError(`"${file.name}" is ${(file.size / 1_048_576).toFixed(1)} MB — images must be ≤ 5 MB.`)
      return
    }
    setSizeError(null)
    const filePath = window.api.getFilePath(file)
    setAttachments((prev) => {
      if (prev.some((a) => a.name === file.name && a.size === file.size)) return prev
      return [...prev, {
        id: `${Date.now()}-${Math.random()}`,
        name: file.name,
        type: isImage ? 'image' : 'document',
        size: file.size,
        filePath,
        mimeType: file.type || 'application/octet-stream',
      }]
    })
  }, [setAttachments])

  const handleFileInput = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    Array.from(e.target.files ?? []).forEach(addAttachment)
    e.target.value = ''
  }, [addAttachment])

  const handleDragOver = useCallback((e: DragEvent) => { e.preventDefault(); setIsDraggingOver(true) }, [])
  const handleDragLeave = useCallback((e: DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDraggingOver(false)
  }, [])
  const handleDrop = useCallback((e: DragEvent) => {
    e.preventDefault(); setIsDraggingOver(false)
    Array.from(e.dataTransfer.files).forEach(addAttachment)
  }, [addAttachment])

  const snippetList = snippets.value
  const hasTray = attachments.length > 0 || snippetList.length > 0
  const previewIndex = previewId ? snippetList.findIndex((s) => s.id === previewId) : -1

  // ── Inner content — identical in both streaming and idle states ──
  const innerContent = (
    <>
      {/* Drag-over overlay */}
      {isDraggingOver && (
        <div className="absolute inset-0 z-10 rounded-2xl flex items-center justify-center
                        bg-accent-950/40 border-2 border-dashed border-accent-700/60
                        pointer-events-none">
          <p className="text-sm text-accent-400 font-medium">Drop files here</p>
        </div>
      )}

      {/* Size error */}
      <div
        className="overflow-hidden transition-[max-height,opacity] duration-200 ease-in-out"
        style={{ maxHeight: sizeError ? '200px' : '0px', opacity: sizeError ? 1 : 0 }}
      >
        <div className="pl-3.5 pr-4 pt-3 flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-red-500" />
          <span className="text-xs text-red-400">{sizeError}</span>
          <button onClick={() => setSizeError(null)} className="ml-auto text-content-muted hover:text-content-secondary">
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Top tray: pasted-text cards, then attachment badges — one row, scrolls sideways */}
      <div
        className="overflow-hidden transition-[max-height,opacity] duration-200 ease-in-out"
        style={{ maxHeight: hasTray ? '200px' : '0px', opacity: hasTray ? 1 : 0 }}
      >
        <div data-snippet-tray="" className="ib-tray pl-3.5 pr-4 pt-3 flex items-start gap-2 overflow-x-auto">
          <DraftSnippetCards snippets={snippetList} onOpen={setPreviewId} onRemove={removeSnippet} />
          {attachments.map((a) => (
            <AttachmentBadge
              key={a.id}
              attachment={a}
              onRemove={(id) => setAttachments((prev) => prev.filter((x) => x.id !== id))}
            />
          ))}
        </div>
      </div>

      {/* Input row — text starts at the shared 14px edge; no leading icon (spec §9) */}
      <div className="flex items-end gap-2 pl-3.5 pr-3 py-3">
        <InputEditor
          handleKeyDown={handleKeyDown}
          textareaRef={textareaRef}
          textAreaSignal={textAreaSignal}
          placeholder={multiAgentMode ? 'Describe a complex task for the agent network…' : undefined}
          onSnippet={handleSnippet}
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={multiAgentMode}
          className="flex-shrink-0 p-1.5 rounded-lg text-content-muted hover:text-content-secondary
                     hover:bg-surface-hover transition-colors duration-100 disabled:opacity-30 disabled:pointer-events-none
                     focus:outline-none focus:ring-1 focus:ring-accent-900/40 self-end mb-px"
          title={multiAgentMode ? 'Multi-agent runs do not take attachments' : 'Attach file or image'}
        >
          <Paperclip className="w-4 h-4" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.pdf,.txt,.md,.csv,.json,.ts,.tsx,.js,.jsx,.py,.rs,.go"
          multiple
          className="hidden"
          onChange={handleFileInput}
        />
        <button
          onClick={isStreaming ? onAbort : handleSend}
          aria-label={isStreaming ? 'Stop generating' : 'Send message'}
          disabled={!isStreaming && !canSend.value}
          className={cn(
            'flex-shrink-0 flex items-center justify-center w-8 h-8 rounded-xl self-end mb-px',
            'transition-all duration-150 active:scale-95',
            'focus:outline-none focus:ring-2 focus:ring-accent-700/50',
            isStreaming
              ? 'bg-surface-active border border-surface-border text-content-secondary hover:text-content-primary'
              : canSend.value
                ? 'bg-accent-700 hover:bg-accent-600 active:bg-accent-800 text-white'
                : 'bg-surface-DEFAULT border border-surface-border text-content-muted cursor-not-allowed'
          )}
          style={canSend.value && !isStreaming ? { boxShadow: '0 0 12px rgba(185,28,28,0.35)' } : undefined}
        >
          <div className="relative w-4 h-4">
            <div style={{ opacity: isStreaming ? 1 : 0, position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'opacity 0.12s' }}>
              <Square className="w-3 h-3 fill-current" />
            </div>
            <div style={{ opacity: isStreaming ? 0 : 1, position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'opacity 0.12s' }}>
              <ArrowUp className="w-4 h-4" />
            </div>
          </div>
        </button>
      </div>

      <SkillStatusLine textAreaSignal={textAreaSignal} />
      <TestDraftChip />

      {/* Helper row */}
      <div data-helper-row="" className="pl-3.5 pr-3 pb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            onClick={() => setThinkingMode(thinkingMode === 'thinking' ? 'fast' : 'thinking')}
            title={thinkingMode === 'thinking' ? 'Thinking mode — click to switch to Fast' : 'Fast mode — click to switch to Thinking'}
            className={cn(
              'ib-think flex flex-none items-center gap-1.5 px-2 py-0.5 rounded-md whitespace-nowrap text-[10px] font-medium transition-all duration-150 focus:outline-none',
              thinkingMode === 'thinking'
                ? 'bg-accent-950/70 text-accent-400 border border-accent-800/50'
                : 'text-content-muted hover:text-content-secondary'
            )}
          >
            {thinkingMode === 'thinking' ? <Brain className="w-3 h-3" /> : <Zap className="w-3 h-3" />}
            <span className="ib-label">{thinkingMode === 'thinking' ? 'Thinking' : 'Fast'}</span>
          </button>
          <BypassPermissionsButton active={bypassPermissions} onToggle={handleBypassToggle} />
          {isOpenRouter === true && (
            <MultiAgentModeButton active={multiAgentMode} onToggle={setMultiAgentMode} locked={modeLock} />
          )}
          <SearchSelector
            multiAgent={modeLock ? modeLock === 'multi-agent' : isOpenRouter === true && multiAgentMode}
            locked={disabled}
            onOpenSettings={onOpenSearchSettings}
          />
        </div>
        <div className="flex items-center gap-2 min-w-0">
          {mcpActivity && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full whitespace-nowrap truncate max-w-[220px] bg-accent-950/50 border border-accent-900/40 text-[10px] text-accent-400">
              <Plug className="w-2.5 h-2.5 animate-pulse" />
              {mcpActivity.serverName} · {mcpActivity.toolName}
            </span>
          )}
          <p className="ib-hint flex-none whitespace-nowrap text-[10px] text-content-muted">
            <kbd className="font-mono">⏎</kbd> send &nbsp;·&nbsp;
            <kbd className="font-mono">⇧⏎</kbd> newline &nbsp;·&nbsp;
            <kbd className="font-mono">⌘⇧V</kbd> paste inline
          </p>
        </div>
      </div>
    </>
  )

  return (
    <div
      data-input-box=""
      className="ib-cq flex-shrink-0 px-4 pb-4 pt-2"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isStreaming ? (
        // ── Streaming: revolving conic-gradient glow ring ──
        // Uses transform:rotate on real DOM nodes instead of @property --ib-angle
        // to avoid the Chromium bug where a globally-registered @property with
        // syntax:'<angle>' keeps the compositor ticking at 60fps even at idle.
        <div className="ib-glow-ring">
          <div className="ib-glow-blur" aria-hidden="true" />
          <div className="ib-glow-border" aria-hidden="true" />
          <div className="ib-glow-inner relative">
            {innerContent}
          </div>
        </div>
      ) : (
        // ── Idle: standard border + box-shadow ──
        <div
          className={cn(
            'relative rounded-2xl border transition-all duration-200 bg-surface-DEFAULT',
            isDraggingOver
              ? 'border-accent-700/70'
              : multiAgentMode && !disabled
                ? 'border-accent-800/70 ma-breathe'
                : 'border-surface-border hover:border-surface-border/80',
            disabled && 'opacity-50 pointer-events-none'
          )}
          style={
            multiAgentMode && !disabled && !isDraggingOver
              ? undefined // the breathing animation owns box-shadow
              : {
                  boxShadow: isDraggingOver
                    ? '0 0 0 1px rgba(185,28,28,0.4), 0 0 20px rgba(139,0,0,0.2)'
                    : '0 -1px 32px rgba(0,0,0,0.3)'
                }
          }
        >
          {disabled && lockedMessage && (
            <div
              className="flex items-center gap-2 pl-3.5 pr-4 pt-2.5 text-[11px] text-accent-300"
              role="status"
              data-testid="input-locked-message"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-accent-500 animate-pulse" />
              {lockedMessage}
            </div>
          )}
          {innerContent}
        </div>
      )}
      {previewIndex >= 0 && (
        <SnippetPreviewModal
          snippet={snippetList[previewIndex]}
          title={`Pasted text #${previewIndex + 1}`}
          onClose={closePreview}
          onInsert={() => insertSnippetInline(snippetList[previewIndex].id)}
        />
      )}
    </div>
  )
})
