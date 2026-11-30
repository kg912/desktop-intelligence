// The VM engine's runtime (specs/agent-shell-and-parity.md D19, decisions of 2026-11-30). The only place that loads
// microsandbox, through a dynamic import, so with the shell off nothing of it is loaded (section 6). MSB_HOME: the
// engine's Unix socket paths must stay under 104 bytes, so the engine gets a short symlink in the home folder
// (`~/.di-vm`, at most 53 characters) to the real data in the app's data folder; the engine does not resolve it
// (spike, agent-shell-spikes.md). Anything else at that path is refused, never followed or replaced.

import { lstatSync, mkdirSync, chmodSync, readlinkSync, symlinkSync } from 'fs'
import { join } from 'path'

export const MSB_HOME_MAX = 53
const LINK_NAME = '.di-vm'

export function ensureMsbHome(home: string, userData: string): { ok: true; msbHome: string; real: string } | { ok: false; reason: string } {
  const link = join(home, LINK_NAME)
  const real = join(userData, 'vm')
  if (link.length > MSB_HOME_MAX) return { ok: false, reason: `The home folder path is too long for the virtual machine engine (its link must be at most ${MSB_HOME_MAX} characters).` }
  mkdirSync(real, { recursive: true, mode: 0o700 })
  chmodSync(real, 0o700)
  let st: ReturnType<typeof lstatSync> | null = null
  try { st = lstatSync(link) } catch { st = null }
  if (!st) symlinkSync(real, link)
  else if (!st.isSymbolicLink() || readlinkSync(link) !== real) return { ok: false, reason: `${link} exists and is not the app's link; remove it to use the virtual machine.` }
  return { ok: true, msbHome: link, real }
}

type Microsandbox = typeof import('microsandbox')
let loaded: Promise<Microsandbox> | null = null

/** Load the SDK once, with MSB_HOME set first (the native layer reads it at its first call). */
export function loadMicrosandbox(msbHome: string): Promise<Microsandbox> {
  process.env.MSB_HOME = msbHome
  loaded ??= (async () => await import('microsandbox'))()
  return loaded
}
