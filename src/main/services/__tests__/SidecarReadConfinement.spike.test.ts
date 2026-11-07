// Multi-agent file access, Phase 0 item 9 (spec 3.12): can the Python sidecar run with denyRead [home] plus allowRead
// for its interpreter, venv, script folder and workspace? Real srt sandbox, real sidecar, a local fake OpenRouter.
// Off by default: DI_SPIKE_SIDECAR_READ=1 npx vitest run src/main/services/__tests__/SidecarReadConfinement.spike.test.ts
import { describe, it, expect, vi, afterAll } from 'vitest'
import { createServer, type Server } from 'http'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join, resolve } from 'path'
import { randomBytes } from 'crypto'
import { quote } from 'shell-quote'
import type { AgentEvent } from '../../../shared/types'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/di-sidecar-spike-userdata' } }))

import { MultiAgentSidecarManager } from '../MultiAgentSidecarManager'
import { srtBackend } from '../sandbox/sandboxServiceInstance'
import type { SandboxRunSpec } from '../sandbox/types'
import { isInside } from '../fs/pathPolicy'

const ROOT = resolve(__dirname, '../../../..')
const SCRIPT = join(ROOT, 'resources/python/multi_agent_sidecar.py')
const PYTHON = process.env.DI_SIDECAR_PYTHON ?? join(ROOT, 'node_modules/.cache/di-sidecar-venv/bin/python')
const ON = process.env.DI_SPIKE_SIDECAR_READ === '1' && process.platform === 'darwin' && existsSync(PYTHON)

/** What the interpreter needs to read: its venv (sys.prefix) and its real base install (sys.base_prefix), each only when under home. */
function interpreterDirs(python: string, home: string): string[] {
  const [prefix, base] = execFileSync(python, ['-c', 'import sys, os; print(os.path.realpath(sys.prefix)); print(os.path.realpath(sys.base_prefix))']).toString().trim().split('\n')
  return [prefix, base].filter((p) => isInside(home, p))
}

function fakeOpenRouter(): Promise<{ url: string; close: () => Promise<void> }> {
  const reply = (system: string): string =>
    system.includes('orchestrator of a team') ? JSON.stringify([{ id: '1.1', label: 'Answer', role: 'Analyst', dependsOn: [] }])
      : system.includes('strict reviewer') ? '{"score": 5, "reason": "ok", "issues": []}'
      : system.includes('synthesize') ? 'Final [1.1].'
      : 'The answer is 42, as the task states, and nothing in the run contradicts it.\n\n```claims\n[]\n```'
  const server: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw) as { messages: Array<{ content: string }> }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply(body.messages[0].content) } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.0001 } })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => {
    const a = server.address()
    r({ url: `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`, close: () => new Promise<void>((c) => server.close(() => c())) })
  }))
}

describe.skipIf(!ON)('sidecar read confinement spike (spec 3.12)', () => {
  const home = realpathSync(homedir())
  const base = join(home, `.di-spike-${randomBytes(4).toString('hex')}`)
  const workspace = join(base, 'ws')
  const secret = join(base, 'granted', 'secret.txt')
  afterAll(async () => {
    await srtBackend.shutdown()
    rmSync(base, { recursive: true, force: true })
  })

  it('starts, answers /health, completes a run, and cannot read a file elsewhere under home', async () => {
    mkdirSync(workspace, { recursive: true })
    mkdirSync(dirname(secret), { recursive: true })
    writeFileSync(secret, 'private notes\n')
    const allowRead = [...new Set([realpathSync(dirname(SCRIPT)), ...interpreterDirs(PYTHON, home), workspace])]
    console.log(`[spike] allowRead: ${allowRead.map((p) => p.replace(home, '~')).join(', ')}`)
    const confine = (spec: SandboxRunSpec): SandboxRunSpec => ({ ...spec, denyRead: [home], allowRead })

    // 1. The probe: the same confinement, a one-line Python read of a file under home outside allowRead.
    const probe = await srtBackend.spawnPersistent(confine({
      workspaceDir: workspace, command: quote([PYTHON, '-c', `import sys\ntry:\n  open(${JSON.stringify(secret)}).read(); print('READ')\nexcept OSError as e:\n  print('DENIED', e.errno)`]),
      executionProfile: 'lightweight', allowedDomains: [], allowWrite: [workspace], denyRead: [], timeoutMs: 0, maxRssMb: 512, callerLabel: 'spike-probe',
    }))
    let out = ''
    probe.stdout.on('data', (d: Buffer) => (out += d.toString()))
    probe.stderr.on('data', (d: Buffer) => (out += d.toString()))
    await new Promise((r) => probe.once('exit', r))
    console.log(`[spike] probe: ${out.trim()}`)
    expect(out.trim()).toBe('DENIED 1')

    // 2. The real sidecar under the same confinement.
    const fake = await fakeOpenRouter()
    const mgr = new MultiAgentSidecarManager({ healthIntervalMs: 60_000, spawnSidecar: (spec) => srtBackend.spawnPersistent(confine(spec)) })
    mgr.configure({ scriptPath: SCRIPT, workspaceDir: workspace, pythonPath: PYTHON, openRouterBaseUrl: fake.url })
    const t0 = Date.now()
    await mgr.start()
    console.log(`[spike] sidecar healthy after ${Date.now() - t0} ms`)
    const events: AgentEvent[] = []
    const done = new Promise<void>((r) => mgr.on('event', (e: AgentEvent) => {
      events.push(e)
      if (e.type === 'hitl_pause' && e.agentId === 'orchestrator') void mgr.respondHitl({ runId: e.runId, agentId: 'orchestrator', approved: true })
      if (e.type === 'task_complete' || e.type === 'task_failed') r()
    }))
    const started = await mgr.startRun({
      chatId: 'spike', task: 'What is the answer?', openRouterApiKey: 'k', currentDateTime: 'Current date and time: x.', tools: [],
      config: { maxAgents: 1, maxToolRounds: 2, budgetCapUsd: 1, models: { orchestrator: 'f/o', worker: 'f/w', reflection: 'f/r', synthesizer: 'f/s' },
        reflectionPassThreshold: 1, maxRetriesPerAgent: 0, hitlTimeoutMs: 30_000, requirePermissions: false, reasoningEffort: 'off',
        onRetryExhausted: 'degrade', claimFormat: 'snippet', judgeEvidenceMode: 'excerpts', dataCollection: 'allow' },
    })
    expect(started.ok).toBe(true)
    await done
    console.log(`[spike] run ended with ${events.at(-1)?.type}: ${JSON.stringify(events.at(-1)).slice(0, 400)}`)
    for (const e of events) if (e.type === 'agent_failed' || e.type === 'agent_degraded') console.log('[spike] ' + JSON.stringify(e).slice(0, 300))
    expect(events.at(-1)?.type).toBe('task_complete')
    await mgr.stop()
    await fake.close()
  }, 120_000)
})
