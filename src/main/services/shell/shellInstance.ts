// Agent shell singletons, wired to the app (settings, sandbox, file grants, permission dialogs). Everything with logic
// lives in the modules imported here; this file only connects them. Nothing runs at import: no folder, process or VM
// exists until the shell setting is on and a command is approved (specs/agent-shell-and-parity.md section 6).

import { app } from 'electron'
import { execFileSync } from 'child_process'
import { existsSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { delimiter, dirname, join } from 'path'
import { randomBytes } from 'crypto'
import { readSettings } from '../SettingsStore'
import { sandboxService } from '../sandbox/sandboxServiceInstance'
import { getSandboxStatus } from '../sandbox/sandboxStatus'
import { mcpServerManager } from '../McpServerManager'
import { observabilityService } from '../ObservabilityService'
import { fsChangeJournal, fsJournalEvents, fsPolicyDeps, fsToolService, getFsAccessSettings } from '../fs/fsAccessInstance'
import { resolveTarget } from '../fs/pathPolicy'
import type { GitCommitService } from '../git/GitCommitService'
import type { RunCommitDeps } from '../git/runCommit'
import { revertRun } from '../fs/FsChangeJournal'
import { createApplyJournal, revertShellCall } from './shellJournal'
import { isInside } from '../fs/pathPolicy'
import { sanitizeShellToolingSettings, type ShellIsolation } from '../../../shared/agentTools'
import { ShellService } from './ShellService'
import { ShellTools } from './shellTools'
import { SeatbeltShellBackend } from './SeatbeltShellBackend'
import { VmShellBackend, vmSelfTest } from './VmShellBackend'
import { VmStatus } from './vmStatus'
import { ensureMsbHome, loadMicrosandbox } from './vmRuntime'
import { setupImage, verifyImage, type VmImageManifest } from './vmImage'
import { createRequire } from 'module'
import { promises as fsp } from 'fs'
import { createWorkerShellBridge } from './workerShellTools'
import { ShellViewStore } from './shellViewStore'
import { EventEmitter } from 'events'
import { realStageFacts, workspaceFacts } from './workspaceMap'

/** Resolved when a shell starts, never at import (nothing runs until the shell is used). */
const home = (): string => { try { return realpathSync(homedir()) } catch { return homedir() } }
const CLT = '/Library/Developer/CommandLineTools/usr/bin'

/** Toolchain for the Seatbelt profile (3.2B): PATH folders under home holding node, npm, git or python3, and their parents. */
function toolchain(): { pathDirs: string[]; readRoots: string[] } {
  const s = sanitizeShellToolingSettings(readSettings().shellTooling)
  const dirs = s.toolchainRoots === 'auto'
    ? (process.env.PATH ?? '').split(delimiter).filter((d) => d && isInside(home(), d) && ['node', 'npm', 'git', 'python3'].some((b) => existsSync(join(d, b))))
    : s.toolchainRoots.map((r) => (existsSync(join(r, 'bin')) ? join(r, 'bin') : r))
  return { pathDirs: [...new Set(dirs)], readRoots: [...new Set(dirs.map((d) => dirname(d)))] }
}

const userProcessCount = (): number => execFileSync('ps', ['-U', String(process.getuid?.() ?? 0), '-o', 'pid='], { encoding: 'utf8' }).trim().split('\n').length

const seatbelt = new SeatbeltShellBackend({
  sandbox: sandboxService,
  get home() { return home() },
  get toolchain() { return toolchain() },
  get commandLineTools() { return existsSync(CLT) ? CLT : null },
  userProcessCount,
})

const instanceId = `${process.pid}-${randomBytes(4).toString('hex')}`
const userData = () => app.getPath('userData')
const extrasRoot = () => join(userData(), 'vm-extras', 'root')
const manifestPath = () => join(userData(), 'vm-image.json')

/** The runtime ships in the build (D19: DMG only); found without loading it (asarUnpack puts msb beside the asar). */
function runtimePresent(): { ok: true } | { ok: false; reason: string } {
  try {
    const pkg = createRequire(__filename).resolve('@superradcompany/microsandbox-darwin-arm64/package.json')
    const bin = join(dirname(pkg), 'bin', 'msb')
    if (existsSync(bin) || existsSync(bin.replace('app.asar', 'app.asar.unpacked'))) return { ok: true }
  } catch { /* fall through */ }
  return { ok: false, reason: 'The virtual machine runtime is missing from this build of the app.' }
}

const msbHome = () => ensureMsbHome(home(), userData())
const sdk = async () => {
  const h = msbHome()
  if (!h.ok) throw new Error(h.reason)
  return loadMicrosandbox(h.msbHome)
}

export const vmStatus = new VmStatus({
  runtime: runtimePresent,
  msbHome,
  manifest: async () => (await fsp.readFile(manifestPath(), 'utf8').then((t) => JSON.parse(t) as VmImageManifest, () => null)),
  verify: (m) => { const h = msbHome(); return h.ok ? verifyImage(m, h.msbHome, extrasRoot()) : Promise.resolve(h) },
  selfTest: async (m) => vmSelfTest(await sdk(), m, extrasRoot(), join(userData(), 'shell-selftest')),
  setup: async (onProgress) => {
    const h = msbHome()
    if (!h.ok) throw new Error(h.reason)
    return setupImage(await sdk(), { msbHome: h.msbHome, extrasDir: join(userData(), 'vm-extras'), manifestPath: manifestPath(), onProgress })
  },
}, { imageSetUp: () => existsSync(manifestPath()) })

const vm = new VmShellBackend({
  sdk,
  image: async () => {
    const m = vmStatus.image()
    if (!m) throw new Error(vmStatus.ready().ok ? 'The virtual machine image is not verified.' : (vmStatus.ready() as { reason: string }).reason)
    return { manifest: m, extrasRoot: extrasRoot() }
  },
  instanceId,
  used: () => existsSync(join(userData(), 'vm', 'db')),
})

export const shellService = new ShellService({
  // Each profile has its own backend; ShellService never substitutes one for the other (D2).
  backends: { vm, seatbelt },
  shellRoot: join(app.getPath('userData'), 'shell'),
  instanceId,
  maxLive: 6,
  queueTimeoutMs: 60_000,
  idleMs: { chat: 15 * 60_000, run: 120_000 },
  trace: (e) => observabilityService.emitShellEvent(e),
})

function ready(isolation: ShellIsolation): { ok: true } | { ok: false; reason: string } {
  if (isolation === 'vm') return vmStatus.ready()
  const st = getSandboxStatus()
  return st.ready ? { ok: true } : { ok: false, reason: st.errors[0] ?? 'The sandbox is not ready.' }
}

/** v3 3.5: loaded on the first commit only, so with the shell off nothing of it is loaded (section 6). */
let gitCommitService: Promise<GitCommitService> | null = null
const gitService = (): Promise<GitCommitService> => (gitCommitService ??= import('../git/GitCommitService').then(({ GitCommitService }) => new GitCommitService({
  resolve: (p) => resolveTarget(p, fsPolicyDeps),
  hooksDir: join(userData(), 'git-empty-hooks'),
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homedir(), LANG: process.env.LANG ?? 'en_US.UTF-8' },
})))

export const shellTools = new ShellTools({
  shell: shellService,
  settings: () => sanitizeShellToolingSettings(readSettings().shellTooling),
  ready,
  grants: (chatId) => fsToolService.effectiveGrants(chatId),
  blockedNames: () => getFsAccessSettings().blockedNames,
  layers: (agent) => mcpServerManager.shellLayers(agent),
  dialog: (d) => mcpServerManager.shellDialog(d),
  trace: (e) => observabilityService.emitShellEvent(e),
  git: { preview: async (i) => (await gitService()).preview(i), commit: async (i) => (await gitService()).commit(i) },
  // What this chat changed: saved shell changes (the "commands" journal) and fs_edit / fs_write writes.
  committable: (chatId) => [...new Set([...shellChatChanges(chatId).map((c) => c.path), ...fsToolService.writtenPaths(chatId)])],
  journal: (scope, callId) =>
    'runId' in scope
      ? createApplyJournal({ journal: fsChangeJournal, chatId: scope.chatId, runId: scope.runId, agentId: scope.agentId, callId })
      : createApplyJournal({ journal: fsChangeJournal, chatId: scope.chatId, runId: SINGLE_CHAT_JOURNAL, agentId: 'chat', callId }),
})

/** Single-chat shell changes live under this journal run id ("Changes made by commands", 3.6). */
export const SINGLE_CHAT_JOURNAL = 'commands'

/** "Undo this command" (user-initiated, never a model tool): through path policy and the sandboxed restore op. */
export async function revertShellCommand(chatId: string, runId: string, callId: string) {
  const r = await revertShellCall(fsChangeJournal, chatId, runId, callId, (path, content, expected, unchanged) => fsToolService.restore(chatId, path, content, expected, unchanged))
  fsJournalEvents.emit('changed', runId)
  return r
}

/** "Changes made by commands" in a single chat: the journal is keyed by chat and run, so this never mixes chats. */
export const shellChatChanges = (chatId: string) => fsChangeJournal.changes(chatId, SINGLE_CHAT_JOURNAL)

/** "Undo all" / a file's Undo in that panel (user-initiated, through the sandboxed restore op). */
export async function revertShellChat(chatId: string, paths?: string[]) {
  const r = await revertRun(fsChangeJournal, chatId, SINGLE_CHAT_JOURNAL, (path, content, expected, unchanged) => fsToolService.restore(chatId, path, content, expected, unchanged), paths)
  fsJournalEvents.emit('changed', SINGLE_CHAT_JOURNAL)
  return r
}

/** v3 3.8: what the run's changes panel commits through (the same GitCommitService as git_commit). */
export const runCommitDeps = (chatId: string, runId: string): RunCommitDeps => ({
  journal: () => fsChangeJournal.changes(chatId, runId),
  views: () => shellViews.list(chatId, runId),
  git: { preview: async (i) => (await gitService()).preview(i), commit: async (i) => (await gitService()).commit(i) },
})

/** v3 V13: worker shell views, kept per run beside the scope folders and sent to the renderer as calls finish. */
export const shellViews = new ShellViewStore(join(app.getPath('userData'), 'shell', 'views'))
export const shellViewEvents = new EventEmitter()

const bridge = createWorkerShellBridge({
  tools: shellTools,
  authorize: (ctx) => mcpServerManager.authorizeWorkerExec(ctx),
  onView: (ctx, view) => {
    shellViews.append(ctx.chatId, ctx.runId, ctx.agentId, view).catch((e) => console.warn('[Shell] view store write failed:', e))
    shellViewEvents.emit('view', { chatId: ctx.chatId, runId: ctx.runId, agentId: ctx.agentId, callId: view.callId, view })
  },
})

/** CoordinatorDeps.shell. */
export const multiAgentShell = {
  schemas: bridge.schemas,
  call: bridge.call,
  context: (chatId: string) => {
    const s = sanitizeShellToolingSettings(readSettings().shellTooling)
    // v3 W10: the map's per-root facts for the run's chat (the sidecar adds each step's write set).
    const policy = shellTools.policyFor({ chatId }, s.shellIsolation)
    return { network: s.shellNetwork, isolation: s.shellIsolation, approval: { mode: s.shellApproval }, jobs: s.shellBackground, pty: s.shellPty, networkEscalation: s.shellNetworkEscalation, workspace: workspaceFacts(policy, realStageFacts(policy), { jobs: s.shellBackground }) }
  },
  endAgent: (runId: string, agentId: string) => shellService.endScope(`run:${runId}:agent:${agentId}`),
  endRun: async (runId: string) => {
    await shellService.endRun(runId)
    shellTools.forgetRun(runId)
  },
}

/**
 * Launch: check the VM in the background only when the shell is on with the VM profile and an image was set up, so
 * with the shell off nothing of the engine is loaded (section 6).
 */
export async function checkVmAtLaunch(): Promise<void> {
  const s = sanitizeShellToolingSettings(readSettings().shellTooling)
  if (!s.shell || s.shellIsolation !== 'vm' || !existsSync(manifestPath())) return
  await vmStatus.check().catch((e) => console.warn('[Shell] VM check failed:', e))
}
