# Composer, skills, and model picker

## Sub-features

- Bordered composer card at the bottom of the thread canvas (`webComposer: true`) with placeholder `Ask anything...` and one-row controls bar.
- Control pills in the controls bar:
  - Unified model pill: `[   choose model · <effort> ▾]` (reserves 2 cells for the Kitty graphics provider avatar when supported, folds effort into the model label; there is no separate effort pill).
  - Conditional `[Plan]` pill (shown only when plan mode is enabled).
  - Conditional runtime-mode pill (shown only when different from the default `full-access`).
  - Conditional `[stash: N]` pill (shown when N > 0 via `/stash` and `/pop`).
  - Action button: `[↑ Send]` at rest, `[■ Stop]` or `[Stopping…]` while a run is active.
- Unified floating `Provider / Model` popover (`composer/controlsBar.ts`):
  - Left rail: `Providers` header, `★ Favorites`, and connected provider rows with provider icons and status dots (`●`).
  - Right pane: `/ Search models...` filter input, `[×]` clear button when non-empty, `N / M models` match count, and empty states `No favorites yet` (empty Favorites rail) or `No models found` (filtered / empty provider).
  - Bottom controls inside the same popover:
    - `Effort`: `low`, `medium`, `high`, `max` (model-dependent).
    - `Permissions` (4-way `RuntimeMode`, `"sandbox"` removed): `Supervised`, `Auto-accept edits`, `Auto`, `Full access` (default).
    - `Plan mode`: `off`, `on`.
- Autocomplete triggers: `/` slash commands (local built-ins + provider commands), `$` skills, `@` file paths, and `#` threads.
- Drafts and attachments: per-draft state key (`draft:<draftId>`), composer auto-focus after `New thread` `Enter`, empty-draft `Enter` no-op, and attachment/context chips on the first draft turn.

## How to get to it (user POV)

The composer sits at the bottom of the center thread surface. Click the text box or start typing directly. Click the model pill (`choose model … ▾`) to open the unified `Provider / Model` popover, type to filter models, switch provider rail entries or adjust `Effort` / `Permissions` / `Plan mode`, press `Enter` to pick a model, or `Escape` to close. Use `/stash` and `/pop` to stash and restore draft text.

## Driving it with verify-tui-pty.py

At 120×32 offline, the composer field sits on row 28 (`col 42, row 28`) and the model pill sits near `col 38, row 30`. Inspect a fresh boot snapshot before relying on click coordinates if terminal size or sidebar width changes.

```json
[
  {"type":"wait_text","contains":"Ask anything...","timeout_ms":5000},
  {"type":"click","col":42,"row":28,"button":0},
  {"type":"type","text":"hello from verification"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"composer-typed"},
  {"type":"click","col":38,"row":30,"button":0},
  {"type":"wait_text","contains":"Provider / Model","timeout_ms":2500},
  {"type":"wait_text","contains":"No favorites yet","timeout_ms":1500},
  {"type":"snapshot","name":"model-picker-open"},
  {"type":"type","text":"claude"},
  {"type":"wait_text","contains":"No models found","timeout_ms":2000},
  {"type":"snapshot","name":"model-picker-filtered"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"model-picker-closed"}
]
```

Expected offline proof:

- `model-picker-open.plain.txt` contains `Provider / Model`, `Providers`, `★ Favorites`, `/ Search models...`, `0 / 0 models`, `No favorites yet`, `Effort`, `Permissions` (`Supervised`, `Auto-accept ed…`, `Auto`, `[Full access]`), and `Plan mode`.
- `model-picker-filtered.plain.txt` contains `/ claude [×]` and `No models found`.
- With `TERM_PROGRAM=rex` (or Kitty/Ghostty), `report.json` records `ansi_telemetry.kitty_apc_count > 0` for the provider avatar slot.

In connected mode, assert real provider or model names only after `bun scripts/doctor-tui.ts` reports a positive `availableModelCount` and a boot snapshot shows real data.

## Gotchas

- The placeholder is `Ask anything...` (not `Ask T3 Code anything`). Waiting for the old placeholder will time out.
- The empty filtered picker string is `No models found` (and `No favorites yet` on an empty Favorites rail), not `No matching models`.
- `"sandbox"` runtime mode no longer exists; the 4-way `RuntimeMode` is `Supervised`, `Auto-accept edits`, `Auto`, and `Full access` (default, pill hidden until changed).
- Prompt history is recorded on send (`app.ts`), but Up/Down prompt-history recall is not currently wired; do not assert Up/Down recall in the composer.
- Do not press `Enter` with non-empty text in a connected thread unless actually submitting a turn is intended.
- The model pill width changes once a real model name is selected; re-read the plain screen before choosing click coordinates.
