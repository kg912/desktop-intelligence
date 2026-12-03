# Installation Guide

This guide walks you through setting up **Desktop Intelligence** from scratch on an Apple Silicon Mac.

Desktop Intelligence uses **LM Studio** as its AI backend.

---

## Prerequisites

### Hardware
| RAM | Status |
|-----|--------|
| **64 GB+** | ✅ Ideal — runs large MoE models (35B+) with full performance and headroom |
| **48 GB** | ✅ Recommended minimum for large models |
| **32 GB** | ⚠️ Workable with smaller models (7B–14B); avoid loading 35B+ models |
| **< 32 GB** | ❌ Not recommended — insufficient for most capable models |

**Apple Silicon (M1 / M2 / M3 / M4 / M5) only.** Intel Macs are not supported.

### Software
- **macOS 13 Ventura** or later
- **Node.js 20+** — only if you build from source (Step 4, Option B)

**Python is optional.** The app has two chart paths: **ECharts**, which is built in and needs nothing installed, and **`matplotlib`**, which renders through a sandboxed Python worker. Install Python only if you want the `matplotlib` path:

```bash
python3 --version    # check
pip3 install matplotlib numpy scipy
```

Charts, diagrams, math and SVG all render without Python. No other feature requires it.

---

## Step 1 — Install LM Studio

1. Go to **[lmstudio.ai](https://lmstudio.ai/)** and download the macOS installer
2. Open the downloaded `.dmg` and drag LM Studio to your Applications folder
3. Launch LM Studio at least once to complete initial setup

**Install the `lms` CLI** — Desktop Intelligence uses this to manage the server and model loading:

1. Open LM Studio
2. Open **Settings** (gear icon, bottom-left)
3. Go to the **"Local Server"** or **"CLI"** tab
4. Click **"Install lms CLI"**

Verify it works:
```bash
lms --version
```

If `lms` is not found, add it to your shell PATH:
```bash
# Add to ~/.zshrc or ~/.bash_profile
export PATH="$HOME/.lmstudio/bin:$PATH"
```

---

## Step 2 — Download a Model

You'll choose which model to use on first launch. Download it in LM Studio before opening Desktop Intelligence.

### Recommended Models

**Top pick (48 GB+ machines):**
- `google/gemma-4-26b-a4b` — Gemma 4's 26B MoE with only 4B parameters active. Exceptional reasoning, vision support, fast inference. Available as GGUF directly in LM Studio — no MLX conversion needed.

**Also excellent (48 GB+ recommended):**
- `mlx-community/Qwen3.5-35B-A3B-6bit` — 35B MoE optimised for Apple Silicon via MLX. Outstanding thinking mode. ~71 tok/s on M5 Pro.

**Good options for 32 GB Macs:**
- Any Qwen3 14B MLX model
- Any DeepSeek-R1 distilled 7B–14B

> **Running multi-agent runs?** Every role in an orchestrated run can use a different model — see the **Multi-Agent** tab in Step 6. A single 35B model is enough to start; separate models per role are an optimisation, not a requirement.

**Download via UI:**

1. Open LM Studio
2. Click the **Search** tab (magnifying glass icon, left sidebar)
3. Search for your chosen model and click **Download**

**Or via CLI:**

```bash
lms get mlx-community/Qwen3.5-35B-A3B-6bit
```

---

## Step 3 — Verify LM Studio Setup

Desktop Intelligence manages the LM Studio server automatically — you don't need to start it manually. To confirm your setup is correct:

1. Open LM Studio and go to the **Local Server** tab (looks like `<->`)
2. Verify the server port is `1234` (the default — leave it as-is)
3. You can optionally pre-load your model here to confirm it downloads correctly

---

## Step 4 — Install Desktop Intelligence

### Option A — Use the Pre-built DMG (Recommended)

1. Download the latest `Desktop Intelligence-*-arm64.dmg` from the [Releases](../../releases/latest) page
2. Open the `.dmg` file
3. Drag **Desktop Intelligence** to your Applications folder
4. Launch the app

> **"App can't be opened" warning?** Right-click the app → **Open** → **Open** again. This bypasses Gatekeeper for unsigned apps.

### Option B — Build from Source

Requires **Node.js 20+** ([nodejs.org](https://nodejs.org/)):

```bash
# Clone the repository
git clone <repo-url>
cd desktop-intelligence

# Install dependencies
npm install

# Run in development mode
npm run dev

# OR build a production DMG
npm run package
```

After any native-module install, run `npx electron-builder install-app-deps` to rebuild the native dependencies against the Electron ABI. Test the packaged `.dmg`, not just `npm run dev` — native modules, asar paths and the VM SDK all behave differently in a packaged build.

---

## Step 5 — First Launch

1. Open **Desktop Intelligence**
2. **On first launch**, a welcome screen appears:

   ![First-launch model selector](app_images/setup_screen_model_selector_form.png)

   - **Active Model** dropdown — lists every model you have downloaded in LM Studio. Select the one you want to use.
   - **Context Length** slider — controls how much conversation history the model can see. Default is 32K tokens, which is comfortable for most use. See Step 6 for guidance on higher values.
   - Click **Save & Connect**

   > ⚠️ **RAM warning:** Large models (35B+) at high context lengths consume significant unified memory. A 35B model at 128K context can use 40–55 GB of RAM. On 32 GB machines, use a 7B–14B model and keep context at 32K or below.

3. The app will start the LM Studio server and load your chosen model — this takes **30–60 seconds** on first load
4. On subsequent launches, your saved model and context length are applied automatically — you go straight to the connection overlay, then into the app
5. Once the overlay clears, you're ready to chat

---

## Step 6 — Customise Settings (Optional)

Click **⚙️** in the bottom-left of the sidebar to open the full-screen Settings panel.

![Model settings](app_images/settings_screen_model_selection_and_context_length.png)

The panel has **ten tabs**. Everything after **Provider** is optional, and the two that can act on your machine — **File System Access** and **Shell Tooling** — are off until you enable them.

| Tab | What it controls |
|-----|------------------|
| **Provider** | Backend, model, context length, generation parameters, system prompt |
| **Web Search** | Brave Search or Exa: API keys, toggles, Exa spend tracking |
| **MCP Servers** | External Model Context Protocol servers, added by form or JSON |
| **File System Access** | Folders the model may read or edit, and what it may do there |
| **Shell Tooling** | Sandboxed shell: isolation, approval mode, network, resources |
| **Skills** | Installed `SKILL.md` packages, their risk tier and trust state |
| **RAG** | Document ingestion, chunking and retrieval settings |
| **Multi-Agent** | Which model plays each role in an orchestrated run |
| **Debug** | Observability tracing and log capture |
| **About** | Version and build information |

### Context Length

Controls how much conversation history the model can see. The default is 32K tokens, comfortable for most use.

| Value | Use case |
|-------|----------|
| **32K** | General chat, coding help |
| **64K** | Long conversations, document Q&A |
| **128K** | Maximum; use only on 48 GB+ with models that support it |

> ⚠️ **RAM warning:** Higher context uses more unified memory. On 32 GB Macs, stay at 32K or below with large models.

### Generation Parameters

Fine-tune how the model generates text:

| Parameter | Default | What it does |
|-----------|---------|--------------|
| **Temperature** | 0.7 | Higher = more creative, lower = more deterministic |
| **Top P** | 0.95 | Nucleus sampling — lower focuses on most likely tokens |
| **Max Output Tokens** | 16 384 | Cap on response length per message |
| **Repeat Penalty** | 1.1 | Penalises repetitive output (LM Studio only) |

### System Prompt

Enter a custom system prompt to give the model persistent instructions — a persona, formatting rules, or domain focus. Applies to all new conversations. Leave blank to use the app's built-in base prompt.

### Applying Changes

Most settings apply **instantly** — sampling parameters, keys and URLs take effect on the next message, with no reload. Only context length, GPU offload and the LM Studio model itself require a **Reload Model**, which takes 30–60 seconds. Provider changes need an app restart. Settings are saved automatically and applied on every future launch.

---

## Step 7 — Enable Web Search (Optional)

Real-time web search runs as a built-in MCP tool, configured from the **Web Search** tab. Two providers are supported.

### Brave Search

Free tier: 2 000 queries/month.

1. Sign up at [brave.com/search/api](https://brave.com/search/api/) and copy your API key
2. Click **⚙️** in the sidebar → **Web Search** tab
3. Toggle **Enable Brave Search** on
4. Paste your API key and click **Save**

   ![Brave Search MCP settings](app_images/settings_screen_brave_search_mcp_api_key_and_toggle.png)

### Exa

An alternative provider with semantic search. Paste an Exa API key in the same tab. Exa has no balance API for a normal key, so the **Usage** section shows spend recorded locally by the app on this machine, plus an optional estimate derived from a starting credit you enter yourself — always labelled as an estimate. The dashboard link in that section opens Exa's own billing page.

Once either provider is enabled, the app performs a targeted search before answering time-sensitive questions (current prices, recent news, live data). For knowledge questions and coding help, search is skipped.

---

## Step 8 — Optional Capabilities

The features below are what separate Desktop Intelligence from a plain chat client. Each is off by default and configured from the tab named.

### File System Access — **File System Access** tab

The model can read and edit files, but only inside folders you explicitly grant, one request per folder. A denial is final for that chat. Edits require a prior read of the file, every path is confined to the granted roots, and control files (git config, git hooks, Claude Code project settings) are never written by an agent.

![Built-in file system access with per-folder grants](app_images/built_in_file_system_access.png)

> **No undo in single chat.** In a single conversation, file edits are not journaled — there is no revert. Multi-agent worker edits *are* journaled. Shell changes are journaled and revertible either way.

### Shell Tooling — **Shell Tooling** tab

Off by default. When enabled, the model runs commands inside an isolated environment rather than directly on your Mac.

- **Isolation** — a libkrun microVM (default) or Seatbelt (runs directly on the Mac, weaker boundary).
- **Approval** — ask every command, ask unless safe, or run without asking in the VM. The last option is refused outside the VM and falls back to asking; it never silently runs.
- **Network** — none by default. Registries, custom hosts, or public internet must be granted explicitly.
- **Apply gate** — changes are staged in the guest and applied back only if they stay under the configured limits on files deleted, percentage changed and total changed. Anything refused surfaces a banner, and the result reports per-path whether it reached disk.

![Sandboxed shell settings: isolation, approval and network](app_images/sandboxed_shell_settings.png)

Git writes (`commit`, `add`, `checkout`, …) are refused inside the sandbox whatever the mode; `.git` is mounted read-only. Commits are made on the host by a separate service — exact paths only, never push.

### Skills — **Skills** tab

Skills are reusable instruction packages in the `SKILL.md` format: YAML frontmatter plus a Markdown body. A skill can trigger from a slash command (`/name`), automatically, or at the model's discretion. Every skill is screened before it runs, and is assigned a risk tier and a trust state; serious checks force review. Only skills whose required tools are offered in the current turn appear in the prompt's skill index.

![Skills settings with trust and risk tiers](app_images/skills_settings.png)

### Multi-Agent — **Multi-Agent** tab

A planner decomposes the request into a dependency graph, workers run in parallel as dependencies pass, a reflection gate scores each output, and a synthesizer writes the final answer. Each role — orchestrator, worker, reflection, synthesizer — can be pinned to a different model, or left following the active model.

![Multi-agent run shown as a dependency graph](app_images/multi_agent_sample_graph_view.png)

### Observability — **Debug** tab

Off by default. When enabled, every conversation gets a trace containing the raw system prompt, retrieved RAG context, thinking blocks, tool calls and results, and the final answer. Multi-agent runs get a folder with the exact request and raw response of every model call plus a `run.md` summary. API keys and MCP credentials are stripped.

---

## Troubleshooting

### App shows "Connecting…" and never loads

- Confirm `lms` CLI is available: `lms --version`
- Check the LM Studio local server is on port 1234 (default)
- Open Terminal and run the app directly to see diagnostic logs:
  ```bash
  /Applications/"Desktop Intelligence.app"/Contents/MacOS/"Desktop Intelligence"
  ```

### Model loads but generates very slowly

- Ensure no other GPU-intensive apps are running
- Check Activity Monitor → GPU History — the model should be using the GPU
- For best performance on Apple Silicon, use the **MLX** version of your chosen model (look for models in the `mlx-community` namespace on Hugging Face / LM Studio), not GGUF or other formats

### Charts don't render

ECharts charts need nothing installed. Only `matplotlib` charts need Python:

- Verify Python 3 is installed: `python3 --version`
- Install required packages: `pip3 install matplotlib numpy scipy`
- Charts require `python3` to be on your system PATH

If Python is missing, ask for an ECharts chart instead — it renders natively.

### The shell won't start

- The shell is **off by default** — enable it in **Shell Tooling**
- The VM backend needs a first-run setup that takes a minute; the status panel in that tab reports progress
- The dev build and the installed app share `~/.di-vm` but use different data folders, so whichever initialises second is refused. Use one or the other, or remove `~/.di-vm` and re-initialise
- `Run without asking in the VM` is unavailable when isolation is set to `Run directly on the Mac` — that is deliberate

### "Context window exceeded" error in chat

- Use the **Compact** button in the top bar to summarise the conversation and free context space without losing the thread — the button activates once 5 000+ tokens are in use
- Alternatively, open settings (⚙️) and increase the context length, or start a new chat
- Long conversations accumulate history — the sliding window trims the oldest messages but very long thinking-mode sessions can still overflow

### A tool call is waiting for approval

The human-in-the-loop popup appears inline in the chat. Approve, deny, or allow that server for the rest of the session. Per-server defaults live under **MCP Servers**; a chat-level toggle in the toolbar can require approval for every call in the current conversation, or bypass it entirely.

### PDF attachment doesn't seem to work

- Make sure you attach the PDF **before** sending your first message in a new chat
- The app extracts text from PDFs — scanned/image-only PDFs with no embedded text will not work

---

## Updating

To update to a new version, simply replace the app in your Applications folder with the new DMG. Your chat history and settings are stored separately in `~/Library/Application Support/Desktop Intelligence/` and will not be affected.

---

*Last updated: 2026-12-03 — v3.4.145*
