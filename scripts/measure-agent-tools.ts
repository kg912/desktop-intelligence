// Agent parity part 2, Phase F budgets: web_fetch over the real internet (median of N per URL, parse included) and the
// cached project-context read. Prints JSON. Run: node --import tsx scripts/measure-agent-tools.ts
import { mkdtempSync, writeFileSync, rmSync, realpathSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { webFetch } from '../src/main/services/web/WebFetchService'
import { ProjectContextService } from '../src/main/services/fs/ProjectContextService'
import { fsRead } from '../src/main/services/fs/fsOps'
import { realFsDeps, resolveTarget } from '../src/main/services/fs/pathPolicy'

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

async function fetchBudget(url: string, n = 7) {
  const ms: number[] = []
  let chars = 0
  let first = ''
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    const out = await webFetch({ url })
    ms.push(performance.now() - t0)
    chars = out.length
    first = out.split('\n').slice(0, 2).join(' | ')
  }
  return { url, n, medianMs: Math.round(median(ms)), minMs: Math.round(Math.min(...ms)), maxMs: Math.round(Math.max(...ms)), chars, head: first.slice(0, 120) }
}

async function contextBudget(n = 50) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'di-pc-budget-')))
  try {
    writeFileSync(join(base, 'CLAUDE.md'), Array.from({ length: 400 }, (_, i) => `Rule ${i}: keep diffs small and run the tests.`).join('\n'))
    const deps = realFsDeps({ homedir: tmpdir(), userDataDir: join(base, 'ud'), credentialEntries: [] })
    const grants = [{ path: base, access: 'read' as const, askBeforeEdit: true }]
    const svc = new ProjectContextService({
      resolve: (p) => resolveTarget(p, deps),
      stat: (real) => { const st = statSync(real, { throwIfNoEntry: false }); return st ? { mtimeMs: st.mtimeMs, size: st.size } : null },
      read: async (real, _c, maxChars) => (await fsRead({ grants, blockedNames: [], deps }, { path: real, limit: 5000, maxChars })).text,
    })
    const t0 = performance.now()
    const files = await svc.load('c', [base])
    const coldMs = performance.now() - t0
    const ms: number[] = []
    for (let i = 0; i < n; i++) { const t = performance.now(); await svc.load('c', [base]); ms.push(performance.now() - t) }
    return { chars: files[0]?.text.length, coldMsInProcessRead: +coldMs.toFixed(2), cachedMedianMs: +median(ms).toFixed(3), cachedMaxMs: +Math.max(...ms).toFixed(3), n }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

const urls = process.argv.slice(2).length ? process.argv.slice(2) : ['https://example.com/', 'https://en.wikipedia.org/wiki/Server-side_request_forgery', 'https://www.rfc-editor.org/rfc/rfc9110.html']
void (async () => {
  const out: Record<string, unknown> = { projectContext: await contextBudget(), fetch: [] as unknown[] }
  for (const u of urls) {
    try { (out.fetch as unknown[]).push(await fetchBudget(u)) } catch (e) { (out.fetch as unknown[]).push({ url: u, error: (e as Error).message }) }
  }
  console.log(JSON.stringify(out, null, 2))
})()
