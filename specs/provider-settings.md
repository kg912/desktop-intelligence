# Provider settings: one tab for provider, model and sampling, with a test-first contract

Merges the Settings **Model** and **Backend** tabs into one tab named **Provider**. Approved mockups: `specs/designs/provider-settings-mockups.html` (open in a browser; 6 states, 3 window widths) and the PNG renders `specs/designs/provider-settings/01..09-*.png`. The mockup is the visual source of truth; this file is the behaviour contract.

**This functionality is critical.** It decides which model answers and with which sampling parameters on every chat request. A regression here is silent (the app keeps working, the answers just change). So this spec is **test-first**: no production code changes until the tests that pin today's behaviour exist and pass (section 5, phase P0), and every behavioural change after that starts with a failing test (section 6).

Goal state: `specs/research/provider-settings-goal-state.md` (edited in place after every unit). Run command: see the end of this file.

## 1. Scope

1. **One tab, "Provider"** (`SettingsTab` id `provider`) replaces `model` and `backend`. Two columns at wide widths, one column below the container breakpoint (mockup states 1-6, widths 1440 and 1000).
2. **LM Studio uses the same pending-restart pattern as MTPLX.** Selecting a different provider than the running one shows the restart banner, greys out Model, Context length, Sampling and the Request preview, and the footer becomes **Discard / Save & Restart**. The LM Studio model selector moves into this tab and shows "Restart required to start the LM Studio daemon" while its daemon is not running.
3. **Sampling changes never reload the model.** Temperature, Top P, Repeat penalty, Max output tokens, Unlimited, Reasoning effort and the System prompt are read per request. Today saving them for LM Studio runs `lms unload --all` then `lms load`. After this change they persist only (new IPC, section 4.3). Only Context length, GPU offload and the LM Studio model (the things `lms load` actually takes) reload.
4. **Unit-test coverage proving every sampling field reaches the model**, per provider, at the HTTP request body (section 3). Today no test asserts `top_p`, `repeat_penalty` or `max_tokens` in a request body.
5. **A "Request preview" card** that shows the sampling fields the next request will carry, computed by the same pure function the request builder uses, so the preview and the payload cannot drift.

Out of scope (do not touch): provider list (LM Studio, Ollama, MTPLX, OpenRouter only; NVIDIA code stays and stays hidden), what any provider receives beyond the sampling fields, the chat loop, tool schemas, multi-agent worker settings, Web Search / MCP / other Settings tabs except their nav entry, any new setting. Visual language and copy follow CLAUDE.md section 12 (system font stack in the app, no new external fonts, no emojis, plain words, no "DI" in UI text).

## 2. Decisions taken (the open questions)

The questions raised during design were not answered, so these defaults apply. Each is a one-line change if the user reverses it; none is load-bearing for the tests.

| # | Question | Default taken |
|---|---|---|
| D1 | Sampling for LM Studio currently reloads the model. Keep or split? | **Split** (persist-only IPC). Reload only for context length, GPU offload, model. |
| D2 | Which fields force an app restart? | Provider, and any field read at boot (MTPLX base URL, section 4.2). Unverified fields default to **restart required**; a per-field test flips one to instant only with evidence. |
| D3 | Repeat penalty for providers that never receive it | **Shown, dimmed, labelled "Not sent to <provider>"**, not hidden (mockup states 3, 4, 5). |
| D4 | Request preview card | **Included** (it is the visible proof the setting reaches the request). |
| D5 | MTPLX default URL | Keep `http://localhost:8000` as in the app today. Not changed here (see section 9, finding F1). |
| D6 | Tab title and order | "Provider", first tab, nav list vertically centred in the sidebar (mockup). |

## 3. What must be proven (the contract)

Verified by reading `ChatService.ts` (payload code around lines 1735-1960) at baseline version 3.4.120. These are the behaviours to **pin first**, then keep.

| Field (settings key) | LM Studio | MTPLX | OpenRouter | Ollama |
|---|---|---|---|---|
| temperature | `temperature` (default 0.7) | `temperature` (0.7) | `temperature` (default **0.6 when thinking is on, else 0.7**) | `options.temperature` (0.7) |
| topP | `top_p` (0.95) | `top_p` (0.95) | `top_p` (0.95) | `options.top_p` (0.95) |
| maxOutputTokens | `max_tokens` (16384) | `max_tokens` (16384) | `max_tokens` (default **32768**, capped at 32768) | `options.num_predict` (16384) |
| unlimitedOutputTokens = true | max field omitted | omitted | omitted | `num_predict` omitted |
| repeatPenalty | `repeat_penalty` (1.1) | **never sent** | **never sent** | **never sent** |
| contextLength | never in the body (history budget, and `lms load`) | same | same | same |
| reasoning effort | n/a | n/a | `reasoning.effort` only when thinking is on AND effort is not `auto` | n/a |
| thinking field | `thinking:{type:'enabled',budget_tokens}` or `{type:'disabled'}` | `chat_template_kwargs:{enable_thinking}` always sent | n/a (reasoning row above) | `think: <bool>` top-level |

Table above is the **starting hypothesis**. Phase P0 turns each cell into a test against the real code; if a cell is wrong, the test records the real behaviour, the discrepancy goes in the goal-state file as a finding, and the table here is corrected in the same commit. Do not change behaviour to match the table.

Specific edge cases that must each have a test (a falsy-value bug here is the classic silent regression):
- `temperature: 0` is sent as `0` (not replaced by the default; the code uses `??`, a refactor to `||` must fail a test).
- `topP: 0`, `repeatPenalty: 0` likewise are sent as given where the provider receives them.
- `maxOutputTokens` unset, set, and set with `unlimitedOutputTokens` true.
- OpenRouter `maxOutputTokens: 100000` is sent as `32768`; unset is also `32768`.
- OpenRouter temperature default is 0.6 with thinking on and 0.7 with it off; an explicit value (including 0) wins in both.
- Settings are read **per request**: change a value between two requests in one test and see the second body change.
- A field from a different provider's section (for example `repeatPenalty` while on Ollama) is absent from the body, asserted with `not.toHaveProperty` on the parsed JSON, not by snapshot of the whole body.

## 4. Behaviour

### 4.1 Pure modules (new, test-first)

- `src/shared/providerParams.ts`
  - `SAMPLING_SUPPORT: Record<ProviderId, { temperature, topP, maxTokens, repeatPenalty, reasoningEffort, maxTokensCap? }>` giving the exact body key (or `null` when never sent). This is the single table behind the mockup's Request preview and the dimmed "Not sent to ..." rows.
  - `samplingPayload(provider, settings, ctx)` returns exactly the sampling fields for the request body (flat for OpenAI-style, `options` for Ollama). `ChatService` calls it; the preview calls it. Byte-identical output to today's bodies is a P1 acceptance criterion (the P0 tests must stay green with no edits to them).
- `src/shared/restartRequirements.ts`
  - `RESTART_REQUIRED_FIELDS` table and `requiresRestart(before, after)`; `reloadRequired(before, after)` for LM Studio (`contextLength`, `gpuOffload`, model id); `persistOnly(before, after)`. Table-driven; each row has a test with the evidence in a comment (file and line that reads the field).

### 4.2 Restart classification

- Always restart: `backendProvider`.
- Restart, because read at boot: `mtplxBaseUrl` (read by `MTPLXDaemonManager` and `ModelConnectionManager`; verify the port path while writing the test), and anything `main/index.ts` reads when starting daemons per provider.
- Per-request, no restart: `ollamaBaseUrl`, API keys, OpenRouter model slug, Ollama model, MTPLX model name, reasoning effort, all sampling fields, system prompt (`providerEndpoint.ts` reads these per request). Confirm each with a test that changes the value and observes the next request; anything that cannot be confirmed stays restart-required (D2).
- LM Studio reload (not restart): `contextLength`, `gpuOffload`, LM Studio model id.

### 4.3 Saving

Three paths, exactly one per field class, chosen by the pure functions above:
1. **Persist only**: new IPC `settings:saveGeneration` (constant in the shared IPC constants, handler in `handlers.ts`, preload `saveGenerationSettings`). Payload: sampling fields, system prompt, `unlimitedOutputTokens`, OpenRouter reasoning effort. It writes through the same `definedOnly` merge the non-LMS reload guard uses today, never touches `lms`, never takes the `reloadInFlight` lock. Returns the persisted values.
2. **Reload** (LM Studio only): existing `SETTINGS_RELOAD` path unchanged (`lms unload --all` then `lms load` then `lms ps`, `reloadInFlight` lock). Receives only reload-class changes.
3. **Restart**: existing `SETTINGS_SAVE_BACKEND` then `restartApp`. Unchanged, except the renderer calls it only when `requiresRestart` is true.
A save containing several classes runs persist-only first, then the heavier path. The footer message states which path the pending change will take (mockup copy). Nothing is saved on Discard.

### 4.4 Pending state (mockup states 5 and 6)

- `activeProvider` is what is running; the form's `settings.provider` is the selection. `pending = selected !== active`.
- While pending: warning banner (yellow, `role="status"`); the right column gets the locked style (`aria-disabled`, `pointer-events:none`, reduced opacity); Model shows the "Restart required to activate <X>" card (for LM Studio: "Restart required to start the LM Studio daemon. Installed models appear here once it is running."); provider cards, connection fields and System prompt stay editable; footer is Discard / Save & Restart.
- `daemon` state comes from the existing `getDaemonState` / `onDaemonStateChange` / `retryDaemon` for **both** MTPLX and LM Studio. Generalise MTPLX's `mtplxReady = activeProvider==='mtplx' && daemon.phase==='ready'` into one `useProviderDaemon(provider)` hook; the MTPLX behaviour must not change (its existing tests stay green unedited).
- Footer when not pending: disabled "Save settings" until the form is dirty; the message follows the provider (mockup).

### 4.5 Layout and copy

Follow the mockup exactly: header "Provider" with "Running now <provider> · <model>"; section "Inference provider" with four selectable cards (subtitle: LM Studio `Local`, Ollama `Local/Cloud`, MTPLX `Local`, OpenRouter `Cloud`; status pill: Running / Connected / Restart); connection card per provider (daemon status, Ollama Local/Cloud toggle plus base URL and API key, MTPLX base URL with server status, OpenRouter key with credits); Model card (LM Studio: Active model dropdown, Loaded pill, GPU offload switch; Ollama and MTPLX: dropdown with Refresh; OpenRouter: slug field plus price tiles); System prompt with `n / 6000` counter; right column Context length (input, log slider, presets 4K-512K), Sampling (Temperature, Top P, Repeat penalty, Max output tokens with Unlimited, Reasoning effort for OpenRouter only), Request preview. Below the container width of 960px the columns stack (`@container`, no new media query). Mock values are sample data; do not copy them into code as defaults.

### 4.6 Saved values hold (no migration, no reset)

Every value already saved in a user's settings must load, display and be used exactly as before. This change moves controls; it does not touch stored keys, defaults or units. The values below come from the live app (screenshots, 2026-12-01) and become the **golden fixture** `src/tests/fixtures/providerSettings.golden.ts` (placeholders for anything personal):

- Context length `262144` (preset 256K highlighted), temperature `0.70`, Top P `0.95`, repeat penalty `1.10`.
- Max output tokens `70144` with **Unlimited on**: the stored `70144` is kept (shown greyed) and not cleared, and no `max_tokens` is sent while Unlimited is on. Turning Unlimited off restores `70144` in the request.
- System prompt of 1398 characters (counter reads `n / 6000`); loaded byte-for-byte, no trimming or re-wrapping. Use a placeholder prompt of the same length in the fixture.
- Ollama: base URL `https://ollama.com` (Cloud) or `http://localhost:11434` (Local), API key present, model `gemma4:31b`. The Local/Cloud toggle state is derived from the stored URL exactly as today.
- MTPLX base URL `http://localhost:8000`.
- OpenRouter: API key present, model slug `deepseek/deepseek-v4.1-flash-1017`, reasoning effort `auto`.
- LM Studio as the running provider.

Tests (written in P0, kept green to the end; U3 and U10 both use the fixture):
1. Loading the fixture renders each value above, per provider, with no write call made.
2. Saving an unrelated field (for example temperature) leaves every other fixture value byte-identical in the persisted settings (the `definedOnly` merge never writes `undefined` or defaults over stored values).
3. Switching provider and Discard restores the fixture exactly; Save & Restart writes only the provider-section fields that changed.
4. A request built from the fixture for each provider equals the U1 expected body (sampling values reach the model as set).
5. The per-provider model control stays as it is today (dropdown when a model list is available, text input otherwise, as the Ollama Local screenshot shows); U3 pins whichever control each provider and mode renders now, and U10 must match it.

## 5. Phases and units (strict order; a unit does not start until the previous one is green)

Every unit: write tests first, run them and **record the failing output in the goal-state Note** (except P0, which is green by construction), then implement, then run the full suite. Units are sized to one commit each.

**P0: characterization (no `src/` changes except test files)**
- **U1** Request-body contract tests: new `src/main/services/__tests__/ChatService.samplingContract.test.ts` using the existing fetch-mock and `createMockReader` harness from `ChatService.mtplx.test.ts` (extract the harness to a shared test helper only if it can be done without editing existing test expectations). One `describe` per provider, one `it` per row and edge case in section 3. Includes the "read per request" test, the absent-field assertions and the golden-fixture request bodies (section 4.6, test 4).
- **U2** Save-path characterization: handler tests for `SETTINGS_RELOAD` (LM Studio: unload, load with `buildLmsLoadArgs(modelId, gpuOffload, contextLength)`, `lms ps`; skipsLmsCli providers: persist only), `SETTINGS_SAVE_BACKEND`, and the `reloadInFlight` lock. Pin what is true today even where D1 will change it.
- **U3** UI characterization (using the golden fixture, section 4.6): hitl tests that pin the current Model and Backend panels' behaviour that must survive (MTPLX pending state, restart prompt, key fields, slider and preset interactions). These are the tests that will be *ported*, not deleted, in P4.
- Exit: all green on unmodified `src/`; findings logged. If any hypothesis cell in section 3 was wrong, the table is corrected.

**P1: pure modules**
- **U4** `providerParams.ts` (`SAMPLING_SUPPORT`, `samplingPayload`) with unit tests, including a property-style test that for every provider and a grid of settings (including 0, undefined, unlimited, cap) `samplingPayload` equals the sampling slice of the real request body captured through the U1 harness.
- **U5** Refactor `ChatService` to build sampling fields through `samplingPayload`. Acceptance: **U1 passes unedited**, and a before/after body diff over the whole grid is empty.
- **U6** `restartRequirements.ts` with the per-field evidence rows and tests (section 4.2).

**P2: save paths**
- **U7** `settings:saveGeneration`: tests first (persists, never calls `lms`, no lock, ignores unknown keys, preserves untouched fields), then handler, constant, preload and `ElectronAPI` type.
- **U8** LM Studio reload now receives only reload-class fields; tests for each of context length, GPU offload, model id (reload) vs temperature, topP, repeatPenalty, systemPrompt, maxOutputTokens (no reload).

**P3: daemon pattern**
- **U9** `useProviderDaemon` hook generalising MTPLX's gating to LM Studio; tests for ready, starting, error, retry, and provider switch. MTPLX tests unedited and green.

**P4: UI**
- **U10** `ProviderSettingsPanel` and sub-sections (connection, model, context, sampling, preview, footer), built against the mockup. Tests: every provider × running state, pending state locks exactly the right controls, preview rows equal `SAMPLING_SUPPORT` output for the selected provider, dimmed repeat-penalty rows, OpenRouter cap note, Save routes to the correct path per field class (spied IPC), Discard resets, nothing saved before Save.
- **U11** `SettingsPage` tab merge: `provider` replaces `model` and `backend`; sidebar order and vertically centred nav; every internal link or `openSettings('model'|'backend')` call site (grep the whole `src/`) maps to `provider`; a persisted or deep-linked old tab id resolves to `provider`. Tests for the mapping.
- **U12** Port the U3 tests to the new panel (same assertions, new selectors), then remove `ModelSettingsPanel` and `InferenceProviderSettingsPanel`. No deleted test without an equivalent in the new suite; list the mapping in the goal-state Note.

**P5: close-out**
- **U13** Packaged-app smoke (`npm run` smoke script pattern in CLAUDE.md; add `scripts/e2e/provider-settings.mjs` if the existing smoke harness supports it): switch provider and confirm the restart prompt, change temperature with LM Studio running and confirm no reload, and that the model name and sampling reach a real or stub server's request log. If this cannot be run in the sandbox, mark it `blocked-interrupted` and say exactly what is needed (do not skip silently).
- **U14** Docs: CLAUDE.md (settings tab list, the persist/reload/restart rule, the sampling contract), `specs/designs/README.md` rows, close-out note `specs/research/provider-settings-closeout.md` (every unit's evidence, findings F1..., what remains).

## 6. TDD rules (mandatory)

1. **Red before green.** For each behaviour change, the test is written and run first; the failing run (test name and assertion message) is pasted in the unit's goal-state Note. A unit whose Note has no red evidence is not done (characterization units U1-U3 are exempt because they pin existing behaviour; they must instead state which source lines they cover).
2. **Characterization tests are never edited to make a refactor pass.** If U1, U2 or the ported U3 tests fail after a change, the change is wrong, or the test discovered a real behaviour difference that must be logged and decided with the user, never silently "fixed" in the test.
3. **Mutation spot-check on the critical contract.** After U5, temporarily break the code in three ways (swap `??` for `||` on temperature; drop `top_p`; send `repeat_penalty` to Ollama) and confirm the suite goes red each time; record this in the U5 Note and revert. No mutation tooling needed, three manual edits.
4. **No mocks of the thing under test.** Request-body tests mock `fetch` only and assert on the parsed JSON actually produced by `ChatService`; UI tests mock the preload API only.
5. **Full suite per unit**: `npm test` (the Husky pre-commit already runs it), plus the typecheck commands from CLAUDE.md. The renderer has 64 pre-existing `tsc` errors at baseline: the count must not rise, and the main/shared typecheck must stay at zero.
6. **Coverage floor** on the new pure modules: every branch of `samplingPayload`, `requiresRestart`, `reloadRequired`. Run the existing coverage command if the repo has one; otherwise state that in the Note and rely on the per-row tests.

## 7. Regression guard list (each must stay true; each has a named test)

1. Switching provider still requires and performs an app restart; no provider switch happens without Save & Restart.
2. MTPLX pending state, daemon readiness gating and its model list behave exactly as before.
3. LM Studio reload still unloads, loads with the same args and verifies with `lms ps`, and is still serialised by `reloadInFlight`.
4. Cloud providers and MTPLX still never invoke `lms`.
5. Request bodies for every provider and field are unchanged (U1 unedited through P2-P4).
6. `contextLength` still never appears in a request body, and still drives the history budget and `lms load`.
7. OpenRouter cap, reasoning-effort rule and the LM Studio `thinking` field are unchanged.
8. API keys are never rendered in plain text by default, never logged, never included in the Request preview, and keep their current storage path.
9. Old persisted settings load unchanged (no migration of stored keys, defaults or units) and the golden fixture in section 4.6 passes at every unit; an old tab id resolves to `provider`.
10. 127.0.0.1 versus localhost handling in endpoint resolution is untouched (see F1).
11. Settings still read per request: no new caching of settings in `ChatService`.

## 8. Repo workflow (CLAUDE.md applies in full)

One commit per unit, local only, **never push**; no worktrees; frozen stack (no new dependencies). Per unit: append one row to `progress.md` (append-only, next row number), bump the `package.json` version (and the lock) by one patch from 3.4.120, update the goal-state row, then commit with a message naming the unit. Do not edit past `progress.md` rows. Mockup files in `specs/designs/` are not edited by the implementation; if the build needs a visual change, stop and mark `blocked-decision`.

## 9. Findings to report, not fix (log in the close-out)

- **F1** MTPLX default base URL is `http://localhost:8000` while the repo invariant prefers `127.0.0.1` over `localhost` (IPv6 resolution). Reported only; changing it is a separate decision (D5).
- **F2** MTPLX port: current code and UI say 8000; some older notes say 6000. Confirm against the code and fix the note, not the code.
- **F3** `repeat_penalty` is only ever sent to LM Studio, so the slider has no effect for other providers. This spec makes that visible (D3) rather than changing it. Sending it elsewhere is a separate decision.
- Anything else the P0 tests discover that differs from section 3.

## 10. Definition of done

- U1-U14 all `done` in the goal-state file, each with a commit hash or version and red-then-green evidence.
- `npm test` green; main and shared typecheck clean; renderer error count not above 64.
- The Model and Backend tabs no longer exist; no remaining references to the old panel names or tab ids except the id-mapping shim and its test.
- The U1 contract file passes against the final tree with its P0 version of every assertion intact.
- The close-out note exists and lists findings F1-F3 and anything new.

## 11. Run command

Paste this into Claude Code from the repo root:

```
/goal Implement specs/provider-settings.md to completion. Read the spec and specs/research/provider-settings-goal-state.md first, plus CLAUDE.md sections 0, 4, 12, 14 and 17, and open specs/designs/provider-settings-mockups.html (and the PNGs in specs/designs/provider-settings/) as the visual source of truth. Work the units U1 to U14 in order, one local commit each, never push. TDD is mandatory: write tests first, run them, record the failing output in the unit's Note in the goal-state file, then implement. U1 to U3 are characterization tests on unmodified source and must be green before any src/ change; never edit them to make a change pass. After every unit: run npm test and the typechecks, append the progress.md row, bump package.json (and lock) from 3.4.120, update the goal-state row, commit. If a section 3 hypothesis is wrong, record the real behaviour as a finding and correct the table; do not change behaviour to fit it. If something needs a decision (a design change, a field you cannot prove is per-request, anything touching a provider's request body beyond sampling), mark the unit blocked-decision and continue with independent units. Stop when section 10 (definition of done) is met and write specs/research/provider-settings-closeout.md.
```
