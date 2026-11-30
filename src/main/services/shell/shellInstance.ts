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
import { fsChangeJournal, fsJournalEvents, fsToolService, getFsAccessSettings } from '../fs/fsAccessInstance'
import { createApplyJournal, revertShellCall } from './shellJournal'
import { isInside } from '../fs/pathPolicy'
import { sanitizeShellToolingSettings, type ShellIsolation } from '../../../shared/agentTools'
import { ShellService } from './ShellService'
import { ShellTools } from './shellTools'
import { SeatbeltShellBackend } from './SeatbeltShellBackend'
import { createWorkerShellBridge } from './workerShellTools'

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

export const shellService = new ShellService({
  // The VM backend (VmShellBackend) waits on the user's Phase 0b decisions (state file U15); until then the default
  // profile reports not ready and no shell tool is offered. Seatbelt is never used in its place (D2).
  backends: { seatbelt },
  shellRoot: join(app.getPath('userData'), 'shell'),
  instanceId: `${process.pid}-${randomBytes(4).toString('hex')}`,
  maxLive: 6,
  queueTimeoutMs: 60_000,
  idleMs: { chat: 15 * 60_000, run: 120_000 },
  trace: (e) => observabilityService.emitShellEvent(e),
})

function ready(isolation: ShellIsolation): { ok: true } | { ok: false; reason: string } {
  if (isolation === 'vm') return { ok: false, reason: 'The virtual machine is not set up yet in this version of the app.' }
  const st = getSandboxStatus()
  return st.ready ? { ok: true } : { ok: false, reason: st.errors[0] ?? 'The sandbox is not ready.' }
}

export const shellTools = new ShellTools({
  shell: shellService,
  settings: () => sanitizeShellToolingSettings(readSettings().shellTooling),
  ready,
  grants: (chatId) => fsToolService.effectiveGrants(chatId),
  blockedNames: () => getFsAccessSettings().blockedNames,
  layers: (agent) => mcpServerManager.shellLayers(agent),
  dialog: (d) => mcpServerManager.shellDialog(d),
  trace: (e) => observabilityService.emitShellEvent(e),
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

const bridge = createWorkerShellBridge({ tools: shellTools, authorize: (ctx) => mcpServerManager.authorizeWorkerExec(ctx) })

/** CoordinatorDeps.shell. */
export const multiAgentShell = {
  schemas: bridge.schemas,
  call: bridge.call,
  context: () => {
    const s = sanitizeShellToolingSettings(readSettings().shellTooling)
    // ponytail: jobs and terminals are reported off until U18 and U19 ship their tools.
    return { network: s.shellNetwork, isolation: s.shellIsolation, approval: { mode: s.shellApproval }, jobs: false, pty: false, networkEscalation: s.shellNetworkEscalation }
  },
  endAgent: (runId: string, agentId: string) => shellService.endScope(`run:${runId}:agent:${agentId}`),
  endRun: async (runId: string) => {
    await shellService.endRun(runId)
    shellTools.forgetRun(runId)
  },
}
