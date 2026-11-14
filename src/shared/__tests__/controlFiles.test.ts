// Agent shell X23 (decision of 2026-11-15, progress row 484): files that tools outside the sandbox run commands from
// (git config and hooks, Claude Code project settings) are never writable by an agent, by any tool.
import { describe, it, expect } from 'vitest'
import { controlFileReason, CONTROL_FILE_REFUSAL } from '../controlFiles'

const denied = (rel: string): boolean => controlFileReason(rel.split('/')) !== null

describe('controlFileReason (segments below a granted root)', () => {
  it('refuses git config and hooks, including worktree and submodule git folders and nested repos', () => {
    for (const p of [
      '.git', '.git/config', '.git/config.worktree', '.git/hooks', '.git/hooks/pre-commit',
      '.git/modules/lib/config', '.git/modules/lib/hooks/post-checkout', '.git/modules/a/modules/b/config',
      '.git/worktrees/wt/config.worktree', '.git/worktrees/wt/hooks', 'packages/sub/.git', 'packages/sub/.git/config',
      'vendor/x/.git/hooks/pre-push', '.claude/settings.json', '.claude/settings.local.json', 'pkg/.claude/settings.json',
    ]) expect([p, denied(p)]).toEqual([p, true])
  })

  it('leaves the rest of the repository writable (commits still work)', () => {
    for (const p of [
      '.git/objects/ab/cdef', '.git/index', '.git/HEAD', '.git/refs/heads/main', '.git/COMMIT_EDITMSG', '.git/logs/HEAD',
      '.git/modules/lib/objects/x', '.gitignore', '.github/workflows/ci.yml', 'src/config', 'hooks/useChat.ts',
      '.claude/notes.md', 'settings.json', 'src/.git-keep',
    ]) expect([p, denied(p)]).toEqual([p, false])
  })

  it('matches case-insensitively (APFS is case-insensitive)', () => {
    expect(denied('.GIT/Config')).toBe(true)
    expect(denied('.Claude/Settings.json')).toBe(true)
  })

  it('names the reason in one plain, final sentence', () => {
    expect(controlFileReason(['.git', 'hooks', 'pre-commit'])).toBe(CONTROL_FILE_REFUSAL)
    expect(CONTROL_FILE_REFUSAL).toBe(
      'Agents cannot change git configuration, git hooks or Claude Code project settings (tools outside the sandbox run commands from them). Do not retry; tell the user what change is needed.'
    )
  })
})
