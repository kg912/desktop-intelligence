// Zip reader on zlib (row 503): every rejection the user listed, checked before anything is written.
import { describe, it, expect } from 'vitest'
import { randomBytes } from 'crypto'
import { readZip, writeZip, safeEntryPath, ZipError, ZIP_LIMITS } from '../zip'

const cenOffset = (z: Buffer) => z.readUInt32LE(z.length - 22 + 16)
const reject = (z: Buffer, msg: RegExp, limits = ZIP_LIMITS) => {
  let err: unknown
  try { readZip(z, limits) } catch (e) { err = e }
  expect(err).toBeInstanceOf(ZipError)
  expect((err as Error).message).toMatch(msg)
}

describe('readZip', () => {
  it('round-trips files, skips directory entries, keeps unix modes', () => {
    const z = writeZip([{ path: 'skill/SKILL.md', data: '---\nname: a\n---\n' }, { path: 'skill/', data: '' }, { path: 'skill/scripts/run.sh', data: 'echo hi', mode: 0o100755 }])
    const e = readZip(z)
    expect(e.map((x) => [x.path, x.data.toString(), (x.mode & 0o777).toString(8)])).toEqual([
      ['skill/SKILL.md', '---\nname: a\n---\n', '644'], ['skill/scripts/run.sh', 'echo hi', '755'],
    ])
  })

  it('zip bomb: declared size over the per-entry cap', () => {
    reject(writeZip([{ path: 'big.txt', data: Buffer.alloc(ZIP_LIMITS.maxEntryBytes + 1) }]), /too large/)
  })

  it('zip bomb: sizes that lie are caught while inflating', () => {
    const z = writeZip([{ path: 'liar.txt', data: Buffer.alloc(8 * 1024 * 1024) }])
    const cen = cenOffset(z)
    z.writeUInt32LE(10, cen + 24) // central directory says 10 bytes
    z.writeUInt32LE(10, 22)       // and so does the local header
    reject(z, /expands past the size limit|expands \d+×/)
  })

  it('zip bomb: compression ratio over the limit', () => {
    reject(writeZip([{ path: 'r.txt', data: Buffer.alloc(2 * 1024 * 1024) }]), /likely a zip bomb/)
  })

  it('total extracted size over the cap', () => {
    const files = Array.from({ length: 3 }, (_, i) => ({ path: `f${i}.bin`, data: randomBytes(300_000) }))
    reject(writeZip(files), /too large when extracted/, { ...ZIP_LIMITS, maxTotalBytes: 800_000 })
  })

  it('path escapes: .., absolute, drive letter, backslash', () => {
    reject(writeZip([{ path: '../evil.sh', data: 'x' }]), /leaves the folder/)
    reject(writeZip([{ path: 'a/../../evil.sh', data: 'x' }]), /leaves the folder/)
    reject(writeZip([{ path: '/etc/passwd', data: 'x' }]), /is absolute/)
    reject(writeZip([{ path: 'C:/x.txt', data: 'x' }]), /is absolute/)
    reject(writeZip([{ path: 'a\\..\\b', data: 'x' }]), /backslashes/)
  })

  it('a symlink entry is rejected', () => {
    reject(writeZip([{ path: 'link', data: '/etc/passwd', mode: 0o120777 }]), /symbolic link/)
  })

  it('an encrypted entry is rejected', () => {
    const z = writeZip([{ path: 'a.md', data: 'x' }])
    const cen = cenOffset(z)
    z.writeUInt16LE(z.readUInt16LE(cen + 8) | 1, cen + 8)
    reject(z, /encrypted/)
  })

  it('zip64 is rejected', () => {
    const z = writeZip([{ path: 'a.md', data: 'x' }])
    z.writeUInt16LE(0xffff, z.length - 22 + 10)
    reject(z, /Zip64/)
  })

  it('a truncated archive is rejected', () => {
    const z = writeZip([{ path: 'a.md', data: 'hello world' }, { path: 'b.md', data: 'second' }])
    reject(z.subarray(0, z.length - 30), /truncated|Not a zip/)
    reject(z.subarray(0, 40), /truncated|Not a zip/)
    const cut = Buffer.concat([z.subarray(0, 20), z.subarray(cenOffset(z))])
    cut.writeUInt32LE(cut.readUInt32LE(cut.length - 22 + 16) - (cenOffset(z) - 20), cut.length - 22 + 16)
    reject(cut, /truncated|corrupt/)
  })

  it('duplicate names (case-insensitive) are rejected', () => {
    reject(writeZip([{ path: 'skill/SKILL.md', data: 'a' }, { path: 'skill/skill.md', data: 'b' }]), /appears twice/)
  })

  it('too many entries', () => {
    reject(writeZip(Array.from({ length: 4 }, (_, i) => ({ path: `f${i}`, data: 'x' }))), /Too many files/, { ...ZIP_LIMITS, maxEntries: 3 })
  })

  it('a corrupted payload fails the checksum', () => {
    const z = writeZip([{ path: 'a.md', data: 'x'.repeat(50) }])
    z.writeUInt32LE((z.readUInt32LE(cenOffset(z) + 16) ^ 1) >>> 0, cenOffset(z) + 16)
    reject(z, /corrupt/)
  })
})

describe('safeEntryPath', () => {
  it('normalises . and empty segments', () => {
    expect(safeEntryPath('./a//b/./c.md')).toBe('a/b/c.md')
  })
})
