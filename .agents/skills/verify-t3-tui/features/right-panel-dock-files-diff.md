# Right panel, dock, files, and diff

## Sub-features

- Open/close and dock controls:
  - `Ctrl+D` (`mod+d`, `!terminalFocus`), top-bar `[Panel ▸]` / `[Panel ▾]`, footer `[Panel]`, and panel `[×]` toggle panel visibility (`diffDrawerVisible`).
  - `Ctrl+W` (`mod+w`, `!terminalFocus`) closes the panel.
  - `Ctrl+Alt+E` (`mod+alt+e`) or clicking `[dock]` / `[sheet]` / `[max]` cycles per-thread dock mode (`inline` -> `sheet` -> `maximized`).
  - `Ctrl+Shift+T` (`mod+shift+t`) reopens the last closed tab.
  - Below 120 terminal columns the panel renders as an overlay; at 120+ columns it docks as a side pane (~32% width, clamped 38–54 columns).
- Tab bar and menus (`diff/rightPanel.ts`, `state/rightPanelStore.ts`):
  - Right-aligned controls: `[+]` (Add Surface menu), dock label (`[dock]`/`[sheet]`/`[max]`), `[×]` (close panel).
  - Default surfaces: `Diff (n)`, `Files (n)`, `Turns (n)` (both `Diff` and `Files` counts reflect changed files `diffFiles.length`; these three omit per-tab `×` visually, though the context menu can still close them).
  - Dynamic tabs: `file:<path>`, `Terminal`, `Pull Requests`, `Issues`, `Thread` (added as `Side Chat`), and `Workflows`, each with a trailing `×`.
  - Windowing: when tabs overflow the strip, `‹` / `›` indicators appear while keeping the active tab visible; clicking `‹`/`›` steps tabs.
  - Navigation keys: `[` / `]` cycle tabs, `1`–`3` jump to Diff/Files/Turns by kind, `4`–`9` jump by position, `+` opens Add Surface menu, `x` closes active PR/Issue/Thread/Terminal/Workflow tab (not Diff/Files/Turns/File); when tab bar is focused, `←`/`→`/`Home`/`End` move, `{`/`}` reorder tabs, `m` (or right-click on a tab) opens the tab context menu (`Close tab`, `Close other tabs`, `Close tabs to right`, `Close all tabs`, `Copy path` for files, `Move tab left`, `Move tab right`).
  - Empty state (all tabs closed): `No right-panel tabs are open` / `Press + to add a surface`.
- `[+]` Add Surface menu: `Diff`, `Files`, `Turns`, `Terminal`, `Pull Requests`, `Issues`, `Side Chat`, `Workflows` with right-aligned hints (`N changed`, `N files`, `N turns`, `ready`/`local`, `N open` / `no PRs` / `no issues` / `disconnected`, `N threads` / `no thread`, `N runs` / `no runs` / `disconnected`); unavailable kinds render dimmed and ignore `Enter`.
- Files surface: `/ filter files…` live filter (force-expands folders, highlights matches, `[×]` clears), `[Expand all]` / `[Collapse all]` (`E` / `Z`, moves below breadcrumb under 46 cols), `workspace / …` clickable breadcrumb, `Changed (n)` and `Workspace (n)` collapsible tree (`←`/`→`/`Enter`).
- File viewer tab: toolbar `[← Tree] [Copy path] [Open] [View diff]` (if changed) `[+ Chat]`, line count metadata (`NL` / `NL · truncated` / `binary` / `error`), 512 KB text cap, media/binary card with `[Open externally]`, keys `j`/`k`/`g`/`G`/`y`/`c`.
- Diff surface:
  - Zero changed files renders `⎇ detached` (or branch) and `No changed files` with no toolbar.
  - With changed files: Row 1 file selector + `[Copy path] [Open file] [open modal]` (when width allows); Row 2 toolbar `[unified|split] [wrap] [ignore-ws] [hide-tests] [collapse-all]/[expand-all] [↑ Hunk] [↓ Hunk]` (trailing buttons drop when narrow).
  - Keys: `v` layout, `w` grapheme/CJK wrap, `i` ignore-ws, `t` hide-tests, `c` collapse-all, `f` selector, `m` modal, `n`/`p` hunks, `y` copy hunk. Split layout requires >= 100 diff viewport columns (`diffView.ts`).
- Other surfaces: `Turns` (`[Copy summary] [Inspect diff]`), `Pull Requests` (`Summary`, `Checks (n)`, `Timeline`, `Files (n)`, `[Open URL] [Copy URL] [View Diff]`), `Issues` (`[Open URL] [Copy ref] [Insert in chat]`, `Comments (n)`), `Side Chat` (`Thread · …`, `[Open in main view]`).
- Per-thread store key (`${environmentId ?? "local"}:${activeThreadId ?? "workspace"}`): switching threads resets menus, filter, collapsed dirs, scroll offsets, and file viewer while preserving sticky diff toggles (`diffWordWrap`, `diffIgnoreWhitespace`, `diffHideTests`, `selectedFilePath`).

## How to get to it (user POV)

Press `Ctrl+D` or click `[Panel ▸]` in the top bar to open the right panel. Click `[+]` or press `+` to add surfaces, click `[dock]` or press `Ctrl+Alt+E` to cycle dock presentation (`[dock]` -> `[sheet]` -> `[max]`), right-click a tab (or focus the tab bar and press `m`) for tab operations, and press `Ctrl+D`, `Ctrl+W`, or click `[×]` to close the panel.

## Driving it with verify-tui-pty.py

Offline mode proves full right-panel chrome (`local:workspace`), Add Surface menu hints/disabled states, dock mode cycling via the `[dock]` / `[sheet]` / `[max]` button (`col 112, row 3` at 120×32), `Ctrl+W` close, and tab windowing at 120 cols:

```json
[
  {"type":"wait_text","contains":"Ask anything...","timeout_ms":5000},
  {"type":"key","name":"ctrl+d"},
  {"type":"wait_text","contains":"No changed files","timeout_ms":2500},
  {"type":"snapshot","name":"right-panel-open-120"},
  {"type":"click","col":112,"row":3,"button":0},
  {"type":"wait_text","contains":"[sheet]","timeout_ms":2000},
  {"type":"snapshot","name":"right-panel-sheet"},
  {"type":"click","col":103,"row":3,"button":0},
  {"type":"wait_text","contains":"[max]","timeout_ms":2000},
  {"type":"snapshot","name":"right-panel-max"},
  {"type":"key","name":"ctrl+w"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"right-panel-closed"}
]
```

At 200×50 offline you can also verify unclipped `Diff (0) Files (0) Turns (0) [+] [dock] [×]`, press `+` to inspect Add Surface hints (`no PRs`, `no issues`, `no thread`, `no runs`), add `Terminal`, verify `Terminal ×`, press `x` to close it, and `ctrl+shift+t` to reopen it.

Connected mode with workspace changes is required to verify Files filtering (`/`), `E`/`Z` expand/collapse, opening a file tab (`[← Tree] [Copy path] [Open] [+ Chat]`), Diff toolbar toggles (switch to `[max]` so all toolbar buttons fit), and PR/Issue/Side Chat/Turns bodies.

## Gotchas

- There is no `Workspace` tab; `Workspace (n)` is a collapsible section header inside `Files`, and the third built-in tab is `Turns (n)`.
- At 120 terminal columns the docked side pane is ~38 columns wide, so the default `Diff (0) Files (0) Turns (0)` strip already windows with `›`, and Diff toolbar buttons beyond `[ignore-ws]` require wider panes (`[hide-tests]` ~54 cols; `[collapse-all]` and `[↑ Hunk]`/`[↓ Hunk]` ~81 cols, i.e. `[sheet]` or `[max]`).
- Split diff falls back to unified when the diff viewport is under 100 columns.
- `[open modal]` and the Diff toolbar only appear when at least one changed file exists; `Diff (0)` with `No changed files` is valid user data, not an error.
- Offline mode (`createLocalTuiStore`) does not wire global `toggleRightPanelDockMode` (`Ctrl+Alt+E`) or `reopenRightPanelTab` (`Ctrl+Shift+T`) actions on the store; click `[dock]`/`[sheet]`/`[max]` on the tab bar to cycle dock mode offline, and use live mode to test the global `Ctrl+Alt+E` / `Ctrl+Shift+T` shortcuts.
- Offline mode verifies right-panel chrome, dock cycling, Add menu hints, and tab management, but cannot prove real workspace files, diffs, PRs, issues, or workflows.
