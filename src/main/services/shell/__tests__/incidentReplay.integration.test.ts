// specs/agent-shell-v3.md Y18: the 2026-12-01 incident replayed, scripted, on both surfaces (single chat through
// ShellTools, a worker through the bridge and the run panel's commit) and both profiles (the real VM with DI_VM=1, the
// real Seatbelt sandbox on macOS). Steps: a read; a shell write to a not-applied root (an "Ask before edits" folder);
// `git commit` in the shell; then the real commit through the host (git_commit approved / the run panel's Commit…),
// after which the host HEAD moved and the final message can read it.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync, execSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: (name: string) => (name === 'userData' ? '/tmp/di-replay-userdata' : '/tmp') } }))

import { ShellService } from '../ShellService'
import { ShellTools, type ShellDialog } from '../shellTools'
import { createWorkerShellBridge } from '../workerShellTools'
import { VmShellBackend } from '../VmShellBackend'
import { SeatbeltShellBackend } from '../SeatbeltShellBackend'
import { loadMicrosandbox } from '../vmRuntime'
import { setupImage, verifyImage, type VmImageManifest } from '../vmImage'
import { SrtBackend } from '../../sandbox/SrtBackend'
import { MicrosandboxBackend } from '../../sandbox/MicrosandboxBackend'
import { SandboxService } from '../../SandboxService'
import { GitCommitService } from '../../git/GitCommitService'
import { runCommit } from '../../git/runCommit'
import { resolveTarget, realFsDeps } from '../../fs/pathPolicy'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'
import type { ShellBackend } from '../ShellBackend'

const MAC = process.platform === 'darwin' && (() => { try { execSync('which sandbox-exec git', { stdio: 'ignore' }); return true } catch { return false } })()
const VM_ON = process.env.DI_VM === '1' && MAC && process.arch === 'arm64'
const HOME_REAL = realpathSync(homedir())

for (const profile of ['vm', 'seatbelt'] as const) {
  describe.skipIf(profile === 'vm' ? !VM_ON : !MAC)(`Y18 incident replay (${profile})`, () => {
    let base = '', ghome = ''
    let svc: ShellService
    let srt: SrtBackend | null = null
    const repo = () => join(base, 'repo')
    const git = (...a: string[]) => execFileSync('git', ['-C', repo(), ...a], { encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: ghome, GIT_CONFIG_NOSYSTEM: '1' } }).trim()

    beforeAll(async () => {
      // Seatbelt denies reads of /Users except the grants; the folders live under the home folder so that applies.
      base = realpathSync(mkdtempSync(join(profile === 'seatbelt' ? HOME_REAL : '/tmp', '.di-replay-')))
      ghome = join(base, 'ghome'); mkdirSync(ghome)
      writeFileSync(join(ghome, '.gitconfig'), '[user]\n\tname = The User\n\temail = user@example.com\n')
      mkdirSync(repo())
      writeFileSync(join(repo(), 'progress.md'), 'p'.repeat(1024 * 1024))
      writeFileSync(join(repo(), 'CLAUDE.md'), 'old\n')
      git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'one')
      let backend: ShellBackend
      if (profile === 'vm') {
        const HOME = '/tmp/di-vm-test-home', DATA = '/tmp/di-vm-test-data'
        mkdirSync(HOME, { recursive: true }); mkdirSync(DATA, { recursive: true })
        const sdk = await loadMicrosandbox(HOME)
        const mp = join(DATA, 'image.json')
        let manifest: VmImageManifest = existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: mp })
        if (!(await verifyImage(manifest, HOME, join(DATA, 'extras', 'root'))).ok) manifest = await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: mp })
        backend = new VmShellBackend({ sdk: async () => sdk, image: async () => ({ manifest, extrasRoot: join(DATA, 'extras', 'root') }), instanceId: `${process.pid}-replay` })
      } else {
        srt = new SrtBackend()
        backend = new SeatbeltShellBackend({
          sandbox: new SandboxService(srt, new MicrosandboxBackend()), home: HOME_REAL, toolchain: { pathDirs: [], readRoots: [] },
          commandLineTools: existsSync('/Library/Developer/CommandLineTools/usr/bin') ? '/Library/Developer/CommandLineTools/usr/bin' : null,
          userProcessCount: () => execFileSync('ps', ['-U', String(process.getuid!()), '-o', 'pid='], { encoding: 'utf8' }).trim().split('\n').length,
        })
      }
      svc = new ShellService({ backends: { [profile]: backend }, shellRoot: join(base, 'shell'), instanceId: `${process.pid}-replay`, maxLive: 4, queueTimeoutMs: 60_000, idleMs: { chat: 600_000, run: 600_000 } })
    }, 600_000)
    afterAll(async () => { await svc?.shutdown(); await srt?.shutdown(); if (base) rmSync(base, { recursive: true, force: true }) })

    const commitService = () => {
      const deps = realFsDeps({ homedir: HOME_REAL, userDataDir: join(base, 'ud'), credentialEntries: [] })
      return new GitCommitService({ resolve: (p) => resolveTarget(p, deps), hooksDir: join(base, 'hooks'), env: { PATH: process.env.PATH!, HOME: ghome } })
    }
    const tools = (dialogs: ShellDialog[], committable: () => string[]) => {
      const gitSvc = commitService()
      return new ShellTools({
        shell: svc, settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellIsolation: profile, shellApproval: 'ask' }), ready: () => ({ ok: true }),
        // The incident's folder: write access with "Ask before edits" on.
        grants: () => [{ path: repo(), access: 'write', askBeforeEdit: true }], blockedNames: () => ['.env'],
        layers: () => ({ blocked: false, trusted: false, bypassAll: false }),
        dialog: async (d) => { dialogs.push(d); return { approved: true, userNote: '', alwaysAllow: false } },
        git: { preview: (i) => gitSvc.preview(i), commit: (i) => gitSvc.commit(i) }, committable,
      })
    }

    it('single chat: read; the write to the ask-first folder is not saved and says so; git commit is refused; git_commit moves the host HEAD', async () => {
      const dialogs: ShellDialog[] = []
      const t = tools(dialogs, () => [join(repo(), 'CLAUDE.md')])
      const chat = { chatId: `replay-${profile}` }
      const read = await t.call('bash', { command: 'wc -c progress.md', description: 'Size' }, chat)
      expect(read.text).toMatch(/1048576 progress\.md/)
      const write = await t.call('bash', { command: 'echo x >> progress.md', description: 'Append' }, chat)
      if (profile === 'vm') {
        expect(write.text.split('\n')[0]).toBe(`[Nothing was written to your folder: ${repo()} is one you edit with fs_edit, which asks you first. 1 file changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]`)
      } else {
        // Seatbelt writes the real folder directly; the kernel refuses this root, so the command itself fails (no false success).
        expect(write.text).toMatch(/^exit [1-9]\d* in /m)
        expect(write.text).toMatch(/Operation not permitted/)
      }
      expect(readFileSync(join(repo(), 'progress.md'), 'utf8').endsWith('x\n')).toBe(false)
      const head = git('rev-parse', 'HEAD')
      const commitInShell = await t.call('bash', { command: 'git add -A && git commit -m "docs: rewrite"', description: 'Commit' }, chat)
      expect(commitInShell.text).toBe('Nothing ran: "git add -A" and "git commit -m docs: rewrite" are refused. git add is not run in the sandbox: it would not reach your repository. Use the git_commit tool. Do not retry this command.') // R11
      expect(git('rev-parse', 'HEAD')).toBe(head)
      // The real change (what fs_write does), then the host commit the user approves.
      writeFileSync(join(repo(), 'CLAUDE.md'), 'rewritten\n')
      const c = await t.call('git_commit', { paths: [join(repo(), 'CLAUDE.md')], message: 'docs: rewrite CLAUDE.md' }, chat)
      const now = git('rev-parse', 'HEAD')
      expect(now).not.toBe(head)
      expect(c.text.split('\n').at(-1)).toBe(`HEAD is now ${now}.`)
      expect(dialogs.filter((d) => d.kind === 'git').length).toBe(1)
      expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('CLAUDE.md')
    }, 300_000)

    it('worker: the same up to the refusal (tool errors, not denials), then the run panel commits the run\'s journal paths', async () => {
      const t = tools([], () => [])
      const bridge = createWorkerShellBridge({ tools: t, authorize: () => ({ trusted: true }) })
      const ctx = { chatId: `replay-${profile}-w`, runId: 'r1', agentId: '1.1', role: 'Editor', model: 'm', requirePermissions: false, hitlTimeoutMs: 60_000, writes: [repo()] }
      const write = await bridge.call('bash', { command: 'echo x >> progress.md', description: 'Append' }, ctx)
      if (profile === 'vm') expect(write.text.split('\n')[0]).toMatch(/^\[Nothing was written to your folder: .* is one you edit with fs_edit/)
      else expect(write.text).toMatch(/Operation not permitted/)
      expect(write.approved).toBe(true)
      const head = git('rev-parse', 'HEAD')
      const c = await bridge.call('bash', { command: 'git commit -am "x"', description: 'Commit' }, ctx)
      expect(c).toEqual({ approved: true, isError: true, text: "git commit is not run in the sandbox: it would not reach your repository. The user commits from the run's changes panel. Do not retry this command." })
      writeFileSync(join(repo(), 'CLAUDE.md'), 'worker rewrite\n')
      const gitSvc = commitService()
      const r = await runCommit({ journal: () => [{ path: join(repo(), 'CLAUDE.md'), agents: ['1.1'], reverted: false }], views: async () => [], git: gitSvc }, 'docs: from the run')
      expect(r.ok).toBe(true)
      expect(git('rev-parse', 'HEAD')).not.toBe(head)
      expect(git('log', '-1', '--format=%s')).toBe('docs: from the run')
    }, 300_000)
  })
}
