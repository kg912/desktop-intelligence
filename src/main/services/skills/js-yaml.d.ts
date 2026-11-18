// Minimal types for js-yaml v4 (a direct dependency since 3.4.30; no @types package). Only what the skills code uses.
declare module 'js-yaml' {
  export const CORE_SCHEMA: unknown
  export function load(str: string, opts?: { schema?: unknown; filename?: string; json?: boolean }): unknown
  export function dump(obj: unknown, opts?: { schema?: unknown; lineWidth?: number; noRefs?: boolean; quotingType?: '"' | "'" }): string
}
