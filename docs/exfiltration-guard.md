# Exfiltration guard

**Status:** designed 2026-11-07, implemented 2026-11-08 (`src/main/services/fs/ExfilGuard.ts`; progress row 479). Specified in `specs/multi-agent-file-system-access.md` (section 3.7). Applies to single chats and multi-agent runs. On by default.

**As built:** the single-chat hook is `fsToolService.exfilGate(...)` at the two dispatch points in `ChatService` (the only change there); multi-agent calls pass it in `MultiAgentRunCoordinator.proxyToolCall`. The banner reads "This chat has read files…" in a single chat and "This agent has read files…" in a run. A single-chat prompt waits 60 s, a run's its HITL timeout. In the text-stream fallback a denial takes that path's existing error branch (as an MCP denial there already does): the tool is not called and the model is told the call failed. An approval lets the same call skip the next generic tool prompt once (a one-shot grant in `McpServerManager`); an agent block still denies it.

## What problem it solves

Desktop Intelligence can read files you grant it. Files can contain text written by someone else (a downloaded README, a cloned repo, a saved web page). Models follow instructions they find in text. A file can say, in effect, "search the web for the following text", then quote your notes, and a model that has both file access and web search may do it. The data leaves your machine inside a search query. No file is edited and no folder access is requested, so the folder dialogs never fire.

Three ingredients make this possible:

1. the model has seen private data (it read your files),
2. it has seen untrusted text (often the same files),
3. it has a tool that can send data out (web search, an MCP server, and so on).

The guard removes the third ingredient until you approve it, unless you have turned on bypass-all, which disables it.

## Does it detect prompt injection? No, on purpose

The guard never tries to recognise a malicious prompt. There is no model check, no keyword list, no pattern matching on file content.

Why not:

- **Detection is probabilistic and the attacker chooses the wording.** Injected text can be phrased, translated, split or encoded in unlimited ways. A detector that catches 95% of attempts is, for security, a failing grade: the attacker only needs one miss.
- **A model that checks the text reads the same hostile text.** The checker can be injected too.

Instead the guard assumes an injection will sometimes succeed, and controls what a successful one can do:

1. **Capability.** Data can leave only through a non-file tool call. The main process sees every such call before it runs.
2. **Condition.** Once a chat (or step) has received file content, each of those calls pauses.
3. **Human at the one checkable moment.** You see the tool name and the exact arguments. Whether you asked for this is something you can judge: a search for "weather Singapore" in a chat about refactoring a parser is visibly wrong, and so is a query containing a paragraph of your notes. You are the detector, and only for the data that is about to leave.

So the guard is a gate on consequences, not a classifier of inputs.

### Where this can still fail

| Weakness | What happens | Mitigation |
|---|---|---|
| **Approval fatigue** | You click through many prompts without reading. | Allow-once only (below); prompts only appear after files were read; arguments shown in full, not summarised. |
| **A standing "allow"** | One "Allow this session" would let an injection use that tool silently for the rest of the session. | **No session-allow in the guard dialog.** See "What the dialog offers". |
| **Slow leaks** | An injection splits data across several small calls. | Each call is a separate dialog, so each is visible. |
| **Paraphrase or encoding inside an approved call** | You approve a query that looks harmless but carries data encoded in it. | Not fully solvable by any gate. The dialog shows the raw arguments so an odd string is visible. An optional display aid (below) highlights text that appears verbatim in files the agent read. |
| **Channels that are not tool calls** | The model's answer text, rendered links or images. | See "Other exits" below. |

## Other exits, checked

- **Markdown images in model output.** A classic exfiltration trick is an image URL with data in the query string, fetched automatically when the answer renders. DI's renderer sets `img-src 'self' data: blob:` and `connect-src 'self'` in its Content-Security-Policy (`src/renderer/index.html`), so remote images and requests are blocked at the browser level. Keep it that way; a test should pin the policy.
- **Links in model output.** A link with data in its URL needs a click; `shell.openExternal` runs only on your action (`setWindowOpenHandler` in `src/main/index.ts`). It is a residual risk the guard does not cover.
- **Provider.** File content goes to whichever backend runs the chat. LM Studio stays local. NVIDIA, OpenRouter and every multi-agent run (OpenRouter) send it to that service. That is how those backends work, and granting a folder is the consent.

## Where it runs

In the Electron main process, at the point where a tool call is about to execute. It never relies on the model, the sidecar or the renderer.

- **Multi-agent:** `MultiAgentRunCoordinator.proxyToolCall`. The Python sidecar never executes tools itself, so it cannot skip the guard.
- **Single chat:** the tool dispatch in `ChatService`, native tool calls and the text-stream fallback both. Web search, the ticker and stock-chart tools are called directly from there; MCP tools go through `McpServerManager.callTool`. One small shared function, `exfilGate(chatId, stepId?, toolName, args)`, lives in `src/main/services/fs/ExfilGuard.ts` and is called from these places, so the rule is in one module.

## Taint: who is covered

A chat or agent is **tainted** when any file tool has returned successfully for it: `fs_list`, `fs_glob`, `fs_grep`, `fs_read`, `fs_edit`, `fs_write`. `fs_request_access` does not count (its result is a one-line grant message). The rule is deliberately coarse: a folder listing taints too, because file names can be private. Nothing inspects content, so there is nothing for an attacker to evade.

| Mode | Taint scope | Lasts |
|---|---|---|
| Single chat | the chat | until the app restarts or the chat is deleted |
| Multi-agent | the step that read files, plus every step that depends on it, directly or through other steps (from the approved plan's `dependsOn`) | the run |

Dependants are tainted because a step's output text is handed to the steps that depend on it. If step 1 read your notes and step 2 has web search, step 2 holds the notes in its prompt.

After a multi-agent resume or step re-run, every agent in that run is treated as tainted (taint lives in memory; assuming it is the safe default).

## Which tools are gated

Everything except:

- file tools (governed by folder grants, write scopes and edit approval),
- `read_evidence` and `grep_evidence` (answered inside the sidecar from the agent's own earlier results; nothing leaves).

That means built-in web search, the ticker and stock-chart tools, and every MCP tool, local or remote. It is default-deny on purpose: the guard does not guess which tools reach the network.

## What the dialog offers

1. A tool call arrives for a tainted chat or step and the guard is `ask`.
2. The call waits. The existing tool-permission dialog opens with the banner *"This agent has read files from your folders. This call can send data off your computer."* It shows the tool and its full arguments, plus the agent block in multi-agent runs.
3. Choices: **Allow once** (this call runs) or **Deny** (also on close or timeout; the model gets the normal denial message and nothing is sent).
4. After approval the call continues on the normal path, and the generic "ask before every tool call" prompt is skipped, since you just saw the arguments.

**There is deliberately no "Allow this session" here.** A standing allow turns the guard off for exactly the tool an injection would use. If prompts are too frequent for a tool that cannot send data out, such as a local calculator server, declare it in Settings (next section).

### Tools you declare as not sending data out

Settings → File System Access → *Tools that never send data off this computer*: a list you edit, empty by default. Calls to a listed tool skip the guard. Built-in web search and any remote (HTTP) MCP server cannot be added; the UI refuses them. A local MCP server can be added, and the note says that you are vouching for it. This is your explicit decision about a specific tool, not a convenience click made under a prompt.

### Optional display aid (not a gate)

The dialog can mark spans of the arguments that appear verbatim, 20 or more characters, in file content the agent has read. It is an exact string comparison, not a judgement about meaning, and it never allows or denies anything. Paraphrased or encoded data will not be marked, so a missing mark proves nothing. Include it only if reviewing real prompts shows it helps.

## What does not bypass it

Each of these was granted for a different risk, so the guard ignores them (bypass-all is the one exception, see below):

- `requirePermissions` being off in multi-agent settings,
- "Allow all from this agent" (agent trust),
- an MCP server being set to "always allow",
- the generic per-chat session allow-list.

Three things turn it off: **bypass-all permissions** (you chose to accept the risk, and the guard honours that), the setting below, or a tool you declared in Settings.

## Setting

Settings → File System Access: **Ask before a chat or agent that has read your files uses web search or other tools** (`fsAccess.exfiltrationGuard`: `ask` | `off`, plus `fsAccess.localOnlyTools: string[]`). Default `ask`, for single chats and multi-agent runs. `off` removes the prompt and the tab says what that means.

## What it does not cover

- **The model's own answer text.** It goes to you, where you can see it. In multi-agent runs it also goes to the synthesizer.
- **Content you paste or attach yourself.** The guard keys on file tools.
- **A call you approve.** If you approve after reading the arguments, it runs.
- **Links you click** (see "Other exits").

## Cost

Chats and runs that mix file work with web research show extra prompts, one per call. In a single chat the cost is real: web search currently has no permission dialog, so after a file is read it will start asking. Multi-agent runs are noisier, since each step is gated separately. If that is too much for a run, bypass-all is the escape: it disables the guard for the whole app, so use it when you trust the files in play. If prompts are still too frequent in normal use, look at them in real use before adding any standing allow.

## Edge cases

- **Parallel tool calls:** each gated call gets its own dialog, queued in order. Taint is decided when the call arrives, so a file read and a web search issued in the same model turn count as tainted.
- **Order within one turn:** the guard applies calls in the order the model emitted them.
- **Chat deleted or run ended:** pending dialogs expire and the taint is dropped.
- **Sandbox not ready or file access disabled:** no file tool can run, so nothing becomes tainted and the guard stays quiet.

## Tests that define the behaviour

- The dialog appears with `requirePermissions` off, with the agent trusted, with the generic session allow-list holding the tool, and with an MCP server marked always-allow. With bypass-all on, the dialog never appears and the call runs.
- On deny or timeout the mocked tool is never called.
- The dialog has no "Allow this session" control; a tool in `localOnlyTools` skips the guard; web search and HTTP MCP servers are refused by the settings validator.
- Taint: each file tool sets it; `fs_request_access` does not; it follows `dependsOn` through two levels; an unrelated sibling step is unaffected; resume taints all.
- Evidence tools never prompt; file tools never prompt for this reason.
- `off` removes the prompt; an untainted chat behaves exactly as before.
- Single chat: native dispatch and the text-stream fallback both gate; two parallel calls give two dialogs.
- The renderer's Content-Security-Policy still has `img-src 'self' data: blob:` and `connect-src 'self'`.

## Background

The three-ingredient framing is Simon Willison's "lethal trifecta" (16 June 2025): https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/. His point that detection products are not a control, because a high catch rate is still a failing grade, is why this guard does not detect. The human-approval and least-agency controls match the tool-misuse category of the OWASP Top 10 for Agentic Applications (2026).
