# Sidebar inbox and settled threads

## Sub-features

- Sidebar visibility toggling with Ctrl+B and the command palette.
- Views for Threads, PRs, Issues, and Usage in the sidebar header.
- Thread filtering through the `/ Filter…` row.
- Inbox sections such as Pinned, Active, Working, Snoozed, and Settled when the upstream projection has data.
- Project grouping and boring project mode.
- Status glyphs and unread counts. Settled threads can appear under a settled or older-settled shelf.
- Keyboard and click selection of projects and threads.

## How to get to it (user POV)

Launch `t3.tui` connected to the local server. The sidebar is visible by default on the left. Press Ctrl+B to hide it and Ctrl+B again to show it. Use the keyboard or mouse to move through projects and threads. Open the command palette with Ctrl+K and choose sidebar commands when validating command-driven access.

## Driving it with verify-tui-pty.py

Use live mode because offline mode normally shows `(no projects loaded)`.

```json
[
  {"type":"wait_text","contains":"Projects & Threads","timeout_ms":7000},
  {"type":"snapshot","name":"sidebar-live"},
  {"type":"key","name":"ctrl+b"},
  {"type":"wait","ms":300},
  {"type":"snapshot","name":"sidebar-hidden"},
  {"type":"key","name":"ctrl+b"},
  {"type":"wait_text","contains":"Projects & Threads","timeout_ms":2000},
  {"type":"snapshot","name":"sidebar-shown"}
]
```

Run it with a scenario file:

```sh
python3 scripts/verify-tui-pty.py --cols 120 --rows 32 \
  --evidence-dir /tmp/verify-t3-sidebar \
  --scenario /tmp/sidebar-scenario.json
```

For settled-thread proof, first inspect the live screen and choose a visible settled row or section. Then add a click or key path for that exact row. Do not hard-code row coordinates without a fresh boot snapshot because thread ordering is user data.

## Gotchas

- Offline mode is not enough for inbox, project, or settled-state verification.
- The contents and ordering of sections depend on the user's live T3 data.
- Settling, pinning, snoozing, archiving, or deleting a thread mutates server state. Do not drive those actions unless the task explicitly asks and the target thread is disposable.
- Narrow terminals collapse labels. Use at least 120 columns when comparing section names.
- Server-remapped keybindings can replace local defaults. If Ctrl+B does not toggle, use the palette command `Hide sidebar` or `Show sidebar` and record that remap in the evidence.
