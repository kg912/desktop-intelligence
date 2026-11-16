import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, ShieldAlert, X } from 'lucide-react'
import {
  displayPath,
  validateBlockedName,
  validateLocalOnlyTool,
  type FsAccessSettings,
  type FsChatGrantView,
  type FsRoot,
} from '../../../../shared/fsAccess'
import type { SandboxStatusInfo } from '../../../../shared/types'
import type { AgentToolsSettings } from '../../../../shared/agentTools'
import { describeActionError } from '../../lib/actionErrors'

// Settings → File System Access (specs/builtin-file-system-access.md 2.9,
// mockup specs/designs/source/15-fs-access.html panel A). Every change is
// saved at once; main re-validates each root and reports the ones it refused.

const HAIR = '0.5px solid rgba(255,255,255,0.05)'
const HAIR2 = '0.5px solid rgba(255,255,255,0.09)'

function Switch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[17px] w-[30px] flex-shrink-0 items-center rounded-full transition-colors ${
        checked ? 'bg-red-700' : 'bg-surface-border'
      } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span className={`inline-block h-[13px] w-[13px] rounded-full shadow transition-transform ${checked ? 'translate-x-[15px] bg-ma-text' : 'translate-x-[2px] bg-neutral-500'}`} />
    </button>
  )
}

function Section({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between mt-7 mb-1.5">
      <span className="text-xs font-medium text-content-secondary">{title}</span>
      {action}
    </div>
  )
}

export function FsAccessSettingsPanel() {
  const [settings, setSettings] = useState<FsAccessSettings | null>(null)
  const [agentTools, setAgentTools] = useState<AgentToolsSettings | null>(null)
  const [home, setHome] = useState('')
  const [dataFolder, setDataFolder] = useState('')
  const [sandbox, setSandbox] = useState<SandboxStatusInfo | null>(null)
  const [grants, setGrants] = useState<FsChatGrantView[]>([])
  const [pickError, setPickError] = useState<string | null>(null)
  const [rejected, setRejected] = useState<Array<{ path: string; reason: string }>>([])
  const [showBlocked, setShowBlocked] = useState(false)
  const [pattern, setPattern] = useState('')
  const [patternError, setPatternError] = useState<string | null>(null)
  const [remoteServers, setRemoteServers] = useState<string[]>([])
  const [tool, setTool] = useState('')
  const [toolError, setToolError] = useState<string | null>(null)
  const [rejectedTools, setRejectedTools] = useState<Array<{ name: string; reason: string }>>([])

  useEffect(() => {
    window.api.fsGetSettings().then((v) => {
      setSettings(v.settings)
      setHome(v.home)
      setDataFolder(v.dataFolder)
      setRemoteServers(v.remoteServers ?? [])
    })
    window.api.getSandboxStatus().then(setSandbox).catch(() => setSandbox(null))
    window.api.fsListChatGrants().then(setGrants)
    window.api.agentToolsGetSettings?.().then(setAgentTools).catch(() => setAgentTools(null))
  }, [])

  const saveAgentTools = async (next: AgentToolsSettings): Promise<void> => {
    setAgentTools(next)
    setAgentTools(await window.api.agentToolsSaveSettings(next))
  }

  const save = useCallback(async (next: FsAccessSettings) => {
    setSettings(next)
    try {
      const r = await window.api.fsSaveSettings(next)
      setSettings(r.settings)
      setRejected(r.rejected)
      setRejectedTools(r.rejectedTools ?? [])
    } catch (err) {
      setPickError(describeActionError(err))
    }
  }, [])

  if (!settings) return null
  const off = sandbox ? !sandbox.ready : false
  const setRoot = (path: string, patch: Partial<FsRoot>): void => {
    void save({ ...settings, roots: settings.roots.map((r) => (r.path === path ? { ...r, ...patch } : r)) })
  }

  const addFolder = async (): Promise<void> => {
    setPickError(null)
    try {
      const r = await window.api.fsPickFolder('settings')
      if (r.ok) void save({ ...settings, roots: [...settings.roots, r.root] })
      else if ('reason' in r) setPickError(r.reason)
    } catch (err) {
      setPickError(describeActionError(err))
    }
  }

  const addPattern = (): void => {
    const p = pattern.trim()
    const reason = validateBlockedName(p) ?? (settings.blockedNames.includes(p) ? 'Already blocked.' : null)
    setPatternError(reason)
    if (reason) return
    setPattern('')
    void save({ ...settings, blockedNames: [...settings.blockedNames, p] })
  }

  const addTool = (): void => {
    const t = tool.trim()
    const reason = validateLocalOnlyTool(t, remoteServers) ?? (settings.localOnlyTools.includes(t) ? 'Already listed.' : null)
    setToolError(reason)
    if (reason) return
    setTool('')
    void save({ ...settings, localOnlyTools: [...settings.localOnlyTools, t] })
  }

  const revoke = async (g: FsChatGrantView): Promise<void> => {
    try {
      await window.api.fsRevokeChatGrant(g.chatId, g.path)
      setGrants(await window.api.fsListChatGrants())
    } catch (err) {
      setPickError(describeActionError(err))
    }
  }

  const credentialPaths = sandbox?.baselineDenyRead ?? []

  return (
    <div data-testid="fs-access-settings">
      <h2 className="text-[15px] font-semibold text-content-primary mb-1">File System Access</h2>
      <p className="text-xs text-content-muted mb-5">
        Agents can read and edit files only in the folders listed here, or in folders you allow from a chat. Everything runs inside the tool sandbox.
      </p>

      {off && (
        <div className="rounded-lg border border-red-900/70 bg-red-950/20 px-4 py-3 mb-4 space-y-1" data-testid="fs-sandbox-off">
          <div className="flex items-center gap-2 text-sm font-medium text-red-300">
            <ShieldAlert className="w-4 h-4" />
            File access is off because the tool sandbox is not running
          </div>
          {sandbox?.errors.map((e) => (
            <p key={e} className="text-xs text-red-300/80">
              {e}
            </p>
          ))}
        </div>
      )}

      <div className="flex items-center gap-3 py-3" style={{ borderBottom: HAIR }}>
        <Switch
          label="Let agents read and edit files in folders you allow"
          checked={settings.enabled}
          disabled={off}
          onChange={(v) => void save({ ...settings, enabled: v })}
        />
        <span className="text-[13px] text-content-primary">Let agents read and edit files in folders you allow</span>
      </div>

      <Section
        title="Allowed folders"
        action={
          <button
            onClick={() => void addFolder()}
            disabled={off}
            className="flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-content-secondary hover:text-content-primary hover:border-red-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            style={{ border: HAIR2 }}
          >
            <Plus className="w-3 h-3" />
            Add folder…
          </button>
        }
      />
      {settings.roots.length === 0 && <p className="text-xs text-content-muted py-2">No folders allowed yet.</p>}
      {settings.roots.map((r) => (
        <div key={r.path} data-testid="fs-root-row" className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3" style={{ borderBottom: HAIR }}>
          <span className="flex-1 min-w-[200px] truncate font-mono text-[12.5px] text-content-primary" title={r.path}>
            {displayPath(r.path, home)}
          </span>
          <span className="flex overflow-hidden rounded-md font-mono text-[11px]" style={{ border: HAIR2 }}>
            {(['read', 'write'] as const).map((a) => (
              <button
                key={a}
                aria-pressed={r.access === a}
                disabled={off}
                onClick={() => r.access !== a && setRoot(r.path, { access: a })}
                className={`px-2 py-[3px] disabled:cursor-not-allowed ${r.access === a ? 'bg-red-600/15 text-content-primary' : 'text-content-muted hover:text-content-secondary'}`}
              >
                {a === 'read' ? 'Read-only' : 'Read & write'}
              </button>
            ))}
          </span>
          <span className={`flex items-center gap-1.5 text-[11px] text-content-muted whitespace-nowrap ${r.access === 'read' ? 'opacity-35' : ''}`}>
            <Switch label="Ask before edits" checked={r.askBeforeEdit} disabled={off || r.access === 'read'} onChange={(v) => setRoot(r.path, { askBeforeEdit: v })} />
            Ask before edits
          </span>
          <button
            aria-label={`Remove ${r.path}`}
            disabled={off}
            onClick={() => void save({ ...settings, roots: settings.roots.filter((x) => x.path !== r.path) })}
            className="text-content-muted hover:text-red-400 disabled:opacity-40 px-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
      {pickError && (
        <p role="alert" className="text-[11.5px] text-red-400 mt-1.5">
          {pickError}
        </p>
      )}
      {rejected.map((x) => (
        <p key={x.path} className="text-[11.5px] text-red-400 mt-1.5">
          Not saved: {x.reason}
        </p>
      ))}

      <Section title="Allowed in chats this session" />
      {grants.length === 0 && <p className="text-xs text-content-muted py-2">No folders allowed from chats yet.</p>}
      {grants.map((g) => (
        <div key={`${g.chatId}|${g.path}`} data-testid="fs-chat-grant-row" className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3" style={{ borderBottom: HAIR }}>
          <span className="w-[150px] truncate text-xs text-content-muted" title={g.chatTitle}>
            {g.chatTitle}
          </span>
          <span className="flex-1 min-w-[200px] truncate font-mono text-[12.5px] text-content-primary" title={g.path}>
            {displayPath(g.path, home)}
          </span>
          <span className="rounded font-mono text-[11.5px] text-content-secondary px-1.5 py-0.5" style={{ border: HAIR2 }}>
            {g.access === 'write' ? 'read & write' : 'read-only'}
          </span>
          <button onClick={() => void revoke(g)} className="text-xs text-content-secondary hover:text-red-400 px-2.5 py-1.5">
            Revoke
          </button>
        </div>
      ))}

      <Section title="Always blocked" />
      <button
        onClick={() => setShowBlocked((v) => !v)}
        className="flex items-center gap-1 text-xs text-content-muted hover:text-content-secondary transition-colors"
      >
        {showBlocked ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Credential paths ({credentialPaths.length}) and this app's own data folder. Never readable, even inside an allowed folder.
      </button>
      {showBlocked && (
        <ul className="text-xs font-mono text-content-muted space-y-0.5 pl-4 mt-1.5">
          {credentialPaths.map((p) => (
            <li key={p}>{displayPath(p, home)}</li>
          ))}
          <li>{displayPath(dataFolder, home)}</li>
        </ul>
      )}

      <p className="text-xs text-content-muted mt-3 mb-1.5">Blocked file names</p>
      <div className="flex flex-wrap">
        {settings.blockedNames.map((n) => (
          <span key={n} className="mr-1.5 mb-1.5 inline-flex items-center gap-1.5 rounded px-[7px] py-0.5 font-mono text-[11.5px] text-content-secondary" style={{ border: HAIR2 }}>
            {n}
            <button
              aria-label={`Remove pattern ${n}`}
              disabled={off}
              onClick={() => void save({ ...settings, blockedNames: settings.blockedNames.filter((x) => x !== n) })}
              className="text-content-muted hover:text-red-400 disabled:opacity-40"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
      </div>
      <input
        value={pattern}
        disabled={off}
        onChange={(e) => {
          setPattern(e.target.value)
          setPatternError(null)
        }}
        onKeyDown={(e) => e.key === 'Enter' && addPattern()}
        placeholder="Add a pattern (* and ? allowed)"
        className="mt-1.5 w-[260px] rounded-md bg-black/30 px-2.5 py-1.5 font-mono text-xs text-content-primary placeholder:text-content-muted focus:outline-none focus:border-red-800 disabled:opacity-40"
        style={{ border: HAIR2 }}
      />
      {patternError && <p className="text-[11.5px] text-red-400 mt-1">{patternError}</p>}

      {agentTools && (
        <>
          <Section title="Project instructions" />
          <div className="flex items-start gap-3 py-3" style={{ borderBottom: HAIR }}>
            <Switch
              label="Give agents the project's CLAUDE.md or AGENTS.md from allowed folders"
              checked={agentTools.projectContext}
              onChange={(v) => void saveAgentTools({ ...agentTools, projectContext: v })}
            />
            <span className="text-[13px] text-content-primary">Give agents the project's CLAUDE.md or AGENTS.md from allowed folders</span>
          </div>
          <p className="text-xs text-content-muted mt-2">
            Read from the top of each allowed folder, up to 24,000 characters. Counts as file content for the exfiltration guard, so web search and other tools ask first. Off: agents start with no project guidance.
          </p>
        </>
      )}

      <Section title="Multi-agent runs and the exfiltration guard" />
      <p className="text-xs text-content-muted mb-1">
        Multi-agent runs send file contents to the OpenRouter models they use, and to their providers (subject to the data-collection setting).
      </p>
      <div className="flex items-center gap-3 py-3" style={{ borderBottom: HAIR }}>
        <Switch
          label="Ask before a chat or agent that has read your files uses web search or other tools"
          checked={settings.exfiltrationGuard === 'ask'}
          disabled={off}
          onChange={(v) => void save({ ...settings, exfiltrationGuard: v ? 'ask' : 'off' })}
        />
        <span className="text-[13px] text-content-primary">Ask before a chat or agent that has read your files uses web search or other tools</span>
      </div>
      <p className="text-xs text-content-muted mt-2">
        {settings.exfiltrationGuard === 'ask'
          ? 'Each such call waits for you and shows exactly what it would send. Allow it once or deny it. Bypass all permissions turns this off.'
          : 'Off: after reading your files, a chat or agent can use web search and other tools without asking.'}
      </p>

      <p className="text-xs text-content-muted mt-3 mb-1.5">Tools that never send data off this computer</p>
      {settings.localOnlyTools.length === 0 && <p className="text-xs text-content-muted mb-1.5">None listed.</p>}
      <div className="flex flex-wrap">
        {settings.localOnlyTools.map((n) => (
          <span key={n} className="mr-1.5 mb-1.5 inline-flex items-center gap-1.5 rounded px-[7px] py-0.5 font-mono text-[11.5px] text-content-secondary" style={{ border: HAIR2 }}>
            {n}
            <button
              aria-label={`Remove tool ${n}`}
              disabled={off}
              onClick={() => void save({ ...settings, localOnlyTools: settings.localOnlyTools.filter((x) => x !== n) })}
              className="text-content-muted hover:text-red-400 disabled:opacity-40"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
      </div>
      <input
        value={tool}
        disabled={off}
        onChange={(e) => {
          setTool(e.target.value)
          setToolError(null)
        }}
        onKeyDown={(e) => e.key === 'Enter' && addTool()}
        placeholder="Add a tool (server__tool or server)"
        className="mt-1.5 w-[300px] max-w-full rounded-md bg-black/30 px-2.5 py-1.5 font-mono text-xs text-content-primary placeholder:text-content-muted focus:outline-none focus:border-red-800 disabled:opacity-40"
        style={{ border: HAIR2 }}
      />
      {toolError && <p className="text-[11.5px] text-red-400 mt-1">{toolError}</p>}
      {rejectedTools.map((x) => (
        <p key={x.name} className="text-[11.5px] text-red-400 mt-1">
          Not saved: {x.reason}
        </p>
      ))}
      <p className="text-xs text-content-muted mt-2">
        Calls to a listed tool skip the guard. List only a tool you trust to send nothing anywhere, such as a local calculator server. Web search and remote (HTTP) MCP servers cannot be listed.
      </p>
    </div>
  )
}
