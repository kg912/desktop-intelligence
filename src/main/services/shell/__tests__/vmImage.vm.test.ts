// Tag `vm` (real VM): specs/agent-shell-and-parity.md X36 and the user's image decision of 2026-11-30, end to end on
// this Mac. Runs with DI_VM=1 (network for the first pull; ~1 GB cached in a short MSB_HOME under /tmp); skipped, not
// failed, otherwise.
import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { setupImage, verifyImage, imagePatches, VM_BASE_IMAGE, type VmImageManifest } from '../vmImage'
import { loadMicrosandbox } from '../vmRuntime'

const ON = process.env.DI_VM === '1' && process.platform === 'darwin' && process.arch === 'arm64'
const HOME = '/tmp/di-vm-test-home'
// Its own data folder: setup deletes and rebuilds the extras, which the backend test's sandboxes use concurrently.
const DATA = '/tmp/di-vm-test-data-image'

describe.skipIf(!ON)('vm: guest image setup', () => {
  it('derives the image, verifies it, and a patched sandbox has no setuid file and working rg and jq as uid 1000', async () => {
    mkdirSync(HOME, { recursive: true }); mkdirSync(DATA, { recursive: true })
    const sdk = await loadMicrosandbox(HOME)
    const m: VmImageManifest = await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: join(DATA, 'image.json') })
    expect(m.setuid.length).toBeGreaterThan(5)
    expect(m.extras.map((e) => e.guestPath)).toEqual(expect.arrayContaining(['/usr/bin/jq', '/usr/bin/rg']))
    expect(await verifyImage(m, HOME, join(DATA, 'extras', 'root'))).toEqual({ ok: true })
    const sb = await sdk.Sandbox.builder('di-shell-test-image').image(VM_BASE_IMAGE).replace().user('1000')
      .network((n) => n.policy({ defaultEgress: 'deny', defaultIngress: 'deny', rules: [] }))
      .patch((p) => imagePatches(m, join(DATA, 'extras', 'root'))(p)).create()
    const o = await sb.shell(`id -u; find / -xdev \\( -perm -4000 -o -perm -2000 \\) -type f 2>/dev/null | wc -l; rg --version | head -1; echo '{"x":7}' | jq .x; sudo -n true 2>&1 | head -1`)
    await sb.stop()
    expect(o.stdout().trim().split('\n').slice(0, 4)).toEqual(['1000', '0', 'ripgrep 13.0.0', '7'])
    const extra = join(DATA, 'extras', 'root', 'usr', 'bin', 'jq')
    const orig = readFileSync(extra)
    writeFileSync(extra, 'tampered')
    expect((await verifyImage(m, HOME, join(DATA, 'extras', 'root'))).ok).toBe(false)
    writeFileSync(extra, orig)
  }, 600_000)
})
