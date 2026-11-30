// specs/agent-shell-and-parity.md 3.2.4 step 6 and 3.6 (X27 at the pure level): a mass change, or one whose
// pre-images exceed the journal's cap, applies nothing until the user approves; Discard leaves the real folder
// byte-identical and resets the copy. The ask callback has no bypass parameter: bypass-all cannot skip it.
import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { stageRoot, type StageOptions } from '../workspaceStage'
import { planApply } from '../workspaceApply'
import { gateCheck, gatedApply, gateMessage, type GateSummary } from '../applyGate'
import type { ShellRoot } from '../shellPolicy'

let base = ''
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true })
  base = ''
})
const opts: StageOptions = { blockedNames: ['.env'], guestOnlyPaths: ['node_modules'] }
const T = { deleteFiles: 20, deletePercent: 5, changedFiles: 500 }
const later = (p: string) => utimesSync(p, new Date(Date.now() + 5000), new Date(Date.now() + 5000))

async function setup(files: number) {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-gate-')))
  const real = join(base, 'real')
  mkdirSync(join(real, 'f'), { recursive: true })
  for (let i = 0; i < files; i++) writeFileSync(join(real, 'f', `${String(i).padStart(4, '0')}.txt`), `${i}\n`)
  const r = await stageRoot(real, join(base, 'copies', 'real'), opts)
  if (!r.ok) throw new Error(r.reason)
  const root: ShellRoot = { realPath: real, access: 'write', guestPath: '/work/real' }
  return { real, copy: r.root.copyPath, staged: r.root, root }
}
const snapshot = (dir: string) => execFileSync('/bin/sh', ['-c', 'cd "$0" && find . -type f | sort | xargs shasum', dir], { encoding: 'utf8' })

describe('gateCheck (thresholds)', () => {
  it('more than 20 deletes asks; 20 does not', async () => {
    const { copy, staged, root } = await setup(1000)
    for (let i = 0; i < 20; i++) rmSync(join(copy, 'f', `${String(i).padStart(4, '0')}.txt`))
    expect(gateCheck(await planApply(staged, root, opts), staged, T)).toBe(null)
    rmSync(join(copy, 'f', '0020.txt'))
    const s = gateCheck(await planApply(staged, root, opts), staged, T)!
    expect({ ...s, paths: s.paths.length }).toEqual({ root: root.realPath, why: 'deletes', created: 0, modified: 0, deleted: 21, paths: 20 })
    expect(s.paths[0]).toBe('f/0000.txt')
    expect(gateMessage(s)).toBe(`This command would delete 21 files in ${root.realPath}. Nothing is applied until you approve.`)
  })

  it('more than 5% of the manifest deleted asks even under 20', async () => {
    const { copy, staged, root } = await setup(100)
    for (let i = 0; i < 5; i++) rmSync(join(copy, 'f', `${String(i).padStart(4, '0')}.txt`))
    expect(gateCheck(await planApply(staged, root, opts), staged, T)).toBe(null)
    rmSync(join(copy, 'f', '0005.txt'))
    expect(gateCheck(await planApply(staged, root, opts), staged, T)).toMatchObject({ why: 'deletes', deleted: 6 })
  })

  it('more than 500 changed files asks; thresholds come from settings', async () => {
    const { copy, staged, root } = await setup(10)
    for (let i = 0; i < 501; i++) { writeFileSync(join(copy, `n${i}.txt`), 'x') }
    const s = gateCheck(await planApply(staged, root, opts), staged, T)!
    expect([s.why, s.created, gateMessage(s)]).toEqual(['changes', 501, `This command would change 501 files in ${root.realPath}. Nothing is applied until you approve.`])
    expect(gateCheck(await planApply(staged, root, opts), staged, { ...T, changedFiles: 600 })).toBe(null)
  })
})

describe('gatedApply', () => {
  it('approve applies everything; the ask sees the counts and the first 20 paths', async () => {
    const { real, copy, staged, root } = await setup(100)
    for (let i = 0; i < 30; i++) rmSync(join(copy, 'f', `${String(i).padStart(4, '0')}.txt`))
    const asked: GateSummary[] = []
    const r = await gatedApply(staged, await planApply(staged, root, opts), { thresholds: T, ask: async (s) => { asked.push(s); return true } })
    expect([asked.length, asked[0].deleted, r.gate, r.deleted.length]).toEqual([1, 30, 'approved', 30])
    expect(existsSync(join(real, 'f', '0000.txt'))).toBe(false)
  })

  it('discard leaves the real folder byte-identical, resets the copy, and nothing is pending after', async () => {
    const { real, copy, staged, root } = await setup(100)
    const before = snapshot(real)
    for (let i = 0; i < 30; i++) rmSync(join(copy, 'f', `${String(i).padStart(4, '0')}.txt`))
    writeFileSync(join(copy, 'f', '0050.txt'), 'changed\n'); later(join(copy, 'f', '0050.txt'))
    writeFileSync(join(copy, 'created.txt'), 'new\n')
    const r = await gatedApply(staged, await planApply(staged, root, opts), { thresholds: T, ask: async () => false })
    expect([r.gate, r.created, r.modified, r.deleted]).toEqual(['denied', [], [], []])
    expect(snapshot(real)).toBe(before)
    expect(snapshot(copy)).toBe(before)
    expect(readFileSync(join(copy, 'f', '0050.txt'), 'utf8')).toBe('50\n')
    const again = await planApply(staged, root, opts)
    expect(again.changes).toEqual([])
  })

  it('under the thresholds nothing asks', async () => {
    const { copy, staged, root } = await setup(100)
    writeFileSync(join(copy, 'one.txt'), '1')
    const r = await gatedApply(staged, await planApply(staged, root, opts), { thresholds: T, ask: async () => { throw new Error('must not ask') } })
    expect([r.gate, r.created]).toEqual([undefined, ['one.txt']])
  })

  it('pre-images over the journal cap ask with the undo size; approve applies without the journal, discard resets', async () => {
    const { real, copy, staged, root } = await setup(10)
    writeFileSync(join(copy, 'f', '0001.txt'), 'x'); later(join(copy, 'f', '0001.txt'))
    const asked: GateSummary[] = []
    const journal = { before: async () => ({ ok: false as const, reason: 'over the undo cap', undoBytes: 70 * 1024 * 1024 }), after: () => {} }
    const denied = await gatedApply(staged, await planApply(staged, root, opts), { thresholds: T, journal, ask: async (s) => { asked.push(s); return false } })
    expect([denied.gate, asked[0].why, asked[0].undoBytes, gateMessage(asked[0])]).toEqual(['denied', 'undo', 70 * 1024 * 1024, `70 MB of changes in ${root.realPath} cannot be undone. Nothing is applied until you approve.`])
    expect(readFileSync(join(real, 'f', '0001.txt'), 'utf8')).toBe('1\n')
    expect(readFileSync(join(copy, 'f', '0001.txt'), 'utf8')).toBe('1\n')
    writeFileSync(join(copy, 'f', '0001.txt'), 'y'); later(join(copy, 'f', '0001.txt'))
    const ok = await gatedApply(staged, await planApply(staged, root, opts), { thresholds: T, journal, ask: async () => true })
    expect([ok.gate, ok.modified]).toEqual(['approved', ['f/0001.txt']])
    expect(readFileSync(join(real, 'f', '0001.txt'), 'utf8')).toBe('y')
  })

  it('a journal failure that is not about size applies nothing and reports it', async () => {
    const { real, copy, staged, root } = await setup(10)
    writeFileSync(join(copy, 'f', '0001.txt'), 'x'); later(join(copy, 'f', '0001.txt'))
    const r = await gatedApply(staged, await planApply(staged, root, opts), { thresholds: T, journal: { before: async () => ({ ok: false, reason: 'The undo log could not be written.' }), after: () => {} }, ask: async () => { throw new Error('must not ask') } })
    expect(r).toEqual({ created: [], modified: [], deleted: [], failed: [{ path: '*', reason: 'The undo log could not be written.' }] })
    expect(readFileSync(join(real, 'f', '0001.txt'), 'utf8')).toBe('1\n')
  })
})
