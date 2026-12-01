// specs/agent-shell-and-parity.md D19 (decision 3, 2026-11-30) and section 6: MSB_HOME is a short symlink in the home
// folder to the real data in the app's data folder; nothing else at that path is ever followed or replaced; and the
// microsandbox module is loaded only through vmRuntime's dynamic import (never at app start).
import { describe, it, expect, afterEach } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ensureMsbHome, MSB_HOME_MAX, unpackedEntry } from '../vmRuntime'

let base = ''
afterEach(() => { if (base) rmSync(base, { recursive: true, force: true }); base = '' })
const mk = () => {
  base = realpathSync(mkdtempSync('/tmp/h-'))
  const home = join(base, 'home')
  const data = join(base, 'Application Support', 'Desktop Intelligence')
  mkdirSync(home); mkdirSync(data, { recursive: true })
  return { home, data, link: join(home, '.di-vm'), real: join(data, 'vm') }
}

describe('ensureMsbHome', () => {
  it('creates the real folder 0700 and the symlink, and accepts it again', () => {
    const { home, data, link, real } = mk()
    expect(ensureMsbHome(home, data)).toEqual({ ok: true, msbHome: link, real })
    expect([lstatSync(link).isSymbolicLink(), readlinkSync(link), statSync(real).mode & 0o777]).toEqual([true, real, 0o700])
    expect(ensureMsbHome(home, data)).toEqual({ ok: true, msbHome: link, real })
    expect(MSB_HOME_MAX).toBe(53)
  })
  it('refuses a link to elsewhere or a file or folder at that path, leaving it untouched', () => {
    const a = mk()
    symlinkSync('/tmp', a.link)
    expect(ensureMsbHome(a.home, a.data)).toEqual({ ok: false, reason: `${a.link} exists and is not the app's link; remove it to use the virtual machine.` })
    expect(readlinkSync(a.link)).toBe('/tmp')
    rmSync(base, { recursive: true, force: true })
    const b = mk()
    writeFileSync(b.link, 'x')
    expect(ensureMsbHome(b.home, b.data).ok).toBe(false)
    expect(readFileSync(b.link, 'utf8')).toBe('x')
  })
  it('refuses a home folder too long for the engine socket paths', () => {
    const { data } = mk()
    const home = join(base, 'h'.repeat(60))
    mkdirSync(home)
    expect(ensureMsbHome(home, data)).toEqual({ ok: false, reason: 'The home folder path is too long for the virtual machine engine (its link must be at most 53 characters).' })
  })
})

describe('section 6: microsandbox is loaded lazily', () => {
  it('no source file imports microsandbox statically; vmRuntime imports it dynamically', () => {
    const hits: string[] = []
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) { if (n !== 'node_modules' && n !== '__tests__') walk(p); continue }
        if (/\.(ts|tsx)$/.test(n) && /from ['"](microsandbox|@microsandbox\/|@superradcompany\/)/.test(readFileSync(p, 'utf8'))) hits.push(p)
      }
    }
    walk(join(__dirname, '..', '..', '..', '..'))
    expect(hits).toEqual([])
    expect(readFileSync(join(__dirname, '..', 'vmRuntime.ts'), 'utf8')).toContain("resolve('microsandbox')")
  })
})

describe('packaged: the SDK loads from app.asar.unpacked', () => {
  it('rewrites an app.asar path and leaves a development path alone', () => {
    const r = '/Applications/Desktop Intelligence.app/Contents/Resources/app.asar/node_modules/microsandbox/dist/index.js'
    expect(unpackedEntry(r)).toBe('/Applications/Desktop Intelligence.app/Contents/Resources/app.asar.unpacked/node_modules/microsandbox/dist/index.js')
    expect(unpackedEntry('/src/app/node_modules/microsandbox/dist/index.js')).toBe('/src/app/node_modules/microsandbox/dist/index.js')
  })
})

describe('user trees are read with original-fs under Electron (a *.asar file is a file, not a folder)', () => {
  it('the modules that walk, copy, apply or delete in user folders take fs only through rawFs', () => {
    for (const f of ['workspaceStage.ts', 'workspaceApply.ts', 'applyGate.ts', 'shellJournal.ts', 'ShellService.ts']) {
      const src = readFileSync(join(__dirname, '..', f), 'utf8')
      expect([f, /import \{[^}]*\b(promises|constants|\w+Sync)\b[^}]*\} from 'fs'/.test(src)]).toEqual([f, false])
      expect(src).toContain("from './rawFs'")
    }
  })
})
