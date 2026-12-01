# Provider settings goal: state (specs/provider-settings.md, section 5)

Edited in place after every unit (unlike `progress.md`). Status: `todo`, `doing`, `done`, `waiting` (a dependency is
blocked), `blocked-interrupted`, `blocked-decision`. Baseline: version 3.4.120.

Mockups: `specs/designs/provider-settings-mockups.html` and `specs/designs/provider-settings/*.png`, approved by the user 2026-11-28 (renamed Provider, nav vertically centred). Decisions D1 to D6 in the spec section 2 are defaults taken because the open questions were not answered.

Golden fixture of saved values: spec section 4.6 (`src/tests/fixtures/providerSettings.golden.ts`, created in U1); it must pass at every unit.

Each Note must carry: for U4 onward, the red run (test name plus assertion message) before the change; for U1 to U3, the source lines the tests cover. U5 also records the three-mutation check (spec section 6.3).

| Unit | Status | Commit | Note |
|---|---|---|---|
| U1 | done | 3.4.121 | `src/main/services/__tests__/ChatService.samplingContract.test.ts`, 38 tests, green on unmodified src (characterization, no red run). Covers ChatService.ts 1749-1750 (per-request readSettings of sampling), 1763-1764 (thinkingBudget), 1767-1774 (commonFields), 1873-1887 (Ollama body), 1889-1908 (OpenRouter temp/cap/reasoning), 1924-1929 (MTPLX), 1932-1948 (LM Studio repeat_penalty, thinking). Golden fixture `src/tests/fixtures/providerSettings.golden.ts` (system prompt placeholder 1398 chars); `tsconfig.node.json` includes `src/tests/fixtures` so the main typecheck can see it. Every section 3 cell held; no table correction. Observation F4 logged. |
| U2 | done | 3.4.122 | `src/main/ipc/__tests__/settingsSavePaths.test.ts`, 21 tests, green on unmodified src (characterization). Registers the real `registerIpcHandlers` with `ipcMain.handle` captured, settings in memory with the real merge semantics, `child_process.spawn` faked for the lms binary only, fake timers for the 2.5 s / 1 s waits. Covers handlers.ts 213 (`skipsLmsCli`), 867-986 (`SETTINGS_RELOAD`: lock, non-LMS persist-only branch, unload/abort rule, `buildLmsLoadArgs` load, `lms ps`, persisted write), 1126-1148 (`SETTINGS_SAVE_BACKEND`: `providerToSave`, `definedOnly`, `normalizeMtplxBaseUrl`). Pins today's D1 behaviour (a sampling-only change reloads). Finding F5. |
| U3 | done | 3.4.123 | `src/tests/hitl/ProviderSettingsCharacterization.test.tsx`, 28 tests, green on unmodified src (characterization), plus the existing `ModelSettingsPanel.test.tsx` (MTPLX pointer, LM-Studio-only sections) and `InferenceProviderSettingsPanel.test.tsx` (MTPLX daemon gating, restart prompt, empty-install block), which stay unedited. Covers ModelSettingsPanel.tsx 165-222 (load, clamp), 224-397 (save payloads per provider), 455-543 (context input, slider, presets), 591-630 (max tokens, Unlimited), 654-685 (system prompt, counter); InferenceProviderSettingsPanel.tsx 178-201 (load, banner), 431-548 (Ollama toggle, key, model control), 704-790 (OpenRouter key, slug), 913-948 (reasoning), 361-367 and 1021-1053 (Save & Restart). Golden fixture: every 4.6 value renders with no write call. Two real behaviours corrected while writing: the slider value label follows the debounced draft (not the thumb), and F6. |
| U4 | done | 3.4.124 | `src/shared/providerParams.ts` (`SAMPLING_SUPPORT`, `SAMPLING_DEFAULTS`, `samplingPayload`); tests `src/shared/__tests__/providerParams.test.ts` (8) and `src/main/services/__tests__/providerParams.grid.test.ts` (5: per provider, the whole grid of temperature {unset,0,1.3} × topP {unset,0,0.5} × max {unset,2048,100000} × unlimited {unset,false,true} × repeat {unset,0,1.3} × thinking × OpenRouter effort {unset,auto,high}: 486 sends per provider, 1458 for OpenRouter, each `samplingPayload` equal to the sampling slice of the body `ChatService.send` built). NVIDIA included (thinking default 0.6, cap and default 8192). **Red:** `FAIL src/shared/__tests__/providerParams.test.ts — Error: Cannot find module '../providerParams'` and `FAIL providerParams.grid.test.ts — Cannot find module '/src/shared/providerParams'`. **Coverage:** `vitest --coverage` on the module: branches 100% (35/35). `GRID_DUMP=<file>` writes every raw body for U5's byte diff. |
| U5 | todo | | ChatService uses samplingPayload; U1 unedited; body diff empty; mutation check |
| U6 | todo | | restartRequirements.ts with per-field evidence |
| U7 | todo | | settings:saveGeneration IPC (persist only) |
| U8 | todo | | LM Studio reload only for context, GPU offload, model |
| U9 | todo | | useProviderDaemon (LM Studio and MTPLX); MTPLX tests unedited |
| U10 | todo | | ProviderSettingsPanel against the mockup |
| U11 | todo | | SettingsPage tab merge; old tab ids map to provider |
| U12 | todo | | Port U3 tests, remove old panels, mapping listed here |
| U13 | todo | | Packaged-app smoke (or blocked-interrupted with what is needed) |
| U14 | todo | | Docs, README rows, close-out note |

## Findings

F1 to F3 are pre-registered in the spec section 9.

- **F4** (U1) LM Studio `thinking.budget_tokens` is computed from the stored `maxOutputTokens` even when Unlimited is on (golden fixture: 70144 gives 52608 while `max_tokens` is omitted). Pinned as-is; not changed.
- **F5** (U2) The non-LM-Studio branch of `SETTINGS_RELOAD` persists `contextLength` but not `gpuOffload` or `modelId`; the LM Studio branch persists the context `lms ps` confirms, falling back to the requested one. Both pinned.
- **F6** (U3) `InferenceProviderSettingsPanel` keeps the boot provider in a module-level `bootProvider` that each mount overwrites. A mount whose loaded provider equals the form default (`lmstudio`) after an earlier mount saw another provider shows the restart banner with nothing changed (probe confirmed). In the app this needs the saved provider to change without a restart, so it is rare. Not pinned as a test (it is a bug); the merged panel keeps the running provider per mount (U10).
