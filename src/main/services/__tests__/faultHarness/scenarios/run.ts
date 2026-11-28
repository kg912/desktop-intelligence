// Shared runner: one test per scenario × flavour; generic invariants plus the scenario's own checks. With
// FAULT_REPORT=<file> each case appends a JSON line (scenario, flavour, terminal, violations) for the baseline report.
import { appendFileSync } from 'fs'
import { beforeAll, describe, expect } from 'vitest'
import { makeHarness, type Harness, type TurnOutcome } from '../harness'
import { checkInvariants } from '../invariants'
import { caseFor, gapFor } from '../knownGaps'
import type { ProviderFlavour, Scenario } from '../script'

export type ScenarioCase = Scenario & {
  /** Extra checks for this scenario: return violation strings (empty = fine). */
  check?: (o: TurnOutcome, h: Harness) => string[] | Promise<string[]>
  /** Ground-truth override per request (clean completion read in full), when the script shape cannot say. */
  clean?: boolean[]
}

export function record(id: string, flavour: string, o: TurnOutcome | null, violations: string[], kind = 'scenario'): void {
  const file = process.env.FAULT_REPORT
  if (!file) return
  appendFileSync(file, JSON.stringify({ kind, id, flavour, terminal: o?.terminal ?? 'ERROR', violations, gap: !!gapFor(id, flavour), errors: o?.errors.map((e) => e.slice(0, 160)) }) + '\n')
}

export function runScenarios(group: string, cases: ScenarioCase[]): void {
  describe(group, () => {
    let h: Harness
    beforeAll(async () => { h = await makeHarness() })
    for (const sc of cases) {
      for (const flavour of sc.providers) {
        caseFor(sc.id, flavour)(`${sc.id} ${sc.title} [${flavour}]`, async () => {
          const o = await h.runTurn(sc, flavour as ProviderFlavour, { cleanByIndex: sc.clean })
          const violations = [...checkInvariants(o, sc), ...((await sc.check?.(o, h)) ?? [])]
          if (o.terminal !== sc.expect) violations.unshift(`terminal ${o.terminal}, expected ${sc.expect}`)
          record(sc.id, flavour, o, violations)
          expect(violations).toEqual([])
        }, 60_000)
      }
    }
  })
}
