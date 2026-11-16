// Built-in file access singletons, wired to the app (settings, sandbox,
// permission dialogs, observability). Everything with logic lives in the
// modules imported here; this file only connects them.

import { app } from 'electron'
import { homedir } from 'os'
import { readSettings, writeSettings } from '../SettingsStore'
import { BASELINE_DENY_READ } from '../sandbox/BASELINE_DENY_READ'
import { sandboxService } from '../sandbox/sandboxServiceInstance'
import { getSandboxStatus } from '../sandbox/sandboxStatus'
import { mcpServerManager } from '../McpServerManager'
import { observabilityService } from '../ObservabilityService'
import { sanitizeFsAccessSettings, type FsAccessLevel, type FsAccessSettings } from '../../../shared/fsAccess'
import { realFsDeps, resolveTarget, resolveWriteSet } from './pathPolicy'
import { FsGrantStore } from './FsGrantStore'
import { FsReadLedger } from './FsReadLedger'
import { FsAccessBroker } from './FsAccessBroker'
import { FsToolService } from './FsToolService'
import { createWorkerFsBridge, getWorkerFsToolSchemas } from './workerFsTools'
import { ExfilGuard } from './ExfilGuard'
import { FsChangeJournal, revertRun, filesChangedBlock } from './FsChangeJournal'
import { ProjectContextService, type ProjectContextFile } from './ProjectContextService'
import { statSync } from 'fs'
import { EventEmitter } from 'events'
import { join } from 'path'
import type { FsRevertResult } from '../../../shared/fsAccess'

export const fsGrantStore = new FsGrantStore()
export const fsReadLedger = new FsReadLedger()
export const fsPolicyDeps = realFsDeps({ homedir: homedir(), userDataDir: app.getPath('userData'), credentialEntries: BASELINE_DENY_READ })

export function getFsAccessSettings(): FsAccessSettings {
  return sanitizeFsAccessSettings(readSettings().fsAccess)
}

export function saveFsAccessSettings(next: FsAccessSettings): void {
  writeSettings({ fsAccess: sanitizeFsAccessSettings(next) })
}

let fsToolServiceRef: FsToolService | null = null

export const fsAccessBroker = new FsAccessBroker({
  policyDeps: fsPolicyDeps,
  grants: fsGrantStore,
  effectiveGrants: (chatId) => fsToolServiceRef?.effectiveGrants(chatId) ?? [],
  blockedNames: () => getFsAccessSettings().blockedNames,
  addPersistentRoot: (path: string, access: FsAccessLevel) => {
    const cur = getFsAccessSettings()
    saveFsAccessSettings({ ...cur, roots: [...cur.roots, { path, access, askBeforeEdit: true, addedAt: Date.now() }] })
  },
  observe: (t) => observabilityService.emitFsAccess(t),
})

/** The change journal for multi-agent edits (spec 3.9); runs older than 14 days are purged at start. */
export const fsChangeJournal = new FsChangeJournal(join(app.getPath('userData'), 'fs-journal'))
try {
  fsChangeJournal.purge()
} catch (err) {
  console.warn('[fs-journal] purge failed:', err)
}
/** 'changed' (runId): the renderer's Files changed panel refreshes (FS_RUN_CHANGED). */
export const fsJournalEvents = new EventEmitter()

export const fsToolService = new FsToolService({
  spawn: (spec) => sandboxService.spawnPersistent(spec),
  sandboxReady: () => getSandboxStatus().ready,
  getSettings: getFsAccessSettings,
  grants: fsGrantStore,
  ledger: fsReadLedger,
  policyDeps: fsPolicyDeps,
  userDataDir: app.getPath('userData'),
  requestEditApproval: (chatId, toolName, args, actor) =>
    actor
      ? mcpServerManager.requestFsEditPermission(toolName, args, { chatId, runId: actor.runId, agentId: actor.agentId, role: actor.role, model: actor.model, requirePermissions: true, hitlTimeoutMs: actor.hitlTimeoutMs })
      : mcpServerManager.requestBuiltinPermission('fs', toolName, args, chatId),
  broker: fsAccessBroker,
  onFileResult: (chatId, toolName, actor) => exfilGuard.noteFileResult(chatId, toolName, actor),
  journal: fsChangeJournal,
  onJournal: (runId) => fsJournalEvents.emit('changed', runId),
  exfilGate: (scope, toolName, args) => exfilGuard.gate(scope, toolName, args),
})
fsToolServiceRef = fsToolService

/** The exfiltration guard (docs/exfiltration-guard.md): settings read live, so a change applies from the next call (R8). */
export const exfilGuard = new ExfilGuard({
  settings: () => {
    const s = getFsAccessSettings()
    return { exfiltrationGuard: s.exfiltrationGuard, localOnlyTools: s.localOnlyTools }
  },
  bypassAll: () => mcpServerManager.isBypassAll(),
  remoteServers: () => mcpServerManager.remoteServerNames(),
  ask: (req) => mcpServerManager.requestExfilPermission(req),
  grantOnce: (chatId, toolName) => mcpServerManager.grantOnce(chatId, toolName),
})

/** Project instructions (specs/agent-parity-part-2.md 3.2), read as this chat through the policy check and the worker. */
export const projectContextService = new ProjectContextService({
  resolve: (p) => resolveTarget(p, fsPolicyDeps),
  stat: (real) => {
    const st = statSync(real, { throwIfNoEntry: false })
    return st ? { mtimeMs: st.mtimeMs, size: st.size } : null
  },
  read: async (real, chatId, maxChars) => (await fsToolService.run('read', { path: real, limit: 5000 }, { chatId, maxChars })).text,
})

/** CLAUDE.md, else AGENTS.md, of each of the chat's granted roots; none while file access is off or the sandbox is down. */
export function projectContextFiles(chatId: string): Promise<ProjectContextFile[]> {
  if (!fsToolService.isAvailable()) return Promise.resolve([])
  return projectContextService.load(chatId, fsToolService.effectiveGrants(chatId).map((g) => g.path))
}

const workerFs = createWorkerFsBridge({ service: fsToolService, authorize: (ctx) => mcpServerManager.authorizeWorkerFs(ctx) })

/** MultiAgentRunCoordinator's `fs` dependency (multi-agent file access spec 3.1–3.4). */
export const multiAgentFs = {
  available: () => fsToolService.isAvailable(),
  context: (chatId: string) => ({ roots: fsToolService.effectiveGrants(chatId).map((g) => ({ path: g.path, access: g.access })) }),
  schemas: getWorkerFsToolSchemas,
  call: workerFs.call,
  cancelRun: (runId: string) => fsToolService.cancelRun(runId),
  forgetRun: (chatId: string, runId: string) => {
    fsToolService.forgetRun(chatId, runId)
    exfilGuard.forgetRun(runId)
  },
  exfilGate: (scope: Parameters<ExfilGuard['gate']>[0], toolName: string, args: Record<string, unknown>) => exfilGuard.gate(scope, toolName, args),
  taintRun: (runId: string) => exfilGuard.taintRun(runId),
  changedFilesBlock: (chatId: string, runId: string) => filesChangedBlock(fsChangeJournal.changes(chatId, runId)),
  forgetAgent: (chatId: string, runId: string, agentId: string) => fsToolService.forgetAgent(chatId, runId, agentId),
  resolveWrites: (entries: string[]) => resolveWriteSet(entries, fsPolicyDeps),
  projectContext: (chatId: string) => projectContextFiles(chatId),
}

/** FS_RUN_CHANGES: the journal's rows for a run (any chat). */
export function runChanges(runId: string) {
  const chatId = fsChangeJournal.findChat(runId)
  return chatId ? fsChangeJournal.changes(chatId, runId) : []
}

/** FS_REVERT_RUN: user-initiated, through the sandboxed worker's restore op (never a model tool). */
export async function revertFsRun(runId: string, paths?: string[]): Promise<FsRevertResult> {
  const chatId = fsChangeJournal.findChat(runId)
  if (!chatId) return { reverted: [], skipped: [] }
  const result = await revertRun(fsChangeJournal, chatId, runId, (path, content, expected, unchanged) => fsToolService.restore(chatId, path, content, expected, unchanged), paths)
  fsJournalEvents.emit('changed', runId)
  return result
}

/** A deleted chat loses its grants, denials, ledger and pending requests. */
export function forgetFsChat(chatId: string): void {
  fsAccessBroker.cancelChat(chatId)
  fsGrantStore.clearChat(chatId)
  fsReadLedger.clearChat(chatId)
  fsReadLedger.clearScopePrefix(`${chatId}\x00`) // its multi-agent runs' agents
  exfilGuard.forgetChat(chatId)
  fsChangeJournal.forgetChat(chatId)
}
