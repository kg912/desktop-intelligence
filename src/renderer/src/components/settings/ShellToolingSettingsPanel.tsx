// Settings → Shell Tooling (D12; spec 3.9 v2; mockups specs/designs/agent-shell-v2-mockups.html screens 1 and 2).
// Every change saves at once, as in File System Access; main sanitises and returns what it stored. Network modes
// other than offline are hidden while the engine cannot do them safely (D19 g), so only offline is shown.
import { useEffect, useState } from 'react'
import { ShieldAlert, X } from 'lucide-react'
import { displayPath, type FsRoot } from '../../../../shared/fsAccess'
import { isGuestOnlyEntry, type ShellApprovalMode, type ShellToolingSettings } from '../../../../shared/agentTools'
import { describeActionError } from '../../lib/actionErrors'

const HAIR = '0.5px solid rgba(255,255,255,0.05)'
const HAIR2 = '0.5px solid rgba(255,255,255,0.09)'
const INPUT = 'rounded-md bg-black/30 px-2.5 py-1.5 font-mono text-xs text-content-primary placeholder:text-content-muted focus:outline-none disabled:opacity-40'

function Switch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[17px] w-[30px] flex-shrink-0 items-center rounded-full transition-colors ${checked ? 'bg-red-700' : 'bg-surface-border'} ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
      <span className={`inline-block h-[13px] w-[13px] rounded-full shadow transition-transform ${checked ? 'translate-x-[15px] bg-ma-text' : 'translate-x-[2px] bg-neutral-500'}`} />
    </button>
  )
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; label: string; disabled?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <span role="group" aria-label={label} className="inline-flex flex-wrap overflow-hidden rounded-md font-mono text-[11px]" style={{ border: HAIR2 }}>
      {options.map((o) => (
        <button key={o.v} aria-pressed={value === o.v} disabled={!!o.disabled} title={o.disabled} onClick={() => value !== o.v && onChange(o.v)}
          className={`px-2.5 py-[4px] disabled:opacity-40 disabled:cursor-not-allowed ${value === o.v ? 'bg-red-600/15 text-content-primary' : 'text-content-muted hover:text-content-secondary'}`}>
          {o.label}
        </button>
      ))}
    </span>
  )
}

const Section = ({ title, aside }: { title: string; aside?: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-2 mt-7 mb-1.5"><span className="text-xs font-medium text-content-secondary">{title}</span>{aside}</div>
)
const Help = ({ children }: { children: React.ReactNode }) => <p className="text-xs text-content-muted mt-1.5">{children}</p>

/** A number that saves on blur or Enter (clamped by main). */
function NumberField({ label, value, onSave, width = 'w-[84px]', disabled }: { label: string; value: number; onSave: (n: number) => void; width?: string; disabled?: boolean }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => { const n = Number(text); if (Number.isFinite(n) && n !== value) onSave(n); else setText(String(value)) }
  return <input aria-label={label} inputMode="numeric" value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} className={`${INPUT} ${width}`} style={{ border: HAIR2 }} />
}

function RuleList({ title, items, onChange, disabled }: { title: string; items: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState('')
  const add = () => { const p = draft.trim(); if (p && !items.includes(p)) onChange([...items, p]); setDraft('') }
  return (
    <div className="rounded-lg bg-[#141414] p-2" style={{ border: HAIR2 }} data-testid={`shell-rules-${title.toLowerCase()}`}>
      <h4 className="mb-1.5 font-mono text-[11px] font-medium text-content-secondary">{title}</h4>
      {items.length === 0 && <p className="px-1 text-[11.5px] text-content-muted">None</p>}
      {items.map((p) => (
        <div key={p} className="flex items-center justify-between gap-1.5 rounded px-1 py-0.5 font-mono text-[11.5px] text-content-primary hover:bg-white/[0.03]">
          <span className="truncate" title={p}>{p}</span>
          <button aria-label={`Remove ${p}`} disabled={disabled} onClick={() => onChange(items.filter((x) => x !== p))} className="text-content-muted hover:text-red-400"><X className="w-3 h-3" /></button>
        </div>
      ))}
      <input value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} onBlur={() => draft.trim() && add()}
        placeholder="Add a pattern" aria-label={`Add a ${title.toLowerCase()} pattern`} className={`${INPUT} mt-1.5 w-full`} style={{ border: HAIR2 }} />
    </div>
  )
}

type Test = { action: 'deny' | 'ask' | 'allow'; reason: string; commands: string[] | null; unparsed?: string }
const VERDICT: Record<Test['action'], string> = { deny: 'Denied.', ask: 'Asks.', allow: 'Runs without asking.' }

export function ShellToolingSettingsPanel() {
  const [s, setS] = useState<ShellToolingSettings | null>(null)
  const [roots, setRoots] = useState<FsRoot[]>([])
  const [fsOn, setFsOn] = useState(true)
  const [home, setHome] = useState('')
  const [vm, setVm] = useState<{ ok: boolean; reason?: string } | null>(null)
  const [busy, setBusy] = useState<'check' | 'setup' | null>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [testText, setTestText] = useState('')
  const [test, setTest] = useState<Test | null>(null)
  const [guestDraft, setGuestDraft] = useState('')
  const [guestError, setGuestError] = useState<string | null>(null)

  useEffect(() => {
    window.api.shellGetSettings().then(setS)
    window.api.fsGetSettings().then((v) => { setRoots(v.settings.roots); setFsOn(v.settings.enabled); setHome(v.home) })
    window.api.shellVmStatus().then(setVm, () => setVm({ ok: false, reason: 'The virtual machine status could not be read.' }))
    return window.api.onShellVmProgress((line) => setProgress(line))
  }, [])

  if (!s) return null
  const save = async (patch: Partial<ShellToolingSettings>): Promise<void> => {
    const next = { ...s, ...patch }
    setS(next)
    try { setS(await window.api.shellSaveSettings(next)) } catch (err) { setError(describeActionError(err)) }
  }
  const vmProfile = s.shellIsolation === 'vm'
  const notSetUp = vm && !vm.ok && /^Set up the virtual machine/.test(vm.reason ?? '')
  const check = async () => { setBusy('check'); setVm(await window.api.shellVmCheck().catch((e) => ({ ok: false, reason: describeActionError(e) }))); setBusy(null) }
  const setup = async () => { setBusy('setup'); setProgress(''); setVm(await window.api.shellVmSetup().catch((e) => ({ ok: false, reason: describeActionError(e) }))); setBusy(null) }
  const runTest = async () => { if (testText.trim()) setTest(await window.api.shellTestCommand(testText)) }
  const addGuest = () => {
    const e = guestDraft.trim().replace(/\/+$/, '')
    if (!e) return
    if (!isGuestOnlyEntry(e)) { setGuestError('Use a folder name or a relative path such as .next/cache.'); return }
    setGuestError(null)
    setGuestDraft('')
    if (!s.shellGuestOnlyPaths.includes(e)) void save({ shellGuestOnlyPaths: [...s.shellGuestOnlyPaths, e] })
  }
  const modes: { v: ShellApprovalMode; label: string; disabled?: string }[] = [
    { v: 'ask', label: 'Ask every command' },
    { v: 'ask-unless-safe', label: 'Ask unless safe' },
    { v: 'auto-in-sandbox', label: 'Run without asking in the VM', ...(vmProfile ? {} : { disabled: 'Not available for Run directly on the Mac' }) },
  ]

  return (
    <div data-testid="shell-tooling-settings">
      <h2 className="text-[15px] font-semibold text-content-primary mb-1">Shell Tooling</h2>
      <p className="text-xs text-content-muted mb-5">Let agents run shell commands in a sandbox: tests, builds, scripts. Off by default.</p>

      {vmProfile && notSetUp && (
        <div data-testid="shell-vm-banner" className="rounded-lg px-4 py-3 mb-4 text-xs text-content-primary" style={{ border: '0.5px solid rgba(245,158,11,.45)', background: 'rgba(245,158,11,.12)' }}>
          <span className="font-medium text-amber-400">The virtual machine is not set up yet.</span> No agent can run commands in it until it is.
        </div>
      )}

      <div className="flex items-center gap-3 py-3" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">Let agents run shell commands in a sandbox</span>
        <Switch label="Let agents run shell commands in a sandbox" checked={s.shell} onChange={(v) => void save({ shell: v })} />
      </div>

      <Section title="Where commands run" />
      <div className="flex flex-wrap items-center gap-3 py-3" style={{ borderBottom: HAIR }}>
        <div className="flex-1 min-w-[220px]">
          <div className="text-[13px] text-content-primary flex items-center gap-2">
            {vmProfile ? 'Virtual machine' : 'Run directly on the Mac'}
            {vmProfile && vm && <span data-testid="shell-vm-state" className={`font-mono text-[10.5px] rounded-[5px] px-[7px] py-px ${vm.ok ? 'text-emerald-400' : 'text-amber-400'}`} style={{ border: `0.5px solid ${vm.ok ? 'rgba(16,185,129,.4)' : 'rgba(245,158,11,.45)'}` }}>{vm.ok ? 'ready' : 'not ready'}</span>}
          </div>
          <Help>{vmProfile
            ? 'A Linux virtual machine with its own kernel. Agents work on a private copy of your folders; a change comes back only to a folder below whose commands can change it, and a result says when one did not. Nothing inside .git comes back.'
            : 'Commands run directly on your Mac inside a restricted profile, not in a virtual machine. Use it only for projects that need macOS tools. Each chat or run asks you to confirm it first.'}</Help>
        </div>
        <Seg label="Where commands run" value={s.shellIsolation} onChange={(v) => void save({ shellIsolation: v, ...(v === 'seatbelt' && s.shellApproval === 'auto-in-sandbox' ? { shellApproval: 'ask' } : {}) })}
          options={[{ v: 'vm', label: 'Virtual machine' }, { v: 'seatbelt', label: 'Run directly on the Mac' }]} />
      </div>
      {vmProfile && (
        <div className="py-3" style={{ borderBottom: HAIR }}>
          {notSetUp ? (
            <>
              <p className="text-xs text-content-muted">Downloads a public Linux image (about 1 GB, once), removes its setuid programs and adds ripgrep and jq from Debian. Nothing is sent anywhere else. It is checked against its recorded fingerprint before each use.</p>
              <div className="mt-2 flex items-center gap-2">
                <button data-testid="shell-vm-setup" disabled={busy !== null} onClick={() => void setup()} className="rounded-md bg-accent-700 hover:bg-accent-600 px-3 py-1.5 text-xs text-white disabled:opacity-40">
                  {busy === 'setup' ? 'Setting up…' : 'Download and set up'}
                </button>
                {busy === 'setup' && progress && <span data-testid="shell-vm-progress" className="text-xs text-content-muted">{progress}</span>}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[13px] text-content-primary flex-1">Linux image</span>
              <span className="font-mono text-[11px] text-content-muted">public node image (pinned by digest) + ripgrep, jq</span>
              <button disabled={busy !== null} onClick={() => void check()} className="text-xs text-content-secondary hover:text-content-primary disabled:opacity-40">{busy === 'check' ? 'Checking…' : 'Check again'}</button>
            </div>
          )}
          {vm && !vm.ok && !notSetUp && (
            <p role="alert" data-testid="shell-vm-reason" className="mt-2 flex items-start gap-1.5 text-[11.5px] text-amber-400"><ShieldAlert className="w-3.5 h-3.5 flex-none mt-px" />{vm.reason}</p>
          )}
          <Help>The app never switches to Run directly on the Mac by itself.</Help>
        </div>
      )}

      <Section title="Folders commands can use" />
      {!fsOn && <p className="text-xs text-content-muted py-2">File access is off, so commands get a scratch folder only.</p>}
      {fsOn && roots.length === 0 && <p className="text-xs text-content-muted py-2">No folders allowed. Commands get a scratch folder only.</p>}
      {fsOn && roots.map((r) => (
        <div key={r.path} className="flex flex-wrap items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
          <span className="flex-1 min-w-[200px] truncate font-mono text-[12.5px] text-content-primary" title={r.path}>{displayPath(r.path, home)}</span>
          <span data-testid="shell-root-chip" className={`font-mono text-[10.5px] rounded-[5px] px-[7px] py-px ${r.access === 'write' && !r.askBeforeEdit ? 'text-emerald-400' : 'text-content-muted'}`} style={{ border: HAIR2 }}>
            {r.access === 'read' ? 'read only' : r.askBeforeEdit ? 'commands work on a copy; edits ask first' : vmProfile ? 'changes applied' : 'writable'}
          </span>
        </div>
      ))}
      <Help>Taken from File System Access, plus folders you allow in a chat.</Help>
      <p data-testid="shell-git-help" className="text-[11.5px] text-content-muted leading-relaxed mt-1">Git: commands can run git status, diff and log, but never commit, switch branches or change history in your folders. Commits are made by the app on your Mac when you approve them (git_commit in a chat, Commit… in a run's changes panel). Repository hooks are not run and nothing is pushed.</p>

      <Section title="Approval" />
      <Seg label="Approval mode" value={s.shellApproval} options={modes} onChange={(v) => void save({ shellApproval: v })} />
      <Help><b className="text-content-secondary font-medium">Ask unless safe</b> runs read-only commands like ls, git status or rg without asking. Your deny and ask rules, the mass-change check and Run directly on the Mac consent always apply.</Help>
      <div className="mt-4 text-xs text-content-secondary">Rules <span className="text-content-muted">(checked in order: deny, then ask, then allow; never read from files in a project)</span></div>
      <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <RuleList title="Deny" items={s.shellRules.deny} onChange={(deny) => void save({ shellRules: { ...s.shellRules, deny } })} />
        <RuleList title="Ask" items={s.shellRules.ask} onChange={(ask) => void save({ shellRules: { ...s.shellRules, ask } })} />
        <RuleList title="Allow" items={s.shellRules.allow} onChange={(allow) => void save({ shellRules: { ...s.shellRules, allow } })} />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <input data-testid="shell-test-input" value={testText} onChange={(e) => { setTestText(e.target.value); setTest(null) }} onKeyDown={(e) => e.key === 'Enter' && void runTest()} placeholder="git status && npm test" aria-label="Test a command" className={`${INPUT} flex-1 min-w-[200px]`} style={{ border: HAIR2 }} />
        <button onClick={() => void runTest()} className="rounded-md px-3 py-1.5 text-xs text-content-secondary hover:text-content-primary" style={{ border: HAIR2 }}>Test a command</button>
      </div>
      {test && (
        <div data-testid="shell-test-verdict" className="mt-2 rounded-r-md bg-[#141414] px-2.5 py-1.5 font-mono text-xs text-content-primary" style={{ borderLeft: '2px solid rgba(229,57,53,.6)' }}>
          <span className="text-content-muted">{VERDICT[test.action]}</span>{' '}
          {test.commands ? <>Parsed as {test.commands.length} command{test.commands.length === 1 ? '' : 's'}: {test.commands.map((c, i) => <span key={i}>{i > 0 && ' · '}<b className="font-medium">{c}</b></span>)}. </> : <>The checker could not read it ({test.unparsed}), so it always asks unless a deny rule matches. </>}
          {test.reason}
        </div>
      )}
      <Help><b className="text-content-secondary font-medium">*</b> matches anything. "git status" matches only that command; "git status *" also matches its options.</Help>

      <Section title="Network" />
      <div className="flex items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">Offline</span>
        <span className="font-mono text-[10.5px] rounded-[5px] px-[7px] py-px text-content-muted" style={{ border: HAIR2 }}>always, in this version</span>
      </div>
      <Help>Commands cannot reach the network. Package registries, chosen hosts and the public internet are not offered yet: the virtual machine engine in this version cannot allow them while keeping your Mac and local network unreachable.</Help>

      <Section title="Background jobs and terminals" />
      <div className="flex flex-wrap items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">Background jobs (dev servers, watchers)</span>
        <span className="text-xs text-content-muted">at most</span>
        <NumberField label="Most background jobs" value={s.shellMaxJobs} onSave={(n) => void save({ shellMaxJobs: n })} width="w-[56px]" disabled={!s.shellBackground} />
        <Switch label="Background jobs" checked={s.shellBackground} onChange={(v) => void save({ shellBackground: v })} />
      </div>
      <div className="flex items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">Interactive terminals (REPLs, programs that prompt){!vmProfile && <span className="text-content-muted"> · virtual machine only</span>}</span>
        <Switch label="Interactive terminals" checked={s.shellPty} onChange={(v) => void save({ shellPty: v })} />
      </div>
      <Help>Jobs stop when the chat or agent ends, after 30 minutes, or when you stop them. Opening a terminal always asks first.</Help>

      <Section title="Limits" />
      <div className="flex flex-wrap items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">Time per command (seconds)</span>
        <NumberField label="Time per command in seconds" value={Math.round(s.shellTimeoutMs / 1000)} onSave={(n) => void save({ shellTimeoutMs: n * 1000 })} />
      </div>
      <div className="flex flex-wrap items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">Memory per shell</span>
        <Seg label="Memory" value={s.shellMemoryMb === 'auto' ? 'auto' : 'set'} onChange={(v) => void save({ shellMemoryMb: v === 'auto' ? 'auto' : 2048 })} options={[{ v: 'auto', label: 'Auto' }, { v: 'set', label: 'Set' }]} />
        {s.shellMemoryMb !== 'auto' && <><NumberField label="Memory in MB" value={s.shellMemoryMb} onSave={(n) => void save({ shellMemoryMb: n })} /><span className="text-xs text-content-muted">MB</span></>}
        {s.shellMemoryMb === 'auto' && <span className="text-xs text-content-muted">1.5 GB for an agent, 2 GB for a chat</span>}
      </div>
      <div className="flex flex-wrap items-center gap-3 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary flex-1">CPUs per shell</span>
        <NumberField label="CPUs per shell" value={s.shellCpus} onSave={(n) => void save({ shellCpus: n })} width="w-[56px]" />
      </div>
      <div className="flex flex-wrap items-center gap-2 py-2.5" style={{ borderBottom: HAIR }}>
        <span className="text-[13px] text-content-primary w-full">Ask before applying when one command deletes more than</span>
        <NumberField label="Deleted files before asking" value={s.shellApplyGate.deleteFiles} onSave={(n) => void save({ shellApplyGate: { ...s.shellApplyGate, deleteFiles: n } })} width="w-[64px]" />
        <span className="text-xs text-content-muted">files or</span>
        <NumberField label="Deleted percent before asking" value={s.shellApplyGate.deletePercent} onSave={(n) => void save({ shellApplyGate: { ...s.shellApplyGate, deletePercent: n } })} width="w-[52px]" />
        <span className="text-xs text-content-muted">% of a folder, or changes more than</span>
        <NumberField label="Changed files before asking" value={s.shellApplyGate.changedFiles} onSave={(n) => void save({ shellApplyGate: { ...s.shellApplyGate, changedFiles: n } })} width="w-[64px]" />
        <span className="text-xs text-content-muted">files</span>
      </div>

      <Section title="Linux-only folders" />
      <div className="flex flex-wrap">
        {s.shellGuestOnlyPaths.map((p) => (
          <span key={p} className="mr-1.5 mb-1.5 inline-flex items-center gap-1.5 rounded px-[7px] py-0.5 font-mono text-[11.5px] text-content-secondary" style={{ border: HAIR2 }}>
            {p}
            <button aria-label={`Remove ${p}`} onClick={() => void save({ shellGuestOnlyPaths: s.shellGuestOnlyPaths.filter((x) => x !== p) })} className="text-content-muted hover:text-red-400"><X className="w-3 h-3" /></button>
          </span>
        ))}
      </div>
      <input value={guestDraft} onChange={(e) => { setGuestDraft(e.target.value); setGuestError(null) }} onKeyDown={(e) => e.key === 'Enter' && addGuest()} placeholder="Add a folder name" aria-label="Add a Linux-only folder" className={`${INPUT} mt-1 w-[260px]`} style={{ border: HAIR2 }} />
      {guestError && <p className="text-[11.5px] text-red-400 mt-1">{guestError}</p>}
      <Help>Never copied into the virtual machine or applied back (a macOS node_modules cannot run on Linux). What a command installs there stays for the rest of that chat or agent.</Help>

      {error && <p role="alert" className="text-[11.5px] text-red-400 mt-3">{error}</p>}
    </div>
  )
}
