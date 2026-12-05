# Command palette and modals

## Sub-features

- Ctrl+K opens and closes the command palette.
- Typeahead filtering over commands, projects, and threads.
- Enter executes the highlighted command.
- Escape closes the active modal before other global handling.
- Settings, connection status, thread search, new-thread, snooze, and confirmation dialogs use floating modal surfaces.
- Palette commands expose sidebar, diff drawer, terminal drawer, reconnect, stop, search, view switching, and quit actions.

## How to get to it (user POV)

Launch the app and press Ctrl+K. Type part of a command, move with the arrow keys if needed, and press Enter. Press Escape to dismiss a modal without executing it. Settings can be reached from the palette command `Open settings`.

## Driving it with verify-tui-pty.py

This offline scenario is deterministic and is a good first feature proof:

```json
[
  {"type":"wait_text","contains":"t3.tui","timeout_ms":5000},
  {"type":"snapshot","name":"before-palette"},
  {"type":"key","name":"ctrl+k"},
  {"type":"wait_text","contains":"Command Palette","timeout_ms":2000},
  {"type":"snapshot","name":"palette-open"},
  {"type":"type","text":"Open settings"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"palette-filtered"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"palette-closed"}
]
```

To execute rather than dismiss, replace the final Escape step with Enter and assert the target modal title. Settings should show tabs including Connection, Models, Display, Keybindings, Projects, and Diagnostics.

## Gotchas

- Palette entries depend on state. For example, the label changes between `Show sidebar` and `Hide sidebar`, and diff labels depend on the current layout.
- Typing a filter too quickly can make the highlighted command differ from the intended one. Use `wait_text` or a snapshot before Enter.
- A single Escape closes the top modal, not necessarily every nested surface.
- The new-thread dialog requires an active project in connected mode. Offline mode has no projects.
- Do not select destructive commands such as quit, settle, delete, or stop unless that mutation or exit is the explicit purpose of the run.
