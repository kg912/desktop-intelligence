# LM Studio MTP (speculative decoding with the model's own draft head)

Builds on `specs/lms-load-controls.md`. Same Memory and loading section, same row pattern as the KV cache rows. No new visual elements, so no new mockup.

## 1. Why

- A Qwen4-35B-A3B GGUF carries one multi-token-prediction (MTP) block (`nextn_predict_layers` 1, tensors `blk.40.nextn.*`, about 0.56 GB).
- Today every load logs `model has unused tensor blk.40.nextn.* -- ignoring`: the head is read and discarded, and decoding is plain one-token-at-a-time (53 to 58 tok/s at 17k to 80k tokens of context in the SNDK session).
- The SDK exposes it as load config: `speculativeDraftMtp` (the model's bundled heads), `speculativeDraftMaxTokens`, `speculativeDraftMinTokens`, `speculativeDraftMinContinueProbability`, all marked experimental. The app sends none of them.
- Measured in P0 (section 3, results): with LM Studio's default of 3 draft tokens MTP is slower than MTP off on short and long-context output; with 1 draft token it is faster on every test, most on long reasoning output. The control ships off by default; section 7 decides what the report says.

## 2. Principles

- Speculative decoding must not change what the model may say. It is a speed feature; if a run shows format failures (raw tool-call text in the answer, a stray `</think>`, broken template markers) that the baseline does not show, it does not ship on.
- Tools are never removed from a request. Thinking is not capped or cut by this work.
- MTP is sent only for GGUF, only when set, never for MLX (the lmstudio-community MLX 6-bit build has no MTP tensors; the SDK says the setting applies "when the loaded model supports it", and it is not checked for MLX).
- "LM Studio default" stays the default: nothing changes for a model until the user chooses. MTP is off by default; the recommendation in section 5 only fills the form.
- Never write LM Studio's own config files. Never change its memory guardrail.

## 3. P0: probe first (needs the GGUF; LM Studio running)

Throwaway script (not committed) with `@lmstudio/sdk`, Qwen4-35B-A3B GGUF, the saved context length, the app's current memory settings (keep in memory off, memory map on). Run in this order and stop at the first failure, reporting what happened:

1. Load with `speculativeDraftMtp: true` and nothing else speculative. Record: does the load succeed; `getLoadConfig()`; whether the `unused tensor blk.40.nextn` warnings disappear from the server log; any speculative or draft lines in the log (names, acceptance counters); wired memory and `llama-server` footprint against the same load with MTP off (expect a small increase for the draft context).
2. Same prompt, three times each, MTP off then on: (a) a fixed 300-token generation from a short prompt; (b) the same prompt at about 20k tokens of context; (c) a tool-call turn using the app's real tool definitions. Record decode tok/s from the server log timing lines, and compare outputs for format only (tool call parsed as a tool call, no raw markup in content).
3. Load again with MTP on and `speculativeDraftMaxTokens` at 2, 3 (LM Studio's default if different) and 4. Pick no number yet; record tok/s for each.
4. Run two turns of a conversation and check the server log: the second turn must still reuse the cached prefix (prompt tokens processed on turn 2 are only the new ones). If MTP breaks prefix reuse, report it and stop.
5. Send the app's warm-up request with MTP on. It must succeed and still be cheap.

Stop and report (no feature work) if: the load fails or crashes with MTP on; there is no speedup in (a) to (c); wired memory rises by more than 4 GB over the same load with MTP off (P0 measured +2.9 GB at 262,144 context; accepted); prefix reuse breaks; any format failure appears that the MTP-off runs do not show.

### P0 results (Qwen4-35B-A3B Q6_K GGUF, context 262,144, keep in memory off, memory map on, temperature 1.0, top-p 0.95; MTP-off loads alternating with MTP-on loads, three runs each; step 2 added (d), 3,000 reasoning tokens)

- Load: succeeds; the six `unused tensor blk.40.nextn.*` warnings disappear; the log shows `creating MTP draft context`. Wired memory +2.3 to 2.9 GB over MTP off, whatever the draft settings.
- Default draft settings (max 3): decode 0.89x MTP off on (a), 0.81x on (b), 1.02x on (c), 1.06x on (d); 25 to 42 % of drafts accepted.
- Draft grid (step 3 replaced by: max 1, max 2, each with and without a minimum continue probability of 0.6, and max 3 with 0.6): only max 1 with no minimum probability was faster on every test: 1.09x (a), 1.08x (b), 1.16x (c), 1.23x (d), 60 to 84 % accepted. A minimum probability raised acceptance but lowered speed; max 2 or more was flat or slower on (a) and (b).
- No format failure in 144 runs (raw tool-call text, stray think tags, template markers; every tool-call turn parsed as tool calls). Steps 4 and 5 (prefix reuse, warm-up) were not run in P0; the warm-up test in section 6 and the replay cover them.

## 4. Settings and loading

- `lmsLoadSettings[modelKey]` gains `speculativeMtp?: boolean` and `draftMaxTokens?: number` (integer 1 to 3, sanitised at the IPC boundary). Both are reload-class fields in `restartRequirements.ts` (update the count test).
- `buildLoadConfig` sends `speculativeDraftMtp` only for GGUF and only when set. When it is On, `speculativeDraftMaxTokens` is always sent: the saved value, else 1, because LM Studio's own default of 3 measured slower than MTP off (section 3). When Off or unset, no draft field is sent. Existing "loaded config matches" logic compares them.
- MTP stays off by default: nothing is sent for a model until the user turns it on.
- Settings, Provider, Memory and loading, GGUF only, after Flash Attention: a "Speculative decoding (MTP)" row (Default / On / Off, the same segmented control as Keep model in memory) and, when On, a "Draft tokens" row (1, 2 or 3; 1 when none is saved). Note text: "Uses the model's own draft head to generate several tokens per step. Faster when the guesses are right. Needs a model that includes the head. Applies when the model is reloaded." Draft tokens note: "More draft tokens ran slower in testing. 1 was measured on Qwen 4 35B only." Hidden for MLX. Unsaved changes use the existing Save and reload footer.
- Out of scope, no controls and never sent: `speculativeDraftMinContinueProbability`, `speculativeDraftMinTokens`, a separate draft model.

## 5. Recommendation from the file, never the name

Extend the existing GGUF header reader (`ggufTable.ts` / `resolveGgufFiles`): a model has a usable MTP head when the header's `<architecture>.nextn_predict_layers` is above 0 and at least one tensor named `blk.<n>.nextn.*` exists. Only then show "This file includes a draft head. Try Speculative decoding (MTP) with 1 draft token and compare." with Apply, which fills the form with On and 1 draft token and does not save. The text never claims a speedup. No code in this feature branches on a model name, key or architecture string (the architecture is only the prefix of the header key it reads). Nothing for MLX, files without the head, or unreadable files. Cache by path, size and modified time like the table recommendation.

## 6. Tests (write first)

- `buildLoadConfig`: GGUF with MTP on, off, unset, with max tokens; MLX with stale MTP fields saved (not sent); matching-config comparison including the new fields.
- `buildLoadConfig`: On with no draft tokens saved sends max 1; min tokens and minimum probability are never sent.
- Sanitiser: non-integer, below 1, above 3, wrong types; per-model isolation; reload classification.
- Header reader: fixtures with the head, without it, with `nextn_predict_layers` 0, a different architecture name, corrupt, split across shards. Model names have no effect.
- UI: rows by format, hidden for MLX, draft tokens row only when On, recommendation shown and hidden, Apply fills On and 1 draft token without saving, the recommendation text claims no speedup.
- Warm-up request is unchanged by the new settings.

## 7. Acceptance (after P0 passes and the feature is built)

Replay the recorded SNDK session through the app against the real model, MTP off and on, same settings otherwise (recorded tool results, so only generation varies). Report for each: wall time, generated tokens, decode tok/s per request, draft acceptance if the log shows it, wired memory (MTP on may add at most 4 GB over MTP off), and the format checks from section 2. Replay with MTP on uses 1 draft token. The bar: at least 1.1 times on the replayed final long request, not slower on any replay request, and nothing in section 2 fails. MTP stays off by default either way; below the bar it stays an opt-in control and the report says so, with the numbers.

## 8. Done

All tests pass, the app builds, the P0 and replay numbers are in the final report, `progress.md` has a row, the version is bumped, commit locally, never push. No session link in any commit message or file.
