# Design references: multi-agent UI improvements

PNG renders (2x) of the approved boards, plus the HTML/CSS source of each in `source/`.
Use the PNGs for layout and look; use `source/` for exact colors, sizes, spacing and copy.
The `.dc.html` files use `{{holes}}`, `<sc-for>` and `<sc-if>` template tags from the design tool.
Read them as markup plus a `renderVals()` data stub, do not try to run them.
All data shown (agent states, counts, model names) is sample data.
Fonts: Inter and JetBrains Mono. The PNGs were rendered with a fallback monospace.

| File | Spec goal |
|---|---|
| 01-floating-pill.png | Goal 1: floating "Viewing agent run" pill |
| 02-overlay-clamp.png | Goal 2: hover overlay never clips |
| 03-approval-queue.png | Goal 3: collapsed rows, sequential permission slide-outs |
| 04-agent-focus.png | Goal 4: agent focus view |
| 05-planning-state.png | Goal 5: orchestrator planning state |
| 06-graph-view.png | Goal 6: graph view with HITL inbox |
| 07-dock-fixed-option.png | Goal 7: the dock pinned at about 40% (a state of the same dock, not a separate mode) |
| 08-dock-collapsed.png | Goal 7: collapsed dock, idle run |
| 09-dock-auto-open.png | Goal 7: dock auto-opened for approvals |
| 10-dock-behavior.png | Goal 7: dock states and behaviour rules |
| 11-claims-evidence-drawer.png | Spec B 7a: claims and evidence drawer |
| 12-coverage-assess.png | Spec B 7b: coverage matrix and assess decision |
| 13-gantt-segments.png | Spec B 7c: Gantt with real segments |
| 14-preflight-step-controls.png | Spec B 7d: pre-flight plan editor and step controls |

## Provider settings (specs/provider-settings.md)

Interactive mockup: `provider-settings-mockups.html` (open in a browser; state buttons for the six scenes, window-width buttons for 1440 and 1000). PNG renders (2x) in `provider-settings/`. All data is sample data; fonts as above.

| File | Spec section |
|---|---|
| provider-settings/01-lmstudio-running-1440.png | 4.5: LM Studio running, two columns |
| provider-settings/02-ollama-running-1440.png | 4.5: Ollama running, Local/Cloud base URL and key |
| provider-settings/03-mtplx-running-1440.png | 4.5: MTPLX running, repeat penalty dimmed |
| provider-settings/04-openrouter-running-1440.png | 4.5: OpenRouter running, price tiles, reasoning effort, cap note |
| provider-settings/05-switch-to-mtplx-pending-1440.png | 4.4: restart pending, right column locked |
| provider-settings/06-switch-to-lmstudio-pending-1440.png | 4.4: LM Studio pending, model selector waits for the daemon |
| provider-settings/07-lmstudio-running-1000.png | 4.5: one-column layout under 960 px container width |
| provider-settings/08-switch-to-mtplx-pending-1000.png | 4.4: pending, one column |
| provider-settings/09-openrouter-running-1000.png | 4.5: OpenRouter, one column |

Implemented in `src/renderer/src/components/settings/ProviderSettingsPanel.tsx` (+ `providerSettings.css`), 3.4.130 onward. Differences from the mockup, both deliberate: the app uses the system font stack (CLAUDE.md section 12), and the provider hint says "Local providers run on this computer." because a repo copy rule forbids naming the machine type (finding F8 in `specs/research/provider-settings-closeout.md`). Checked in the running app: one column at a 1280 px window, two columns in the packaged build's wider window (`scripts/e2e/provider-settings.mjs` screenshots).
