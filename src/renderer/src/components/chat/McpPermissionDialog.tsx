import { useEffect, useState } from 'react'
import { ShieldQuestion, Plug, ChevronDown, ChevronUp, Bot, FilePen, Terminal } from 'lucide-react'
import { DiffView } from './DiffView'
import { ShellPermissionDialog } from './ShellPermissionDialog'
import { isFsTool } from '../../lib/fsToolLabel'
import { displayPath } from '../../../../shared/fsAccess'
import type { McpToolPermissionRequest, McpToolPermissionResponse } from '../../../../shared/types'

interface McpPermissionDialogProps {
  request:   McpToolPermissionRequest
  onRespond: (r: McpToolPermissionResponse) => void
  inline?: boolean
}

export function McpPermissionDialog({ request, onRespond, inline = false }: McpPermissionDialogProps) {
  const [note,        setNote]        = useState('')
  const [argsOpen,    setArgsOpen]    = useState(false)
  const [responding,  setResponding]  = useState(false)

  // Strip "serverName__" prefix from toolName for display
  const displayToolName = request.toolName.includes('__')
    ? request.toolName.split('__').slice(1).join('__')
    : request.toolName

  const argsJson    = JSON.stringify(request.args, null, 2)
  const hasArgs     = Object.keys(request.args).length > 0
  const agent       = request.agent
  const remaining   = useCountdown(request.timeoutMs)
  // Built-in file edit (fs_edit / fs_write): show the path and the diff instead of raw arguments.
  const fileEdit    = request.serverName === 'fs' && isFsTool(request.toolName)
  // Skill script (SKILLS_SPEC_V2 §08): the exact file, its hash and the arguments; approval is pinned to the hash.
  if (request.serverName === 'skill-script') return <ScriptApproval request={request} onRespond={onRespond} inline={inline} />
  // Agent shell (spec 3.9 v2): its own dialogs, one per kind.
  if (request.serverName === 'shell') return <ShellPermissionDialog request={request} onRespond={onRespond} inline={inline} />

  const respond = async (
    approved: boolean,
    alwaysAllow: McpToolPermissionResponse['alwaysAllow'],
    agentTrust?: McpToolPermissionResponse['agentTrust'],
  ) => {
    if (responding) return
    setResponding(true)
    try {
      onRespond({
        requestId: request.requestId, approved, alwaysAllow, userNote: note.trim(),
        ...(agentTrust ? { agentTrust } : {}),
      })
    } catch (err) {
      console.warn('[McpPermissionDialog] respond failed:', err)
      setResponding(false)
    }
  }

  return (
    <div className={inline ? 'w-full max-w-md' : 'absolute inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm'}>
      <div className="w-full max-w-md mx-4 rounded-xl border border-surface-border bg-surface-elevated shadow-2xl p-6 space-y-4">

        {/* Icon + title */}
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 w-9 h-9 rounded-lg bg-accent-950/60 border border-accent-900/40 flex items-center justify-center">
            {fileEdit ? <FilePen className="w-4 h-4 text-accent-400" /> : <ShieldQuestion className="w-4 h-4 text-accent-400" />}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-content-primary">
              {fileEdit ? 'Allow this edit?' : agent ? `${agent.role} Agent needs approval` : 'Tool permission required'}
            </h3>
            <p className="text-xs text-content-muted mt-0.5" data-testid="permission-subtitle">
              {fileEdit
                ? 'An agent wants to change a file in a folder you allowed.'
                : agent
                  ? `${agent.role} Agent (${agent.model || 'default model'}) is requesting access to ${displayToolName}.`
                  : 'The assistant wants to call an MCP tool.'}
            </p>
            {remaining !== null && (
              <p className="text-[10px] text-content-muted mt-1">Auto-denies in {remaining}</p>
            )}
          </div>
        </div>

        {fileEdit && (
          <div>
            {agent && (
              <div className="flex items-center gap-2 text-xs mb-2">
                <Bot className="w-3.5 h-3.5 text-accent-500 flex-shrink-0" />
                <span className="text-content-muted">Agent:</span>
                <span data-testid="fs-edit-agent" className="text-content-primary font-mono">{agent.agentId} · {agent.role}</span>
              </div>
            )}
            <div
              data-testid="fs-edit-path"
              className="font-mono text-[12.5px] text-content-primary bg-black/35 rounded-[7px] px-2.5 py-2 break-all"
              style={{ border: '0.5px solid rgba(255,255,255,0.09)' }}
            >
              <span title={String(request.args.path ?? '')}>{displayPath(String(request.args.path ?? ''), '', 60)}</span>
            </div>
            {typeof request.args.diff === 'string' && request.args.diff && (
              <div className="mt-2">
                <DiffView diff={request.args.diff} />
              </div>
            )}
          </div>
        )}

        {/* Tool info */}
        {!fileEdit && <div className="space-y-1.5">
          {agent && (
            <div className="flex items-center gap-2 text-xs">
              <Bot className="w-3.5 h-3.5 text-accent-500 flex-shrink-0" />
              <span className="text-content-muted">Agent:</span>
              <span className="text-content-primary font-mono">{agent.agentId} · {agent.role}</span>
            </div>
          )}
          <div className="flex items-center gap-2 text-xs">
            <Plug className="w-3.5 h-3.5 text-accent-500 flex-shrink-0" />
            <span className="text-content-muted">Server:</span>
            <span className="text-content-primary font-mono">{request.serverName}</span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="w-3.5 flex-shrink-0" />
            <span className="text-content-muted">Tool:</span>
            <span className="text-content-primary font-mono">{displayToolName}</span>
          </div>
        </div>}


        {/* Args (collapsible) */}
        {hasArgs && !fileEdit && (
          <div>
            <button
              data-testid="args-toggle"
              onClick={() => setArgsOpen((o) => !o)}
              className="flex items-center gap-1 text-xs text-content-muted hover:text-content-secondary transition-colors"
            >
              {argsOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              {argsOpen ? 'Hide arguments' : 'Show arguments'}
            </button>
            {argsOpen && (
              <pre className="mt-1.5 text-xs font-mono text-content-secondary bg-black/40 rounded-lg px-3 py-2.5 overflow-x-auto max-h-40 border border-surface-border/50">
                {argsJson}
              </pre>
            )}
          </div>
        )}

        {/* Note for model */}
        <div>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional: add context or reason..."
            rows={2}
            className="w-full text-xs font-mono bg-black/30 border border-surface-border rounded-lg px-3 py-2
                       text-content-primary placeholder:text-content-muted resize-none
                       focus:outline-none focus:ring-1 focus:ring-accent-800/60
                       transition-colors"
          />
        </div>

        {/* Per-agent trust within this run (spec §07) */}
        {agent && (
          <div className="flex gap-2 justify-end">
            <button
              onClick={() => respond(false, false, 'block')}
              disabled={responding}
              className="px-3 py-1.5 text-xs rounded border border-red-900/50 text-red-400
                         hover:bg-red-950/40 disabled:opacity-40 transition-colors"
            >
              Block this agent
            </button>
            <button
              onClick={() => respond(true, false, 'trust')}
              disabled={responding}
              className="px-3 py-1.5 text-xs rounded border border-surface-border text-content-secondary
                         hover:text-content-primary disabled:opacity-40 transition-colors"
            >
              {fileEdit ? 'Allow all edits from this agent' : 'Allow all from this agent'}
            </button>
          </div>
        )}

        {/* Buttons */}
        <div className="flex gap-2 justify-end pt-1">
          <button
            onClick={() => respond(false, false)}
            disabled={responding}
            className="px-3 py-1.5 text-xs rounded border border-surface-border
                       text-content-secondary hover:text-red-400 hover:border-red-900/50
                       disabled:opacity-40 transition-colors"
          >
            Deny
          </button>
          <button
            onClick={() => respond(true, 'session')}
            disabled={responding}
            className="px-3 py-1.5 text-xs rounded border border-surface-border
                       text-content-secondary hover:text-content-primary hover:border-surface-border/80
                       disabled:opacity-40 transition-colors"
          >
            Allow this session
          </button>
          <button
            onClick={() => respond(true, false)}
            disabled={responding}
            className="px-3 py-1.5 text-xs rounded bg-accent-700 hover:bg-accent-600
                       text-white disabled:opacity-40 transition-colors"
          >
            Allow
          </button>
        </div>
      </div>
    </div>
  )
}

function ScriptApproval({ request, onRespond, inline }: McpPermissionDialogProps) {
  const [responding, setResponding] = useState(false)
  const a = request.args as { skill?: string; script?: string; interpreter?: string; sha256?: string; args?: string[] }
  const sha = String(a.sha256 ?? '')
  const args = Array.isArray(a.args) ? a.args : []
  const remaining = useCountdown(request.timeoutMs)
  const respond = (approved: boolean, alwaysAllow: McpToolPermissionResponse['alwaysAllow']) => {
    if (responding) return
    setResponding(true)
    onRespond({ requestId: request.requestId, approved, alwaysAllow, userNote: '' })
  }
  return (
    <div className={inline ? 'w-full max-w-md' : 'absolute inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm'}>
      <div data-testid="script-approval" className="w-full max-w-md mx-4 rounded-xl border border-surface-border bg-surface-elevated shadow-2xl p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 w-9 h-9 rounded-lg bg-accent-950/60 border border-accent-900/40 flex items-center justify-center">
            <Terminal className="w-4 h-4 text-accent-400" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-content-primary">Run a script from {a.skill}?</h3>
            {remaining !== null && <p className="text-[10px] text-content-muted mt-1">Auto-denies in {remaining}</p>}
          </div>
        </div>
        <div className="font-mono text-[12.5px] text-content-primary bg-black/35 rounded-[7px] px-2.5 py-2 break-all space-y-1" style={{ border: '0.5px solid rgba(255,255,255,0.09)' }}>
          <div data-testid="script-file">{a.script} · {a.interpreter} · <span title={sha}>sha256 {sha.slice(0, 4)}…{sha.slice(-2)}</span></div>
          <div data-testid="script-args" className="text-content-secondary">args: {args.length ? args.join(' ') : '(none)'}</div>
        </div>
        <p className="text-xs text-content-muted">It runs in a sandbox: no network, can read only this skill's folder, can write only a temporary folder. You are approving this exact file. If it changes, you will be asked again.</p>
        <div className="flex gap-2 justify-end pt-1">
          <button onClick={() => respond(false, false)} disabled={responding}
            className="px-3 py-1.5 text-xs rounded border border-surface-border text-content-secondary hover:text-red-400 hover:border-red-900/50 disabled:opacity-40 transition-colors">
            Deny
          </button>
          <button onClick={() => respond(true, 'forever')} disabled={responding}
            className="px-3 py-1.5 text-xs rounded border border-surface-border text-content-secondary hover:text-content-primary disabled:opacity-40 transition-colors">
            Always allow this version
          </button>
          <button onClick={() => respond(true, false)} disabled={responding}
            className="px-3 py-1.5 text-xs rounded bg-accent-700 hover:bg-accent-600 text-white disabled:opacity-40 transition-colors">
            Run once
          </button>
        </div>
      </div>
    </div>
  )
}

/** "4:59" until the dialog's auto-deny deadline, or null when it has none. */
export function useCountdown(timeoutMs: number | undefined): string | null {
  const [deadline] = useState(() => (timeoutMs ? Date.now() + timeoutMs : null))
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!deadline) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [deadline])
  if (!deadline) return null
  const s = Math.max(0, Math.ceil((deadline - now) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
