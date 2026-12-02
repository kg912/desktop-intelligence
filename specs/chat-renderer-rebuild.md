# Chat Renderer Rebuild (v2)

Status: not started.

This replaces the earlier draft of this file. That draft's causes P4 (components object recreated), P5 (stock chart as a `<webview>`) and P7 (unbounded caches) no longer match the code, and it missed the causes found in the 2026-12-02 screen recording (section 2). The goal, constraints and TDD discipline carry over.

---

## 1. Goal and the one rule

Make the chat view significantly lighter and flicker free **without changing how it looks or behaves**. The experience invariants in section 7 are the contract: if a change would alter one of them, the change is wrong.

There is exactly one intentional visual change: the message column gets half the side gutters (section 5.8).

Performance is protected by architecture (small windowed rows, no layout work during animation, no remount cost), not by device-specific gates. Every check in this spec runs on the dev machine.

---

## 2. Evidence

A 16 s screen recording of scrolling one long agentic turn (thinking rows, a tool rail with nested shell groups, two charts, long markdown), captured at 120 Hz. Content updates at 60 Hz. Findings:

- Between 6.8 s and 13.3 s there are 21 one-frame glitches of the form A, B, A: the whole list is displaced by about 200 px for a single screen update and then snaps back to where it was. It repeats roughly every 230 ms while scrolling. This is a scroll-offset fight, not a paint problem.
- 58 gaps of 33 ms or more between screen updates (two or more missed 60 Hz frames).
- In the same message the thinking rows read "Thought for 2s", "Thought Process", "Thought for 5s", "Thought for 7s": a label that depends on remount history (D4).
- Expanding a shell group that contains several blocks drops frames; a group with a single block does not.

---

## 3. Diagnosis (verified by reading the code)

| # | Where | Problem |
|---|-------|---------|
| D1 | `ChatArea.tsx` | The virtualizer's row is a whole message (`estimateSize` 200, `overscan` 3, absolutely positioned, `measureElement`). One agentic turn is a single row thousands of pixels tall, so virtualization removes nothing inside it, its real height is unknown until measured, and a remount of any neighbour shifts everything below. |
| D2 | `ChatArea.tsx` | Several parties write the scroll position: the virtualizer's own adjustment when a row above the viewport changes size; `el.scrollTop = el.scrollHeight` on every rAF tick while streaming; `measureElement` on every tick (the effect depends on the blocks array identity, which changes every tick); `handleScroll` reads layout. The `lastWheelTs` 500 ms guard exists only to hide the resulting oscillation. |
| D3 | `MessageBubble.tsx` `RailSegment` | `expandedStates` and `scrollableStates` are `useState`, lost when a row unmounts. `defaultExpanded` is derived from live `hasNonSearch`, which flips as blocks arrive. Rows change height on remount and during streaming. `groupBlocks`, `allBlocks.indexOf` and `shellBlockModel` are recomputed every render. |
| D4 | `ThinkingAccordion` | The duration is measured from mount time, so a remounted finished block says "Thought Process". Collapsed content stays in the DOM. Each instance runs its own ResizeObserver whose effect depends on state it sets, and calls a parent `setState` (`onScrollableChange`). |
| D5 | `MarkdownRenderer.tsx` | Chart boxes change height when they finish loading (matplotlib spinner min 300 px against an image at 16:9 of the column width; Mermaid spinner min 280 px against the SVG's own ratio). Every remount re-decodes a base64 PNG, re-initialises ECharts (synchronous, hundreds of ms by the file's own comment) and re-injects Mermaid SVG. Caches are count-capped (200 to 500 entries) but not byte-capped and hold full base64 strings. |
| D6 | `MarkdownRenderer.tsx` | Every streaming tick runs `parseThinkBlocks`, `escapeCurrencyDollars` and `splitMarkdownIntoBlocks` over the whole answer: O(n) per tick, O(n squared) per response. (Closed blocks do not re-render thanks to `MarkdownBlock` memo; keep that.) |
| D7 | `globals.css`, `useAccordion.ts` | `.shell-accordion` and `.accordion-body` animate `grid-template-rows`. Every frame re-lays out the whole subtree and fires the row's ResizeObserver, which makes the virtualizer re-measure and `ChatArea` re-render. Cost scales with the subtree, which is why a group of several blocks stutters and one block does not. `.accordion-body` content (search and tool rows) stays mounted while collapsed. |
| D8 | `ChatArea.tsx` | `key={activeChatId}` plus a 0.5 s `chat-fade-in` opacity animation on the whole list container. |
| D9 | `globals.css` | No `contain` or `content-visibility` anywhere. |

Phase 0 must confirm D2 empirically (section 6).

---

## 4. Confirmed decisions

1. Rows are small and flat: one row per rail group, per closed markdown block, per chart, notice, user turn and stats bar, not per message.
2. ECharts renders as a static SVG poster; the live chart mounts on first pointer interaction or after the row has been in view for one second, whichever comes first. Matplotlib PNGs are held as blobs in a byte-budgeted cache.
3. The accordion keeps its height slide, animated in pixels on a contained wrapper with measurement paused.
4. Thinking blocks gain optional `startedAt` and `endedAt` so the duration survives remounts and reloads. Old chats keep showing "Thought Process".
5. This file replaces the earlier draft.

---

## 5. Architecture

```mermaid
flowchart LR
  S[completedMessages and streamingMessage signals] --> B[buildRows]
  B --> R[rows with stable keys]
  H[(rowHeightCache)] --> W[window: range and spacers]
  R --> W
  W --> V[RowView by kind]
  U[(uiState store)] --> V
  V -->|ResizeObserver, one batch per frame| H
  SC[scrollController] -->|only scroll writer| E[scroll element]
  W --> SC
```

### 5.1 Row model: `src/renderer/src/lib/chatRows.ts` (pure)

- `buildRows(messages, skillVersions)` returns `Row[]`. Kinds: `user`, `divider`, `rail-group` (thinking, web search, merged search, skill, merged skill, single tool or shell, merged shell), `answer-block` (one closed markdown block), `answer-tail` (the streaming block), `stock-chart`, `notice`, `stats`.
- Keys are stable: `messageId:blockId` plus a group or block index where one block yields several rows. A completed message's rows are cached by its `blocks` array identity (a `WeakMap`), so they are built once. During streaming only the streaming message's tail rows are rebuilt; every other row object keeps its identity.
- Move `groupBlocks`, `segmentBlocks`, `isBreakBlock`, `searchKey`, `shellDone` out of `MessageBubble.tsx` into this module unchanged in behaviour. Skill version lookup stays a hook at the list level and is passed in as data.
- The rail gutter (node icon, connecting line, end dot) is drawn per row so adjacent rows join seamlessly; the result must be geometrically identical to today (section 7).
- Expose a `messageId` to first row index map (Cmd+F jump-to-message will need it; do not implement Cmd+F here).

### 5.2 Windowing

- Rows render **in normal document flow** between a top spacer and a bottom spacer sized from the height cache, not absolutely positioned with transforms. `@tanstack/react-virtual` is kept only for range maths (no new dependency).
- `rowHeightCache` (`lib/rowHeightCache.ts`, pure): row key to last measured height, owned outside React, cleared on chat switch. `estimateSize` reads it; the fallback estimate per kind lives in `lib/estimateRowSize.ts`. A remounted row therefore starts at its true height.
- Each mounted row is observed by one shared ResizeObserver; changes are written to the cache and applied once per animation frame. Measurement is paused for a row while it animates (5.6) and flushed once when it ends.
- Overscan is at least 1.5 viewport heights above and below.
- Mounted rows stay bounded regardless of conversation length.

### 5.3 Scroll: `lib/scrollController.ts` (pure) and one thin hook

- One scroll writer, at most one write per frame, and zero writes while the user has scrolled up.
- User intent is detected from wheel, touch and keyboard events, not from timing windows. `lastWheelTs` and `isProgrammaticScroll` are deleted.
- Handlers never read layout: scroll and content metrics come from a ResizeObserver on the scroller and the list, cached in refs.
- Follow-bottom while streaming pins to the bottom once per frame only if the content height changed.
- `ChatAreaHandle.scrollToBottom` and the "snap to bottom on send" behaviour are preserved.
- Delete the per-tick `measureElement` effect.

### 5.4 UI state store: `lib/uiState.ts`

- Expanded state, scrollable state and the like live in a store keyed by block id (not component state), so they survive row unmounts. Cleared on chat switch.
- A block's default expansion is decided once, when the block first appears or finishes, then frozen. It must produce exactly today's defaults (web search open until a later non-search block arrives; skill open only on failure; thinking open only while streaming; shell collapsed).

### 5.5 Markdown, thinking and caches

- Closed answer blocks are parsed once and cached by content in a byte-budgeted LRU (`lib/byteLru.ts`). Only the streaming tail is re-tokenised per tick. `splitMarkdownIntoBlocks` output must be prefix-stable (a block that closed never changes).
- `ThinkingAccordion`: no per-instance ResizeObserver, no state-driven measurement loop, no parent `setState`. Collapsed content is not in the DOM; the expanded body is capped by CSS (`max-height` 330 px, scrolls inside). The streaming variant keeps its 96 px viewport and bottom pin, updated once per frame. Duration comes from `startedAt` and `endedAt` on the block.
- `chunkBuffer.ts` stays pure: thinking block creation and close take an injected clock so tests stay deterministic. The new fields are optional and additive in the stored blocks JSON.
- The existing `LruMap` caches (highlight, Mermaid SVG, ECharts option, SVG, matplotlib) move to the byte-budgeted LRU. Matplotlib stores a Blob and hands out an object URL (revoked on eviction); the image uses `decoding="async"`.

### 5.6 Charts and motion

- Every chart type reserves its final box before content arrives, so loading and ready have the same height: matplotlib uses the final 16:9 box with the spinner centred in it; ECharts keeps its 260 px body; Mermaid reserves the cached SVG height for known code and its current minimum otherwise; the stock chart keeps its fixed 380 px box.
- ECharts: the poster is the same SVG renderer, size and option as the live chart, so the swap is invisible. Generate it with the installed ECharts' server-side SVG rendering; if that is unavailable in the installed version, render once to a detached element and serialise. The live instance mounts on first pointer interaction or after one second in view, and unmounts when the row leaves the window. The poster and the option are cached.
- Stock chart: the iframe mounts only within one viewport of view and unmounts beyond three; the box keeps its size either way.
- `useAccordion` is rewritten for both `.shell-accordion` and `.accordion-body` users (shell blocks and groups, search, tool and skill rows): the body mounts on open (collapsed bodies are not in the DOM), height animates in pixels with the Web Animations API on a wrapper with `contain: layout paint style`, then settles to `auto`. Durations are unchanged (expand 280 ms, fade 220 ms, unmount 300 ms, chevron 150 ms; zero under reduced motion). Row measurement is paused during the animation. A child accordion does not animate while its parent is animating (it opens at final height). Keep the class name `.shell-accordion`, the existing test ids and the final computed height behaviour so `scripts/e2e/shell-motion.mjs` still passes unchanged.
- `ChatShellBlock` and `ShellGroup` memoise `shellBlockModel` per block (it recomputes today on every render).
- The chat-switch fade stays visually but no longer keys or animates the whole list container (opacity on the first rows only, or a short fade that does not remount the list).

### 5.7 Streaming data flow

Keep the existing signal pipeline (`useChat.ts`, `chatSignals.ts`) and its one-signal-write-per-frame flush. `buildRows` consumes the signals through a single `computed`; completed rows keep identity across ticks. No main-process change.

### 5.8 Width (the intentional change)

Define one shared class in `globals.css`:

`.chat-column { width: 100%; max-width: calc((100% + 55rem) / 2); margin-inline: auto; }`

Today the gutter on each side is half of (container width minus 55rem); this makes it half of that. Apply it to the message list, the `ShellChatPanel` wrapper and the footer wrapper in `ChatArea`. Inner padding (`px-6`, the assistant `pl-9`) is unchanged. At container widths of 55rem or less nothing changes. The composer and `PrintChatView` are untouched.

---

## 6. Test plan (TDD, red then green, one commit per phase)

Pure logic goes in `src/renderer/src/lib/` with tests in `src/renderer/src/lib/__tests__/*.test.ts` (the node project). Component tests are `.tsx` in `src/tests/hitl/` (jsdom), following the existing pattern. Existing tests must stay green and unedited unless a test asserts removed internals (then update it and say why in the progress row).

**Phase 0: baseline and harness (no behaviour change).**
- Add `src/renderer/chatGallery.html` and `src/renderer/src/gallery/chatGallery.tsx`, mirroring `shellGallery`, served by `vite.preview.config.ts`: the real `ChatArea` fed by fixed fixtures. Fixtures are neutral (paths like `/work/project`, no personal data): 60+ messages including a very tall assistant turn with thinking rows, a tool rail, three nested shell groups of three blocks each with long output, two matplotlib PNGs (small generated PNG data), one ECharts option, one Mermaid diagram, long markdown with code, and a divider.
- Add `scripts/e2e/chat-scroll.mjs` in the style of `shell-motion.mjs` (Electron over CDP, zero dependencies) and the npm script `smoke:chat-scroll`. Measurements, all on the dev machine:
  1. Wheel sweep top to bottom to top in fixed steps. For every frame record `scrollTop` and the top of a reference row; fail on any frame where the content did not move by exactly the scroll delta (tolerance 1 px). This is the A, B, A signature.
  2. Long frames during the sweep: count frames over 50 ms; target zero.
  3. Expand a nested shell group then a child, and a single-block group: per-frame times; p95 at most 20 ms, none over 34 ms.
  4. Remount: scroll away and back; every row's height and every thinking label are identical before and after.
  5. Mounted row count stays under the bound defined in `estimateRowSize` tests.
  6. `--parity`: a layout fingerprint (positions and sizes of rail nodes, labels, chips, markdown blocks and chart boxes) recorded from the current code at a gallery width of 860 px, asserted equal within 1 px after the rebuild.
- Run it against the **current** code and commit the baseline JSON next to the script. The sweep check must fail on the old code (that reproduces the recording). If it does not, extend the fixtures until it does; if it cannot be reproduced, record it as unresolved in the progress row and continue.

**Phase 1: pure logic (node).** `chatRows` (stable keys; completed-row identity across streaming ticks; grouping, icons and default-expansion parity with the old `RailSegment` over the fixture set), `rowHeightCache`, `estimateRowSize`, `scrollController` (zero writes while scrolled up across 60 ticks; at most one write per frame at bottom; no resume by timing; zero-height container; growth between frames), `uiState`, `byteLru` (eviction by bytes, promote on `get`, `has` does not promote, oversize entry rejected), incremental markdown (prefix stability, tilde fences, nested fences, tail-only re-parse, parse calls bounded by frames not tokens), `chunkBuffer` timestamps with an injected clock.

**Phase 2: list, scroll and width (the flicker fix).** Rebuild `ChatArea` on 5.1 to 5.4 and 5.8; keep `ChatIdCtx`, `ChatAreaHandle`, props, `data-testid="chat-scroll"`. `PrintChatView` renders the same row components unvirtualized. After this phase the sweep check passes.

**Phase 3: rail, thinking and state.** Row renderers for rail groups, `ThinkingAccordion` per 5.5, state from the store. Tests: remount keeps expansion and label; no setState loop (bounded render count); defaults match today.

**Phase 4: markdown and charts.** Per 5.5 and 5.6. Tests: loading and ready have the same box; poster renders without a live instance; live mounts on interaction; evicted blobs are revoked.

**Phase 5: motion.** Per 5.6. Tests: measurement paused during animation and flushed once; nested child does not animate under an animating parent; reduced motion is instant; collapsed bodies are not mounted; `npm run smoke:shell-motion` passes.

**Phase 6: finish.** Full `npm test`, `npm run typecheck`, `npm run smoke:shell-motion`, `npm run smoke:chat-scroll` (including `--parity`). Update `CLAUDE.md` where it describes the chat renderer, and append the `progress.md` rows.

---

## 7. Experience invariants (must not change)

- Every row type looks the same: user bubble, attachments and snippets, rail node icons and colours, connecting lines and end dot, labels and chips, shell block and group layout, stats bar, copy buttons, error and notice rows, `Working` and `Reasoning` indicators, cursor blink.
- Default expansion rules (5.4) and all animation durations and easings.
- Text selection, link handling, skill pills, claim chips.
- Streaming behaviour: auto-follow while at the bottom, pause when the user scrolls up, resume near the bottom, snap to bottom on send.
- Existing test ids and the public surface of `ChatArea`, `MessageBubble` (`Message`, `ThinkingAccordion` exports), `ShellBlock`, `ShellPane`.
- Chat switch still fades in.

## 8. Out of scope

Main process; multi-agent views other than where they share `ShellBlock` or `ShellPane` (their props stay as they are); markdown semantics; new dependencies; Cmd+F implementation; any visual change other than 5.8.

## 9. Constraints

TDD with failing tests first; TypeScript strict; renderer and shared types only; keep `@preact/signals-react`; no new dependencies; commit locally one commit per phase with the `package.json` patch bump and one appended `progress.md` row each; never push; no git worktrees; no session links in commit messages; no machine-specific paths in code, tests, fixtures or docs.

## 10. Definition of done

All Phase 6 commands pass; the sweep check reports zero jump frames and zero frames over 50 ms; the parity fingerprint matches within 1 px; no invariant in section 7 changed; the earlier draft's causes are gone from this file.
