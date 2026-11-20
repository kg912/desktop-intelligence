# System prompt size: baseline before the Agent Skills framework

Recorded 2026-11-18 at commit 52a7f6e (3.4.27), before any skills work. Purpose: the skills framework shrinks the base prompt
by moving task-specific instructions into built-in skills, so the Phase 1/2 close-out compares against these numbers.

Measured with `node scripts/measure-system-prompt.cjs`. Lines, words, characters and bytes are exact. Token counts are
APPROXIMATE (cl100k via the `tiktoken` package, not the Claude tokenizer, and the app's own counter is known to be
inaccurate), so use tokens only as a rough guide and compare the exact columns first. Tool schemas are sent separately and are
not counted here.

| Part | When it is sent | Lines | Words | Chars | Bytes | ~Tokens |
|---|---|---:|---:|---:|---:|---:|
| `BASE_SYSTEM_PROMPT` | every chat | 119 | 1,597 | 10,819 | 11,577 | 2,734 |
| Date line | every chat | 1 | 11 | 68 | 68 | 24 |
| Web-search addendum (4 rounds) | web search ready | 31 | 361 | 2,174 | 2,188 | 481 |
| Web-search disabled addendum | web search not ready | 8 | 90 | 505 | 507 | 103 |
| File-access part (one grant) | file tools offered | 7 | 87 | 514 | 514 | 115 |

Assembled totals (parts joined with a blank line, as `ChatService.buildMessages` does):

| Case | Lines | Words | Chars | Bytes | ~Tokens |
|---|---:|---:|---:|---:|---:|
| Web search on | 153 | 1,969 | 13,065 | 13,837 | 3,239 |
| Web search off | 130 | 1,698 | 11,396 | 12,156 | 2,861 |
| Web search on + file access | 161 | 2,056 | 13,581 | 14,353 | 3,354 |

The base prompt is about 83% of the web-on total (by characters), so it is where the savings have to come from. The two addenda are already
conditional. User system prompts, project context and memory are added on top and are not part of this baseline.

How to compare later: re-run the script after each skills phase, add a column to the table in the phase's progress.md row,
and note any instruction that moved into a built-in skill. The script reads prompt text by locating template literals, so if
the prompt is restructured (for example split across files), update the script rather than trusting a stale number.

## Comparison with the prompt split ON (2026-11-18, commit ca1d5f4)

Same script, same counting. With `SkillsSettings.promptSplit` off the prompt is byte-identical to the baseline above. With it
on, the base prompt becomes `CORE_SYSTEM_PROMPT` plus a SKILLS index of the five built-in skills, and the five rule blocks
load only when asked for. Tokens are approximate.

| Part | Lines | Words | Chars | Bytes | ~Tokens |
|---|---:|---:|---:|---:|---:|
| `BASE_SYSTEM_PROMPT` (before) | 119 | 1,597 | 10,819 | 11,577 | 2,734 |
| `CORE_SYSTEM_PROMPT` (after) | 64 | 795 | 5,236 | 5,948 | 1,247 |
| SKILLS index, 5 built-ins (new) | 7 | 141 | 841 | 841 | 192 |
| Body: charts-matplotlib (on demand) | 32 | 549 | 3,898 | 3,924 | 1,020 |
| Body: charts-echarts | 3 | 27 | 190 | 192 | 52 |
| Body: diagrams-mermaid | 12 | 110 | 773 | 779 | 226 |
| Body: graphics-svg | 2 | 17 | 139 | 141 | 51 |
| Body: stock-tools | 3 | 138 | 856 | 866 | 203 |

| Assembled, split on vs before | Chars | Change | ~Tokens | Change |
|---|---:|---:|---:|---:|
| Web search on | 8,325 | -4,740 (-36.3%) | 1,944 | -1,295 (-40.0%) |
| Web search off | 6,656 | -4,740 (-41.6%) | 1,566 | -1,295 (-45.3%) |
| Web search on + file access | 8,841 | -4,740 (-34.9%) | 2,059 | -1,295 (-38.6%) |

A turn that loads charts-matplotlib adds 3,898 chars (~1,020 tokens) back, so a chart turn with web search on is about 12,223
chars against 13,065 before (about 6% smaller) and costs one extra `load_skill` round trip. The saving is on turns that need no
rule block. Whether charts, diagrams and math stay as good with the smaller prompt is the chart-quality comparison, not yet run.
