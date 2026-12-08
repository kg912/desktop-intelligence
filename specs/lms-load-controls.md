# LM Studio load controls, real readiness and warm-up

Mockup: `specs/designs/lms-load-controls-mockups.html` (visual source of truth; this file is the behaviour contract).

Screenshots of each mockup tab: `specs/designs/lms-load-controls/01..06-*.png`. The mockup simplifies the existing page and chat (sidebar, sliders, composer): leave those as they are in the app and take only the new and changed elements from it.

## 1. Why

- `Qwen4-35B-A3B` GGUF (Q4_K_M, 36.08 GB) carries a 14.08 GB n-gram table (`per_layer_token_embd.weight`) that is meant to be read from disk. Everything else is 22.0 GB.
- LM Studio's "Keep model in memory" (mlock) is on by default. Inferred from llama.cpp b12973 source and the file's tensor order (not yet reproduced): the lock covers a contiguous prefix of the mapping, so locking tensors after the table locks the table too.
- The app loads with `lms load`, which has no option for this.
- The connection poller reports ready when `/v1/models` has any entry, even if the selected model is not loaded or its load failed. With just-in-time loading, the first message then pays for the load.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Load settings are saved per model key. |
| D2 | Every control defaults to "LM Studio default" (the field is omitted). Nothing changes for existing models until the user chooses. No switching by model name. |
| D3 | A message sent while loading is queued (one) and sent when ready. A failed load shows the error and Retry; the draft is kept. |
| D4 | Warm-up is on by default for LM Studio, with a per-model switch. A message sent during warm-up is queued until it finishes, so the prompt read is not thrown away. |
| D5 | Out of scope: reasoning effort, sampling defaults, speculative decoding. |

## 3. P0: probe before changing code

LM Studio must be running. Write a throwaway script (not committed) using `@lmstudio/sdk`:

1. Unload everything. Load the Qwen4 GGUF with `{ keepModelInMemory: false, tryMmap: true }` and the saved context length.
2. Record `getLoadConfig()`, `lms ps`, and the memory of the `llama-server` process (`footprint <pid>`, plus system wired memory from `vm_stat`). Repeat with `keepModelInMemory: true`. Run one short generation before each reading.
3. Record the shape of `GET /api/v1/models` (`key`, `format`, `architecture`, `loaded_instances[].config`) before and after loading, and how the stored `modelId` maps to `key`.

Expected: about 14 GB less wired or resident memory with the lock off. If there is no clear difference, **stop and report the numbers**. Do not build around an unproven fix. A guardrail refusal is reported with its message; do not change LM Studio's guardrail setting.

## 4. Loading through the SDK

- Add `@lmstudio/sdk` (2.1.0 checked) to `dependencies`. It must work from the packaged app with nothing else installed.
- One module, `LMSModelLoader`, replaces all three `lms load` call sites: `LMSDaemonManager.runLoadModel`, the settings reload handler and app initialize. `lms server start/stop`, `unload --all` and `ps` stay.
- Config sent: `contextLength`; `gpu: { ratio: 'max' }` only when GPU offload is on; the per-model fields below only when not "LM Studio default"; `ttl` only when set. llama.cpp fields are never sent for MLX models.
- Load progress (`onProgress`) feeds the existing daemon state. Keep the existing timeout and one-load-at-a-time lock, using an `AbortSignal`.
- If the selected model is already loaded with a matching config, do not load. If the config differs, unload that instance, then load. Never create a second instance.
- LM Studio's own saved config files are never written.

## 5. Settings

`lmsLoadSettings: Record<modelKey, { keepInMemory?: boolean; mmap?: boolean; lazyMode?: 'on'|'off'; cacheTypeK?: LmsCacheType; cacheTypeV?: LmsCacheType; flashAttention?: boolean; ttlSeconds?: number }>` (absent = default). All of them but `warmUp` are `reload` fields in `restartRequirements.ts`. Values are sanitised at the IPC boundary.

**KV cache.** The two cache types are the SDK's own `llamaKCacheQuantizationType` / `llamaVCacheQuantizationType` (`-ctk` / `-ctv` in llama.cpp), sent in the load config like the fields above — not through `llamaCppArgumentsOverride`. At 262K the cache is about 5 GB, so it is the largest thing on top of the weights; an 8-bit cache stores the same window in 53% of that, a 4-bit cache in 28% (`cacheTypeRatio`, from ggml's block sizes: 34 bytes per 32 values for `q8_0`, 18 for `q4_0`). That is what makes a 1M window reachable at a 6-bit weight quant. Every type in `LMS_CACHE_TYPES` is accepted from saved settings even when the control does not offer it, so a value set elsewhere is never dropped; the control offers Default (f16), 8-bit and 4-bit. `flashAttention` is a load-config field of its own (the SDK schema has it beside the cache types), so the section carries a switch for it: a V cache type is ignored unless it is on, and making the user find that in LM Studio's engine settings would leave the control silently doing nothing.

Format and architecture come from `GET /api/v1/models`.

| Control | GGUF | MLX | Note shown |
|---|---|---|---|
| Keep model in memory: Default / On / Off | shown | hidden | Turn off for models with a large on-disk lookup table, such as one with an n-gram table. On can lock the whole file into RAM. |
| Memory map: Default / On / Off | shown | hidden | Leave on so weights and tables can be read from disk. |
| On-disk tables: Default / On / Off | shown | hidden | On reads eligible tables from disk as needed. Off keeps them in RAM. |
| K cache type: Default / 8-bit / 4-bit | shown | hidden | Precision the attention keys are kept in. At a long context the cache is the largest thing after the weights. 8-bit stores the same window in 53% of the room, 4-bit in 28%. |
| V cache type: Default / 8-bit / 4-bit | shown | hidden | The same for the attention values. Only takes effect with Flash Attention on. |
| Flash Attention: Default / On / Off | shown | hidden | Required for a V cache type below Default. Leave on Default unless a load fails with it on. |
| Unload when idle | shown | shown | The model is reloaded the next time you need it. |
| N-gram table | covered above | information only | Placement depends on how this MLX build stores the table. There is no switch for it. |

**When to recommend.** Decide from the model file, never from a model name, key or architecture string. Read the GGUF header (all shards) and take the size of the tensor `per_layer_token_embd.weight`. If it is larger than 4 GiB (llama.cpp's own threshold for reading it on demand in `auto` mode), show "Recommended for this model: this file has a [size] lookup table that can stay on disk. Turn Keep model in memory off and leave Memory map on." with an "Apply recommended" button that fills the form only. No such tensor, a table of 4 GiB or less, MLX, or a file that cannot be found or parsed: show nothing. Read only the header, in the main process, and cache by path, size and modified time. Resolve the file from the SDK's downloaded model `path` and LM Studio's models folder; the P0 probe confirms how to resolve it.

**Placement.** A new section, "Memory and loading", in the left column of Settings, Provider, between "Active model" and "System prompt", for LM Studio only. It reuses the `ps-*` styles. "Warm up after loading" (`warmUp?: boolean`, default on, not a reload field) is its last row for both formats. Unsaved load changes turn the footer into Discard / Save and reload.

**Status.** The "Active model" pill reads Loading, Warming up, Loaded, Not loaded or Load failed. "Loaded" appears only when the selected model has a loaded instance. The chat shows the same state above the composer (mockup tabs 4 to 6). Load progress is real; the warm-up bar is indeterminate.

## 6. Readiness

- For LM Studio, ready means the **selected** model has a loaded instance in `/api/v1/models`. Reachable but not loaded is a separate state, `loading` while a load runs, otherwise `not loaded` or `load failed` (with the error). An unreachable API server is `not loaded`, never a failed model: LM Studio can keep running with its server stopped, so a load first starts the server (`lms server start`, `LMSDaemonManager.ensureServer`), and only a server that cannot be started fails the load.
- The model info shown is the selected model's, never `models[0]`.
- Sending while not loaded starts (or joins) the one load; no chat request is sent before it finishes, so just-in-time loading cannot start a second one. This covers idle unload.
- MTPLX polling is unchanged.

## 7. Warm-up and prefix stability

- After a successful load, send one request with `max_tokens: 1`, built by the same code as a real new chat (same system prompt, tools, template fields). Not saved to any chat. A message sent meanwhile waits for it. Cancelling the queued message does not abort it. A warm-up that fails or exceeds 120 seconds releases the queue.
- `applyThinkingPrefix` currently prefixes only the last user message, so history changes on the next turn. Apply the current prefix to every user message so earlier turns stay byte-identical while the mode is unchanged. Existing exclusions (providers, Gemma) stay. Update its tests.

## 8. Tests (write first)

- Loader: exact config object for GGUF default, GGUF all set, GGUF cache types, MLX with stale llama.cpp fields saved, GPU offload on and off; already loaded and matching; loaded with different config; failure; abort; concurrent calls load once.
- Readiness: selected loaded; only another model loaded; none; load failed; unreachable.
- Settings: sanitiser, cache types (known type kept, unknown dropped), per-model isolation, reload classification.
- UI: controls by format, cache types by format and a saved type the control does not offer, recommended button, queued message, Retry.
- Recommendation: header fixtures with a table above 4 GiB, below it, absent, split across shards and corrupt; model names have no effect.
- Warm-up: request equals a new chat's request except `max_tokens`; a send during it is queued; failure and timeout release the queue.
- Prefix: turn N+1's history is byte-identical to what turn N sent.

## 9. First-message acceptance

Measure through the app, after a fresh launch and again after an idle unload: time to first token for the first message in a new chat, and for the first message in a second new chat. The first must not include model load or the full system prompt and tool read. Report both numbers. If they differ widely, find the cause (compare the two request bodies and the server log's prompt processing) before finishing.

## 10. Done

All tests pass, the app builds, and P0 numbers are repeated through the app's own load path and written in the final report. Append to `progress.md`, bump the version, commit locally, never push.
