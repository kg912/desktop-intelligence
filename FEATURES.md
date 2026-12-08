# Desktop Intelligence — Features

A complete reference of every capability currently implemented in the app.

---

## Recommended Models

Desktop Intelligence is tested on Apple Silicon and optimised for local MoE models. These are the best options:

| Model                                | Notes                                                                                                                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `google/gemma-4-26b-a4b`             | **Top pick.** Gemma 4's 26B MoE with 4B active parameters. Exceptional reasoning, vision support, and fast inference. Available as GGUF directly in LM Studio — no MLX conversion needed. Native web search via mid-stream tool calls. |
| `qwen/qwen4-35b-a3b`                 | Qwen 4 35B-A3B, GGUF in LM Studio. Tested at a 262K context with full GPU offload. Its file carries a 13.1 GiB lookup table that can stay on disk: with **Keep model in memory** off (see [Memory and loading](#memory-and-loading-lm-studio)) it uses about 14 GB less memory (35 GB wired instead of 49.5 GB). |
| `mlx-community/Qwen3.5-35B-A3B-6bit` | Excellent thinking mode and coding. ~71 tok/s on M5 Pro. Best-in-class for complex reasoning tasks when using MLX.                                                                                                                     |
| Any Qwen3 14B–32B MLX                | Strong balance of speed and quality. Fully supported: thinking mode, web search, tool calls.                                                                                                                                           |
| Any DeepSeek-R1 MLX distil (7B–14B)  | Good reasoning at lower RAM. Works well on 32 GB machines.                                                                                                                                                                             |

All models above support Thinking mode. Gemma 4, Qwen 4 and Qwen3 are the primary tested configurations.

---

## Chat

### Streaming Responses

- Token-by-token streaming with a live blinking cursor — output appears as the model generates it, not after
- Smooth auto-scroll follows live output; pauses when you scroll up; resumes when you scroll to the bottom or send a new message
- Stream can be aborted mid-generation (stop button)

### Rich Text Formatting in User Bubbles

User messages are now rendered as rich text — not displayed as raw markdown strings.

![Rich text formatting demo](app_images/rich_text_formatting_demo.png)

- Headings, **bold**, _italic_, ~~strikethrough~~, blockquotes, and task lists all render correctly inside user message bubbles
- Fenced code blocks (with or without a language tag) display as styled code cards rather than raw ` ``` ` text
- Inline `code` spans render with monospace highlighting
- Tables and horizontal rules are supported
- A dedicated `prose-user` CSS modifier applies tighter line-height and paragraph spacing so rendered user messages match the visual density of the original plain-text style
- The wire payload sent to the model is always the original raw text — the model never sees HTML

### Markdown Rendering

- Full CommonMark + GFM support: headings, bold/italic/strikethrough, blockquotes, task lists, tables, horizontal rules
- Inline code and fenced code blocks with language labels
- Nested lists and deep indentation handled correctly

### Syntax Highlighting

- Powered by **highlight.js** with a dark theme matched to the app palette
- Auto-detects language from the fenced code block identifier
- One-click **Copy** button on every code block

### LaTeX Math

- Inline math: `$...$`
- Display (block) math: `$$...$$`
- Rendered with **KaTeX** — fast, no external fonts, no network requests

### Mermaid Diagrams

- Rendered as native **SVG** in the browser — no external service
- Supported diagram types: flowcharts, sequence diagrams, class diagrams, Gantt charts, pie charts, state diagrams, entity-relationship diagrams, mindmaps, timelines, block diagrams, quadrant charts, and more
- Graceful error fallback: if a diagram fails to parse, the raw code block is shown instead
- Diagrams are skipped while the model is still streaming (prevents half-parsed renders)

### Thinking / Fast Mode Toggle

- **Thinking mode** (🧠): enables the model's chain-of-thought reasoning (`budget_tokens: 8000`). Higher quality for complex tasks — math, code review, document analysis, multi-step reasoning. Works with any reasoning-capable model (e.g. Qwen3, DeepSeek-R1)
- **Fast mode** (⚡): direct responses with no reasoning step. Lower latency, ideal for conversational queries and simple lookups
- Toggle is visible in the input bar; switching mid-conversation inserts a labelled divider
- Mode automatically elevates to Thinking when a PDF or image is attached
- `<think>...</think>` blocks are stripped from conversation history before re-sending to the model, reducing context usage by 60–80% in long thinking-mode sessions
- Gemma 4 thinking is activated via a `<|think|>` system prompt token (Gemma's native mechanism). The `/think` and `/no_think` soft-prompt prefixes are Qwen-specific and are automatically skipped for Gemma models.

### Thought Process Accordion

- The model's internal reasoning is rendered in a collapsible accordion — dimmed, muted style so it doesn't dominate the UI. Collapsed by default; click to expand. Supports both `<think>...</think>` (Qwen3, DeepSeek) and `<|channel>thought\n...<channel|>` (Gemma 4 native format); both are normalised to the same accordion component.

### Context Utilisation Indicator

- A slim progress bar in the top-right corner shows how much of the model's context window is currently in use
- Colour transitions from muted → amber → red as context fills, giving an early warning before overflow
- Hover over the bar to see exact token counts: e.g. "Used: 12,450 / 65,536 tokens (19%)"
- Updates after every completed response; resets when you start a new chat

### Context Compaction

When the context bar fills up, the **Compact** button lets you summarise the conversation and free context window space without losing the thread.

![Context bar with Compact button active](app_images/context_compacting_option.png)

The Compact button appears next to the context bar once the session has consumed at least 5 000 tokens. Click it to start compaction.

![Compaction progress overlay](app_images/context_compacting_running.png)

A full-screen blocking overlay with an animated progress bar prevents further input while the model generates a structured summary of the conversation. The existing messages are replaced atomically in SQLite — no partial state on interruption.

![Toast confirming compaction and showing tokens freed](app_images/context_compacting_finished_toast_message.png)

A toast pill confirms how many tokens were freed (e.g. "42,150 → 1,840 tokens"). The context bar resets and the conversation continues from the summary — the model retains the full substance of what was discussed without carrying the full verbatim history.

---

## Document Q&A (RAG)

### PDF Attachment

- Attach a PDF via the paperclip icon in the input bar
- The app extracts the full document text using **pdf-parse** (runs in the main process, not the renderer)
- Extracted text is stored in SQLite alongside the chat, scoped per chat session

### Context Injection

- On every message in a chat that has attached documents, the full document text (up to 12 000 characters) is injected as a dedicated `system` message immediately before the user's latest turn
- A mandatory directive prefix instructs the model to treat the text as directly readable content — preventing it from claiming it "cannot access files"
- Documents from different chats are never mixed; isolation is enforced at the SQL query level

### Image / Vision Support

- Images attached to a message are passed as base64-encoded `image_url` payloads inside the user message
- Compatible with vision-capable LM Studio models

---

## Native Data Visualizations

### Matplotlib Rendering

- When the model writes a `python` code block containing `matplotlib` code, the app executes it natively and renders the output as an inline PNG image directly in the chat
- A **persistent Python worker process** pre-imports `numpy`, `matplotlib`, and `scipy` once at app startup. Each chart render takes ~200ms instead of 3–4s
- Multiple charts in a single response are queued (FIFO) on the warm worker — no fallback spawns
- Each code block is monitored independently: rendering begins as soon as a block's code has been stable for 800ms, so Chart 1 can be rendering while the model is still writing Chart 2
- Rendering happens asynchronously; a spinner shows while the chart is being generated

### Dark-Theme Styling

- All charts are automatically styled to match the app's dark palette (`#0f0f0f` background, muted grid lines, red/blue/green/orange colour cycle)
- No additional styling code required in model-generated plots

### Safety Shims

The Python execution environment includes safety shims that silently correct common model code mistakes:

- **`plt.show()` / `plt.savefig()` / `plt.close()`** — replaced with no-ops; the engine captures the figure itself
- **`matplotlib.use()`** — patched to no-op; `Agg` is already set at worker startup
- **`_FlexAxes`** — out-of-bounds subplot axis access returns a hidden off-screen axis instead of `IndexError`
- **`_fix_cov()`** — 1-D covariance vectors auto-promoted to diagonal 2×2 matrices (fixes GMM / multivariate normal errors)
- **`_mvn_safe_pdf()`** — misshapen meshgrid `(d, N)` auto-transposed to `(N, d)` for `scipy.stats.multivariate_normal.pdf`
- **`_auto_norm_imshow()`** — 2D float arrays auto-normalised to `[min, max]` so feature maps don't render all-white
- **`_safe_barh()` / `_safe_bar()`** — Python list labels auto-converted to `np.array` before axis calls; prevents `TypeError: only integer scalar arrays can be converted to a scalar index`
- **`_safe_scatter()`** — mismatched `x`/`y` arrays truncated to `min(len(x), len(y))`; prevents `ValueError: x and y must be the same size`
- **`_safe_plot()`** — same truncation for two-argument `plot(x, y)` calls

### Supported Plot Types (tested)

LASSO regression paths, K-Nearest Neighbours decision boundaries, SGD convergence curves, backpropagation weight updates, Gaussian Mixture Models, 2D GMM contour plots, convolutional neural network feature maps, and general scientific plots (distributions, histograms, scatter plots, bar charts, heatmaps, time series)

### ECharts (Interactive Charts)

- JSON-based ECharts specs are rendered as interactive charts in the browser
- Automatic JSON repair for common model output mistakes (trailing commas, stray braces)
- Restricted to bar and pie chart types for reliability

---

## Chat History

- All conversations are persisted locally in **SQLite** via `better-sqlite3`
- Database lives in `app.getPath('userData')` — never inside the app bundle
- Sidebar groups chats chronologically: **Today / Yesterday / Earlier**
- Each chat stores: message content, role, timestamp, and any attachment metadata (file name, type)
- Individual chats can be deleted from the sidebar
- History survives app restarts and model reloads

---

## Settings Panel

Click ⚙️ in the sidebar to open the full-screen settings panel. Tabs: **Provider**, **Web Search**, **MCP Servers**, **File System Access**, **Shell Tooling**, **Skills**, **RAG**, **Multi-Agent**, **Debug**, **About**.

### Provider Tab

**Active Model**

- Dropdown listing every model you have downloaded in LM Studio; switch at runtime

**Context Length**

- Slider with preset chips: **4K / 8K / 16K / 32K / 64K / 128K**; custom values via number input

**Generation Parameters**

- **Temperature** — controls response randomness (0 = deterministic, 2 = very random; default 0.7)
- **Top P** — nucleus sampling threshold (0–1; default 0.95)
- **Max Output Tokens** — maximum tokens the model generates per response (512–65 536; default 16 384)
- **Repeat Penalty** — penalises token repetition to reduce loops (1.0–1.5; default 1.1)

**System Prompt**

- Free-form text field (up to 6 000 characters) prepended to every conversation as a system message
- Use it to give the model a persistent persona, formatting rules, or domain focus
- Leave blank to use the app's built-in base prompt

**Chat-Level System Instructions**

- Each chat can have its own system instructions, set independently of the global system prompt
- Click the scroll icon in the top bar next to the model name to open the instructions panel for the current chat
- Instructions are saved automatically when you close the panel — no save button required
- They stack on top of the global system prompt: base prompt first, global settings prompt second, chat instructions last. More specific context wins on any conflict.
- Useful for scoping a chat to a specific task without changing your global settings — for example: "You are reviewing Python code only. Be terse." or "All responses should be in Spanish."
- Instructions persist for the life of the chat and are removed when the chat is deleted
- When instructions are active, the scroll icon turns red. The empty state screen also updates to confirm instructions are loaded before your first message.
- The button is always available regardless of whether a chat exists yet

![Chat-level system instructions panel](app_images/chat_level_system_instructions.png)

**GPU offload** (toggle) — offloads all model layers to the GPU when the model is loaded. Applies on the next reload.

**Active model status** — a pill next to *Active model* shows **Loading**, **Warming up**, **Loaded**, **Not loaded** or **Load failed** for the selected LM Studio model.

#### Memory and loading (LM Studio)

![Settings → Provider with Qwen 4 35B loaded and the Memory and loading section](app_images/qwen_4_support.png)

Load settings are saved **per model** and applied every time the app loads that model. The app loads models through the LM Studio SDK (`@lmstudio/sdk`), one load at a time; a model already loaded with matching settings is left alone. *Default* on any row leaves LM Studio's own setting in place, so nothing changes for a model until you choose.

These settings exist because of how Qwen 4 35B is built. The sections below explain the model first, then where each part lives in memory and on disk, then what each setting does and why it is there.

##### What is inside a Qwen 4 35B file

Qwen 4 35B-A3B (`qwen/qwen4-35b-a3b`) is three things in one GGUF file, and they behave very differently in memory.

| Part | Size in a Q4_K_M file | What it does while generating |
|---|---|---|
| Main network: 40 layers, mostly mixture-of-experts | about 22 GB | Every token passes through it. Needed in memory at all times. |
| N-gram lookup table | 13.1 GiB | Each token reads 16 small rows from it. Almost all of it sits unused at any moment. |
| Draft head | about 0.56 GB | Idle unless Speculative decoding (MTP) is on. |

Image input uses a separate projector file (`mmproj-…gguf`, about 0.9 GB) that sits next to the model; it is not part of these numbers. The whole GGUF is about 36 GB at Q4_K_M and about 52 GB at Q6_K. The table's size changes with the quantisation, so the app reads it from your file instead of assuming a number.

**The main network (the "35B-A3B").** Each mixture-of-experts layer has 256 experts, and every token uses 8 of them plus one shared expert. That is why only about 3.8B of the 35B parameters do work for any one token, and why it generates quickly. But which experts are picked depends on the token, so over a few sentences nearly all of them get used. All of this part has to stay in memory. The layers are also a hybrid: 30 of the 40 are recurrent layers (Gated DeltaNet) that keep a fixed-size state, and only every fourth layer, 10 in all, is full attention with a sparse index. Only those 10 layers grow a KV cache as the conversation gets longer, which is what makes a 262K-token context affordable.

**The n-gram lookup table.** On top of the network the model carries a table of about 20.5B parameters, made of 16 heads of about 10 million rows, each row 128 values. For every token the model looks at the previous two and three tokens, uses them to pick 16 rows, and mixes those rows into the second layer. It works as a memory of common phrases. The table is counted in the model's roughly 56B total parameters, but it is used very differently from the experts: 16 tiny rows per token, chosen by a lookup, instead of a large share of the weights being touched over a response. That is the property that lets it live on disk.

**The draft head.** One extra block in the same file (`nextn_predict_layers` 1) that guesses the next token ahead of the main network, so the main network can check several tokens in one step. LM Studio loads it and ignores it unless Speculative decoding (MTP) is turned on.

##### Where each part lives: memory and storage

Apple Silicon has one pool of unified memory shared by the CPU and GPU. Two kinds of use matter here:

- **Wired memory** is pinned. macOS cannot compress it, swap it or take it back, so it is what actually limits what else you can run.
- **File-backed (memory-mapped) memory** is a view of the model file on the SSD. macOS reads in the pages that are touched and keeps recently used ones while memory is free. When memory is needed, it can drop them, because they can always be read again from the SSD.

LM Studio's default *Keep model in memory* pins the model file into wired memory, and the table is inside that file. The result is that the whole 36 GB file is pinned, table included, even though the table is the one part that does not need to be there. With the lock off and memory map on, the weights are mapped from the file, and the table is read from the file as rows are needed.

Why the default pulls the table in is our reading of llama.cpp's source, not something we have observed directly: the lock covers one continuous stretch of the file from its start up to the last weight it locks, and the table sits near the start of the file, so locking the weights that follow also locks the table. What we did measure is the effect, at a 262K context with full GPU offload:

| Build | Keep model in memory | Wired memory after load |
|---|---|---|
| Q4_K_M | On | 49.5 GB |
| Q4_K_M | Off, memory map On | 35.1 GB, about 14 GB less |
| Q6_K | Off, memory map On | 41.3–42.1 GB |
| Q6_K | Off, memory map On, MTP On | 43.7–44.1 GB |

- **Disk.** The full file has to be on disk, and the table is read from it while the model generates, so keep it on the internal SSD. With the table on disk we measured about 55–60 tokens per second at a 262K context (Q6_K). We did not measure the same model with the table pinned in RAM, so we cannot say how much, if anything, the disk reads cost.
- **KV cache.** It is not part of the file. It is set aside when the model loads, for the context length you chose, and it grows with that length. From the file's header (10 attention layers, 2 key-value heads, 256 values per head) we estimate about 5 GB at a 262K context at default precision. This is an estimate; the app does not measure it separately.
- **Draft context.** Turning MTP on adds about 2.4 GB of wired memory in our runs. That is the working memory for the draft step, not a second model.

##### The settings, and why each exists

- **Keep model in memory** (Default / On / Off) — pins the model into RAM. *Off* is the setting that keeps an on-disk lookup table out of wired memory (see above). Leave it on for models without such a table if you want the whole model pinned.
- **Memory map** (Default / On / Off) — reads the model file from disk as needed instead of copying it into memory first. Leave it on: it is what lets the table, and the weights, be read from the file.
- **On-disk tables** (Default / On / Off) — llama.cpp can read certain large lookup tables a row at a time. Default reads a flagged table that is larger than 4 GiB this way. *On* applies it to any flagged table, and *Off* loads the table into RAM. Only tensors the model's own loader flags are eligible; Qwen 4's table is one.
- **K cache type** and **V cache type** (Default / 8-bit / 4-bit) — the precision of the attention cache. With only 10 attention layers the saving is smaller than on a model that attends in every layer: from the estimate above, roughly 2.5 GB at 8-bit and 3.5 GB at 4-bit at a 262K context. We have not measured how they affect answer quality, so test them on your own work before keeping them.
- **Flash Attention** (Default / On / Off) — needed for a V cache type below Default to take effect. Leave on Default unless a load fails with it on.
- **Speculative decoding (MTP)** (Default / On / Off) and **Draft tokens** (1 to 3) — uses the model's own draft head to generate several tokens per step. The main network checks every drafted token, so it speeds up generation without changing what the model may say. Measured on Qwen 4 35B Q6_K by replaying a recorded 7-request session, three rounds each: 1.17× to 1.24× faster per request with 1 draft token, at about 2.4 GB more wired memory and about 8% slower prompt processing. More draft tokens ran slower (with 3, short and long-context outputs were slower than with MTP off). That is why the default is 1 and why the setting is off unless you choose it. These numbers are from one model on one machine.
- **Unload when idle** — Never, after 15 minutes or after 1 hour. The model loads again the next time you send.
- **Warm up after loading** — after each load, a one-token request reads the system prompt and tools in advance. Reading them took about 2 seconds with a short prompt and about 12 seconds with a large system prompt and tool list; the warm-up moves that work before your first message.
- *Default* leaves LM Studio's own setting in place. Keep model in memory, Memory map, On-disk tables, the cache types, Flash Attention and MTP apply to GGUF models only; MLX models show just Unload when idle and Warm up.

<!-- Screenshot to add here: the Memory and loading section with the "Recommended for this model" card, showing the 13.1 GiB table. -->

**Recommendations come from the file.** The app reads the GGUF header, never the model's name. When a file has a lookup table larger than 4 GiB, a card says so and **Apply** fills in Keep model in memory **Off** and Memory map **On**. When it has a draft head (`nextn_predict_layers` above 0 and at least one `nextn` tensor), a card suggests trying MTP with 1 draft token and does not claim a speedup. Apply only fills the form; nothing is saved until you press Save. A model without these, an MLX build, or a file the app cannot read shows no card.

##### Qwen 4 35B as an MLX build

We recommend the GGUF. The MLX 6-bit build we inspected (`lmstudio-community/Qwen4-35B-A3B-MLX-6bit`) is 46.0 GB, and its 16.6 GB lookup table is stored as 128 ordinary shards inside the weights, with no setting that keeps it on disk (`ple_storage` is not set). It has no draft head either. LM Studio's memory guardrail counted the whole 46 GB and refused to load it on a 64 GB Mac. The load settings above do not apply to MLX models, so the app cannot change that; whether an MLX build keeps its table on disk depends on how that build was made.

Changing the model, context length, GPU offload or a load setting shows **Save and reload**; everything else saves instantly. All chat history is preserved.

All settings are saved to `app-settings.json` in `app.getPath('userData')` and applied automatically on every subsequent launch.

### Web Search Tab (MCP)

- Toggle to enable/disable Brave Search
- API key field (password input with show/hide toggle)
- Save button with unsaved-changes indicator and save confirmation feedback
- Live key-status dot: green = active key, amber = no key configured

---

## Reliability & Safety

### Daemon Management

- **LM Studio** server is auto-launched via the `lms` CLI on app startup; pre-flight check skips launch if it's already running
- Exponential-backoff health polling; connection overlay only appears after **two consecutive** failures — a single timeout during GPU-intensive generation is silently absorbed
- **LM Studio readiness** — the app checks whether the *selected* model is actually loaded (`/api/v1/models`). LM Studio running with the model not loaded is **Not loaded**, not offline: the app stays usable.
- **Messages wait for the model** — a message sent while the model loads or warms up is queued (one at a time, with **Cancel**) and goes out when it is ready. A bar above the composer shows loading progress and the warm-up. If the load fails, your draft stays in the composer and **Retry** loads again.
- **Fast first message** — after the warm-up, the first message of a new chat reuses the already-read system prompt and tools. With Qwen 4 35B the first token arrived 192 ms after send in a fresh chat, and 65–68 ms in the next one. The thinking prefix (`/think` or `/no_think`) is now on every user message so the prompt prefix stays the same between turns.

### Runaway Generation Protection

- **Server-side**: every LM Studio payload includes a `stop` sequences array (`<|im_end|>`, `<|endoftext|>`, and common loop-trigger phrases)
- **Client-side**: if the same line appears 3+ consecutive times in the SSE stream, the stream is aborted immediately

### Context Overflow Protection

- A sliding context window trims the oldest messages when the conversation history approaches the model's context limit
- Thinking blocks (`<think>...</think>`) are stripped from assistant history before re-sending to LM Studio, recovering 60–80% of the context they would otherwise occupy

## MCP (Model Context Protocol)

Desktop Intelligence implements the [Model Context Protocol](https://modelcontextprotocol.io/) — an open standard that lets external tools and services be called by the model during chat. MCP servers are configured from the Settings panel, then invoked on demand.

### Adding an MCP Server (Form)

Use the built-in form to register a new MCP server with a name, URL or command, and parameters.

![Add an MCP server via the settings form](app_images/add_mcp_settings_form.png)

### Adding an MCP Server (JSON Config)

For advanced setups, paste a raw `mcp.json` configuration — ideal when you have a server definition from documentation or want to batch-import multiple servers.

![Add an MCP server via JSON configuration](app_images/add_mcp_settings_json_form.png)

### Managing Servers

Added servers appear as cards in the settings list with name and status. Toggle individual servers on or off, edit their configuration, or remove them.

![Added MCP servers listed in settings](app_images/mcp_added_settings_example.png)

> **Brave Search** ships as a built-in MCP server. Additional servers can be added using either input method above.

### MCP Tool Calls in Chat

When the model decides to use an MCP tool during a conversation, the call is rendered inline — you can see which tool was invoked and its result without leaving the chat.

![MCP tool calls appear inline during chat](app_images/mcp_tool_use_demo.png)

Tool invocations are handled transparently: the app sends the request to the MCP server, captures the result, and feeds it back into the model's context. The user sees a clean, structured representation of each tool call and its output.

## File System Access

The model can read and edit files on your Mac, but only in folders you allow. Design and decisions: `specs/builtin-file-system-access.md`.

- **Explicit access only.** Folders are allowed in **Settings → File System Access** (read-only or read & write, with "Ask before edits"), or from a chat: the model calls `fs_request_access` with one folder and a reason, and you choose Deny, Allow for this chat or Always allow (you can downgrade to read-only or pick a different folder). A denial is remembered for the chat; the model cannot list or search anything outside an allowed folder.
- **Never allowed:** your home folder, `/`, system folders, credential paths (`~/.ssh`, `~/.aws`, …), DI's own data folder, and blocked file names (`.env`, `*.pem`, `id_rsa*`, … — editable in Settings).
- **Coding-agent tools:** `fs_list`, `fs_glob`, `fs_grep`, `fs_read` (numbered lines, offset/limit), `fs_edit` (exact-string replace, must read first, refuses a file that changed since), `fs_write`, `fs_move` (renames or moves a file, never overwrites; a case-only rename such as `Logo.png` → `logo.png` works) and `fs_delete` (files only; a single chat always asks first). Writes are atomic and keep the file mode, BOM and line endings.
- **Edit approval:** when a folder asks before edits, the edit is shown as a diff before anything is written.
- **Sandboxed:** every file operation runs in a separate worker under the tool sandbox (macOS Seatbelt), which can only read and write the allowed folders. The main process, the worker and the OS each check the path. If the sandbox is not running, no file tools are offered.
- **Known limits (by design):**
  - Blocked file names (`.env`, `*.pem`, …) are enforced by the app's two checks (main process and worker), not by the OS sandbox. A pattern rule in the sandbox would be overridden by the folder's allow rule, so it is not used. The OS sandbox only confines reads inside your home folder; outside home the two app checks do it. The OS layer still blocks other folders under home, credential folders, symlink escapes and writes outside the allowed folders.
  - Edit approvals do not persist. "Allow this session" covers edits of that kind in that chat until the app restarts. To stop being asked for a folder, turn off **Ask before edits** for it in Settings → File System Access. ("Always allow" in the folder-access dialog is different: it saves the folder in Settings, and that does persist.)
- **In the chat:** each call shows as a row (Read app.ts · lines 1–200, Edited app.ts · +3 −1, Moved a to b, Deleted x, …); edits expand to their diff.

### Agent turns: limits, pause and Continue

A turn that offers file or shell tools is an agent turn. Settings → **Provider** → **Agent limits**.

- **Tool rounds per turn:** 10 to 200, or Unlimited (default 100). At the limit the turn **pauses**; nothing is lost, and **Continue** picks up where it stopped, with every earlier call and result still in the conversation.
- **Spend cap per turn** (OpenRouter, from its reported cost): the turn pauses before the request that would pass it.
- **No-progress pause:** after 3 rounds that return nothing new the model is told so; after 6 the turn pauses. The same call with the same arguments is refused a third time until something is written.
- **History that holds:** the next turn sends every earlier call with its real arguments and full results. Older results are shortened to stubs only when the conversation passes 60 % of the model's window, never the last 3 rounds.
- **Custom instructions** are sent once.

![Settings → File System Access](specs/designs/fs-access/settings-1100.png)

### File access in multi-agent runs

Multi-agent workers can use the same file tools when file access is on and the sandbox is running. Design and decisions: `specs/multi-agent-file-system-access.md`.

- **Granting a folder is the consent.** Runs send file contents to the OpenRouter models they use (Settings and the access dialog say so). A worker may ask for a folder; the dialog names the agent, and a denial holds for every agent of the chat.
- **Each step edits only what the plan declared.** The planner gives every step a `writes` list; plan approval shows it as chips (and any entry it refused). A step may change a file only if it is inside its declared list and a read-and-write folder; everything else is read-only. Steps that would edit the same files run one after the other.
- **No lost updates.** Each agent has its own read record: an agent whose view of a file is out of date is told to read it again, even if you approved the edit.
- **Edit approval** names the agent and shows the diff; "Allow all edits from this agent" trusts it for the run; blocking an agent stops all its file calls.
- **Undo.** Every change a run makes is journaled with the file's previous contents. The run view's **Files changed** panel lists them with diffs and reverts a file or the whole run, only while each file is still exactly what the run wrote. The run's saved answer ends with the list of changed files.

---

## Web Search (Brave Search or Exa)

Requires a free [Brave Search API key](https://brave.com/search/api/) or an [Exa](https://exa.ai/) key, configured in Settings → Web Search. The provider is selectable; the model-facing tool is `web_search` for both.

- Real-time web search via the **Brave Search API** — fetches live results for time-sensitive queries
- A **smart trigger heuristic** limits search to queries that genuinely need live data: explicit keywords (`search`, `latest`, `current`, `today`), time-sensitive domains (stock prices, weather, scores, crypto), and proper nouns paired with a recency signal. Knowledge questions, coding help, and PDF chats skip search entirely.
- **Model decides search scope** — the model determines how many searches to perform based on the complexity of the question. A multi-part question (e.g. "compare the latest iPhone and Galaxy S specs") can trigger multiple targeted searches in a single response; simple factual queries use one.
- **Two-step request pattern**: a lightweight non-streaming Step 1 (150 token budget, thinking disabled) detects whether the model wants to search; if so, results are injected before streaming the final answer in Step 2
- For Gemma 4, Step 1 is bypassed — the model reasons during Step 2 streaming and emits a tool call mid-stream if it decides to search, which the app intercepts and handles transparently
- Format F pipe-delimited tool calls (`<|tool_call>...<tool_call|>`) from Gemma 4 are detected and executed; the raw XML never reaches the UI
- A **raw tool call fallback parser** handles six additional formats models may emit instead of structured `tool_calls` (XML arg tags, key=value pairs, JSON objects, Qwen function tags, code fences, pipe-delimited)
- **Search notification UI**: spinner while searching, collapsible pill showing query + up to 5 source links, error card on failure
- Notifications **persist** — the "Searched the web" pill is saved to SQLite and restored when you re-open a conversation
- PDF chats never trigger web search — when a document is attached, the RAG pipeline answers the question instead

---

## UI / UX

- **Fully dark UI** — `#0f0f0f` primary background, dark red (`#8b0000` → `#dc2626`) accent
- **No white backgrounds anywhere** — every surface, modal, and overlay uses the dark palette
- Sidebar: collapsible, shows chat list grouped by date with a model badge and settings button
- Input bar: auto-expanding textarea, paperclip attachment icon, thinking/fast mode toggle, send button
- User message bubbles: red-tinted border, subtle background
- Assistant messages: full-width, left-aligned, no bubble
- Smooth **Framer Motion** animations on modals and overlays
- System font stack — no external font requests
- Thin dark webkit-styled scrollbars throughout
- **Fully offline** — no telemetry, no analytics, no external network requests (except optional Brave Search)

---

## Multi-Agent Orchestration

Instead of a single chat turn, a task can be planned and run as a **dependency graph of agents**. Settings → **Multi-Agent**.

- **Dependency-graph plans.** A planner model decomposes the request into steps with explicit `dependsOn` edges. A step starts as soon as its dependencies pass, up to the agent cap (**Max agents**, 1–8, default 4), so independent steps run in parallel. The planner gets one correction if it returns a pure chain.
- **Four model roles:** orchestrator, worker, reflection and synthesizer (config keys `planner`, `worker`, `judge`, `synthesizer`). Each can be a different model; Settings shows "Models the next run will use".
- **Reflection is a real gate.** The reviewer sees tool evidence (excerpts around each cited quote, or full results) and a rubric, and returns specific issues that feed the retry. Empty, very short or refusal-only answers fail without a model call. An unusable verdict is "gate unavailable" — a failure, never a pass.
- **Budget.** A USD budget cap per run, plus an auto follow-up threshold.
- **The planner looks first.** With file access it can list, search and read the granted folders (up to 12 rounds) before planning. It is told that workers cannot commit or push, so it never plans a commit step; a step's `writes` must name files that exist (or that the step creates). If the task asks for a commit, the run's **Commit…** dialog opens when the run ends, prefilled with the planned message and naming any step that failed; nothing is committed until you click.
- **Failures don't cascade.** A model call that fails mid-stream is retried up to 3 times; a step that still fails no longer takes down steps that have another successful dependency, the answer ends with the files no step changed, and **Retry failed steps** reruns only those.
- **The reviewer checks the files.** For a step that was meant to edit files the reviewer sees which ones it changed; a step that changed nothing and does not say why for each file fails without a model call.
- **Worker tool rounds:** 10 to 200 per step, or Unlimited (default 100).
- **Sidecar/coordinator split.** A sandboxed Python sidecar plans and emits `AgentEvent`s; Electron remains the sole authority for tools, permissions, persistence and UI. Every run ends with exactly one terminal event (`task_complete` / `task_failed`), synthesised in the coordinator if the sidecar dies.
- **Views.** A dependency **graph** with per-node status, a **list** view with evidence, a **Gantt** timeline, a **plan editor**, and a **claims drawer**. Keyboard navigation (`j` / `k`) between agents.
- **File access in runs.** Workers use the same file tools; each step may edit only the files its plan step declared, with per-agent read records so no update is lost. Every change is journaled and revertible from the run's **Files changed** panel.

![Multi-agent run shown as a dependency graph](app_images/multi_agent_sample_graph_view.png)

![Multi-agent run shown as a step list](app_images/multi_agent_sample_list_view.png)

---

## Sandboxed Shell

Off by default. Settings → **Shell Tooling**. When enabled, the model runs commands in an isolated environment rather than directly on your Mac.

- **Backends:** a libkrun **microVM** (the default) or a **Seatbelt** sandbox (run directly on this Mac).
- **Approval:** *Ask every command*, *Ask unless safe*, or *Run without asking in the VM* — the last is refused outside the VM and falls back to asking, so it never silently runs.
- **Network:** `none`, `registries`, `custom` host allow-list, or `public`.
- **Resources:** CPUs, memory, timeout, max background jobs, and optional interactive terminals (PTY).
- **Staging and apply-back:** each granted root is copied into the guest, commands run against the copy, and changes are applied back through an apply gate (limits on files deleted, percent changed, total changed). Every result reports `reachedDisk` per changed path; anything not saved puts a banner on the first line, and a refused or failed change is a tool error.
- **Folders that ask before edits:** a command's changes there are listed in an apply dialog (edits, renames, deletes); **Apply** writes them, **Decline** resets the sandbox copy.
- **Drift line:** while the sandbox copy differs from your folder (for example after a command in a read-only folder), every result starts with a line naming the differing files.
- **Git safety:** git writes are refused before they run (`git branch` with only listing flags such as `--show-current` is allowed; a refused `a && b` says nothing ran and which part was refused), the VM mounts each copy's `.git` read-only, and apply never writes inside a `.git`. Commits are made on the host by a dedicated service — hooks, fsmonitor and filters off, exact paths only, never push.
- **Revert.** Shell changes are journaled and revertible ("Changes made by commands"). Single-chat `fs_edit` / `fs_write` are not journaled — a known limitation.

![Sandboxed shell settings: isolation, approval and network](app_images/sandboxed_shell_settings.png)

![A sandboxed shell tool call shown inline in chat](app_images/sandboxed_shell_access_tool_call.png)

---

## Skills

Reusable, packaged instructions in the `SKILL.md` format: YAML frontmatter plus a Markdown body. Settings → **Skills**.

- **Triggers:** a slash command (`/name`), automatic, or model-selected.
- **Screening before use.** A three-layer screener (`rules`, `jev`, `llm`) assigns a risk tier (`builtin`, `low`, `moderate`, `elevated`, `high`, `review`, `unscanned`) and a trust state (`quarantined`, `ready`, `override`). Serious checks — overriding instructions, exfiltration, credential access, remote code, concealment, remote rendering, trigger-dependent behaviour — force review.
- **Scoped to the turn.** Only skills whose required tools are offered in the current turn appear in the prompt's skills index.
- **Build and import.** Skills can be authored in-app or imported; the builder runs the same screener before a skill becomes ready.

![Skills settings with trust and risk tiers](app_images/skills_settings.png)

---

## Built-in File System Access

The model can read and edit files, but only in folders you allow. Settings → **File System Access**.

- **Explicit grants only.** Add a folder in Settings (read-only or read & write), or let the model call `fs_request_access` with one folder and a reason. A denial is remembered for the chat. The home folder, `/`, system folders, credential paths and DI's own data folder are never allowed.
- **Tools:** `fs_list`, `fs_glob`, `fs_grep`, `fs_read` (numbered lines), `fs_edit` (exact-string replace, must read first), `fs_write`.
- **Read-before-edit and path confinement.** An edit on a file that was not read is refused; every path is resolved and confined to the granted roots; control files (git config, git hooks, Claude Code project settings) are never written by an agent.
- **Sandboxed worker.** All file operations run in a forked worker under the tool sandbox (macOS Seatbelt). If the sandbox is not running, no file tools are offered.
- **In the chat:** each call is a row (Read app.ts · lines 1–200, Edited app.ts · +3 −1); edits expand to their diff.

![Built-in file system access with per-folder grants](app_images/built_in_file_system_access.png)

---

## Web Search Providers

Two providers, selected in Settings → **Web Search**: **Brave Search** and **Exa** (with search type, content mode, freshness, result count and a per-device spend estimate). The model-facing tool is `web_search` for both.

---

## Stock Tools

`get_ticker_price` and `get_stock_chart` are built-in tools, available to single chat and to multi-agent workers. `get_ticker_price` returns price, open/high/low, volume, % change and market cap as readable text; `get_stock_chart` renders an interactive chart.

---

## Planned / Roadmap

Features that are designed but not yet implemented:

- [ ] Multi-document RAG (multiple PDFs in the same chat)
- [ ] Conversation export to Markdown (PDF export is implemented)
- [ ] Web search results with inline source citations
- [ ] Global keyboard shortcuts (Cmd+K for new chat, etc.)

---

_Last updated: 2026-12-03 — v3.4.164_
