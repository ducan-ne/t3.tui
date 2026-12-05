# Terminal drawer, PTY, focus, and resize

## Sub-features

- Ctrl+J opens and closes the bottom terminal drawer.
- Escape closes the drawer and restores focus to the composer.
- Real terminal keyboard input is encoded and sent to the active PTY in live mode.
- Ctrl+Shift+T creates a terminal tab, digit keys select tabs, and close controls remove tabs.
- Terminal wheel scrolling and viewport resize propagation.
- Backend label distinguishes `ghostty-vt` from the fallback `vt` implementation.
- Offline mode creates an explicit unavailable-session surface instead of echoing keystrokes.

## How to get to it (user POV)

Press Ctrl+J. The terminal drawer opens at the bottom and takes focus. Type shell input when connected. Press Escape or Ctrl+J to close it and return to the composer. Resize the terminal window and expect the drawer and PTY dimensions to follow.

## Driving it with verify-tui-pty.py

This is the current deterministic offline smoke journey:

```json
[
  {"type":"wait_text","contains":"t3.tui","timeout_ms":5000},
  {"type":"snapshot","name":"boot"},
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

- `terminal-open-120x32.plain.txt` contains `offline (no server): terminal sessions are unavailable.`.
- The drawer header contains `ghostty-vt` when the native library loaded.
- `terminal-closed-after-resize.plain.txt` shows the composer row again.
- `report.json` records the resize action with `tiocswinsz: true` and `sigwinch_sent: true`.
- Ctrl+C exits the child with code 130, stderr is empty, and teardown reports the already exited child.

## Gotchas

- Do not send raw LF for Ctrl+J. The driver's named `ctrl+j` uses the enhanced keyboard sequence expected by the app.
- Offline terminal input intentionally does not echo. That is correct behavior, not a PTY failure.
- Live terminal sessions require a connected server. Do not type shell commands that mutate the user's workspace unless the task asks for that exact effect.
- The current compiled binary may not spontaneously repaint on resize until the next input even though the resize action was delivered. Bun source mode often repaints immediately. Use the resize action metadata plus the next rendered frame as proof, and note binary-specific behavior in the report.
- Terminal output depends on shell state in live mode. Prefer non-mutating input such as `printf` or `pwd` for verification.
