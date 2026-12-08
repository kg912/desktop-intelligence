// specs/lms-load-controls.md 5 (When to recommend) and 8 (Recommendation): decided from the GGUF header only.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ggufTableBytes, ggufHasMtpHead, resolveGgufFiles, recommendTableBytes, TABLE_TENSOR } from '../ggufTable'

type Tensor = { name: string; dims: number[]; type: number }
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)])

/** A GGUF v3 header: a string KV, a string array (like a tokenizer), a u32 array, then the tensor infos. */
function gguf(tensors: Tensor[], opts: { arch?: string | null; kvs?: Buffer[] } = {}): Buffer {
  const kvs = [
    ...(opts.arch === null ? [] : [Buffer.concat([str('general.architecture'), u32(8), str(opts.arch ?? 'qwen4exp')])]),
    Buffer.concat([str('tokenizer.ggml.tokens'), u32(9), u32(8), u64(3), str('a'), str('bb'), str('ccc')]),
    Buffer.concat([str('x.ints'), u32(9), u32(4), u64(2), u32(1), u32(2)]),
    ...(opts.kvs ?? []),
  ]
  const infos = tensors.map((t, i) => Buffer.concat([str(t.name), u32(t.dims.length), ...t.dims.map(u64), u32(t.type), u64(i * 32)]))
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(kvs.length), ...kvs, ...infos, Buffer.alloc(64)])
}

// Q8_0 (type 8): 34 bytes per 32 values. Only the header is written, so the sizes cost no disk.
const BIG: Tensor = { name: TABLE_TENSOR, dims: [256, 262144, 80], type: 8 }        // 5.3 GiB
const SMALL: Tensor = { name: TABLE_TENSOR, dims: [256, 262144, 8], type: 8 }       // 0.53 GiB
const OTHER: Tensor = { name: 'blk.0.attn_q.weight', dims: [2048, 2048], type: 12 }

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'gguf-')) })
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const file = (name: string, buf: Buffer) => { const p = join(dir, name); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, buf); return p }

describe('ggufTableBytes: size of the per-layer token table from the header', () => {
  it('a table above 4 GiB: its size, so the recommendation shows', async () => {
    const p = file('big/m-Q4_K_M.gguf', gguf([OTHER, BIG]))
    const bytes = await ggufTableBytes([p])
    expect(bytes).toBe(256 * 262144 * 80 / 32 * 34)
    expect(recommendTableBytes(bytes)).toBe(bytes)
  })
  it('a table of 4 GiB or less: no recommendation', async () => {
    const bytes = await ggufTableBytes([file('small/m.gguf', gguf([SMALL, OTHER]))])
    expect(bytes).toBeGreaterThan(0)
    expect(recommendTableBytes(bytes)).toBeNull()
  })
  it('no such tensor: null', async () => {
    expect(await ggufTableBytes([file('none/m.gguf', gguf([OTHER]))])).toBeNull()
  })
  it('split across shards: found in whichever shard holds it', async () => {
    const a = file('shards/m-00001-of-00002.gguf', gguf([OTHER]))
    const b = file('shards/m-00002-of-00002.gguf', gguf([BIG]))
    expect(await ggufTableBytes([a, b])).toBe(256 * 262144 * 80 / 32 * 34)
  })
  it('corrupt (bad magic, truncated): null, never a throw', async () => {
    expect(await ggufTableBytes([file('bad/a.gguf', Buffer.from('NOPE0000'))])).toBeNull()
    expect(await ggufTableBytes([file('bad/b.gguf', gguf([OTHER, BIG]).subarray(0, 60))])).toBeNull()
    expect(await ggufTableBytes([join(dir, 'missing.gguf')])).toBeNull()
  })
})

describe('resolveGgufFiles: from the SDK path to the files on disk', () => {
  it('a hub model: model.yaml base source → <downloads>/<user>/<repo>, mmproj skipped, variant picks the quant', async () => {
    const downloads = join(dir, 'models'), hub = join(dir, 'hub')
    file('models/lmstudio-community/Qwen-GGUF/Qwen-Q4_K_M.gguf', gguf([BIG]))
    file('models/lmstudio-community/Qwen-GGUF/Qwen-Q8_0.gguf', gguf([BIG]))
    file('models/lmstudio-community/Qwen-GGUF/mmproj-Qwen-BF16.gguf', gguf([OTHER]))
    file('hub/models/qwen/qwen-x/model.yaml', Buffer.from('model: qwen/qwen-x\nbase:\n  - key: lmstudio-community/qwen-gguf\n    sources:\n      - type: huggingface\n        user: lmstudio-community\n        repo: Qwen-GGUF\n'))
    const files = await resolveGgufFiles({ path: 'qwen/qwen-x', selectedVariant: 'qwen/qwen-x@q4_k_m' }, { downloads, hub })
    expect(files).toEqual([join(downloads, 'lmstudio-community/Qwen-GGUF/Qwen-Q4_K_M.gguf')])
  })
  it('a plain path to a folder of shards: all shards; an ambiguous folder: none', async () => {
    const downloads = join(dir, 'models')
    file('models/u/Sharded/m-00001-of-00002.gguf', gguf([OTHER]))
    file('models/u/Sharded/m-00002-of-00002.gguf', gguf([BIG]))
    expect((await resolveGgufFiles({ path: 'u/Sharded' }, { downloads, hub: join(dir, 'nohub') })).length).toBe(2)
    file('models/u/Two/a-Q4_K_M.gguf', gguf([BIG]))
    file('models/u/Two/b-Q8_0.gguf', gguf([BIG]))
    expect(await resolveGgufFiles({ path: 'u/Two' }, { downloads, hub: join(dir, 'nohub') })).toEqual([])
  })
  it('the model name has no effect: same file, any key or name, same answer', async () => {
    const p = file('names/whatever.gguf', gguf([BIG]))
    const q = file('names/qwen4-ngram-table-model.gguf', gguf([OTHER]))
    expect(recommendTableBytes(await ggufTableBytes([p]))).not.toBeNull()
    expect(recommendTableBytes(await ggufTableBytes([q]))).toBeNull()
  })
})

// specs/lms-mtp.md 5: a usable draft head is <architecture>.nextn_predict_layers above 0 AND at least one
// blk.<n>.nextn.* tensor, read from the header. Never from a model name, key or architecture string.
describe('ggufHasMtpHead: a draft head from the header', () => {
  const layers = (arch: string, n: number, type = 4) =>
    Buffer.concat([str(`${arch}.nextn_predict_layers`), u32(type), type === 10 ? u64(n) : u32(n)])
  const NEXTN: Tensor = { name: 'blk.40.nextn.eh_proj.weight', dims: [4096, 2048], type: 8 }
  const NEXTN_NORM: Tensor = { name: 'blk.40.nextn.enorm.weight', dims: [2048], type: 0 }

  it('the key above 0 and a nextn tensor: true', async () => {
    expect(await ggufHasMtpHead([file('mtp/yes.gguf', gguf([OTHER, NEXTN, NEXTN_NORM], { kvs: [layers('qwen4exp', 1)] }))])).toBe(true)
  })
  it('the key as a u64: still read', async () => {
    expect(await ggufHasMtpHead([file('mtp/u64.gguf', gguf([NEXTN], { kvs: [layers('qwen4exp', 2, 10)] }))])).toBe(true)
  })
  it('no head: no key and no tensor, or only one of them', async () => {
    expect(await ggufHasMtpHead([file('mtp/none.gguf', gguf([OTHER]))])).toBe(false)
    expect(await ggufHasMtpHead([file('mtp/keyonly.gguf', gguf([OTHER], { kvs: [layers('qwen4exp', 1)] }))])).toBe(false)
    expect(await ggufHasMtpHead([file('mtp/tensoronly.gguf', gguf([OTHER, NEXTN]))])).toBe(false)
  })
  it('nextn_predict_layers 0: false, even with the tensors', async () => {
    expect(await ggufHasMtpHead([file('mtp/zero.gguf', gguf([NEXTN], { kvs: [layers('qwen4exp', 0)] }))])).toBe(false)
  })
  it('a different architecture name: the key under that name counts, a key under another name does not', async () => {
    expect(await ggufHasMtpHead([file('mtp/arch-a.gguf', gguf([NEXTN], { arch: 'someotherarch', kvs: [layers('someotherarch', 1)] }))])).toBe(true)
    expect(await ggufHasMtpHead([file('mtp/arch-b.gguf', gguf([NEXTN], { arch: 'someotherarch', kvs: [layers('qwen4exp', 1)] }))])).toBe(false)
    expect(await ggufHasMtpHead([file('mtp/arch-c.gguf', gguf([NEXTN], { arch: null, kvs: [layers('qwen4exp', 1)] }))])).toBe(false)
  })
  it('a tensor that only looks like one (not blk.<n>.nextn.*): false', async () => {
    const fake: Tensor = { name: 'nextn.blk.weight', dims: [8], type: 0 }
    const fake2: Tensor = { name: 'blk.x.nextn.weight', dims: [8], type: 0 }
    expect(await ggufHasMtpHead([file('mtp/fake.gguf', gguf([fake, fake2], { kvs: [layers('qwen4exp', 1)] }))])).toBe(false)
  })
  it('split across shards: the key in the first shard, the tensors in the second', async () => {
    const a = file('mtpshards/m-00001-of-00002.gguf', gguf([OTHER], { kvs: [layers('qwen4exp', 1)] }))
    const b = file('mtpshards/m-00002-of-00002.gguf', gguf([NEXTN], { arch: null }))
    expect(await ggufHasMtpHead([a, b])).toBe(true)
  })
  it('corrupt or missing: false, never a throw', async () => {
    expect(await ggufHasMtpHead([file('mtpbad/a.gguf', Buffer.from('NOPE0000'))])).toBe(false)
    expect(await ggufHasMtpHead([file('mtpbad/b.gguf', gguf([OTHER, NEXTN], { kvs: [layers('qwen4exp', 1)] }).subarray(0, 90))])).toBe(false)
    expect(await ggufHasMtpHead([join(dir, 'missing-mtp.gguf')])).toBe(false)
    expect(await ggufHasMtpHead([])).toBe(false)
  })
  it('model names have no effect: a name that says MTP without the head is false; a plain name with it is true', async () => {
    const named = file('mtpnames/Qwen4-35B-A3B-MTP-nextn.gguf', gguf([OTHER]))
    const plain = file('mtpnames/model.gguf', gguf([NEXTN], { arch: 'x', kvs: [layers('x', 1)] }))
    expect(await ggufHasMtpHead([named])).toBe(false)
    expect(await ggufHasMtpHead([plain])).toBe(true)
  })
  it('the same file answers the table and the head in one read (cached by path, size, mtime)', async () => {
    const p = file('mtpboth/m.gguf', gguf([BIG, NEXTN], { kvs: [layers('qwen4exp', 1)] }))
    expect(await ggufTableBytes([p])).toBe(256 * 262144 * 80 / 32 * 34)
    expect(await ggufHasMtpHead([p])).toBe(true)
  })
})
