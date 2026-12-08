/**
 * The file-based recommendations, read from the header of the model's files (all shards):
 * - specs/lms-load-controls.md 5: the size of the GGUF tensor `per_layer_token_embd.weight`;
 * - specs/lms-mtp.md 5: a draft (MTP) head, `<general.architecture>.nextn_predict_layers` above 0 and at least one
 *   `blk.<n>.nextn.*` tensor.
 * Decided from the file only: never from a model name, key or architecture string (the architecture is only the
 * prefix of the key that is looked up). Only the header is read (async, in chunks), once for both answers, and the
 * result is cached by path, size and modified time.
 */
import { open, readdir, readFile, stat } from 'fs/promises'
import { basename, join } from 'path'
import yaml from 'js-yaml'
import { TABLE_RECOMMEND_BYTES } from '../../../shared/lmsLoad'

export const TABLE_TENSOR = 'per_layer_token_embd.weight'

/** ggml type id → [bytes per block, values per block] (ggml.c type_traits). */
const GGML_TYPES: Record<number, [number, number]> = {
  0: [4, 1], 1: [2, 1], 2: [18, 32], 3: [20, 32], 6: [22, 32], 7: [24, 32], 8: [34, 32], 9: [36, 32],
  10: [84, 256], 11: [110, 256], 12: [144, 256], 13: [176, 256], 14: [210, 256], 15: [292, 256],
  16: [66, 256], 17: [74, 256], 18: [98, 256], 19: [50, 256], 20: [18, 32], 21: [110, 256], 22: [82, 256],
  23: [136, 256], 24: [1, 1], 25: [2, 1], 26: [4, 1], 27: [8, 1], 28: [8, 1], 29: [56, 256], 30: [2, 1],
  34: [54, 256], 35: [66, 256], 39: [17, 32],
}
const CHUNK = 1 << 20
const MAX_COUNT = 50_000_000n

/** A forward-only reader over a file handle, pulling 1 MiB at a time. */
class Reader {
  private buf = Buffer.alloc(0)
  private pos = 0      // offset of buf[0] in the file
  private at = 0       // read position within buf
  constructor(private readonly fh: Awaited<ReturnType<typeof open>>) {}
  private async need(n: number): Promise<void> {
    while (this.buf.length - this.at < n) {
      const chunk = Buffer.alloc(Math.max(CHUNK, n))
      const { bytesRead } = await this.fh.read(chunk, 0, chunk.length, this.pos + this.buf.length)
      if (bytesRead === 0) throw new Error('truncated GGUF header')
      this.pos += this.at
      this.buf = Buffer.concat([this.buf.subarray(this.at), chunk.subarray(0, bytesRead)])
      this.at = 0
    }
  }
  /** An integer KV value of GGUF type 0..5, 10 or 11; null for any other type (the caller skips it). */
  async int(type: number): Promise<number | null> {
    const size = ({ 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 10: 8, 11: 8 } as Record<number, number>)[type]
    if (!size) return null
    await this.need(size)
    const b = this.buf, o = this.at
    const v = type === 0 ? b.readUInt8(o) : type === 1 ? b.readInt8(o) : type === 2 ? b.readUInt16LE(o) : type === 3 ? b.readInt16LE(o)
      : type === 4 ? b.readUInt32LE(o) : type === 5 ? b.readInt32LE(o) : type === 10 ? Number(b.readBigUInt64LE(o)) : Number(b.readBigInt64LE(o))
    this.at += size
    return v
  }
  async u32(): Promise<number> { await this.need(4); const v = this.buf.readUInt32LE(this.at); this.at += 4; return v }
  async u64(): Promise<bigint> { await this.need(8); const v = this.buf.readBigUInt64LE(this.at); this.at += 8; return v }
  async skip(n: bigint): Promise<void> {
    if (n > BigInt(this.buf.length - this.at)) {
      const rest = n - BigInt(this.buf.length - this.at)
      this.pos += this.buf.length + Number(rest)
      this.buf = Buffer.alloc(0)
      this.at = 0
    } else this.at += Number(n)
  }
  async str(): Promise<string> {
    const len = await this.u64()
    if (len > 1n << 20n) throw new Error('GGUF string too long')
    await this.need(Number(len)); const s = this.buf.toString('utf8', this.at, this.at + Number(len)); this.at += Number(len); return s
  }
}

/** Fixed sizes of GGUF value types (bool, ints, floats). */
const VALUE_SIZE: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }

async function skipValue(r: Reader, type: number): Promise<void> {
  if (type in VALUE_SIZE) return r.skip(BigInt(VALUE_SIZE[type]))
  if (type === 8) return r.skip(await r.u64())
  if (type === 9) {
    const inner = await r.u32()
    const n = await r.u64()
    if (n > MAX_COUNT) throw new Error('GGUF array too long')
    if (inner in VALUE_SIZE) return r.skip(n * BigInt(VALUE_SIZE[inner]))
    for (let i = 0n; i < n; i++) await skipValue(r, inner)
    return
  }
  throw new Error(`unknown GGUF value type ${type}`)
}

const NEXTN_KEY = '.nextn_predict_layers'
const NEXTN_TENSOR = /^blk\.\d+\.nextn\./

/** What one file's header says. */
interface FileScan {
  /** Size of TABLE_TENSOR in this file, null when it is not here. */
  table: number | null
  /** general.architecture, null when this file does not carry it (a later shard). */
  arch: string | null
  /** Every `<prefix>.nextn_predict_layers` integer, by prefix. */
  nextn: Record<string, number>
  /** At least one blk.<n>.nextn.* tensor. */
  nextnTensor: boolean
}

/** One file's header, read once. Throws on a corrupt header. */
async function scanFile(file: string): Promise<FileScan> {
  const fh = await open(file, 'r')
  try {
    const r = new Reader(fh)
    if ((await r.u32()) !== 0x46554747) throw new Error('not a GGUF file')
    const version = await r.u32()
    if (version < 2 || version > 3) throw new Error(`GGUF version ${version}`)
    const tensors = await r.u64()
    const kvs = await r.u64()
    if (tensors > MAX_COUNT || kvs > MAX_COUNT) throw new Error('corrupt GGUF counts')
    const out: FileScan = { table: null, arch: null, nextn: {}, nextnTensor: false }
    for (let i = 0n; i < kvs; i++) {
      const key = await r.str()
      const type = await r.u32()
      if (key === 'general.architecture' && type === 8) out.arch = await r.str()
      else if (key.endsWith(NEXTN_KEY)) {
        const n = await r.int(type)
        if (n === null) await skipValue(r, type)
        else out.nextn[key.slice(0, -NEXTN_KEY.length)] = n
      } else await skipValue(r, type)
    }
    for (let i = 0n; i < tensors; i++) {
      const tname = await r.str()
      const nd = await r.u32()
      if (nd > 8) throw new Error('corrupt GGUF tensor')
      let values = 1n
      for (let d = 0; d < nd; d++) values *= await r.u64()
      const type = await r.u32()
      await r.u64() // offset
      if (tname === TABLE_TENSOR) {
        const t = GGML_TYPES[type]
        if (!t) throw new Error(`unknown ggml type ${type}`)
        out.table = Number((values / BigInt(t[1])) * BigInt(t[0]))
      }
      if (NEXTN_TENSOR.test(tname)) out.nextnTensor = true
    }
    return out
  } finally {
    await fh.close()
  }
}

interface HeaderInfo { tableBytes: number | null; mtpHead: boolean }
const NOTHING: HeaderInfo = { tableBytes: null, mtpHead: false }
const cache = new Map<string, HeaderInfo>()

/** Both answers across the files (all shards). Absent, unreadable or corrupt: nothing. Never throws. */
async function headerInfo(files: string[]): Promise<HeaderInfo> {
  if (!files.length) return NOTHING
  try {
    const stats = await Promise.all(files.map((f) => stat(f)))
    const key = files.map((f, i) => `${f}|${stats[i].size}|${stats[i].mtimeMs}`).join('\n')
    const hit = cache.get(key)
    if (hit) return hit
    const scans: FileScan[] = []
    for (const f of files) scans.push(await scanFile(f))
    const tables = scans.map((s) => s.table).filter((b): b is number => b !== null)
    // The key is read under the file's own architecture (split files keep the metadata in the first shard).
    const arch = scans.find((s) => s.arch !== null)?.arch ?? null
    const layers = arch === null ? 0 : Math.max(0, ...scans.map((s) => s.nextn[arch] ?? 0))
    const info = { tableBytes: tables.length ? tables.reduce((a, b) => a + b, 0) : null, mtpHead: layers > 0 && scans.some((s) => s.nextnTensor) }
    cache.set(key, info)
    return info
  } catch {
    return NOTHING
  }
}

/** Size of the table across the files (all shards), or null: absent, unreadable or corrupt. Never throws. */
export const ggufTableBytes = async (files: string[]): Promise<number | null> => (await headerInfo(files)).tableBytes

/** The files carry a usable draft (MTP) head (specs/lms-mtp.md 5). False when unreadable. Never throws. */
export const ggufHasMtpHead = async (files: string[]): Promise<boolean> => (await headerInfo(files)).mtpHead

/** The recommendation shows only above llama.cpp's own on-demand threshold. */
export const recommendTableBytes = (bytes: number | null): number | null =>
  bytes !== null && bytes > TABLE_RECOMMEND_BYTES ? bytes : null

const SHARD = /-(\d{5})-of-(\d{5})\.gguf$/i

/** The model's own .gguf files in a folder: mmproj skipped; one file or one shard set, else none (ambiguous). */
async function ggufsIn(dir: string, variant?: string): Promise<string[]> {
  let names = (await readdir(dir)).filter((n) => /\.gguf$/i.test(n) && !/^mmproj/i.test(n)).sort()
  const quant = variant?.split('@')[1]?.toLowerCase()
  if (quant && names.length > 1) {
    const q = names.filter((n) => n.toLowerCase().includes(quant))
    if (q.length) names = q
  }
  const groups = new Set(names.map((n) => n.replace(SHARD, '')))
  return groups.size === 1 ? names.map((n) => join(dir, n)) : []
}

async function isDir(p: string): Promise<boolean | null> {
  try { return (await stat(p)).isDirectory() } catch { return null }
}

/**
 * The model's GGUF files from the SDK's downloaded-model `path` (P0: for a hub model it is the hub key, e.g.
 * qwen/qwen4-35b-a3b, whose model.yaml names the Hugging Face repo the files were downloaded into).
 */
export async function resolveGgufFiles(m: { path: string; selectedVariant?: string }, roots: { downloads: string; hub: string }): Promise<string[]> {
  try {
    const direct = join(roots.downloads, m.path)
    const kind = await isDir(direct)
    if (kind === false) return /\.gguf$/i.test(direct) ? [direct] : []
    if (kind === true) {
      const own = await ggufsIn(direct, m.selectedVariant)
      if (own.length) return own
    }
    const doc = yaml.load(await readFile(join(roots.hub, 'models', m.path, 'model.yaml'), 'utf8'), { schema: yaml.CORE_SCHEMA }) as
      { base?: Array<{ sources?: Array<{ type?: string; user?: string; repo?: string }> }> } | null
    for (const b of doc?.base ?? []) for (const s of b.sources ?? []) {
      if (s.type !== 'huggingface' || !s.user || !s.repo || basename(s.user) !== s.user || basename(s.repo) !== s.repo) continue
      const dir = join(roots.downloads, s.user, s.repo)
      if (await isDir(dir)) {
        const files = await ggufsIn(dir, m.selectedVariant)
        if (files.length) return files
      }
    }
  } catch { /* nothing found */ }
  return []
}
