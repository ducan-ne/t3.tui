# Composer, skills, and model picker

## Sub-features

- Composer text entry, placeholder text, submission behavior, drafts, and prompt history.
- Slash, path, mention, thread, and provider-skill autocomplete triggers such as `/`, `@`, `#`, and `$`.
- Control pills for model, effort, interaction mode, runtime mode, stash, and stop.
- Floating `Provider / Model` picker with fuzzy filtering and provider grouping.
- Effort cycling for models that support effort.
- Interaction modes such as default and plan, and runtime modes such as sandbox.

## How to get to it (user POV)

The composer is at the bottom of the thread surface. Type text directly. Click the model pill labeled `[choose model ▾]` or the active model to open the picker. Type in the picker to filter providers and models, use arrow keys to move, Enter to select, and Escape to close.

## Driving it with verify-tui-pty.py

At 120 columns and 32 rows, the offline model pill starts near column 34, row 30. Verify a fresh boot snapshot before relying on those coordinates.

```json
[
  {"type":"wait_text","contains":"Ask T3 Code anything","timeout_ms":5000},
  {"type":"type","text":"hello from verification"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"composer-typed"},
  {"type":"click","col":34,"row":30,"button":0},
  {"type":"wait_text","contains":"Provider / Model","timeout_ms":2000},
  {"type":"snapshot","name":"model-picker-open"},
  {"type":"type","text":"claude"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"model-picker-filtered"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"model-picker-closed"}
]
```

In offline mode the picker can honestly show `No matching models`. In connected mode assert provider or model names only after `bun scripts/doctor-tui.ts` reports the available model count and a boot snapshot shows real data.

## Gotchas

- Typing text into the composer does not prove submission. Do not press Enter in the composer unless sending a prompt is intended.
- Offline mode has no provider inventory, so model-selection proof requires connected mode.
- Autocomplete contents depend on projects, files, threads, provider skills, and server state.
- The model pill's x coordinate shifts when a real model label is selected. Re-read the plain screen before choosing a click coordinate.
- Mouse clicks use one-based terminal cells in the driver.
