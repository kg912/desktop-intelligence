// Control files: files that tools OUTSIDE the sandbox read commands from — git config (core.fsmonitor, core.pager,
// filters) and hooks, and Claude Code project settings (project hooks). An agent writing one could run code
// unsandboxed the next time the user or their editor touches the folder (progress row 484, spike c13). No agent tool
// may write them: the file tools check here (pathPolicy.checkAccess) and the shell's sandbox spec denies the same set
// (shellPolicy). Pure; no Node imports, so the worker and the renderer can use it.

export const CONTROL_FILE_REFUSAL =
  'Agents cannot change git configuration, git hooks or Claude Code project settings (tools outside the sandbox run commands from them). Do not retry; tell the user what change is needed.'

const GIT_CONTROL = new Set(['config', 'config.worktree', 'hooks'])

/** `segments`: the path below a granted root, split on "/". Returns the refusal, or null when the path may be written. */
export function controlFileReason(segments: readonly string[]): string | null {
  const s = segments.filter(Boolean).map((x) => x.toLowerCase())
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '.claude' && (s[i + 1] === 'settings.json' || s[i + 1] === 'settings.local.json') && i + 2 === s.length) return CONTROL_FILE_REFUSAL
    if (s[i] !== '.git') continue
    // The .git entry itself (folder or gitdir file): never created, replaced or renamed.
    if (i + 1 === s.length) return CONTROL_FILE_REFUSAL
    // Walk .git[/modules/<name>]*[/worktrees/<name>] to the git folder that owns the next segment.
    let j = i + 1
    for (;;) {
      if (s[j] === 'modules' && j + 2 < s.length) j += 2
      else if (s[j] === 'worktrees' && j + 2 < s.length) j += 2
      else break
    }
    if (GIT_CONTROL.has(s[j])) return CONTROL_FILE_REFUSAL
  }
  return null
}
