/**
 * The skills framework's SkillIndexProvider (INPUT_BOX_SPEC §4 seam; SKILLS spec §05 "Provider contract").
 * One IPC call at start and one per skills:changed — never per keystroke. Ready only when there is something to
 * list, so with no skills installed the composer behaves exactly as without the framework.
 */
import { registerSkillIndexProvider, type SkillCommandInfo, type SkillIndexProvider } from './skillIndex'

type Api = Pick<Window['api'], 'skillsCommandList' | 'onSkillsChanged'>

export function startSkillsProvider(api: Api = window.api): SkillIndexProvider {
  let rows: SkillCommandInfo[] = []
  const subs = new Set<() => void>()
  const provider: SkillIndexProvider = {
    get state() { return rows.length ? 'ready' : 'unavailable' },
    list: () => rows,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn) } },
  }
  const refresh = (): void => {
    api.skillsCommandList()
      .then((r) => { rows = r ?? []; for (const fn of subs) fn() })
      .catch((err) => console.warn('[Skills] command list failed:', err))
  }
  registerSkillIndexProvider(provider)
  api.onSkillsChanged(refresh)
  refresh()
  return provider
}
