# Sidebar inbox, projects, settled shelf, and splitter

## Sub-features

- Sidebar visibility toggling with `Ctrl+B` (`mod+b`), top-bar menu button (`[]` Nerd / `[≡]` Unicode), footer `[Sidebar]`, and palette `Hide sidebar` / `Show sidebar`.
- Mode-dependent pane title:
  - `Projects & Threads` only while `rawThreadShells === undefined` (offline or before initial hydration).
  - `Inbox` (default live mode) or `Projects` (boring folder mode, toggled via `g`, the scope popover `[Folders]` button, or `boringSidebarEnabled`).
- Top row: search input (` Search` / `⌕ Search`, focused with `/`), project-scope filter button (when projects exist and width allows), and new-thread button (`[]` / `[+]`, key `n`).
- Empty state in offline or zero-project accounts: `(no projects loaded)` followed by clickable `[+ Add project]` which opens the `Add project` modal.
- `ProjectScopePopover`: search input, rule, pinned unfiltered `[+ Add project]` row, project list, and `[Inbox]` / `[Folders]` toggle at the bottom.
- Footer navigation bar (not header): Settings, PRs, Issues, Usage, Workflows (or Back instead of Settings when viewing a non-thread workspace view).
- Section order:
  - Inbox mode: `Pinned`, `Active` (always shown), `Working` (when `sidebarWorkingShelfEnabled !== false`), `Snoozed`, `Settled` (always shown, collapsed by default).
  - Projects mode: `Pinned`, project folder groups, `Snoozed`, `Settled`.
- Sort cycling with `s` (`recent` -> `status` -> `title` -> `recent`) and archive toggle with `a`; non-default state renders a muted indicator (`all` / sort mode) on the separator row.
- Older-settled shelf paging inside `Settled`: initial 10 rows, then `Show N more` (up to 25 per page), `Loading older threads…`, or `Retry loading older threads` (supports large histories such as 870+ settled threads).
- Thread status glyphs (`●`, spinner, `!`, `?`, `✗`, `…`, `✓`, `○`) vs chrome icon style (live TTY defaults to Nerd Font; `T3_TUI_ICONS=unicode` switches chrome icons to Unicode).
- Thread operations (`p` pin, `e` settle, `x` archive, `m`/`.` thread menu: Pin/Unpin, Settle/Un-settle, Regenerate title, Archive/Unarchive, Snooze/Unsnooze, Mark unread, Rename, Delete).
- `PaneSplitter`: invisible at rest; hovering the divider column (`col 29` at 120×32) draws a centered 5-row `┃` indicator (`paneBorderFocused`) and dragging resizes the sidebar (`accent`); hover clears when pointer leaves or a modal opens.

## How to get to it (user POV)

The sidebar opens on the left by default (24–32 columns, clamped 18–56; overlays below 70 columns). Press `Ctrl+B` or click the top-bar menu button to hide or restore it. Press `/` to filter threads, `s` to cycle sort order, `g` to switch between `Inbox` and `Projects`, or click `[+ Add project]` when no projects are loaded. Hover the divider gap between sidebar and main view to reveal the 5-row resize handle.

## Driving it with verify-tui-pty.py

Deterministic offline scenario (verifies title, empty state, `[+ Add project]`, `Ctrl+B` toggle, and hover-only `PaneSplitter` at 120×32):

```json
[
  {"type":"wait_text","contains":"Projects & Threads","timeout_ms":5000},
  {"type":"wait_text","contains":"[+ Add project]","timeout_ms":2000},
  {"type":"snapshot","name":"sidebar-offline-boot"},
  {"type":"key","name":"ctrl+b"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"sidebar-hidden"},
  {"type":"key","name":"ctrl+b"},
  {"type":"wait_text","contains":"Projects & Threads","timeout_ms":2000},
  {"type":"hover","col":29,"row":16},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"sidebar-splitter-hover"},
  {"type":"hover","col":60,"row":16},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"sidebar-splitter-unhover"},
  {"type":"click","col":6,"row":6,"button":0},
  {"type":"wait_text","contains":"Folder browsing unavailable offline","timeout_ms":2000},
  {"type":"snapshot","name":"sidebar-add-project-modal"},
  {"type":"key","name":"escape"}
]
```

Live scenario (wait for `Inbox` or `Projects`, not `Projects & Threads`):

```json
[
  {"type":"wait_text","contains":"Search","timeout_ms":7000},
  {"type":"snapshot","name":"sidebar-live"},
  {"type":"key","name":"ctrl+b"},
  {"type":"wait","ms":300},
  {"type":"snapshot","name":"sidebar-hidden"},
  {"type":"key","name":"ctrl+b"},
  {"type":"wait_text","contains":"Search","timeout_ms":2000},
  {"type":"snapshot","name":"sidebar-shown"}
]
```

Run with an explicit scenario file:

```sh
python3 scripts/verify-tui-pty.py --offline --cols 120 --rows 32 \
  --evidence-dir /tmp/verify-t3-sidebar \
  --scenario /tmp/sidebar-scenario.json
```

To verify live sort/mode/settled paging, capture `sidebar-live.plain.txt` first, then press `s` to observe the separator sort indicator (`status` / `title`), press `g` to flip `Inbox` <-> `Projects`, or expand `Settled` to observe `Show N more` (N <= 25). Pass `T3_TUI_ICONS=unicode` to verify Unicode fallback icons (`⌕`, `[+]`, `▤`) versus default Nerd Font icons.

## Gotchas

- `Projects & Threads` only appears before shells hydrate (offline or fast-boot frame 1). Do not wait for `Projects & Threads` in a live connected session; wait for `Inbox`, `Projects`, or `Search` instead.
- Offline mode verifies sidebar chrome, empty state `[+ Add project]`, `Ctrl+B`, and `PaneSplitter`, but cannot prove inbox sections, project-scope filtering, or older-settled paging.
- Pinning (`p`), settling (`e`), archiving (`x`), snoozing, marking unread, renaming, regenerating title, or deleting threads mutates live server state. Do not drive those actions on real user threads unless explicitly requested on a disposable thread.
- Below 70 columns the sidebar switches to an overlay. Use 120 columns or more when asserting section headers and divider coordinates.
- Server-remapped keybindings can replace `mod+b`. If `Ctrl+B` does not toggle in live mode, use the palette command `Hide sidebar` / `Show sidebar` and record the remap.
