import { describe, it, expect } from 'vitest'
import { parseLsofListeners, candidatePorts, rankServers, OTHER_BACKEND_PORTS, WELL_KNOWN_PORTS, type FoundServer } from '../mtplxDiscovery'

const LSOF = [
  'p101', 'cControlCenter', 'n*:7000', 'n*:5000',
  'p202', 'cpython3.11', 'n127.0.0.1:8123', 'n[::1]:8123',
  'p303', 'cLM Studio', 'n127.0.0.1:1234',
  'p404', 'cnode', 'n192.168.1.20:3000',
  'p505', 'cweird', 'nnoport',
  'p606', 'ccurl', 'n127.0.0.1:99999',
].join('\n')

describe('parseLsofListeners', () => {
  it('keeps loopback and wildcard listeners with their command, one entry per port', () => {
    expect(parseLsofListeners(LSOF)).toEqual([
      { port: 7000, command: 'ControlCenter' },
      { port: 5000, command: 'ControlCenter' },
      { port: 8123, command: 'python3.11' },
      { port: 1234, command: 'LM Studio' },
    ])
  })
  it('drops LAN-bound listeners, malformed addresses and impossible ports', () => {
    const ports = parseLsofListeners(LSOF).map((l) => l.port)
    expect(ports).not.toContain(3000)
    expect(ports).not.toContain(99999)
  })
  it('empty or garbage output gives no listeners', () => {
    expect(parseLsofListeners('')).toEqual([])
    expect(parseLsofListeners('lsof: command not found')).toEqual([])
  })
})

describe('candidatePorts', () => {
  it('listeners first, then extras, then well-known; other backends excluded; no duplicates', () => {
    const c = candidatePorts([{ port: 8123, command: 'x' }, { port: 1234, command: 'LM Studio' }, { port: 8000, command: 'y' }], [6000, 11434])
    expect(c.slice(0, 3)).toEqual([8123, 8000, 6000])
    for (const p of OTHER_BACKEND_PORTS) expect(c).not.toContain(p)
    expect(new Set(c).size).toBe(c.length)
    for (const p of WELL_KNOWN_PORTS) expect(c).toContain(p)
  })
  it('with nothing listening it still probes the well-known ports', () => {
    expect(candidatePorts([])).toEqual([...WELL_KNOWN_PORTS])
  })
})

const srv = (port: number, likelyMtplx: boolean): FoundServer => ({ port, baseUrl: `http://127.0.0.1:${port}`, models: [], command: '', likelyMtplx, unsafePort: false })

describe('rankServers', () => {
  it('MTPLX-looking first, then the saved port, then by port number', () => {
    const ranked = rankServers([srv(9000, false), srv(8000, false), srv(8123, true), srv(8001, false)], 8001)
    expect(ranked.map((s) => s.port)).toEqual([8123, 8001, 8000, 9000])
  })
  it('does not mutate its input', () => {
    const input = [srv(9, false), srv(1, true)]
    rankServers(input)
    expect(input.map((s) => s.port)).toEqual([9, 1])
  })
})
