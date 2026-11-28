// Every scenario group, for the self-test's encoding coverage check and the baseline report.
import type { ScenarioCase } from './run'
import { TRANSPORT, FINISH } from './transport'
import { TOOLS } from './tools'
import { REASONING, USAGE } from './reasoning'
import { CONTEXT, LIFECYCLE } from './lifecycle'

export const GROUPS: Record<string, ScenarioCase[]> = { TRANSPORT, FINISH, TOOLS, REASONING, USAGE, CONTEXT, LIFECYCLE }
export const CATALOGUE: ScenarioCase[] = Object.values(GROUPS).flat()
