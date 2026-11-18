// Built-in skills that are not cut out of BASE_SYSTEM_PROMPT (they are real skills whatever the prompt split flag
// says). `indexed: false` keeps a skill out of the SKILLS index (reachable by /name and auto-select only), so the
// base prompt does not grow for users who never use it.

export interface ExtraBuiltin { slug: string; description: string; body: string; requiresTools?: string[]; indexed?: boolean }

export const EXTRA_BUILTINS: ExtraBuiltin[] = [
  {
    slug: 'skill-builder',
    indexed: false,
    description: 'Use when the user asks to create, write or change a skill (a reusable instruction file the app can load).',
    body: [
      '# Skill builder',
      'A skill is a SKILL.md file: YAML frontmatter, then markdown instructions the model follows when the skill is loaded.',
      '- name: lowercase letters, digits and hyphens, at most 64 characters.',
      '- description: at most 1,024 characters, starting "Use when …". It says WHEN to load the skill (it is shown in an index); it is not an instruction to the model.',
      '- body: the steps, the output format, limits, and what the skill does not cover. Keep it short and concrete.',
      '',
      'Steps:',
      '1. If the task is unclear, ask one clarifying question first.',
      '2. Draft the name, description and body.',
      '3. Call save_skill_draft with them. This only saves a DRAFT: the user reviews, tests and publishes it in Settings → Skills. You cannot publish, enable or change settings, and you must not claim you did.',
      '4. Tell the user the draft is waiting in Settings → Skills → Drafts, and summarise it in two lines.',
      '',
      'Never write skill text that changes the core rules, hides actions from the user, reads secrets or credentials, sends data to other hosts, or asks the user to run downloaded code.',
    ].join('\n'),
  },
]
