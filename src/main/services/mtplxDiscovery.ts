/**
 * mtplxDiscovery — find a running MTPLX server when the saved address is wrong.
 *
 * The MTPLX app lets the user pick any port. If it is not the one saved in Settings, Desktop Intelligence used to sit on
 * "MTPLX Offline" with no hint where the server actually was. This lists the TCP ports listening on this machine (lsof)
 * plus a few well-known ones, and asks each whether it answers like an OpenAI-compatible /v1/models endpoint.
 *
 * parseLsofListeners and rankServers are pure so they can be tested without a machine or a network.
 */

import { execFile } from 'child_process'
import axios from 'axios'
import { isUnsafePort } from '../../shared/unsafePorts'

export interface Listener { port: number; command: string }

export interface FoundServer {
  port: number
  /** http://127.0.0.1:<port> */
  baseUrl: string
  models: string[]
  /** Name of the process that owns the port, when lsof told us. */
  command: string
  /** Looks like MTPLX (process name or model id), as opposed to some other OpenAI-compatible server. */
  likelyMtplx: boolean
  /** The port is on the fetch blocked-port list: chat cannot use it (see unsafePorts.ts). */
  unsafePort: boolean
}

/** Ports that belong to other things DI talks to. Never offered as an MTPLX server. */
export const OTHER_BACKEND_PORTS: readonly number[] = [1234, 11434, 7823]

/** Probed even when lsof is unavailable. 8000 is MTPLX's default. */
export const WELL_KNOWN_PORTS: readonly number[] = [8000, 8001, 8080, 8888, 5000, 6000, 9000]

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\]|\*|\[::\]|0\.0\.0\.0)$/

/**
 * Parse `lsof -nP -iTCP -sTCP:LISTEN -Fcn` output. Records are `p<pid>`, `c<command>`, then `n<address>:<port>` lines.
 * Only loopback or wildcard listeners are kept; anything bound to a LAN address is somebody else's server.
 */
export function parseLsofListeners(out: string): Listener[] {
  const seen = new Map<number, Listener>()
  let command = ''
  for (const raw of out.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('p')) command = ''
    else if (line.startsWith('c')) command = line.slice(1)
    else if (line.startsWith('n')) {
      const addr = line.slice(1)
      const i = addr.lastIndexOf(':')
      if (i < 0) continue
      const host = addr.slice(0, i)
      const port = Number(addr.slice(i + 1))
      if (!LOOPBACK.test(host) || !Number.isInteger(port) || port <= 0 || port > 65535) continue
      if (!seen.has(port)) seen.set(port, { port, command })
    }
  }
  return [...seen.values()]
}

/** Ports to probe: every listener, then the well-known ones, minus the other backends, in a stable order. */
export function candidatePorts(listeners: readonly Listener[], extra: readonly number[] = []): number[] {
  const out: number[] = []
  for (const p of [...listeners.map((l) => l.port), ...extra, ...WELL_KNOWN_PORTS]) {
    if (!OTHER_BACKEND_PORTS.includes(p) && !out.includes(p)) out.push(p)
  }
  return out
}

/** MTPLX-looking servers first, then by port; the saved port wins ties so a correct setting stays on top. */
export function rankServers(found: readonly FoundServer[], savedPort?: number): FoundServer[] {
  return [...found].sort((a, b) =>
    Number(b.likelyMtplx) - Number(a.likelyMtplx) ||
    Number(b.port === savedPort) - Number(a.port === savedPort) ||
    a.port - b.port,
  )
}

function listListeners(): Promise<Listener[]> {
  return new Promise((resolve) => {
    // Absolute path: a GUI-launched app's PATH may not include /usr/sbin.
    execFile('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fcn'], { timeout: 3000, maxBuffer: 1 << 20 }, (err, stdout) => {
      resolve(err && !stdout ? [] : parseLsofListeners(String(stdout ?? '')))
    })
  })
}

async function probe(port: number, command: string): Promise<FoundServer | null> {
  try {
    const res = await axios.get(`http://127.0.0.1:${port}/v1/models`, { timeout: 1500, headers: { Accept: 'application/json' } })
    const data = (res.data as { data?: Array<{ id?: unknown }> } | undefined)?.data
    if (!Array.isArray(data)) return null
    const models = data.map((m) => m?.id).filter((id): id is string => typeof id === 'string')
    return {
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      models,
      command,
      likelyMtplx: /mtplx/i.test(command) || models.some((m) => /mtplx/i.test(m)),
      unsafePort: isUnsafePort(port),
    }
  } catch {
    return null
  }
}

/** Look for OpenAI-compatible servers on this machine. Never throws; an empty list means nothing answered. */
export async function findLocalServers(savedPort?: number): Promise<FoundServer[]> {
  const listeners = await listListeners()
  const byPort = new Map(listeners.map((l) => [l.port, l.command]))
  const ports = candidatePorts(listeners, savedPort ? [savedPort] : []).slice(0, 60)
  const results = await Promise.all(ports.map((p) => probe(p, byPort.get(p) ?? '')))
  return rankServers(results.filter((r): r is FoundServer => r !== null), savedPort)
}
