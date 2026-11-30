// D19 (g): named hosts (registries, custom, bash_request_network) stay hidden while HTTPS to an allowed name fails on
// the pinned engine. Bumping the pin must re-run that spike (scripts/spike-shell-vm.mjs, section F) and revisit
// NAMED_HOSTS_HTTPS in src/shared/agentTools.ts; this test fails on any pin change so that cannot be skipped.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

describe('engine pin', () => {
  it('microsandbox and its platform package are pinned together at the version the named-hosts spike ran on', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../../../../package.json'), 'utf8'))
    const pins = [pkg.dependencies.microsandbox, pkg.dependencies['@superradcompany/microsandbox-darwin-arm64']]
    expect(pins, 'Engine pin changed: re-run the named-hosts HTTPS spike, then update NAMED_HOSTS_HTTPS and this pin.').toEqual(['0.8.3', '0.8.3'])
  })
})
