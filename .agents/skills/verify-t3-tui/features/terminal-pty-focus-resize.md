# Terminal drawer, PTY, focus, mouse tracking, and resize

## Sub-features

- Opening and closing the bottom terminal drawer: `Ctrl+J` (`mod+j` via Kitty CSI-u `\x1b[106;5u`, or `ctrl+j`/`ctrl+newline` inside drawer), `/terminal` slash command, top-bar `[Term]`, footer `[Terminal]`, and drawer `[×]` button. Minimum height is 5 rows when `body.rows >= 10`.
- Focus coordinator (`createTerminalFocusCoordinator` in `terminal/drawer.ts`): opening captures `frame.focused` and focuses `t3-terminal-drawer/viewport`; closing with `Escape`, `Ctrl+J`, or `[×]` restores `previousFocusId ?? "t3-composer/field"`.
- Tabs and controls:
  - `Ctrl+Shift+T` or `[+]` creates a terminal tab.
  - **`Alt+1`..`Alt+9`** (not bare digit keys; bare digits forward to the PTY) or clicking a tab selects a tab.
  - Per-tab `x` closes one tab; drawer header `[×]` closes the whole drawer; `[clear]` clears viewport; `[Restart]` restarts when `canRestart === true`.
- Real VT encoding (`encodeKeyToVt`) forwards keystrokes to the active PTY in live mode; offline mode renders `[offline]` and `offline (no server): terminal sessions are unavailable.` without echoing keystrokes.
- Terminal wheel scrolling and viewport resize propagation (`TIOCSWINSZ` + `SIGWINCH`).
- Native backend label in the drawer header distinguishes `ghostty-vt` from fallback `vt`.
- Any-event mouse tracking (`anyEventMouse: true` -> `\x1b[?1003h` in `app.ts` / `liveTtyOutput.ts`) powering hover-only centered 5-row `┃` `PaneSplitter` (`ui/index.ts`) with zero redraws on idle pointer movement outside splitter handles.

## How to get to it (user POV)

Press `Ctrl+J` or click `[Term]` in the top bar. The terminal drawer opens at the bottom and takes focus. In live mode, type shell input directly, press `Ctrl+Shift+T` to open another tab, and press `Alt+1`..`Alt+9` to switch tabs. Press `Escape` or `Ctrl+J` (or click `[×]`) to close the drawer and return focus to where it was before opening. Hover the divider between panes to reveal the 5-row `┃` resize handle.

## Driving it with verify-tui-pty.py

This is the minimum deterministic offline smoke journey (covers boot, `PaneSplitter` hover/unhover, terminal drawer open, `ghostty-vt` native FFI proof, `TIOCSWINSZ` resize, `Escape` focus restore, ANSI telemetry, and clean Ctrl+C exit):

```json
[
  {"type":"wait_text","contains":"Ask anything...","timeout_ms":5000},
  {"type":"snapshot","name":"boot"},
  {"type":"hover","col":29,"row":16},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"splitter-hover"},
  {"type":"hover","col":60,"row":16},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"splitter-unhover"},
  {"type":"key","name":"ctrl+j"},
  {"type":"wait_text","contains":"offline (no server): terminal sessions are unavailable.","timeout_ms":2500},
  {"type":"snapshot","name":"terminal-open-120x32"},
  {"type":"resize","cols":72,"rows":26},
  {"type":"wait","ms":350},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":350},
  {"type":"snapshot","name":"terminal-closed-after-resize"},
  {"type":"key","name":"ctrl+c"},
  {"type":"wait_exit","timeout_ms":1500}
]
```

Expected proof:

- `splitter-hover.plain.txt` draws the 5-row `┃` handle at column 29; `splitter-unhover.plain.txt` clears it.
- `terminal-open-120x32.plain.txt` contains `offline (no server): terminal sessions are unavailable.`, `[clear]`, `[offline]`, `ghostty-vt`, `Esc/Ctrl+J close`, and `[×]`.
- `terminal-closed-after-resize.plain.txt` shows the composer (`Ask anything...`) restored at 72×26.
- `report.json` records `resize` with `tiocswinsz: true` and `sigwinch_sent: true`, `ansi_telemetry.mouse_1003h >= 1`, `exit_code: 130`, `stderr_bytes: 0`, and `verdict: "PASS"`.

## Gotchas

- Do not send raw LF (`\n`) for `Ctrl+J`; use the driver's named `ctrl+j` (`\x1b[106;5u`).
- Use `alt+1`..`alt+9` (`\x1b[49;3u`..`\x1b[57;3u`) to switch terminal tabs, never bare digits `1`..`9` (bare digits are forwarded as PTY input).
- Offline terminal input intentionally does not echo; that is expected offline behavior, not a broken PTY.
- `Escape` restores whichever widget held focus before the drawer opened (`previousFocusId ?? "t3-composer/field"`), not always unconditionally the composer if another pane was focused first.
- The compiled binary may defer repainting after `SIGWINCH` until the next input event even though `TIOCSWINSZ` and `SIGWINCH` were delivered; combine `report.json` resize metadata with the next rendered snapshot as proof.
- Live terminal sessions require a connected server; use non-mutating commands such as `pwd` or `printf` during passive verification.
