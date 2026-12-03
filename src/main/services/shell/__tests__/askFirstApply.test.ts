// H8 and H9 (specs/agent-harness-reliability.md 5.7; mockup card 5): shell changes in an "edits ask first" folder go
// through the apply dialog (approve writes them, journaled; decline resets them in the copy; bypass-all or a trusted
// agent applies without asking), and while a copy differs from the real folder every result starts with the drift
// line. Real temporary folders; FakeShellBackend is the guest.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { ShellService } from '../ShellService'
import { ShellTools } from '../shellTools'
import { FakeShellBackend, type FakeResponder } from '../FakeShellBackend'
import { buildShellPolicy } from '../shellPolicy'
import type { GateSummary } from '../applyGate'
import { defaultShellToolingSettings } from '../../../../shared/agentTools'

let base = ''
const svcs: ShellService[] = []
afterEach(async () => {
  for (const s of svcs.splice(0)) await s.shutdown()
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
const touch = (p: string) => utimesSync(p, new Date(Date.now() + 5000), new Date(Date.now() + 5000))

/** `mv` renames in the named root's copy; `edit` rewrites README.md there; `build` writes node_modules and .git/index. */
const guest = (root: string): FakeResponder => (cmd, ctx) => {
  const host = (rel: string) => join(ctx.mounts.find((m) => m.guestPath === `/work/${root}`)!.hostPath, rel)
  if (cmd === 'mv') { renameSync(host('app_images/sanbox.png'), host('app_images/sandbox.png')); touch(host('app_images/sandbox.png')); return { output: '' } }
  if (cmd === 'edit') { writeFileSync(host('README.md'), '# new\n'); touch(host('README.md')); return { output: '' } }
  if (cmd === 'build') {
    mkdirSync(host('node_modules/x'), { recursive: true }); writeFileSync(host('node_modules/x/i.js'), '1')
    return { output: '' }
  }
  return undefined
}

function world(root: 'notes' | 'docs', responder = guest(root)) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-askfirst-')))
  const notes = join(base, 'notes'), docs = join(base, 'docs')
  for (const d of [notes, docs]) {
    mkdirSync(join(d, 'app_images'), { recursive: true })
    writeFileSync(join(d, 'app_images', 'sanbox.png'), PNG)
    writeFileSync(join(d, 'README.md'), '# old\n')
    // Padding: one delete stays under the 5 % mass-delete threshold, which is asked first and never bypassed.
    for (let i = 0; i < 40; i++) writeFileSync(join(d, `pad${i}.txt`), 'p')
  }
  const svc = new ShellService({ backends: { vm: new FakeShellBackend({ responder }), seatbelt: new FakeShellBackend() }, shellRoot: join(base, 'shell'), instanceId: 't', maxLive: 4, queueTimeoutMs: 1000, idleMs: { chat: 60_000, run: 60_000 } })
  svcs.push(svc)
  const grants = [{ path: notes, access: 'write' as const, askBeforeEdit: true }, { path: docs, access: 'read' as const, askBeforeEdit: true }]
  const policy = (worker?: string[]) => buildShellPolicy({
    scope: worker ? 'run:r1:agent:a1' : 'chat:c1', isolation: 'vm', scratch: svc.scratchFor(worker ? 'run:r1:agent:a1' : 'chat:c1'),
    grants, ...(worker ? { writeSet: worker } : {}), blockedNames: ['.env'], network: 'none', customHosts: [], approval: 'ask',
  })
  return { svc, notes, docs, policy, grants }
}

describe('H8: ask-first folders', () => {
  it('the dialog lists the rename; Apply writes it to the real folder, journaled', async () => {
    const w = world('notes')
    const asked: GateSummary[] = []
    const journaled: string[] = []
    const r = await w.svc.run(w.policy(), 'mv', {
      askGate: async (s) => { asked.push(s); return true },
      journal: { before: async (items) => { journaled.push(...items.map((i) => `${i.kind} ${i.path}`)); return { ok: true } }, after: () => {} },
    })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ root: w.notes, why: 'ask-first', rows: [{ op: 'rename', path: 'app_images/sanbox.png', to: 'app_images/sandbox.png' }] })
    expect(existsSync(join(w.notes, 'app_images', 'sandbox.png'))).toBe(true)
    expect(existsSync(join(w.notes, 'app_images', 'sanbox.png'))).toBe(false)
    expect(journaled.sort()).toEqual(['created app_images/sandbox.png', 'deleted app_images/sanbox.png'])
    expect(r.reachedDisk.find((x) => x.root === w.notes)!.paths.map((p) => p.outcome)).toEqual(['saved', 'saved'])
    expect(r.isError).toBeUndefined()
  })

  it('Decline leaves the real folder untouched and resets the copy; the result says so as an error', async () => {
    const w = world('notes')
    const r = await w.svc.run(w.policy(), 'mv', { askGate: async () => false })
    expect(existsSync(join(w.notes, 'app_images', 'sanbox.png'))).toBe(true)
    expect(r.isError).toBe(true)
    expect(r.text.split('\n')[0]).toMatch(/^\[2 changes were NOT saved to your folder: .*you declined these changes/)
    // The copy was reset: the next command sees no change and no drift.
    const next = await w.svc.run(w.policy(), 'true', { askGate: async () => false })
    expect(next.text.startsWith('[')).toBe(false)
  })

  it('in a small folder the mass-delete dialog (never bypassed) also lists the rows', async () => {
    const w = world('notes')
    for (let i = 0; i < 40; i++) rmSync(join(w.notes, `pad${i}.txt`))
    const asked: GateSummary[] = []
    await w.svc.run(w.policy(), 'mv', { askGate: async (s) => { asked.push(s); return false } })
    expect(asked).toMatchObject([{ why: 'deletes', rows: [{ op: 'rename', path: 'app_images/sanbox.png', to: 'app_images/sandbox.png' }] }])
  })

  it('an edit is listed as an edit; with no dialog available nothing is applied', async () => {
    const w = world('notes')
    const r = await w.svc.run(w.policy(), 'edit', {})
    expect(readFileSync(join(w.notes, 'README.md'), 'utf8')).toBe('# old\n')
    expect(r.reachedDisk.find((x) => x.root === w.notes)!.paths).toEqual([{ path: 'README.md', outcome: 'declined', why: 'gate-declined' }])
  })

  it("a worker: only its write set inside the folder is asked about; the rest stays outside the step's write set", async () => {
    const w = world('notes')
    const asked: GateSummary[] = []
    const r = await w.svc.run(w.policy([join(base, 'notes', 'README.md')]), 'mv', { askGate: async (s) => { asked.push(s); return true } })
    expect(asked).toEqual([])
    expect(r.reachedDisk.find((x) => x.root === w.notes)!.paths.map((p) => p.outcome === 'policy' && p.why)).toEqual(['outside-write-set', 'outside-write-set'])
  })

  it('the tool layer: bypass-all applies without the dialog; otherwise the dialog is asked', async () => {
    const w = world('notes')
    const dialogs: string[] = []
    const tools = (bypassAll: boolean) => new ShellTools({
      shell: w.svc, settings: () => ({ ...defaultShellToolingSettings(), shell: true, shellApproval: 'auto-in-sandbox' }), ready: () => ({ ok: true }),
      grants: () => w.grants, blockedNames: () => ['.env'],
      layers: () => ({ blocked: false, trusted: false, bypassAll }),
      dialog: async (d) => { dialogs.push(d.kind); return { approved: false, userNote: '', alwaysAllow: false } },
    })
    await tools(false).call('bash', { command: 'mv', description: 'Rename' }, { chatId: 'c1' })
    expect(dialogs).toEqual(['gate'])
    expect(existsSync(join(w.notes, 'app_images', 'sanbox.png'))).toBe(true)
    await tools(true).call('bash', { command: 'mv', description: 'Rename' }, { chatId: 'c2' })
    expect(dialogs).toEqual(['gate'])
    expect(existsSync(join(w.notes, 'app_images', 'sandbox.png'))).toBe(true)
  })

  it('the workspace map says shell changes there are saved after approval', async () => {
    const w = world('notes')
    const r = await w.svc.run(w.policy(), 'true', { workspace: { jobs: false } })
    expect(r.text).toContain('[/work/notes: files read, edits ask you first | shell changes are saved after you approve them]')
    expect(r.text).toContain('[/work/docs: files read only | shell sandbox copy only, nothing is written back]')
  })
})

describe('H9: the drift line', () => {
  const DRIFT = (root: string, paths: string[]) =>
    `[The sandbox copy differs from your folder at: ${paths.map((p) => join(root, p)).join(', ')}. Those changes exist only in the copy; commands see the copy.]`

  it('A7: in a read-only folder, after mv, the next result starts with the drift line, and every one after it', async () => {
    const w = world('docs')
    const first = await w.svc.run(w.policy(), 'mv', {})
    expect(first.text.split('\n')[0]).toMatch(/^\[Nothing was written to your folder: .*docs is read-only/)
    expect(first.text.split('\n')[1]).toBe(DRIFT(w.docs, ['app_images/sanbox.png', 'app_images/sandbox.png']))
    for (let i = 0; i < 2; i++) {
      const next = await w.svc.run(w.policy(), 'true', {})
      expect(next.text.split('\n')[0]).toBe(DRIFT(w.docs, ['app_images/sanbox.png', 'app_images/sandbox.png']))
    }
  })

  it('names at most 10 paths', async () => {
    const w = world('docs', (cmd, ctx) => {
      if (cmd !== 'many') return undefined
      for (let i = 0; i < 12; i++) { const p = join(ctx.mounts.find((m) => m.guestPath === '/work/docs')!.hostPath, `f${String(i).padStart(2, '0')}.txt`); writeFileSync(p, 'x'); touch(p) }
      return { output: '' }
    })
    await w.svc.run(w.policy(), 'many', {})
    const next = await w.svc.run(w.policy(), 'true', {})
    expect(next.text.split('\n')[0]).toBe(`[The sandbox copy differs from your folder at: ${Array.from({ length: 10 }, (_, i) => join(w.docs, `f${String(i).padStart(2, '0')}.txt`)).join(', ')}, and 2 more. Those changes exist only in the copy; commands see the copy.]`)
  })

  it('guest-only build output never counts as drift', async () => {
    const w = world('docs')
    await w.svc.run(w.policy(), 'build', {})
    const next = await w.svc.run(w.policy(), 'true', {})
    expect(next.text.startsWith('[The sandbox copy differs')).toBe(false)
  })

  it('the drift clears when the real folder catches up (the real side wins on pull)', async () => {
    const w = world('docs')
    await w.svc.run(w.policy(), 'mv', {})
    renameSync(join(w.docs, 'app_images', 'sanbox.png'), join(w.docs, 'app_images', 'sandbox.png'))
    touch(join(w.docs, 'app_images', 'sandbox.png'))
    const next = await w.svc.run(w.policy(), 'true', {})
    expect(next.text.includes('The sandbox copy differs')).toBe(false)
    void dirname
  })
})
