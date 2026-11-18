/**
 * Skill rows in history (SKILLS spec §05 "Reopened chats"): whether the hash that loaded is still the installed
 * version, an earlier one, or the skill was removed. One IPC per distinct (slug, hash), cached until skills:changed.
 * Also the two actions a row can take, sent as window events that Layout owns (it knows the active chat and opens
 * Settings), so chat rows import nothing from the settings or layout code.
 */
import { useEffect, useState } from 'react'
import type { SkillBlock } from '../../../shared/skills'

type VersionState = 'current' | 'earlier' | 'removed'
const cache = new Map<string, Promise<VersionState>>()
let subscribed = false

function versionOf(slug: string, hash: string): Promise<VersionState> {
  if (!subscribed && window.api?.onSkillsChanged) { subscribed = true; window.api.onSkillsChanged(() => cache.clear()) }
  const key = `${slug}\0${hash}`
  let p = cache.get(key)
  if (!p) {
    p = (window.api?.skillsVersionState?.([{ slug, contentHash: hash }]) ?? Promise.resolve(['current' as const]))
      .then((r) => r?.[0] ?? 'current')
      .catch(() => 'current' as const)
    cache.set(key, p)
  }
  return p
}

/** 'current' until known; only loaded rows are checked. */
export function useSkillVersion(b: SkillBlock): VersionState {
  const [state, setState] = useState<VersionState>('current')
  const check = b.phase === 'done' && !!b.contentHash
  useEffect(() => {
    if (!check) return
    let live = true
    versionOf(b.slug, b.contentHash).then((s) => { if (live) setState(s) })
    return () => { live = false }
  }, [check, b.slug, b.contentHash])
  return state
}

export type SkillsBrowserTab = 'overview' | 'files' | 'impact' | 'security' | 'source'
export const OPEN_SKILLS_EVENT = 'di:open-skills'
export const SKILL_CHAT_EVENT = 'di:skill-chat'

export function openSkillsBrowser(slug?: string, tab: SkillsBrowserTab = 'overview'): void {
  window.dispatchEvent(new CustomEvent(OPEN_SKILLS_EVENT, { detail: { slug, tab } }))
}

/** 'disable' = "Don't use in this chat" (the only sticky state, §16); 'no-auto' = "Never auto-load this skill". */
export function skillChatAction(kind: 'disable' | 'no-auto', slug: string): void {
  window.dispatchEvent(new CustomEvent(SKILL_CHAT_EVENT, { detail: { kind, slug } }))
}

/** Version state of every loaded skill block in a message, by block id (for grouping: only current rows merge). */
export function useSkillVersions(blocks: SkillBlock[]): Record<string, VersionState> {
  const [map, setMap] = useState<Record<string, VersionState>>({})
  const key = blocks.map((b) => `${b.id}:${b.slug}:${b.contentHash}`).join('|')
  useEffect(() => {
    if (!blocks.length) return
    let live = true
    Promise.all(blocks.map((b) => versionOf(b.slug, b.contentHash).then((s) => [b.id, s] as const)))
      .then((pairs) => { if (live) setMap(Object.fromEntries(pairs)) })
    return () => { live = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return map
}
