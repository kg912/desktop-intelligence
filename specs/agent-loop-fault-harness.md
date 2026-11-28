# Agent loop fault harness

Status: ready to implement
Scope: single-agent chat (`ChatService.send`) across the LM Studio, OpenRouter, MTPLX, Ollama and NVIDIA branches
Out of scope: multi-agent mode (separate sidecar), the context-meter denominator (separate spec, see §9)

---

## 1. Purpose

Streaming chat against five different backends has more ways to end than "the model finished". A stream can end on an in-band error chunk, a closed socket, a silent stall, a length limit, a user Stop, or a normal stop, and each backend reports these slightly differently. Real backends rarely reproduce these on demand, so the loop's behaviour in each case has been hard to pin down by observation alone.

This spec adds a deterministic **fault harness**: a scripted fake backend that drives the real `ChatService.send()` through every stream-ending and loop-control situation we can identify, and a set of **invariants** that every turn must satisfy no matter how it ended. The harness is then used to find the gaps, fix them, and keep them fixed.

Goals:

1. Reproduce each failure mode on demand, deterministically, with no network and no real clock.
2. State what "correct" means as a short list of invariants, so a turn can never end silently or ambiguously.
3. Use the harness to characterise the current behaviour, fix the gaps behind one well-defined terminal-state policy, and lock the result in as a regression suite.
4. Stay implementation-agnostic: the harness drives the public `send()` contract and the `CHAT_STREAM_*` events, so it can judge any future change to the loop with the same suite.

## 2. Design

### 2.1 The seam

`ChatService` reaches every provider through Electron's `net.fetch`, and the endpoint constants are fixed for LM Studio, OpenRouter and NVIDIA. So the harness does not run a real server. It replaces `net.fetch` (via `vi.mock('electron')`, the pattern already used in `ChatService.auditPins.test.ts`) with a **scripted fake** that returns a standard `Response` whose body is a `ReadableStream` the script controls byte by byte.

`send(payload, modelId, wc)` takes a `WebContents`. The harness passes a **recording fake** whose `send(channel, ...args)` captures every event with a virtual timestamp.

Other collaborators (`SettingsStore`, `DatabaseService`, `ObservabilityService`, web search, MCP tool execution) are replaced by in-memory fakes that record their calls.

### 2.2 Layout

```
src/main/services/__tests__/faultHarness/
  fakeBackend.ts        scripted net.fetch: request log, per-request scripts, abort-signal wiring
  wire.ts               frame encoders: OpenAI-compatible SSE and Ollama NDJSON
  script.ts             the scenario DSL (section 2.3)
  fakeWebContents.ts    recording WebContents
  fakeTools.ts          deterministic tool implementations and failure modes
  harness.ts            makeHarness(): wires mocks, runs a turn on a virtual clock, returns a TurnOutcome
  invariants.ts         assertInvariants(outcome, options)
  knownGaps.ts          registry of scenario IDs whose invariants are not yet met (section 6)
  scenarios/            one file per scenario group (section 5)
  sweeps.test.ts        truncate-everywhere and seeded mutation sweeps (section 5.9)
  harness.selftest.test.ts   tests of the harness itself
```

Helper files are plain `.ts` (not `.test.ts`); only `*.test.ts` files are collected. They sit under `__tests__` so the existing node project glob picks the tests up without config changes.

### 2.3 Scenario DSL

A scenario is a list of **request scripts**, one per HTTP request the loop makes during a turn (a tool loop makes several). A request script is a list of timed **steps** followed by exactly one **terminator**.

```ts
type Step =
  | { t: number; reasoning: string }              // delta.reasoning_content / reasoning / <think>, per provider flavour
  | { t: number; content: string }
  | { t: number; toolCall: { index: number; id?: string; name?: string; args?: string } }  // partial deltas allowed
  | { t: number; usage: UsageShape }
  | { t: number; finish: string | null }          // finish_reason value
  | { t: number; keepAlive: true }                // ": OPENROUTER PROCESSING" style comment
  | { t: number; raw: string }                    // arbitrary bytes, for malformed frames and split writes
  | { t: number; errorChunk: unknown }            // in-band error object

type Terminator =
  | { kind: 'done' }                              // "[DONE]" (SSE) or done:true (NDJSON), then close
  | { kind: 'eof' }                               // close with no terminator
  | { kind: 'reset' }                             // body stream errors, as on a dropped connection
  | { kind: 'hang' }                              // never closes; only abort or timeout ends it
  | { kind: 'http'; status: number; body?: unknown; retryAfter?: number }  // fails before any stream

type Scenario = {
  id: string
  providers: ProviderFlavour[]                    // which wire quirks to apply (section 4)
  setup?: { history?: Message[]; settings?: Partial<Settings>; tools?: ToolScript }
  requests: Array<{ steps: Step[]; end: Terminator }>
  actions?: Array<{ at: number; user: 'stop' | 'send-again' }>   // user actions at virtual times
  expect: Expectation                              // which terminal class is correct (section 3)
}
```

The same logical scenario is encoded per provider flavour by `wire.ts`, so one scenario runs on every wire format it applies to.

### 2.4 Virtual time

The harness uses `vi.useFakeTimers()` and advances the clock explicitly. Step times are virtual milliseconds. Stalls, timeouts, retry backoff and the renderer's thinking timer are therefore tested in microseconds of real time with no flakiness. No test may use real sleeps or real network.

### 2.5 The turn outcome

`harness.runTurn(scenario)` returns a `TurnOutcome`:

- `events`: every `CHAT_STREAM_*` event in order, with virtual time
- `end`: the `CHAT_STREAM_END` payload (stats)
- `persisted`: every `saveMessage` call (what the user will see after reload)
- `obs`: observability events, including `session_end.finishReason`
- `requests`: every request body the backend received, parsed (to check history, tool schemas, `max_tokens`, stop sequences)
- `toolCalls`: every tool execution the loop performed
- `sendResolved` / `sendThrew`: whether `send()` returned or rejected, and when
- `terminal`: the terminal class derived from the above (section 3)

## 3. Terminal states and invariants

### 3.1 Terminal classes

Every turn must end in exactly one of these, derived from what the user could observe:

| Class | Meaning |
| --- | --- |
| `COMPLETE` | The model reached a normal stop and the final answer is shown and persisted. |
| `STOPPED_BY_USER` | The user pressed Stop. Partial content is kept and marked as stopped. |
| `INCOMPLETE_SURFACED` | The turn could not finish (error, stall, length, step limit, retry exhaustion). Partial content is kept, the reason is shown to the user, and Retry/Continue is available. |
| `SILENT_TRUNCATION` | **Never acceptable.** The stream stopped short of a normal stop and nothing told the user. |

The harness classifies each turn from events and persisted state. Until the end-reason field exists (section 7), the classifier infers it from the existing signals: finish reason captured, `[DONE]` seen, error chunk seen, abort source, and whether a notice was emitted. The first harness run therefore measures how often a turn lands in `SILENT_TRUNCATION` today.

### 3.2 Invariants

Checked automatically after every scenario, every sweep case and every fuzz case:

| ID | Invariant |
| --- | --- |
| I1 | Exactly one `CHAT_STREAM_END` per `send()`, and `send()` resolves. No second end event, no hang. |
| I2 | The terminal class is never `SILENT_TRUNCATION`. |
| I3 | Partial content is never persisted as a complete answer. A persisted partial carries an incomplete marker. |
| I4 | An in-band error chunk is never swallowed: it is surfaced, and content after it is not appended. |
| I5 | A failure before the first byte of a request is retried a bounded number of times with backoff; each retry resends an identical request. A failure after content has started is never silently retried into duplicated output. |
| I6 | No state leaks between requests of one turn or between turns: a partial frame from an aborted request never appears in the next request's parse. |
| I7 | Text inside reasoning is never interpreted as a tool call, and never triggers an abort. |
| I8 | Every turn is bounded: a maximum number of requests per turn and a maximum wall time under a stall. No infinite loop is reachable by any script. |
| I9 | Usage accounting: `promptTokens` equals the last server-reported prompt tokens when present; completion tokens are summed across a turn's requests, not overwritten; tokens per second divides by generation time, not turn wall time. |
| I10 | Stop takes effect within a bound at every phase, leaves nothing dangling (no pending tool, no open request), and the next `send()` starts from clean state. |
| I11 | Every tool call the model issued gets a matching tool result in the next request, or the turn ends in a surfaced terminal class. No orphaned tool call is ever sent back to the model. |
| I12 | The request the backend receives is well-formed in every iteration: tool schemas present or deliberately omitted, `max_tokens` absent when unlimited, no user text mutated by stop-sequence stripping beyond what is intended. |

## 4. Provider flavours

The fake applies backend-specific behaviour so the same logical scenario exercises each branch of `send()`.

| Flavour | Wire | Quirks the fake can apply |
| --- | --- | --- |
| `openrouter` | SSE | `: OPENROUTER PROCESSING` keep-alive comments; in-band error chunk (top-level `error` with `finish_reason: "error"`); HTTP 200 with `finish_reason: "length"` and empty content when a reasoning model exhausts its budget; usage in a final chunk with empty `choices`; reasoning under `reasoning` and `reasoning_details` |
| `lmstudio` | SSE | `<think>` tags inside content; empty `tool_calls: []` arrays; tool calls as text for custom chat templates; no usage unless requested; model unload/reload errors as HTTP 4xx/5xx |
| `mtplx` | SSE | OpenAI-compatible shape with configurable base URL; behaviour on abrupt close |
| `nvidia` | SSE | OpenAI-compatible shape; rate-limit responses |
| `ollama` | NDJSON | `/api/chat` frames; `error` field; `done: false` EOF; `done_reason` values; `thinking` field |

Reasoning appears as `reasoning_content`, `reasoning`, or in-content `<think>` depending on flavour; each scenario that involves reasoning runs on each variant the flavour can produce.

## 5. Scenario catalogue

Each row is a scenario ID the implementation must provide. "Correct" is the terminal class and key behaviour after the fixes; the characterisation phase records what the loop does today.

### 5.1 Transport and stream termination

| ID | Fault | Correct |
| --- | --- | --- |
| F01 | In-band error chunk after some content | `INCOMPLETE_SURFACED`; error text shown; no later content appended (I4) |
| F02 | In-band error chunk before any content | Retried with backoff (I5); then `INCOMPLETE_SURFACED` if retries are exhausted |
| F03 | HTTP 429, 500, 502, 503, 401, 404 before any stream, with and without `Retry-After` | 429/5xx retried honouring `Retry-After`; 401/404 surfaced at once with a clear message |
| F04 | Stream closes with no `[DONE]` and no finish reason, mid-reasoning | `INCOMPLETE_SURFACED`; reasoning kept; not treated as success |
| F05 | Stream closes after some answer text, no `[DONE]`, no finish reason | `INCOMPLETE_SURFACED` with the partial answer kept |
| F06 | Connection drops mid-stream (body stream errors) | Same as F04/F05 depending on phase |
| F07 | Stall: no bytes for N seconds before first byte, mid-reasoning, mid-answer, mid-tool-call args | Stall timeout fires (per-chunk idle, not whole-turn); request aborted; retry only if before first byte; else surfaced |
| F08 | Only keep-alive comments for a long period, then content | Not treated as a stall within the idle bound; treated as one past it |
| F09 | JSON frame split across chunk boundaries at every offset, including inside a multi-byte UTF-8 character | Parsed identically to the unsplit stream |
| F10 | Request 1 aborted mid-line; request 2 of the same turn starts | Request 1's partial line never appears in request 2 (I6) |
| F11 | Malformed JSON frame, non-JSON `data:` line, empty `data:`, `\r\n` line endings, extra blank lines | Bad frame skipped and counted in diagnostics; stream continues; no crash |
| F12 | Frame after `[DONE]` | Ignored |

### 5.2 Finish reasons

| ID | Fault | Correct |
| --- | --- | --- |
| F20 | `finish_reason: "stop"` with a normal answer | `COMPLETE` |
| F21 | `finish_reason: "length"` with partial answer | One automatic continuation, then `INCOMPLETE_SURFACED` with a Continue action |
| F22 | `finish_reason: "length"` with reasoning only and empty content | Same policy; the notice says the model ran out of budget while thinking |
| F23 | `finish_reason: "content_filter"` and unknown values | `INCOMPLETE_SURFACED` naming the reason |
| F24 | `finish_reason: "tool_calls"` with valid calls | Tool loop continues |
| F25 | `finish_reason: "stop"` but `tool_calls` present | Tool calls executed (treated as `tool_calls`) |
| F26 | `finish_reason: "tool_calls"` but no calls present | `INCOMPLETE_SURFACED`, not a silent empty answer |
| F27 | `finish_reason` arrives before final usage chunk | Usage still captured |
| F28 | Normal stop with empty content and no tool calls | Surfaced as an empty response, not a blank assistant message |

### 5.3 Tool calls

| ID | Fault | Correct |
| --- | --- | --- |
| T01 | Tool-call arguments split across many chunks, name split across chunks | Reassembled correctly |
| T02 | Two parallel tool calls; index gaps; id missing on later deltas | All executed once each, results matched by id (I11) |
| T03 | Empty `tool_calls: []` arrays on every frame (LM Studio quirk) | Ignored; does not abort tool detection |
| T04 | Arguments are invalid JSON; arguments empty; arguments truncated by EOF | Error result returned to the model once, bounded; or surfaced |
| T05 | Unknown tool name (not in the offered set) | Error result naming the valid tools; bounded retries |
| T06 | Tool throws; tool times out; tool denied by the approval flow | Result of the failure returned to the model; turn continues or surfaces, never hangs (I1) |
| T07 | Tool result very large (cloud limit and local no-limit cases) | Truncated per policy; iteration cost visible in usage |
| T08 | Model calls the same tool with identical arguments repeatedly | Detected and ended or broken out of (I8) |
| T09 | Model calls tools without end (every request returns a tool call) | Ends at the total step cap with `INCOMPLETE_SURFACED` (I8) |
| T10 | 12 or more sequential calls to one tool in a turn, interleaved with reasoning | Completes; request growth and usage stay consistent |
| T11 | Tool-call JSON appears as text inside reasoning | Not executed; not aborted (I7) |
| T12 | Text tool-call formats (DSML, GLM, XML) complete, truncated mid-tag, duplicated, and after normal content | Complete ones executed once; truncated ones surfaced as incomplete; never executed twice |
| T13 | Tool-call-looking text inside the final answer under the forced-final-answer path | Answer is not truncated; the call is ignored or reported, not silently cut off |
| T14 | Deferred-tool loading (`load_tools`) mid-turn | Newly loaded tools are offered in the next request and only then |

### 5.4 Reasoning and content shape

| ID | Fault | Correct |
| --- | --- | --- |
| R01 | Reasoning via `reasoning_content`, via `reasoning`, via in-content `<think>`, via Ollama `thinking` | Same rendered result in each case |
| R02 | `<think>` opens and never closes, then EOF | `INCOMPLETE_SURFACED`; reasoning kept; no answer invented |
| R03 | `<think>` opens, closes, then answer | `COMPLETE` |
| R04 | Reasoning interleaved with tool calls across iterations | Each iteration's reasoning attributed correctly |
| R05 | EOS tokens (`<|im_end|>`, `<|endoftext|>`) leak into content or tool args | Stripped from display; never mutate user-authored text |
| R06 | Repetition detector: legitimate repeated structure (tables, code, lists) | Not cut |
| R07 | Repetition detector: genuine degenerate loop | Ended with `INCOMPLETE_SURFACED` and a notice, not a silent cut |
| R08 | Very long reasoning (hundreds of thousands of characters) with a live stream | Not aborted by a whole-turn wall clock while chunks keep arriving |

### 5.5 Usage and accounting

| ID | Fault | Correct |
| --- | --- | --- |
| U01 | Usage absent for the whole turn | Fallback estimate used and marked as an estimate |
| U02 | Usage only on the final chunk with empty `choices` | Captured |
| U03 | Usage reported once per request across 12 requests | Completion tokens summed; `promptTokens` is the last request's (I9) |
| U04 | Usage with `completion_tokens` only, or `prompt_tokens` only | Missing fields handled; no NaN, no overwrite with zero |
| U05 | Tokens per second over a turn with long tool waits | Computed from generation time per request, not whole-turn wall time (I9) |
| U06 | `stream_options.include_usage` unsupported by the backend (HTTP 400) | One retry without the option |

### 5.6 Context pressure

| ID | Fault | Correct |
| --- | --- | --- |
| C01 | Backend returns HTTP 400 context-length-exceeded after N iterations (OpenRouter and LM Studio message shapes) | Recognised as context overflow; surfaced with a clear message and a way forward, not a generic failure |
| C02 | History of two large answers plus a long tool chain, unlimited output tokens, third turn | Completes or surfaces; this is the replay of the long-session case that motivated the harness |
| C03 | Backend silently truncates the prompt (reported prompt tokens much lower than sent) | Detected via usage mismatch and logged |
| C04 | `max_tokens` absent versus set; model limit unknown | Request body correct in each case (I12) |

### 5.7 User actions and lifecycle

| ID | Fault | Correct |
| --- | --- | --- |
| L01 | Stop before first byte, mid-reasoning, mid-answer, mid-tool-call args, during tool execution, between iterations | `STOPPED_BY_USER` in every phase, within the bound (I10) |
| L02 | Double Stop; Stop after the turn ended | Idempotent |
| L03 | Stop then immediate new send | New turn starts clean (I6, I10) |
| L04 | New send while a turn is streaming | Previous turn ended cleanly; exactly one end event for each (I1) |
| L05 | Provider switched between turns | No state from the previous provider reaches the next request |
| L06 | `send()` throws after partial content (for example a tool-registry error) | Partial content persisted as incomplete, a notice shown, one end event (I1, I3) |
| L07 | Renderer: reasoning stream stays alive for longer than the renderer's thinking timer | Not aborted while chunks keep arriving. Implemented as a separate renderer test around `useChat` with a fake IPC layer. |
| L08 | Renderer: stream ends without a notice for a non-normal end | The renderer shows the surfaced reason from the end payload |

### 5.8 Provider coverage rule

Every scenario in 5.1 to 5.7 runs on every flavour it applies to (section 4). The scenario file declares `providers`; a scenario that applies to a flavour but has no encoding for it fails the harness self-test. The report lists scenario by provider so a gap on one branch is visible even when the others pass.

### 5.9 Sweeps and fuzzing

Hand-written scenarios cover the failures we can name. Two generated suites cover the ones we cannot:

1. **Truncate-everywhere sweep.** Take canonical transcripts (plain answer, reasoning plus answer, reasoning plus tool call plus answer, multi-iteration tool loop) and cut the stream at every byte offset with each terminator kind (`eof`, `reset`, `hang`). Every case must satisfy I1 to I12 and must not classify as `SILENT_TRUNCATION`.
2. **Seeded mutation fuzz.** From the same transcripts, apply random combinations of mutations: split chunks at random boundaries, insert keep-alive frames, duplicate or drop a frame, insert an error chunk, reorder usage, swap finish reason values, shuffle tool-call deltas. A seeded PRNG (no new dependency) makes every failure reproducible from its seed. The suite runs a fixed seed list in CI and prints the seed of any failing case. A `FAULT_FUZZ_SEED` and `FAULT_FUZZ_RUNS` environment variable allow longer local runs.

## 6. Characterisation workflow and known gaps

1. Write every invariant test as the desired behaviour (section 5, "Correct").
2. Run the suite against the current loop. Each scenario that does not yet meet its invariants is registered in `knownGaps.ts` with its ID, the violated invariant, and a short description. Registered scenarios are written with `it.fails`, so the suite is green while the gap list is explicit.
3. When a fix makes a registered scenario pass, `it.fails` turns the test red until the registry entry is removed. A gap cannot be closed by accident or left registered by accident.
4. The registry is summarised in `specs/research/agent-loop-fault-baseline.md`, generated by the first full run (§8, Phase 2): per scenario and provider, the observed terminal class, the invariant violated, and the code area involved.

## 7. Terminal-state policy (what the fixes implement)

The loop gets one place where the end of a stream is decided. The reader reports a typed outcome: the finish reason if seen, whether a terminator was seen, any in-band error, the abort source, and the content, reasoning and tool-call state collected so far. A single policy function maps that outcome to an action.

| Outcome | Action |
| --- | --- |
| Normal stop, no tool calls | Finish as `COMPLETE` |
| Tool calls requested | Execute, append results, next request |
| Length | Continue once automatically; if length again, `INCOMPLETE_SURFACED` with a Continue action |
| In-band error or HTTP failure before first byte | Retry with exponential backoff and jitter, honouring `Retry-After`, bounded; then `INCOMPLETE_SURFACED` |
| In-band error or drop after content started | `INCOMPLETE_SURFACED`; keep the partial; offer Retry. Never silently re-issue the request into the same message |
| EOF or reset with no terminal marker | Treated as a drop, not as success |
| No bytes for the idle bound | Abort the request, then as a drop |
| User Stop | `STOPPED_BY_USER` |
| Total step cap or context guard reached | `INCOMPLETE_SURFACED` naming the cap |

Supporting changes:

- The end payload gains an optional `endReason` (`stop | length | error | stall | aborted | step_limit | context`) and an optional human-readable `notice`. The renderer shows the notice in one line using the existing visual language. Old payloads without the fields keep working.
- The idle (stall) timer lives in the main process, per chunk. The renderer's whole-turn thinking timer is replaced by that, so a live stream is never cut by a wall clock.
- Mid-stream tool-call detection ignores text inside open reasoning.
- Per-request parser state (the line buffer, tool-call assembly, reasoning state) is created per request, not per turn.
- The step budget covers all tools and the turn as a whole, with a context guard, so no tool category is unbounded.
- Usage accounting follows I9. The existing fallback estimate stays, labelled as an estimate.
- Text tool-call parsers (DSML, GLM, XML) remain as a content-only repair layer.

## 8. Phases

The work runs as one continuous implementation with no pauses for review between phases. Each phase ends with its tests green and its progress row written.

**Phase 0: harness.** Build `faultHarness/` per §2: backend, wire encoders, DSL, virtual clock, fake WebContents, fake tools, outcome classifier, invariants. Add `harness.selftest.test.ts` proving the harness itself behaves: a scripted split lands at the scripted offset, a `hang` only ends by abort or timeout, virtual time never touches real time, the classifier labels hand-built outcomes correctly.

**Phase 1: characterise.** Implement the full catalogue (§5) with the invariants written as the desired behaviour; register today's failures in `knownGaps.ts`. Add the sweeps (§5.9). Add the renderer tests (L07, L08).

**Phase 2: baseline report.** Generate `specs/research/agent-loop-fault-baseline.md` from the run: counts per class, per provider, per invariant, with the first reproduction seed for each fuzz failure. Add the npm script `test:faults` (`vitest run src/main/services/__tests__/faultHarness`; it must not run the `npm rebuild` step).

**Phase 3: fix.** Extract the stream reader behind a typed outcome and implement the policy of §7, in this order, removing registry entries as each scenario passes:
1. Per-request parser state; in-band error handling; finish reason and terminator capture.
2. Terminal-state policy, `endReason` and `notice`, renderer notice line.
3. Idle timer in main, retry before first byte, replacement of the renderer thinking timer.
4. Reasoning-aware tool detection; forced-final-answer path; repetition detector behaviour.
5. Total step cap and context guard; context-overflow recognition.
6. Usage accounting per I9.

Existing behaviour is preserved where the catalogue does not say otherwise: provider branches keep their request shapes, skills and approval flow keep working, and the existing `ChatService` tests stay green.

**Phase 4: lock in.** Empty `knownGaps.ts` (or leave only entries with a written reason). Run the full catalogue and sweeps on every flavour. Update `progress.md`, bump the version, and commit.

## 9. Adjacent work, deliberately separate

- **Context meter and token display.** I9 and U01 to U06 cover the accounting faults visible in the loop. The context meter's denominator (the model's real context limit per provider) and the category breakdown are a separate spec.
- **Loop implementation choice.** This spec does not decide whether the loop stays in-house or moves onto a framework. The suite is the acceptance test for either. If the suite is fully green on every flavour after Phase 3, no rewrite is needed for the failure classes it covers. If a scenario cannot be made to pass without restructuring the loop, that scenario ID is the evidence for doing so.
- **Live provider probes.** A script that replays the catalogue's request shapes against real backends needs API keys and a running local model, so it is run by hand and is not part of the automated suite.

## 10. Constraints

- No new runtime dependencies. Dev dependencies only if unavoidable, and none are expected.
- Deterministic: virtual time, seeded randomness, no network, no real sleeps. A test that passes or fails depending on timing is a bug in the test.
- Tests must run in the existing node vitest project and finish quickly; the full fault suite should run in well under a minute on a development laptop. Sweeps are sized to that budget, with longer runs behind the environment variables in §5.9.
- No machine-specific paths, usernames or secrets in tests, fixtures, docs or the report. Fixtures are synthetic.
- Follow the repository's conventions: read `AGENTS.md` and `progress.md` first, append rows to `progress.md` (never edit existing rows), bump `package.json`, commit, and do not push.
- No performance gate that depends on a specific machine.

## 11. Done when

- The harness exists and its self-test passes.
- Every scenario in §5 exists on every flavour it applies to, plus both sweeps and the renderer tests.
- `knownGaps.ts` is empty, or each remaining entry has a written reason.
- The baseline report is committed and records the before state.
- `test:faults` is green, the existing test suite is green, and `typecheck` passes.
- Every turn in every scenario ends in exactly one of `COMPLETE`, `STOPPED_BY_USER` or `INCOMPLETE_SURFACED`, and none ends as `SILENT_TRUNCATION`.
