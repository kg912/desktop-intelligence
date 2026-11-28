// Scenarios whose invariants are not met yet (spec §6). A registered case runs as it.fails, so the suite stays green
// while the gap list is explicit, and a fix that makes it pass turns it red until its entry is removed here.
// Keys: "<scenario id>" for every flavour, or "<scenario id>@<flavour>" for one.
import { it } from 'vitest'

export type Gap = { invariant: string; note: string; area: string }

// Every gap recorded in the baseline (specs/research/agent-loop-fault-baseline.md) is closed. Add an entry only with
// a written reason, e.g. 'T99@ollama': { invariant: 'I2', note: 'why it cannot pass yet', area: 'file / function' }.
export const KNOWN_GAPS: Record<string, Gap> = {}

export function gapFor(id: string, flavour: string): Gap | undefined {
  return KNOWN_GAPS[`${id}@${flavour}`] ?? KNOWN_GAPS[id]
}

/** `it` for a scenario that must pass, `it.fails` for a registered gap. */
export function caseFor(id: string, flavour: string): typeof it | typeof it.fails {
  return gapFor(id, flavour) ? it.fails : it
}
