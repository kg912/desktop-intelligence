// The workspace map (specs/agent-shell-v3.md 3.2, V6): one line per root saying what the file tools and the shell do
// there, and capability notes. Pure over the policy and stage facts (what the copy holds), so the model does not have
// to discover by probing that shell writes are dropped or that tests cannot run. Shown in the shell prompt block and
// at the top of a scope's first result.

import { join } from 'path'
import { rawFs } from './rawFs'
import type { ShellPolicy } from './shellPolicy'

/** Per root (real path): what the shell's view of it holds. From the stage manifest, or the real folder before one. */
export type StageFacts = Record<string, { packageJson: boolean; nodeModules: boolean }>

const NO_NODE_MODULES = 'node_modules is not in the sandbox: npm test, vitest and tsc from node_modules cannot run here; ask the user to use "Run directly on the Mac" or run them yourself'

const filesLabel = (r: ShellPolicy['roots'][number]) => (r.readWhy === 'read-only-root' ? 'read only' : r.readWhy === 'ask-before-edit-root' ? 'read, edits ask you first' : 'read and edit')

function notesOf(policy: ShellPolicy, facts: StageFacts, o: { jobs: boolean }): string[] {
  const notes: string[] = []
  if (Object.values(facts).some((f) => f.packageJson && !f.nodeModules)) notes.push(NO_NODE_MODULES)
  if (policy.network.mode === 'none') notes.push('network is off')
  if (!o.jobs) notes.push('background jobs are off')
  return notes
}

/** What a multi-agent run's sidecar needs to write each step's map (v3 W10): it adds the step's write set itself. */
export function workspaceFacts(policy: ShellPolicy, facts: StageFacts, o: { jobs: boolean }): { roots: { path: string; guestPath: string; files: string }[]; notes: string[] } {
  const vm = policy.isolation === 'vm'
  return { roots: policy.roots.map((r) => ({ path: r.realPath, guestPath: vm ? r.guestPath : r.realPath, files: filesLabel(r) })), notes: notesOf(policy, facts, o) }
}

export function describeWorkspace(policy: ShellPolicy, facts: StageFacts, o: { jobs: boolean }): string[] {
  const vm = policy.isolation === 'vm'
  const lines = policy.roots.map((r) => {
    const files = filesLabel(r)
    const at = (p: string) => (vm ? r.guestPath + p.slice(r.realPath.length) : p)
    // H8: in the VM copy an ask-first folder's changes are applied after the apply dialog approves them.
    // A worker with nothing declared there keeps the copy-only line.
    const approved = r.askFirst && vm && (!r.writeSet || r.writeSet.length) ? (r.writeSet ? `limited to: ${r.writeSet.map(at).join(', ')}; ` : '') + 'changes are saved after you approve them' : null
    const shell = approved ?? (r.access !== 'write' ? (vm ? 'sandbox copy only, nothing is written back' : 'read only')
      : r.writeSet ? `limited to: ${r.writeSet.map(at).join(', ')}` : 'changes are saved here')
    return `${vm ? r.guestPath : r.realPath}: files ${files} | shell ${shell}`
  })
  return [...lines, ...notesOf(policy, facts, o)]
}

/** Facts before anything is staged: package.json from the real folder; node_modules only where the profile has it. */
export function realStageFacts(policy: ShellPolicy): StageFacts {
  const out: StageFacts = {}
  const copied = policy.isolation === 'seatbelt' || !policy.guestOnlyPaths.includes('node_modules')
  for (const r of policy.roots) out[r.realPath] = { packageJson: rawFs.existsSync(join(r.realPath, 'package.json')), nodeModules: copied && rawFs.existsSync(join(r.realPath, 'node_modules')) }
  return out
}
