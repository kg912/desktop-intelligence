// Where the text goes (SKILL_SCREENER_SPEC §06): computed from the provider and its configured address, never from
// the provider's name alone, because the Ollama and MTPLX base URLs are user-editable. Syntactic only: no DNS lookup,
// no network call. A name that resolves to a loopback address through a hosts file counts as remote, which errs on
// the side of telling the user more.

import type { BackendProvider } from '../../../shared/types'
import type { Locality } from '../../../shared/skills'

export interface EndpointClass {
  locality: Locality
  /** What the user is told: a host[:port], or the cloud provider. */
  destination: string
  /** The host alone, for the copy ("at 127.0.0.1"). */
  host?: string
}

const ipv4 = (h: string): number[] | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return null
  const o = m.slice(1).map(Number)
  return o.every((n) => n <= 255) ? o : null
}

function hostLocality(host: string): Locality {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1') return 'this-machine'
  const v4 = ipv4(h)
  if (v4) {
    const [a, b] = v4
    if (a === 127) return 'this-machine'
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return 'network'
    return 'remote'
  }
  if (h.includes(':')) {
    const first = parseInt(h.split(':')[0] || '0', 16)
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return 'network'
    return 'remote'
  }
  if (h.endsWith('.local')) return 'network'
  return 'remote'
}

export const PROVIDER_LABEL: Record<string, string> = { lmstudio: 'LM Studio', mtplx: 'MTPLX', ollama: 'Ollama', nvidia: 'NVIDIA', openrouter: 'OpenRouter' }

export const LOCALITY_LABEL: Record<Locality, string> = {
  'this-machine': 'stays on this machine',
  network: 'sent to another computer on your network',
  remote: 'leaves this machine',
}

export function classifyEndpoint(provider: BackendProvider, baseUrl: string): EndpointClass {
  if (provider === 'openrouter') return { locality: 'remote', destination: 'OpenRouter and the model provider it routes to', host: 'openrouter.ai' }
  if (provider === 'nvidia') return { locality: 'remote', destination: 'NVIDIA (integrate.api.nvidia.com)', host: 'integrate.api.nvidia.com' }
  let u: URL
  try { u = new URL(baseUrl) } catch { return { locality: 'remote', destination: baseUrl || '(unparsable address)' } }
  if (!u.hostname) return { locality: 'remote', destination: baseUrl }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  return { locality: hostLocality(u.hostname), destination: u.host, host }
}
