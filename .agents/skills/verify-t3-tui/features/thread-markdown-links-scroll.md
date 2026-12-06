# Thread markdown, links, find, and scrolling

## Sub-features

- Borderless, untitled main thread canvas (`ui/threadView.ts`, 1-cell horizontal inset; no `Thread` pane border/title and no `settled` header bar).
- Draft Hero when `state.activeDraft != null` with no messages or feed entries: centered `What should we work on?` prompt and `Project · Local/Worktree · Branch` pill bar (also covered in `thread-details-and-drafts.md`).
- Scrollable row-0 history banner inside `ScrollArea` (visible only at scroll offset 0):
  - `↑ Load previous turns` (clickable, or `Enter`/`l` at scroll offset 0).
  - `⟳ Loading previous turns…` while fetching.
  - `⚠ Failed to load previous turns: …` with a single right-aligned `[Retry]` action button at row 0.
- Assistant and user transcript rendering:
  - Assistant markdown with headings, lists, tables, task lists, footnotes, native `rune-highlights` fenced code blocks, and Vietnamese/English word wrapping.
  - Tool-call cards, run folds, proposed plans, queued runs, prompts, and unified 2-row subagent/delegated-task cards (Lucide icon mapping, no raw `"hammer"` label, `Idle · resumable`, `Updated` without trailing dot).
- Per-message action rows (`ui/threadFeed/render.ts`, `ui/threadView.ts`):
  - User messages: `[Copy]` (via `copyToSystemClipboard` with `pbcopy` fallback -> briefly `[Copied]`), `[Edit]` (opens `"Edit from here?"` `revert-confirm` modal with `[Revert files too]`, `[Revert and keep changes]`, `[Cancel]`), and `[Link]` (copies prompt link).
  - Assistant messages: `[Copy]`, `[Fork]` (calls `forkFromRun` when available), and `[Reply]` (quotes response into composer).
- Kitty Graphics overlays in supporting terminals (`TERM_PROGRAM=rex`, Kitty, Ghostty, WezTerm): 32×32 aspect-ratio-compensated file icons (`t3_tty_cell_aspect` + `padSquareRgbaForSlot`), provider avatars (resolved via real thread/subagent metadata, never guessed from title/UUID), and local PNG attachment previews with vertical scroll cropping.
- OSC 8 hyperlinks (`ESC ] 8 ; ;`) and copyable/openable URLs.
- Thread Find (`Ctrl+F`, `ui/threadFind.ts`): opens top row `Find: Find in thread` with `[↑/↓] [Esc]` on the right; match counter `M/N` appears after typing a query (`Enter`, `n`, `N` step matches; `Escape` dismisses).
- Transcript scrolling (`PageUp`, `PageDown`, keyboard scroll, mouse wheel), `[↓ Jump to latest]` button when scrolled away from bottom, drag-select + `c`/`Ctrl+C` copy, and per-thread scroll retention.

## How to get to it (user POV)

Open a thread from the sidebar in connected mode. Read the transcript in the borderless center surface. Press `Ctrl+F` to open the Find bar and type a search term. Scroll with `PageUp`, `PageDown`, or the mouse wheel; when scrolled up, use `[↓ Jump to latest]` to return to the bottom or scroll to row 0 to see `↑ Load previous turns`.

## Driving it with verify-tui-pty.py

Offline mode can verify the borderless canvas and `Ctrl+F` Find bar chrome:

```json
[
  {"type":"wait_text","contains":"Ask anything...","timeout_ms":5000},
  {"type":"key","name":"ctrl+f"},
  {"type":"wait_text","contains":"Find: ","timeout_ms":2000},
  {"type":"snapshot","name":"thread-find-open"},
  {"type":"type","text":"T3"},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"thread-find-typed"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"thread-find-closed"}
]
```

Connected mode is required for real transcript markdown, subagent cards, Kitty image overlays, OSC 8 links, history paging, and scrolling. Capture the sidebar first, select a visible thread, then drive scroll and find:

```json
[
  {"type":"wait_text","contains":"Search","timeout_ms":7000},
  {"type":"snapshot","name":"thread-list"},
  {"type":"key","name":"down"},
  {"type":"key","name":"enter"},
  {"type":"wait","ms":700},
  {"type":"snapshot","name":"thread-open"},
  {"type":"key","name":"pageup"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"thread-pageup"},
  {"type":"wheel","col":70,"row":12,"direction":"down","ticks":3},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"thread-wheel-down"},
  {"type":"key","name":"ctrl+f"},
  {"type":"wait_text","contains":"Find: ","timeout_ms":2000},
  {"type":"snapshot","name":"thread-find-open"},
  {"type":"key","name":"escape"}
]
```

For link and Kitty graphics evidence, inspect `report.json` (`ansi_telemetry.osc8_link_count`, `ansi_telemetry.kitty_apc_count`, `ansi_telemetry.truecolor_sgr_count`) and `.raw.ansi` for `ESC ] 8 ; ;` and `ESC _ G`, because `.plain.txt` strips escape sequences.

## Gotchas

- Do not `wait_text` for `"/"` when opening `Ctrl+F` with an empty query. The empty bar displays `Find: Find in thread` and `[↑/↓] [Esc]`; `"/"` only appears in the match count (`i/n`) after a query is typed.
- Offline mode has no real transcript (only the welcome line or Draft Hero when a draft is active); it cannot prove markdown rendering, OSC 8 links, subagent cards, or history paging.
- `↑ Load previous turns` is row 0 inside the scrollable transcript, so it only appears when scrolled to offset 0 of a thread with unloaded earlier turns.
- Page scrolling is a no-op on short transcripts; choose a long thread before asserting `PageUp`/`wheel` delta or `[↓ Jump to latest]`.
- `ctrl+f` can be remapped by server keybindings.
- Feed actions such as `Implement Plan` or prompt approvals mutate live threads; do not activate them during passive verification.
