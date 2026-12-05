# Settings, theme, diagnostics, and usage

## Sub-features

- Settings modal tabs: Connection, Models, Display, Keybindings, Projects, and Diagnostics.
- Display controls for tool-call visibility, timestamps, send shortcuts, theme polarity, diff layout, and confirmations.
- Model provider visibility, auth, health, custom models, and provider enablement.
- Keybinding inspection and server-merged bindings.
- Diagnostics with FFI backend status and the active TUI config directory.
- Usage dashboard with environment-dependent usage summaries and refresh behavior.
- Light, dark, and system theme adaptation to terminal background probes.

## How to get to it (user POV)

Press Ctrl+K, type `Open settings`, and press Enter. Move through the settings tabs. The Usage surface is reached from the sidebar header or relevant palette and keybinding commands when connected. Close settings with Escape.

## Driving it with verify-tui-pty.py

Offline mode can prove that settings opens and renders its tab structure:

```json
[
  {"type":"wait_text","contains":"t3.tui","timeout_ms":5000},
  {"type":"key","name":"ctrl+k"},
  {"type":"wait_text","contains":"Command Palette","timeout_ms":2000},
  {"type":"type","text":"Open settings"},
  {"type":"wait","ms":250},
  {"type":"key","name":"enter"},
  {"type":"wait_text","contains":"Connection","timeout_ms":2000},
  {"type":"snapshot","name":"settings-open"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"settings-closed"}
]
```

Connected usage verification should first select the Usage view through visible UI state, then capture before and after refresh. Do not assume a particular quota or cost value. Assert labels and state transitions rather than exact numbers.

## Gotchas

- Usage is connection-dependent. Offline or disconnected mode can show an environment error or empty state, which is not proof of the live usage dashboard.
- Changing settings writes TUI client settings. Use `--config-dir` pointed at scratch state when testing mutations.
- Theme can follow the terminal's light or dark background probe. The PTY driver is not a full terminal emulator and does not answer every terminal query, so visual theme proof should focus on stable setting labels and rendered state rather than exact colors.
- Diagnostics may reveal filesystem paths. That is acceptable in local evidence, but do not include secrets or token contents.
- The doctor currently skips parity when `scripts/check-test-parity.ts` is absent. Diagnostics verification is not a substitute for test-parity verification.
