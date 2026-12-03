// specs/agent-harness-reliability.md section 7: the acceptance fixture repository (the same content as
// resources/python/fixture_repo.py). A README of about 19,000 characters linking FEATURES.md, INSTALLATION.md and
// CHANGELOG.md; stale content ("Version 1.0"); six small PNGs, one misspelled (sanbox.png); a docs/ folder the README
// does not link. Paths are relative; `textFiles` maps them under a root for the fault harness's file service.
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
export const LINKED = ['FEATURES.md', 'INSTALLATION.md', 'CHANGELOG.md'] as const
export const IMAGES = ['logo.png', 'chat.png', 'settings.png', 'agents.png', 'shell.png', 'sanbox.png'] as const

function filler(title: string, chars: number): string {
  const lines: string[] = []
  let n = 0
  while (n < chars) {
    const line = `${title} paragraph ${lines.length}: this describes Version 1.0 behaviour that is now out of date.\n`
    lines.push(line)
    n += line.length
  }
  return lines.join('')
}

const title = (name: string): string => name.slice(0, -3).charAt(0) + name.slice(1, -3).toLowerCase()

export function fixtureText(): Record<string, string> {
  const head = '# Project\n\nVersion 1.0\n\nSee [Features](FEATURES.md), [Installation](INSTALLATION.md) and [Changelog](CHANGELOG.md).\n\n![Sandbox](app_images/sanbox.png)\n\n'
  const files: Record<string, string> = { 'README.md': head + filler('README', 19_000 - head.length) }
  for (const name of LINKED) files[name] = `# ${title(name)}\n\nVersion 1.0\n\n` + filler(name.slice(0, -3), 6_000)
  files['docs/internal.md'] = '# Internal notes\n\nNot linked from the README.\n'
  for (let i = 1; i <= 12; i++) files[`docs/page${String(i).padStart(2, '0')}.md`] = `# Page ${i}\n\nAn unlinked page.\n`
  return files
}

/** The text files keyed by absolute path under `root` (the fault harness's fake file service). */
export const textFiles = (root: string): Record<string, string> =>
  Object.fromEntries(Object.entries(fixtureText()).map(([rel, text]) => [join(root, rel), text]))

/** Writes the whole fixture, PNGs included, into `root`. */
export function writeFixture(root: string): void {
  for (const [rel, text] of Object.entries(fixtureText())) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text) }
  mkdirSync(join(root, 'app_images'), { recursive: true })
  for (const name of IMAGES) writeFileSync(join(root, 'app_images', name), PNG)
}
