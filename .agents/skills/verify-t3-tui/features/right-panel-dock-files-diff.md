# Right panel, dock, files, and diff

## Sub-features

- Ctrl+D opens or closes the right panel.
- Diff, Files, and workspace or checkpoint-style surfaces with counts.
- Dynamic file, terminal, pull request, issue, thread, and workflow-run tabs.
- Inline, sheet, and maximized dock presentation modes.
- Number-key tab selection, `[` and `]` cycling, `/` file filtering, Enter or click opening a file, and close or reopen tab behavior.
- Unified and split diff layout commands.
- Per-thread right-panel state retention.

## How to get to it (user POV)

Open a thread with a workspace in connected mode and press Ctrl+D. Use number keys or bracket keys to move across panel tabs. Use the visible dock controls or panel commands to cycle inline, sheet, and maximized modes. Open a file row to inspect syntax-highlighted file content.

## Driving it with verify-tui-pty.py

Use connected mode for meaningful files and diffs. A smoke-shaped scenario is:

```json
[
  {"type":"wait_text","contains":"Projects & Threads","timeout_ms":7000},
  {"type":"snapshot","name":"before-right-panel"},
  {"type":"key","name":"ctrl+d"},
  {"type":"wait","ms":500},
  {"type":"snapshot","name":"right-panel-open"},
  {"type":"key","name":"ctrl+d"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"right-panel-closed"}
]
```

When the panel is open, inspect `right-panel-open.plain.txt` for labels such as `Diff`, `Files`, `Workspace`, `[dock]`, `[sheet]`, `[max]`, or `[open modal]`. Then choose number keys, bracket keys, or click coordinates based on the actual visible layout. For a file surface, proof should include both the file list row and the opened file contents.

## Gotchas

- Offline mode has no real workspace or thread, so it cannot prove file and diff behavior.
- An empty diff is valid user data. Do not treat `Diff (0)` alone as a failure; verify that the panel renders and state toggles correctly.
- File contents are workspace-dependent and capped by the app. Do not assert exact source text unless the target workspace is controlled.
- Dynamic tabs appear only when the underlying workspace projection has pull requests, issues, terminals, workflow runs, or related threads.
- Dock mode labels can be hidden or truncated in narrow widths. Use 120 columns or more.
