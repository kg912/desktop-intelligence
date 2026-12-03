// specs/agent-shell-v3.md 3.4 (V7), Y15 (single chat): the FILES AND THE SHELL block appears once when the shell is
// offered and never when it is not; the rule sentences are exact; the tool descriptions cross-reference each other.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { FakeShellBackend } from '../FakeShellBackend'
import { ShellTools, BASH_TOOL, GIT_COMMIT_TOOL, fsSchemasWithShell } from '../shellTools'
import { FS_TOOLS } from '../../fs/fsToolSchemas'
import { defaultShellToolingSettings, type ShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => { for (const s of svcs.splice(0)) await s.shutdown(); if (base) rmSync(base, { recursive: true, force: true }) })

function tools(settings: Partial<ShellToolingSettings> = {}) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-routing-')))
  const app = join(base, 'app'); mkdirSync(app); writeFileSync(join(app, 'package.json'), '{}')
  const notes = join(base, 'notes'); mkdirSync(notes)
  const shell = new ShellService({ backends: { vm: new FakeShellBackend() }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 2, queueTimeoutMs: 1000, idleMs: { chat: 1000, run: 1000 } })
  svcs.push(shell)
  const t = new ShellTools({
    shell, settings: () => ({ ...defaultShellToolingSettings(), shell: true, ...settings }), ready: () => ({ ok: true }),
    grants: () => [{ path: app, access: 'write', askBeforeEdit: false }, { path: notes, access: 'write', askBeforeEdit: true }], blockedNames: () => [],
    layers: () => ({ blocked: false, trusted: false, bypassAll: false }), dialog: async () => ({ approved: false, userNote: '', alwaysAllow: false }),
    git: { preview: async () => ({ ok: false, text: '' }), commit: async () => ({ ok: false, text: '' }) },
  })
  return { t, app, notes }
}

export const RULES = [
  '- Read or search: fs_read, fs_grep, fs_list, or the shell when one command replaces several reads (rg, wc, jq, sed -n).',
  '- Change a file: fs_edit or fs_write; rename or delete one: fs_move or fs_delete. Change files with the shell only in a folder whose line says shell changes are saved, and check that the result says they were.',
  '- Run something (tests, typecheck, build, scripts, git status, git diff, git log): the shell. It works on a private copy; its output describes that copy.',
  '- A change or a commit exists only when a result says it was saved, or fs_read shows it. Never say something was committed or saved because a shell command printed it. Commit with git_commit; the shell cannot commit.',
  '- Write the file you were asked for before about two thirds of your tool rounds are gone; do not read for the whole budget.',
  '- This block replaces any earlier advice not to use the shell, or to use only code blocks for Python, inside a project folder.',
]

describe('Y15: the routing block (single chat)', () => {
  it('once, first, with the workspace map and the exact rule sentences', () => {
    const { t } = tools()
    const part = t.systemPart('c1')!
    expect(part.split('FILES AND THE SHELL').length).toBe(2)
    expect(part.split('\n').slice(0, 9)).toEqual([
      'FILES AND THE SHELL',
      'Folders you can use, and what each tool does there:',
      '/work/app: files read and edit | shell changes are saved here',
      '/work/notes: files read, edits ask you first | shell changes are saved after you approve them', // H8
      'node_modules is not in the sandbox: npm test, vitest and tsc from node_modules cannot run here; ask the user to use "Run directly on the Mac" or run them yourself',
      'network is off',
      ...RULES.slice(0, 3),
    ])
    for (const r of RULES) expect(part).toContain(r)
    expect(part).not.toContain('applied back, except git configuration')
  })

  it('Seatbelt: the run line says the shell works on the folders directly', () => {
    const { t } = tools({ shellIsolation: 'seatbelt' })
    expect(t.systemPart('c1')).toContain('- Run something (tests, typecheck, build, scripts, git status, git diff, git log): the shell. It runs on the granted folders directly.')
  })

  it('never when the shell is not offered', () => {
    expect(tools({ shell: false }).t.systemPart('c1')).toBeNull()
  })
})

describe('Y15: tool descriptions cross-reference each other', () => {
  it('bash names fs_edit, fs_write and git_commit; git_commit names bash and the file tools; the file-changing tools (H10: fs_move, fs_delete too) gain bash and git_commit only with the shell', () => {
    for (const n of ['fs_edit', 'fs_write', 'git_commit']) expect(BASH_TOOL.function.description).toContain(n)
    for (const n of ['bash', 'fs_edit', 'fs_write']) expect(GIT_COMMIT_TOOL.function.description).toContain(n)
    const withShell = fsSchemasWithShell(FS_TOOLS)
    const changing = ['fs_edit', 'fs_write', 'fs_move', 'fs_delete']
    for (const name of changing) {
      const d = withShell.find((x) => x.function.name === name)!.function.description
      expect(d).toContain('bash'); expect(d).toContain('git_commit')
    }
    // Other file tools and the shell-off list are untouched.
    expect(withShell.filter((x) => !changing.includes(x.function.name))).toEqual(FS_TOOLS.filter((x) => !changing.includes(x.function.name)))
    expect(FS_TOOLS.find((x) => x.function.name === 'fs_edit')!.function.description).not.toContain('git_commit')
  })
})
