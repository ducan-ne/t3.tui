# Command palette and modals

## Sub-features

- `Ctrl+K` opens and closes the floating `Command Palette` modal with a `❯` filter input (`Type a command, project, or thread…`) and ranked fuzzy search over commands, projects, and threads.
- Navigation in palette: `Up`/`Down`, `Ctrl+N`/`Ctrl+P`, `PageUp`/`PageDown`, `Home`/`End`, `Enter` executes, `Escape` or `Ctrl+K` dismisses.
- Palette commands include `Open settings`, `Open connect`, `Hide/Show sidebar`, `Hide/Show diff drawer`, `Use split/unified diff layout`, `Reconnect to T3 server`, `Quit t3.tui`, `Toggle terminal drawer`, `Stop active run` (when active), `New thread in active project`, `Add project`, `Search threads`, `Switch mode: Plan/Default`, active-thread actions (`Snooze`, `Pin/Unpin`, `Settle/Unsettle`, `Archive/Unarchive`), and workspace view switching (`Threads`, `Pull Requests`, `Issues`, `Usage`, `Workflows`).
- `Add project` modal (`ui/addProjectDialog.ts`): opened from sidebar `[+ Add project]`, `ProjectScopePopover` pinned `[+ Add project]`, palette `Add project`, or pressing `Enter` in `New thread` when zero projects exist. Shows `❯ ~/` path input, `Creates folder if missing · Tab complete · Esc close`, `[Add project]` submit button, `[Local folder]`/`[New project]` mode tabs when `addProjectBaseDirectory` is configured by the server, and offline states (`Folder browsing unavailable offline` and submit error `Connect to a T3 server to add a project.`).
- `New thread` dialog (`Ctrl+N` when an active project exists, or clicking the sidebar `[]`/`[+]` button / pressing `n` in the sidebar, `ui/newThreadDialog.ts`): project picker when connected; pressing `Enter` creates and focuses an immediate Draft Thread (`t3-composer/field`). When opened with zero projects (via sidebar `[]`/`[+]`), pressing `Enter` routes to `Add project`. (`Ctrl+N` itself is a no-op when `activeProjectId` is null.)
- Other floating modal surfaces: two-pane `Settings` (`Ctrl+,`, 13 categories in `Preferences` / `Workspace` / `System`), `Connect` status modal, `Thread search` (`ui/threadSearch.ts`), `Snooze` preset/custom modal (`ui/snoozeMenu.ts`), and confirmation dialogs.
- Backdrop immunity (`ui/overlayBackdrop.ts`): modals render over solid elevated surfaces (`styles.surfaces.modal`) and dismiss on outside click (`!pointInsideRect`) while protecting inside clicks and trapping keys.

## How to get to it (user POV)

Launch the app and press `Ctrl+K`. Type part of a command (for example `Open settings` or `Add project`), use arrows if needed, and press `Enter`. Press `Escape` to dismiss the top modal without executing it.

## Driving it with verify-tui-pty.py

Deterministic offline scenario covering palette filtering, opening the two-pane Settings modal, and opening the `Add project` modal:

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
  {"type":"key","name":"enter"},
  {"type":"wait_text","contains":"Settings / General","timeout_ms":2500},
  {"type":"snapshot","name":"settings-from-palette"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":250},
  {"type":"key","name":"ctrl+k"},
  {"type":"wait_text","contains":"Command Palette","timeout_ms":2000},
  {"type":"type","text":"Add project"},
  {"type":"wait","ms":250},
  {"type":"key","name":"enter"},
  {"type":"wait_text","contains":"Folder browsing unavailable offline","timeout_ms":2000},
  {"type":"snapshot","name":"add-project-offline"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"modals-closed"}
]
```

Expected proof:

- `settings-from-palette.plain.txt` displays the two-pane Settings modal (`Settings / General`, sidebar groups `Preferences`, `Workspace`, `System`, and footer `Esc close`) rather than the retired single-row tabs (`Connection`, `Models`, `Display`).
- `add-project-offline.plain.txt` displays `Add project`, `❯ ~/`, `Folder browsing unavailable offline`, and `[Add project]`.

## Gotchas

- Palette entries depend on live state (`Show sidebar` vs `Hide sidebar`, `Stop active run`, `New thread in active project`, `Switch mode: Plan` vs `Default`).
- Wait briefly or assert filtered text before pressing `Enter` so rapid typing does not activate a different highlighted row.
- `Escape` unwinds nested modal state one layer at a time (for example, Settings search clears on first `Escape` and closes the modal on second `Escape`).
- `[Local folder]` / `[New project]` tabs inside `Add project` only render when the connected server configures `addProjectBaseDirectory`; do not expect those tabs offline.
- Do not select destructive or mutating commands (`Quit`, `Settle`, `Delete`, `Archive`, `Stop active run`) unless that action is the explicit goal of the run.
