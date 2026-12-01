#!/usr/bin/env node
/**
 * Provider settings smoke (specs/provider-settings.md U13) on the real app, dev or packaged:
 *
 *   node scripts/e2e/provider-settings.mjs [--packaged "<path>.app"]
 *
 * No keys and no real provider: Ollama is pointed at a stub server on 127.0.0.1 that logs every request body, on a
 * throwaway profile under /tmp/di-e2e (the user's settings and LM Studio are never touched). Checks, in order:
 *   1. a chat request carries the saved model and sampling (stub log);
 *   2. Settings → Provider: a temperature change saves with no reload and no restart, and the NEXT request carries it;
 *   3. selecting another provider shows the restart banner and Save & Restart; Discard leaves everything as it was.
 * Prints PASS/FAIL per check and exits non-zero on any failure. Driven through scripts/e2e/di.mjs (CDP).
 */
import { createServer } from 'node:http'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, rmSync, writeFileSync, readFileSync, openSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const WORK = '/tmp/di-e2e'
const PROFILE = join(WORK, 'profile-provider-smoke')
const LOG = join(WORK, 'app.log')
const SHOTS = join(WORK, 'provider-smoke')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Async on purpose: the stub server lives in this process, so a blocking call would stall every request it serves.
const run = promisify(execFile)
const di = async (...args) => (await run('node', [join(ROOT, 'scripts/e2e/di.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' })).stdout
const evalJs = async (expr) => JSON.parse((await di('eval', expr)).trim())
const results = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }

// ── stub Ollama ─────────────────────────────────────────────────────────────
const bodies = []
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    console.log(`stub: ${req.method} ${req.url} (${raw.length} bytes)`)
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ models: [{ name: 'stub-model' }] })) }
    if (req.url === '/api/chat') {
      bodies.push(JSON.parse(raw))
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.write(JSON.stringify({ message: { content: 'stub reply' }, done: false }) + '\n')
      return res.end(JSON.stringify({ done: true, eval_count: 2, prompt_eval_count: 50 }) + '\n')
    }
    res.writeHead(404); res.end()
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
console.log(`stub Ollama on 127.0.0.1:${port}`)

// ── profile and launch ──────────────────────────────────────────────────────
const SEED = { backendProvider: 'ollama', ollamaBaseUrl: `http://127.0.0.1:${port}`, ollamaModel: 'stub-model', modelId: 'stub-model', contextLength: 32768, temperature: 0.3, topP: 0.8, maxOutputTokens: 1234, repeatPenalty: 1.2 }
await di('stop')
rmSync(PROFILE, { recursive: true, force: true })
mkdirSync(PROFILE, { recursive: true })
mkdirSync(SHOTS, { recursive: true })
writeFileSync(join(PROFILE, 'app-settings.json'), JSON.stringify(SEED, null, 2))
const settings = () => JSON.parse(readFileSync(join(PROFILE, 'app-settings.json'), 'utf8'))

const pi = process.argv.indexOf('--packaged')
const packaged = pi >= 0 ? process.argv[pi + 1] : null
let cmd, args
if (packaged) {
  const macos = join(packaged, 'Contents', 'MacOS')
  if (!existsSync(macos)) throw new Error(`no ${macos}`)
  cmd = join(macos, readdirSync(macos)[0])
  args = ['--remote-debugging-port=9222', '--inspect=9229', `--user-data-dir=${PROFILE}`]
} else {
  cmd = join(ROOT, 'node_modules', '.bin', 'electron-vite')
  args = ['dev', '--remoteDebuggingPort', '9222', '--inspect', '9229', '--', `--user-data-dir=${PROFILE}`]
}
const child = spawn(cmd, args, { cwd: ROOT, detached: true, stdio: ['ignore', openSync(LOG, 'w'), openSync(LOG, 'a')] })
child.unref()
writeFileSync(join(WORK, 'pid'), String(child.pid))
console.log(`${packaged ? 'packaged' : 'dev'} app pid ${child.pid}; log ${LOG}`)

try {
  for (let i = 0; ; i++) {
    if (i > 120) throw new Error('no window in 120 s')
    await sleep(1000)
    try { if (await evalJs("!!document.querySelector('textarea')")) break } catch { /* not up */ }
  }

  // 1. The saved model and sampling reach the request.
  await di('send', 'hello')
  await di('wait-idle', '60')
  const b1 = bodies.at(-1)
  check('request carries the saved model and sampling', !!b1 && b1.model === 'stub-model' && b1.options?.temperature === 0.3 && b1.options?.top_p === 0.8 && b1.options?.num_predict === 1234 && !('repeat_penalty' in (b1.options ?? {})),
    JSON.stringify({ model: b1?.model, options: b1?.options }))

  // 2. Temperature: persisted, no reload, no restart, next request carries it.
  await evalJs("(() => { [...document.querySelectorAll('button')].find((b) => /^settings$/i.test(b.getAttribute('aria-label') || b.title || '')).click(); return true })()")
  await sleep(1500)
  await di('screenshot', join(SHOTS, '1-ollama-running.png'))
  const pidBefore = child.pid
  await evalJs(`(() => {
    const el = document.querySelector('input[aria-label="Temperature"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.9')
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    return true
  })()`)
  await sleep(300)
  await evalJs("(() => { [...document.querySelectorAll('footer button')].find((b) => b.textContent === 'Save settings').click(); return true })()")
  await sleep(1500)
  const footer = await evalJs("document.querySelector('footer').textContent")
  const log = readFileSync(LOG, 'utf8')
  check('temperature saved (settings file 0.9, footer "Settings saved.")', settings().temperature === 0.9 && /Settings saved\./.test(footer), footer)
  check('no model reload and no lms call', !/\[Settings\] Reloading|Running: lms (unload|load)/.test(log))
  const changed = Object.keys(SEED).filter((k) => k !== 'temperature' && settings()[k] !== SEED[k])
  check('every other saved value is unchanged', changed.length === 0, changed.join(', '))
  await di('key', 'Escape')
  await evalJs("(() => { const x = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Close settings'); x && x.click(); return true })()")
  await sleep(800)
  await di('send', 'again')
  await di('wait-idle', '60')
  const b2 = bodies.at(-1)
  check('the next request carries the new temperature, same app process (no restart)', b2 !== b1 && b2?.options?.temperature === 0.9 && (() => { try { process.kill(pidBefore, 0); return true } catch { return false } })(),
    JSON.stringify(b2?.options))

  // 3. Switching provider asks for a restart; Discard keeps everything.
  await evalJs("(() => { [...document.querySelectorAll('button')].find((b) => /^settings$/i.test(b.getAttribute('aria-label') || b.title || '')).click(); return true })()")
  await sleep(1500)
  await evalJs("(() => { [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').startsWith('MTPLX')).click(); return true })()")
  await sleep(500)
  await di('screenshot', join(SHOTS, '2-switch-to-mtplx-pending.png'))
  const pending = await evalJs(`(() => ({
    banner: document.querySelector('[role="status"]')?.textContent ?? '',
    locked: document.querySelector('[aria-label="Context and sampling"]')?.getAttribute('aria-disabled'),
    buttons: [...document.querySelectorAll('footer button')].map((b) => b.textContent),
  }))()`)
  check('provider switch shows the restart banner, locks the right column, offers Discard / Save & Restart',
    /Restart required for the provider change/.test(pending.banner) && pending.locked === 'true' && pending.buttons.join('|') === 'Discard|Save & Restart', JSON.stringify(pending))
  await evalJs("(() => { [...document.querySelectorAll('footer button')].find((b) => b.textContent === 'Discard').click(); return true })()")
  await sleep(500)
  check('Discard: no banner, provider still ollama on disk', await evalJs("!document.querySelector('[role=\"status\"]')") && settings().backendProvider === 'ollama')
} catch (e) {
  check('smoke ran to the end', false, e.message)
} finally {
  try { await di('stop') } catch { /* already gone */ }
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
  server.close()
}
console.log(`screenshots in ${SHOTS}`)
process.exit(results.every(Boolean) ? 0 : 1)
