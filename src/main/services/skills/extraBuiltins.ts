// Built-in skills that are not cut out of BASE_SYSTEM_PROMPT (they are real skills from the start, whatever the
// prompt split flag says). The skill-builder skill (§08) lands here in Phase 6.
export const EXTRA_BUILTINS: Array<{ slug: string; description: string; body: string; requiresTools?: string[] }> = []
