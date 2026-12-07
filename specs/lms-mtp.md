# LM Studio MTP (speculative decoding with the model's own draft head)

Builds on `specs/lms-load-controls.md`. Same Memory and loading section, same row pattern as the KV cache rows. No new visual elements, so no new mockup.

## 1. Why

- A Qwen4-35B-A3B GGUF carries one multi-token-prediction (MTP) block (`nextn_predict_layers` 1, tensors `blk.40.nextn.*`, about 0.56 GB).
- Today every load logs `model has unused tensor blk.40.nextn.* -- ignoring`: the head is read and discarded, and decoding is plain one-token-at-a-time (53 to 58 tok/s at 17k to 80k tokens of context in the SNDK session).
- The SDK exposes it as load config: `speculativeDraftMtp` (the model's bundled heads), `speculativeDraftMaxTokens`, `speculativeDraftMinTokens`, `speculativeDraftMinContinueProbability`, all marked experimental. The app sends none of them.
- The speed gain is not measured. Expectation only: faster decode when drafts are accepted often, less so at temperature 1.0 and in long reasoning text. This spec exists to measure it, then ship what the numbers support.

## 2. Principles

- Speculative decoding must not change what the model may say. It is a speed feature; if a run shows format failures (raw tool-call text in the answer, a stray `</think>`, broken template markers) that the baseline does not show, it does not ship on.
- Tools are never removed from a request. Thinking is not capped or cut by this work.
- MTP is sent only for GGUF, only when set, never for MLX (the lmstudio-community MLX 6-bit build has no MTP tensors; the SDK says the setting applies "when the loaded model supports it", and it is not checked for MLX).
- "LM Studio default" stays the default: nothing changes for a model until the user chooses, except the recommendation in section 5.
- Never write LM Studio's own config files. Never change its memory guardrail.

## 3. P0: probe first (needs the GGUF; LM Studio running)

Throwaway script (not committed) with `@lmstudio/sdk`, Qwen4-35B-A3B GGUF, the saved context length, the app's current memory settings (keep in memory off, memory map on). Run in this order and stop at the first failure, reporting what happened:

1. Load with `speculativeDraftMtp: true` and nothing else speculative. Record: does the load succeed; `getLoadConfig()`; whether the `unused tensor blk.40.nextn` warnings disappear from the server log; any speculative or draft lines in the log (names, acceptance counters); wired memory and `llama-server` footprint against the same load with MTP off (expect a small increase for the draft context).
2. Same prompt, three times each, MTP off then on: (a) a fixed 300-token generation from a short prompt; (b) the same prompt at about 20k tokens of context; (c) a tool-call turn using the app's real tool definitions. Record decode tok/s from the server log timing lines, and compare outputs for format only (tool call parsed as a tool call, no raw markup in content).
3. Load again with MTP on and `speculativeDraftMaxTokens` at 2, 3 (LM Studio's default if different) and 4. Pick no number yet; record tok/s for each.
4. Run two turns of a conversation and check the server log: the second turn must still reuse the cached prefix (prompt tokens processed on turn 2 are only the new ones). If MTP breaks prefix reuse, report it and stop.
5. Send the app's warm-up request with MTP on. It must succeed and still be cheap.

Stop and report (no feature work) if: the load fails or crashes with MTP on; there is no speedup in (a) to (c); wired memory rises by more than 4 GB over the same load with MTP off (P0 measured +2.9 GB at 262,144 context; accepted); prefix reuse breaks; any format failure appears that the MTP-off runs do not show.

## 4. Settings and loading

- `lmsLoadSettings[modelKey]` gains `speculativeMtp?: boolean` and `draftMaxTokens?: number` (integer 1 to 8, sanitised at the IPC boundary; absent means LM Studio's own value). Both are reload-class fields in `restartRequirements.ts` (update the count test).
- `buildLoadConfig` sends `speculativeDraftMtp` and `speculativeDraftMaxTokens` only for GGUF and only when set. Existing "loaded config matches" logic compares them.
- Settings, Provider, Memory and loading, GGUF only, after Flash Attention: a "Speculative decoding (MTP)" row (Default / On / Off, the same segmented control as Keep model in memory) and, when On, a "Draft tokens" row. Note text: "Uses the model's own draft head to generate several tokens per step. Faster when the guesses are right. Needs a model that includes the head. Applies when the model is reloaded." Hidden for MLX. Unsaved changes use the existing Save and reload footer.
- Whether other speculative fields (min tokens, minimum probability, separate draft model) get controls is decided from the P0 numbers; default is no.

## 5. Recommendation from the file, never the name

Extend the existing GGUF header reader (`ggufTable.ts` / `resolveGgufFiles`): a model has a usable MTP head when the header's `<architecture>.nextn_predict_layers` is above 0 and at least one tensor named `blk.<n>.nextn.*` exists. Only then show "Recommended for this model: this file includes a draft head. Turn Speculative decoding (MTP) on." with Apply (fills the form only). Show it only if P0 showed a speedup on this model. Nothing for MLX, files without the head, or unreadable files. Cache by path, size and modified time like the table recommendation.

## 6. Tests (write first)

- `buildLoadConfig`: GGUF with MTP on, off, unset, with max tokens; MLX with stale MTP fields saved (not sent); matching-config comparison including the new fields.
- Sanitiser: non-integer, below 1, above 8, wrong types; per-model isolation; reload classification.
- Header reader: fixtures with the head, without it, with `nextn_predict_layers` 0, a different architecture name, corrupt, split across shards. Model names have no effect.
- UI: rows by format, hidden for MLX, draft tokens row only when On, recommendation shown and hidden, Apply fills the form without saving.
- Warm-up request is unchanged by the new settings.

## 7. Acceptance (after P0 passes and the feature is built)

Replay the recorded SNDK session through the app against the real model, MTP off and on, same settings otherwise (recorded tool results, so only generation varies). Report for each: wall time, generated tokens, decode tok/s per request, draft acceptance if the log shows it, wired memory (MTP on may add at most 4 GB over MTP off), and the format checks from section 2. Ship MTP default-on only if the speedup is at least 1.25 times on the final long request and nothing in section 2 fails; otherwise leave it as an opt-in control and say so in the final report with the numbers.

## 8. Done

All tests pass, the app builds, the P0 and replay numbers are in the final report, `progress.md` has a row, the version is bumped, commit locally, never push. No session link in any commit message or file.
