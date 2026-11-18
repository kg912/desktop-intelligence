// Zip reading and writing on Node's built-in zlib (no dependency; the user's decision, row 503).
//
// readZip validates the WHOLE central directory before inflating anything, and enforces the caps while inflating
// (declared sizes are never trusted). Rejected: path escapes (.., absolute, backslash roots, drive letters, NUL),
// symlinks, encrypted entries, zip64, methods other than stored/deflate, duplicate names (case-insensitive, since
// macOS folders are), too many entries, oversized entries or totals, and compression ratios past the bomb limit.
// A truncated archive (no end record, a directory or local header out of range) is rejected too.

import { crc32, inflateRawSync, deflateRawSync } from 'zlib'

export const ZIP_LIMITS = {
  maxEntries: 500,
  maxEntryBytes: 5 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  /** Uncompressed / compressed, per entry and for the whole archive. */
  maxRatio: 100,
}
export type ZipLimits = typeof ZIP_LIMITS

export class ZipError extends Error {
  constructor(message: string) { super(message); this.name = 'ZipError' }
}

export interface ZipEntry { path: string; data: Buffer; mode: number }

const EOCD = 0x06054b50, CEN = 0x02014b50, LOC = 0x04034b50, Z64_LOCATOR = 0x07064b50

/** Normalises an entry name or throws: forward slashes only, no escapes, no absolute or drive paths. */
export function safeEntryPath(name: string): string {
  if (name.includes('\0')) throw new ZipError(`Unsafe path in archive: contains a NUL byte`)
  if (name.includes('\\')) throw new ZipError(`Unsafe path in archive: "${name}" uses backslashes`)
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new ZipError(`Unsafe path in archive: "${name}" is absolute`)
  const parts = name.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.some((p) => p === '..')) throw new ZipError(`Unsafe path in archive: "${name}" leaves the folder`)
  return parts.join('/')
}

/**
 * `keep` (GitHub repo archives): entries it rejects are not extracted and do not count toward the limits; every name
 * is still checked for path safety, and the entry-count cap applies to kept entries only.
 */
export function readZip(buf: Buffer, limits: ZipLimits = ZIP_LIMITS, keep?: (path: string) => boolean): ZipEntry[] {
  // End of central directory: the last 22+ bytes; the comment is at most 64 KiB.
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD) { eocd = i; break }
  }
  if (eocd < 0) throw new ZipError('Not a zip archive, or it is truncated (no end record)')
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === Z64_LOCATOR) throw new ZipError('Zip64 archives are not supported')
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('Zip64 archives are not supported')
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 8) !== count) throw new ZipError('Multi-part archives are not supported')
  if (!keep && count > limits.maxEntries) throw new ZipError(`Too many files in archive (${count}; the limit is ${limits.maxEntries})`)
  if (cdOffset + cdSize > eocd) throw new ZipError('Zip archive is truncated (central directory out of range)')

  // Pass 1: validate every entry, inflate nothing.
  type Plan = { path: string; method: number; csize: number; usize: number; crc: number; dataStart: number; mode: number }
  const plan: Plan[] = []
  const seen = new Set<string>()
  let declaredTotal = 0
  let p = cdOffset
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CEN) throw new ZipError('Zip archive is truncated or corrupt (bad central directory)')
    const madeBy = buf.readUInt16LE(p + 4) >> 8
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const csize = buf.readUInt32LE(p + 20)
    const usize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const ext = buf.readUInt32LE(p + 38)
    const local = buf.readUInt32LE(p + 42)
    if (p + 46 + nameLen > eocd) throw new ZipError('Zip archive is truncated or corrupt (bad central directory)')
    const rawName = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new ZipError('Zip64 archives are not supported')
    const path = safeEntryPath(rawName)
    if (keep && path !== '' && !keep(path)) continue
    if (flags & 0x1) throw new ZipError(`"${rawName}" is encrypted; password-protected archives are not imported`)
    const unixMode = madeBy === 3 ? ext >>> 16 : 0
    if ((unixMode & 0o170000) === 0o120000) throw new ZipError(`"${rawName}" is a symbolic link; links are not imported`)
    if (rawName.endsWith('/') || path === '') continue // directory entry
    if (plan.length >= limits.maxEntries) throw new ZipError(`Too many files in archive (over ${limits.maxEntries})`)
    const key = path.toLowerCase()
    if (seen.has(key)) throw new ZipError(`"${path}" appears twice in the archive`)
    seen.add(key)
    if (method !== 0 && method !== 8) throw new ZipError(`"${path}" uses an unsupported compression method (${method})`)
    if (usize > limits.maxEntryBytes) throw new ZipError(`"${path}" is too large (${usize.toLocaleString()} bytes; the limit is ${limits.maxEntryBytes.toLocaleString()})`)
    if (csize > 0 && usize / csize > limits.maxRatio) throw new ZipError(`"${path}" expands ${Math.round(usize / csize)}× (likely a zip bomb)`)
    declaredTotal += usize
    if (declaredTotal > limits.maxTotalBytes) throw new ZipError(`Archive is too large when extracted (over ${limits.maxTotalBytes.toLocaleString()} bytes)`)
    if (local + 30 > cdOffset || buf.readUInt32LE(local) !== LOC) throw new ZipError(`Zip archive is truncated or corrupt (local header of "${path}")`)
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    if (dataStart + csize > cdOffset) throw new ZipError(`Zip archive is truncated (data of "${path}")`)
    plan.push({ path, method, csize, usize, crc, dataStart, mode: unixMode })
  }

  // Pass 2: inflate with hard output caps; the real sizes, CRC and ratio are checked, not the declared ones.
  const out: ZipEntry[] = []
  let total = 0
  for (const e of plan) {
    const raw = buf.subarray(e.dataStart, e.dataStart + e.csize)
    let data: Buffer
    if (e.method === 0) data = Buffer.from(raw)
    else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.min(limits.maxEntryBytes, limits.maxTotalBytes - total) + 1 })
      } catch (err) {
        if (err instanceof RangeError || (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new ZipError(`"${e.path}" expands past the size limit (likely a zip bomb)`)
        throw new ZipError(`"${e.path}" is corrupt: ${(err as Error).message}`)
      }
    }
    if (data.length > limits.maxEntryBytes || total + data.length > limits.maxTotalBytes) throw new ZipError(`"${e.path}" expands past the size limit (likely a zip bomb)`)
    if (e.csize > 0 && data.length / e.csize > limits.maxRatio) throw new ZipError(`"${e.path}" expands ${Math.round(data.length / e.csize)}× (likely a zip bomb)`)
    if (data.length !== e.usize || crc32(data) !== e.crc) throw new ZipError(`"${e.path}" is corrupt (size or checksum mismatch)`)
    total += data.length
    out.push({ path: e.path, data, mode: e.mode })
  }
  return out
}

/** Minimal deflate zip writer (skill export; test fixtures). Unix permissions are recorded. */
export function writeZip(files: Array<{ path: string; data: Buffer | string; mode?: number }>): Buffer {
  const locals: Buffer[] = []
  const cens: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data)
    const comp = deflateRawSync(data)
    const name = Buffer.from(f.path)
    const crc = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(LOC, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(CEN, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10)
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28)
    ch.writeUInt32LE(((f.mode ?? 0o100644) << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42)
    locals.push(lh, name, comp)
    cens.push(ch, name)
    offset += lh.length + name.length + comp.length
  }
  const cd = Buffer.concat(cens)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(EOCD, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}
