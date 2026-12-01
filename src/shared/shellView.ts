// The structured view of one shell call (specs/agent-shell-v3.md 3.1, 3.7, V13), shared by main and the renderer:
// what reached the user's folder per path, and what a worker's shell block shows. Pure types; no Node imports.

export type PolicyWhy = 'read-only-root' | 'ask-before-edit-root' | 'outside-write-set' | 'guest-only' | 'git'
export type PathOutcome =
  | { path: string; outcome: 'saved'; kind: 'created' | 'modified' | 'deleted' }
  | { path: string; outcome: 'policy'; why: PolicyWhy }
  | { path: string; outcome: 'refused'; why: string }
  | { path: string; outcome: 'failed'; why: string }
  | { path: string; outcome: 'declined'; why: 'gate-denied' | 'gate-declined' }
/** Per root: saved (VM, applied back), none (never applied), direct (Seatbelt writes the real folder). */
export type ReachedDisk = { root: string; mode: 'saved' | 'none' | 'direct'; paths: PathOutcome[] }[]

export interface ShellCallView {
  callId: string
  toolName: string
  command: string
  description: string
  isolation: 'vm' | 'seatbelt'
  exitCode: number | null
  durationMs: number
  startedAt: number
  /** The result text the model got (banner, notes, status line, output, bracket lines), capped. */
  text: string
  reachedDisk: ReachedDisk
  isError?: boolean
}
