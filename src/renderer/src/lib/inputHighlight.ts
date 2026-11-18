/**
 * inputHighlight — pure (text) → HTML for the composer's highlight mirror (specs/INPUT_BOX_SPEC.html §3, §5).
 * The output is escaped HTML built from the user's own text; nothing is evaluated.
 */

/** P1 length tiers: full highlight up to 4,000 chars, skill tokens + fences to 12,000, no mirror above. */
export const FULL_TIER_MAX = 4_000
export const LITE_TIER_MAX = 12_000
export type HighlightTier = 'full' | 'lite' | 'off'

export function tierFor(length: number): HighlightTier {
  return length <= FULL_TIER_MAX ? 'full' : length <= LITE_TIER_MAX ? 'lite' : 'off'
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** A trailing newline gets a zero-width space so the last, empty line has height in the mirror. */
export function highlight(text: string): string {
  const html = escapeHtml(text)
  return text.endsWith('\n') ? html + '​' : html
}
