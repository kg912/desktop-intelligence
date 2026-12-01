# Provider settings: close-out (specs/provider-settings.md)

Baseline 3.4.120 → 3.4.134. Fourteen units, one local commit each, none pushed. State file:
`specs/research/provider-settings-goal-state.md` (every unit's Note carries its red run or, for U1–U3, the source lines
covered). `progress.md` rows 599–612.

## What shipped

- **One Provider tab** (`ProviderSettingsPanel.tsx` + `providerSettings.css`) replaces Model and Backend. Two columns,
  one below a 960 px container width (`@container`, no media query). Old tab ids `model` / `backend` resolve to
  `provider` (`resolveSettingsTab`, the only place they remain). Nav list vertically centred, Provider first.
- **LM Studio uses the MTPLX pending pattern** through `useProviderDaemon` (both providers): selecting another provider
  shows the banner, locks context/sampling/preview, and the footer becomes Discard / Save & Restart.
- **Sampling never reloads the model (D1).** `settings:saveGeneration` persists sampling, prompt and effort with no
  `lms` and no reload lock. `settings:reloadModel` now receives only `modelId`, `contextLength`, `gpuOffload`.
  `restartApp` runs only for restart-class changes (provider, MTPLX base URL, other boot-read fields).
- **One sampling function.** `shared/providerParams.ts` `samplingPayload` builds every sampling field of the request
  body in `ChatService` and the panel's Request preview, so they cannot drift.
- **Request preview** shows exactly those fields per provider, never a key; repeat penalty is dimmed "Not sent to X"
  where it is never sent (D3).

## Evidence per unit

| Unit | Commit | Version | Evidence |
|---|---|---|---|
| U1 | 3585ade | 3.4.121 | `ChatService.samplingContract.test.ts`, 38 tests on unmodified source; every section 3 cell held. Golden fixture added. |
| U2 | dbc24fa | 3.4.122 | `settingsSavePaths.test.ts`, 21 tests on the real `registerIpcHandlers` (lms spawn faked). |
| U3 | 1a65f44 | 3.4.123 | 28 UI characterization tests on the old panels (ported in U12). |
| U4 | 4e96ad4 | 3.4.124 | Red: module missing. Grid test: 3402 real bodies equal `samplingPayload`; 100% branch coverage. |
| U5 | 364d1d3 | 3.4.125 | Red: sentinel test 5/5. U1 unedited and green; 3402 grid bodies byte-identical before/after (`cmp`). Mutations `??`→`||`, drop `top_p`, `repeat_penalty` to Ollama: 7, 17, 6 failures, each reverted. |
| U6 | 0fe6eca | 3.4.126 | Red: module missing. 22-row table with the reading code per row; per-request proof at the body (URL, keys, model) and at CHAT_SEND (prompt, model id). 100% branch coverage. |
| U7 | 23e4891 | 3.4.127 | Red: 9/9 (`expected undefined to be 'settings:saveGeneration'`). No `lms`, no lock, sanitized input, golden values intact. |
| U8 | 8ff5419 | 3.4.128 | Red: module missing. Each load argument → one `reloadModel` with only the three; each sampling field → persist only. |
| U9 | 3232c0b | 3.4.129 | Red: import missing. MTPLX panel's 22 tests unedited and green on the hook. |
| U10 | 864f1e1 | 3.4.130 | Red: import missing. 41 tests (each provider × running, pending lock, preview = `samplingPayload`, routing, Discard, golden fixture). |
| U11 | 5b041e4 | 3.4.131 | Red: 10/10. Mapping, nav order and centring, deep links, two source sweeps. "Settings → Backend" copy → "Settings → Provider". |
| U12 | a80c897 | 3.4.132 | 56 old test blocks ported (61 runs), intended differences named in the tests; red during the port found the over-broad empty-MTPLX block. Old panels deleted. |
| U13 | e08db3f | 3.4.133 | `scripts/e2e/provider-settings.mjs` on the packaged 3.4.132 build: 7/7 PASS (stub Ollama request log, no reload, no restart, pending state). |
| U14 | (this commit) | 3.4.134 | CLAUDE.md, designs README, e2e skill wording, F2 note, this file. |

Gates at the end: `npm test` 293 files / 4612 tests passed (36 skipped, as before); `npm run typecheck` clean; renderer
`tsc -p tsconfig.web.json` 64 errors, the baseline count.

## Findings

- **F1** MTPLX default base URL is `http://localhost:8000`, not `127.0.0.1`. Reported only (D5); unchanged.
- **F2** MTPLX port: code, UI and settings default to 8000 everywhere. The only "6000" note was an MTPLX test titled
  "confirmed working on 6000 locally", while 6000 is on the fetch blocked-port list (`shared/unsafePorts.ts`). The test
  title now says it checks URL building only. No code changed.
- **F3** `repeat_penalty` is only ever sent to LM Studio. Now visible (dimmed "Not sent to X", D3); not sent elsewhere.
- **F4** The LM Studio `thinking.budget_tokens` uses the stored `maxOutputTokens` even with Unlimited on (70144 → 52608
  while `max_tokens` is omitted). Pinned by U1, unchanged.
- **F5** The non-LM-Studio branch of `SETTINGS_RELOAD` persists `contextLength` but not `gpuOffload`/`modelId`; the LM
  Studio branch persists the context `lms ps` confirms. Pinned by U2, unchanged.
- **F6** The old Backend panel kept the boot provider in a module-level variable that each mount overwrote, so a stale
  restart banner could show. Gone with that panel; the new panel holds the running provider per mount.
- **F7** The chat-send handler trims the saved system prompt when it builds the request; the stored value is untouched.
- **F8** The mockup's "Local providers run on this Mac." breaks an existing repo copy rule (no locality copy names the
  machine type). The panel says "on this computer"; the mockup file is not edited.
- **F9** (U6) The request model is the renderer's selected model, set from the saved slug at boot. Before this change a
  slug saved without a restart did not reach requests; the Provider panel now sets the selected model on save.
- **F10** (U12) An empty MTPLX install must only block a restart into MTPLX. The first version of the panel blocked
  every save (even a prompt edit) while MTPLX was running empty; the ported tests caught it before commit.

## Decisions taken in the work (all inside the spec's defaults)

- Keys, the Ollama URL and model slugs save through the existing `settings:saveBackend` **without** a restart (the IPC
  is unchanged; only the restart became conditional). `saveGeneration` keeps exactly the spec's payload.
- Non-LM-Studio context changes go through `settings:reloadModel`, which only persists there (U2 pins that branch).
- The context slider is logarithmic (log2), per the spec's "log slider"; the old debounce for the sampling sliders is kept.
- A stored hidden provider (`nvidia`, only possible from an old settings file) shows a pointer to choose another
  provider instead of fields.

## What remains

1. **Live LM Studio check (not run).** Launching the app on LM Studio starts `lms` against the user's own LM Studio and
   its loaded models, so it was left to the user. Steps: `node scripts/e2e/di.mjs launch lmstudio --packaged
   "dist/mac-arm64/Desktop Intelligence.app"`, Settings → Provider, move Temperature, Save settings; the footer must say
   "Settings saved." and `node scripts/e2e/di.mjs log "lms "` must show no new `unload`/`load`. The same path is proven
   on the packaged app with Ollama and by U7/U8/U10.
2. F1 (127.0.0.1 for MTPLX) and F3 (repeat penalty for other providers) are separate decisions.
3. `CHANGELOG.md` remains stale (pre-existing, CLAUDE.md section 16).
