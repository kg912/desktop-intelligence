# Skills v2 evaluation (SKILLS_SPEC_V2 §10) — status

**Status: harness built, not run. Every gate is unmeasured.** The monolith (`BASE_SYSTEM_PROMPT`) and the dev switch
`DI_SKILLS_MONOLITH=1` stay in the code until these runs are in and the gates are decided (spec §11 Phase 4).

Why not run: no model server was answering on this machine (LM Studio on :1234 and MTPLX on :8000 were down), and
the OpenRouter runs need a key in the environment, which the agent did not have.

## Runs to do

Each run writes `specs/research/skills-eval-<model>-<provider>-arm<A|B>.md` with the table, the measured rates and a
pass/FAIL line for the load-rate and needless-load gates.

| Measure | Command | Who |
|---|---|---|
| Load and needless-load rate, default local model | `npx tsx scripts/eval-skills.ts --provider mtplx --model <default model id> --arm B` | the user (MTPLX) |
| Same, smaller local model | `npx tsx scripts/eval-skills.ts --provider lmstudio --model <id> --arm B` | the user |
| Same, frontier model | `OPENROUTER_API_KEY=… npx tsx scripts/eval-skills.ts --provider openrouter --model anthropic/claude-sonnet-5.5 --arm B --concurrency 4` | the user (key) |
| Time to first token, A vs B | the MTPLX command with `--arm A` and `--arm B`, `--concurrency 1`; compare the TTFT lines | the user (MTPLX) |
| Chart quality, A vs B | both arms with `--answers`; render each `<id>.md` in the app, score 1–5 against the §10 rubric without opening `key.json`, then join | the user |
| Prompt size | `node scripts/measure-system-prompt.cjs` | anyone |

Add your own prompts with `--prompts extra.json` (`[{"prompt": "…", "expected": "charts-matplotlib"}]`, `expected: null`
for "no skill").

## Gates (from §10; adjust once real numbers exist)

| Gate | Result |
|---|---|
| Load rate ≥ 80% (median of 3 runs), default local and frontier model | unmeasured |
| Needless-load rate ≤ 1 in 6, every model | unmeasured |
| Arm B chart quality within 0.5 of Arm A on average, no prompt > 1 point worse | unmeasured |
| Time to first token on MTPLX not worse than Arm A | unmeasured |

On pass: delete `BASE_SYSTEM_PROMPT` (keep the text the bodies are cut from as the bodies themselves), `monolithPrompt()`
and `DI_SKILLS_MONOLITH`, the `inBase` lock, and the tests that run under the dev switch (§03 allows exactly those).
A model below the load-rate gate gets its missed skills pinned; that is the documented answer, not a retrieval layer.
