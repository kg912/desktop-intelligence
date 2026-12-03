// Shell dialogs (spec 3.9 v2, D12, D15, D16; mockups specs/designs/agent-shell-v2-mockups.html screens 3–5). Every
// shell question arrives through the tool-permission queue with serverName "shell" and the dialog kind as toolName
// (McpServerManager.shellDialog); main decides what each answer means (shellTools.ts). This only shows and answers.
import { useState } from 'react'
import { Bot, Globe, ShieldAlert, Terminal, FolderSync, GitCommitHorizontal } from 'lucide-react'
import { displayPath } from '../../../../shared/fsAccess'
import type { McpToolPermissionRequest, McpToolPermissionResponse } from '../../../../shared/types'
import { useCountdown } from './McpPermissionDialog'

type Respond = (r: McpToolPermissionResponse) => void
const BOX = 'font-mono text-[12.5px] text-content-primary bg-black/35 rounded-[7px] px-2.5 py-2 whitespace-pre-wrap break-words max-h-48 overflow-auto'
const HAIR = { border: '0.5px solid rgba(255,255,255,0.09)' }
const BTN = 'px-3 py-1.5 text-xs rounded border border-surface-border text-content-secondary hover:text-content-primary disabled:opacity-40 transition-colors'
const DENY = 'px-3 py-1.5 text-xs rounded border border-surface-border text-content-secondary hover:text-red-400 hover:border-red-900/50 disabled:opacity-40 transition-colors'
const PRIMARY = 'px-3 py-1.5 text-xs rounded bg-accent-700 hover:bg-accent-600 text-white disabled:opacity-40 transition-colors'

/** "VM" or the amber "This Mac" chip (the Seatbelt profile is not a virtual machine). */
export function IsolationChip({ isolation }: { isolation: unknown }) {
  const mac = isolation === 'seatbelt'
  return (
    <span
      data-testid="shell-isolation-chip"
      title={mac ? 'Runs directly on the Mac in a restricted profile, not in a virtual machine' : 'Runs in a Linux virtual machine'}
      className={`font-mono text-[10.5px] font-medium rounded-[5px] px-[7px] py-px whitespace-nowrap ${mac ? 'text-amber-400 bg-amber-500/10' : 'text-content-secondary'}`}
      style={{ border: mac ? '0.5px solid rgba(245,158,11,.45)' : HAIR.border }}
    >
      {mac ? 'This Mac' : 'VM'}
    </span>
  )
}

const NETWORK_LABEL: Record<string, string> = { none: 'offline', public: 'public internet', registries: 'package registries', custom: 'allowed hosts' }

export function ShellPermissionDialog({ request, onRespond, inline = false }: { request: McpToolPermissionRequest; onRespond: Respond; inline?: boolean }) {
  const [note, setNote] = useState('')
  const [allowPattern, setAllowPattern] = useState(false)
  const [typing, setTyping] = useState(false)
  const [busy, setBusy] = useState(false)
  const remaining = useCountdown(request.timeoutMs)
  const a = request.args as Record<string, unknown>
  const kind = request.toolName
  const agent = request.agent
  const answer = (approved: boolean, alwaysAllow: McpToolPermissionResponse['alwaysAllow'] = false, agentTrust?: McpToolPermissionResponse['agentTrust']): void => {
    if (busy) return
    setBusy(true)
    onRespond({ requestId: request.requestId, approved, alwaysAllow, userNote: note.trim(), ...(agentTrust ? { agentTrust } : {}) })
  }
  const str = (k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '')

  let icon = <Terminal className="w-4 h-4 text-accent-400" />
  let title = ''
  let body: React.ReactNode = null
  let deny = 'Deny'
  let allow = 'Allow'
  let allowAnswer: () => void = () => answer(true)
  let noteBox = false
  let agentButtons = false

  if (kind === 'command') {
    title = a.background ? 'Start a background job?' : 'Run a command?'
    allow = a.background ? 'Start' : 'Run'
    noteBox = true
    agentButtons = !!agent
    const scope = Array.isArray(a.writeScope) ? (a.writeScope as string[]) : []
    const pattern = str('pattern')
    allowAnswer = () => answer(true, allowPattern && pattern ? 'session' : false)
    body = (
      <>
        <p className="text-[12.5px] text-content-secondary">{str('description')}</p>
        <div data-testid="shell-command" className={BOX} style={HAIR}>{str('command')}</div>
        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-2.5 gap-y-1 text-xs">
          {agent && (<><dt className="text-content-muted">Agent</dt><dd className="text-content-primary font-mono">{agent.agentId} · {agent.role}{agent.model ? ` · ${agent.model}` : ''}</dd></>)}
          <dt className="text-content-muted">Network</dt><dd className="text-content-primary">{NETWORK_LABEL[str('network')] ?? str('network')}</dd>
          <dt className="text-content-muted">Changes go to</dt>
          <dd className="text-content-primary font-mono break-all">{scope.length ? scope.map((p) => displayPath(p, '', 60)).join(', ') : 'nowhere (read-only or scratch)'}</dd>
        </dl>
        <p data-testid="shell-why" className="font-mono text-[11.5px] text-content-secondary">Why it asks: <span className="text-content-primary">{str('decidedBy')}</span></p>
        {pattern && (
          <label className="flex items-center gap-2 text-xs text-content-secondary">
            <input type="checkbox" checked={allowPattern} onChange={(e) => setAllowPattern(e.target.checked)} data-testid="shell-allow-pattern" />
            Allow <code className="font-mono text-content-primary rounded px-1" style={HAIR}>{pattern}</code> for this chat
          </label>
        )}
      </>
    )
  } else if (kind === 'isolation') {
    icon = <ShieldAlert className="w-4 h-4 text-amber-400" />
    title = 'Run commands directly on the Mac?'
    allow = agent ? 'Allow for this run' : 'Allow for this chat'
    body = <p className="text-xs text-content-secondary">{str('message')}</p>
  } else if (kind === 'internet') {
    icon = <Globe className="w-4 h-4 text-amber-400" />
    title = agent ? "Let this run's shells reach the public internet?" : "Let this chat's shell reach the public internet?"
    deny = 'Keep offline'
    body = <p className="text-xs text-content-secondary">{str('message')}</p>
  } else if (kind === 'network') {
    icon = <Globe className="w-4 h-4 text-accent-400" />
    title = 'Let this agent reach a host?'
    const hosts = Array.isArray(a.hosts) ? (a.hosts as string[]) : []
    body = (
      <>
        <div className={BOX} style={HAIR}>{hosts.join('\n')}</div>
        <p className="text-xs text-content-secondary">{str('reason')}</p>
        <p className="text-xs text-content-muted">For this {agent ? 'agent' : 'chat'} only. The shell restarts to apply it. Asked even when Bypass all permissions is on.</p>
      </>
    )
  } else if (kind === 'gate') {
    icon = <FolderSync className="w-4 h-4 text-accent-400" />
    // H8 (mockup card 5): an "edits ask first" folder lists every change; a mass change keeps its own wording.
    const askFirst = a.why === 'ask-first'
    title = askFirst ? "Apply this command's changes to your folder?" : 'Apply these changes to your folder?'
    deny = askFirst ? 'Decline' : 'Discard'
    allow = 'Apply'
    const paths = Array.isArray(a.paths) ? (a.paths as string[]) : []
    const rows = Array.isArray(a.rows) ? (a.rows as Array<{ op?: unknown; path?: unknown; to?: unknown }>) : []
    body = (
      <>
        <p className="text-xs text-content-secondary">{str('message')}</p>
        <div className="flex flex-wrap gap-4 font-mono text-xs">
          <span>{Number(a.created ?? 0)} created</span><span>{Number(a.modified ?? 0)} modified</span><span className="text-red-400">{Number(a.deleted ?? 0)} deleted</span>
        </div>
        {rows.length > 0 ? (
          <div data-testid="shell-gate-rows" className={`${BOX} text-[11.5px] text-content-secondary`} style={HAIR}>
            {rows.map((r, i) => (
              <div key={i}><span className="text-content-muted">{String(r.op)}</span> {String(r.path)}{r.op === 'rename' ? ` → ${String(r.to)}` : ''}</div>
            ))}
          </div>
        ) : paths.length > 0 && <div data-testid="shell-gate-paths" className={`${BOX} text-[11.5px] text-content-secondary`} style={HAIR}>{paths.join('\n')}</div>}
        <p className="text-xs text-content-muted">
          {askFirst ? 'Declining resets these files in the sandbox copy.' : "Discard keeps your folder exactly as it is and resets the agent's copy. Asked even when Bypass all permissions is on."}
        </p>
      </>
    )
  } else if (kind === 'terminal') {
    title = 'Open a terminal?'
    allow = 'Open'
    allowAnswer = () => answer(true, typing ? 'session' : false)
    const choice = (on: boolean, label: string, help: string) => (
      <button type="button" role="radio" aria-checked={typing === on} onClick={() => setTyping(on)}
        className={`w-full text-left rounded-lg px-2.5 py-2 text-xs ${typing === on ? 'bg-red-600/15 text-content-primary' : 'text-content-secondary'}`}
        style={{ border: typing === on ? '0.5px solid rgba(229,57,53,.6)' : HAIR.border }}>
        {label}<span className="block text-[11.5px] text-content-muted">{help}</span>
      </button>
    )
    body = (
      <>
        <p className="text-[12.5px] text-content-secondary">{str('description')}</p>
        <div className={BOX} style={HAIR}>{str('command')}</div>
        <div role="radiogroup" aria-label="Typing" className="space-y-2">
          {choice(false, 'Show me each input', 'Every line the agent types asks you first, with the text.')}
          {choice(true, 'Allow typing into this program', 'The agent types freely; you see it in the transcript. The program still runs in the sandbox.')}
        </div>
      </>
    )
  } else if (kind === 'git') {
    // v3 3.5, mockup screen 4: the host-side commit. Never auto-approved; only the chat's bypass-all skips it.
    icon = <GitCommitHorizontal className="w-4 h-4 text-accent-400" />
    const files = Array.isArray(a.files) ? (a.files as string[]) : []
    title = 'Commit these files?'
    deny = 'Cancel'
    allow = `Commit ${files.length} file${files.length === 1 ? '' : 's'}`
    body = (
      <>
        <p className="text-xs text-content-muted">Commit message</p>
        <div data-testid="shell-git-message" className={BOX} style={HAIR}>{str('message')}</div>
        <div data-testid="shell-git-files" className={`${BOX} text-[11.5px] text-content-secondary`} style={HAIR}>{files.map((f) => displayPath(f, '', 70)).join('\n')}</div>
        <p data-testid="shell-git-note" className="text-xs text-content-secondary">
          Commits only the {files.length === 1 ? 'file' : `${files.length} files`} above, on <b className="text-content-primary">{str('branch')}</b>. Git hooks are not run (the app does not run repository scripts on your Mac). Nothing is pushed.
        </p>
      </>
    )
  } else if (kind === 'terminal_input') {
    title = `Type into terminal ${str('pty_id')}?`
    allow = 'Type it'
    body = (
      <>
        <p className="text-xs text-content-muted">Program: <span className="font-mono text-content-primary">{str('command')}</span></p>
        <div data-testid="shell-terminal-input" className={BOX} style={HAIR}>{str('input').replace(/\n/g, '⏎\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, (c) => `^${String.fromCharCode(c.charCodeAt(0) + 64)}`)}</div>
      </>
    )
  } else {
    title = 'Shell request'
    body = <pre className={BOX} style={HAIR}>{JSON.stringify(a, null, 2)}</pre>
  }

  return (
    <div className={inline ? 'w-full max-w-md' : 'absolute inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm'}>
      <div data-testid={`shell-dialog-${kind}`} role="dialog" aria-label={title} className="w-full max-w-md mx-4 rounded-xl border border-surface-border bg-surface-elevated shadow-2xl p-6 space-y-3">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 w-9 h-9 rounded-lg bg-accent-950/60 border border-accent-900/40 flex items-center justify-center">{icon}</div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-content-primary mr-auto">{title}</h3>
              {kind !== 'isolation' && kind !== 'git' && <IsolationChip isolation={a.isolation} />}
            </div>
            {agent && (
              <p className="flex items-center gap-1.5 text-xs text-content-muted mt-0.5"><Bot className="w-3.5 h-3.5 text-accent-500" />{agent.role} ({agent.agentId})</p>
            )}
            {remaining !== null && <p className="text-[10px] text-content-muted mt-1">{kind === 'gate' ? (a.why === 'ask-first' ? 'Declined' : 'Discarded') : kind === 'internet' ? 'Stays offline' : 'Denied'} automatically in {remaining}</p>}
          </div>
        </div>
        {body}
        {noteBox && (
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the agent (optional)" rows={2}
            className="w-full text-xs font-mono bg-black/30 border border-surface-border rounded-lg px-3 py-2 text-content-primary placeholder:text-content-muted resize-none focus:outline-none focus:ring-1 focus:ring-accent-800/60" />
        )}
        {agentButtons && (
          <div className="flex gap-2 justify-end">
            <button onClick={() => answer(false, false, 'block')} disabled={busy} className="px-3 py-1.5 text-xs rounded border border-red-900/50 text-red-400 hover:bg-red-950/40 disabled:opacity-40">Block this agent</button>
            <button onClick={() => answer(true, false, 'trust')} disabled={busy} title="Your ask rules still apply" className={BTN}>Allow all commands from this agent</button>
          </div>
        )}
        <div className="flex gap-2 justify-end pt-1">
          <button onClick={() => answer(false)} disabled={busy} className={DENY}>{deny}</button>
          <button onClick={allowAnswer} disabled={busy} className={PRIMARY} data-testid="shell-dialog-allow">{allow}</button>
        </div>
      </div>
    </div>
  )
}
