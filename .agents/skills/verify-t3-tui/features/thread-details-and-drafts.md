# Thread details, draft threads, and add project

## Sub-features

- **Thread Details surface (`ui/threadDetails/panel.ts`, `projection.ts`)**:
  - Toggled via `Ctrl+I` (`key.ctrl && i` via CSI-u `\x1b[105;5u`, not Tab `0x09`) or TopBar `[Details ▾]`.
  - Responsive presentation (matches T3 Code Web's static `ThreadDetailsCard`, NOT a full-height layout panel):
    - **Static content-sized top-right floating card** on wide layouts: height shrink-wraps to `Math.min(maxCardRows, Math.max(3, contentRows + 2))`, pinned top-right below the Thread Find bar (`y = inner.y + topInset`), while the centered chat/composer lane (`maxChatColumns = 108`) stays full-width below it and only nudges left horizontally when colliding with the card.
    - **Trapped narrow popover** on narrower viewports; `Escape` closes the popover (static inline card stays open until toggled with `Ctrl+I`).
  - Customize menu: right-click inside Thread Details (`button: 2`) or press `m` while focused to open `Show in thread details`, toggling visibility of individual blocks and resetting defaults.
  - Block reordering: press `[` or `]` while focused on a block in Thread Details to move it earlier/later.
  - Persistence: saves `threadDetailsItems` into `T3_TUI_CONFIG_DIR/client-settings.json` using atomic key replacement (`ATOMIC_REPLACE_KEYS = {"threadDetailsItems"}` in `platform/clientSettings.ts`) so disabled/reordered keys do not merge back stale defaults.
  - Inline data fetches & actions: shows thread metadata, context/token meters, task progress, pull requests, issues, and diff stats; activating PR, issue, or diff rows opens the matching surface in the Right Panel (`openRightPanelSurface`).
- **Draft Thread Hero (`state/draftThreads.ts`, `ui/threadView.ts`)**:
  - `Ctrl+N` / `[+]` opens the clean `"New thread in…"` project picker whenever multiple projects exist (going direct only for a single project, single-project scope, or `Shift` / `Ctrl+Shift+N`).
  - Selecting a project opens an immediate Draft Thread focused in `t3-composer/field` (`draft:<draftId>`).
  - Empty draft canvas renders the interactive Draft Hero: `What should we build in [<project> ▾]?` where clicking the project pill opens `"Switch project"` (`retargetDraftId`) to retarget the draft in-place; with zero projects it renders `What should we work on?`, `Add a project to start your first thread.`, and clickable `[+ Add project]`.
  - Pressing `Enter` on an empty draft is a safe no-op; attachments and context chips carry into the first submitted turn.
- **Add Project routing (`ui/addProjectDialog.ts`)**:
  - Reachable from sidebar empty state `[+ Add project]`, `ProjectScopePopover` pinned `[+ Add project]`, palette `Add project`, or pressing `Enter` in `New thread` when zero projects exist.
  - Shows `❯ ~/` path input, `Creates folder if missing · Tab complete · Esc close`, `[Add project]` button, and `[Local folder]` / `[New project]` mode tabs when the server configures `addProjectBaseDirectory`.

## How to get to it (user POV)

Open a thread in connected mode and press `Ctrl+I` to toggle Thread Details. On a wide terminal (140+ columns with sidebar visible, or with sidebar hidden), Thread Details docks inline on the right edge of the thread canvas; on a narrower terminal it opens as a floating popover. Focus Thread Details and press `m` (or right-click it) to customize visible sections, or press `[` / `]` to reorder blocks. Press `Ctrl+N` and `Enter` on a project to open a Draft Thread focused directly in the composer.

## Driving it with verify-tui-pty.py

Offline mode can verify `Ctrl+N` (`New thread in…` -> `Enter` routes cleanly to `Add project` with zero projects), plus safe no-op handling of `Ctrl+I` when no thread is selected:

```json
[
  {"type":"wait_text","contains":"[+ Add project]","timeout_ms":5000},
  {"type":"key","name":"ctrl+n"},
  {"type":"wait_text","contains":"New thread in","timeout_ms":2000},
  {"type":"snapshot","name":"new-thread-offline"},
  {"type":"key","name":"enter"},
  {"type":"wait_text","contains":"Folder browsing unavailable offline","timeout_ms":2000},
  {"type":"snapshot","name":"add-project-from-new-thread"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":200},
  {"type":"key","name":"ctrl+i"},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"after-ctrl-i-offline"}
]
```

Connected mode recipe (use a scratch `--config-dir` when testing customize/reorder persistence so `~/.t3/tui/client-settings.json` is untouched):

```json
[
  {"type":"wait_text","contains":"Search","timeout_ms":7000},
  {"type":"key","name":"down"},
  {"type":"key","name":"enter"},
  {"type":"wait","ms":700},
  {"type":"key","name":"ctrl+i"},
  {"type":"wait","ms":300},
  {"type":"snapshot","name":"thread-details-inline-wide"},
  {"type":"resize","cols":100,"rows":30},
  {"type":"wait","ms":300},
  {"type":"snapshot","name":"thread-details-narrow-popover"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"thread-details-popover-closed"}
]
```

To verify the customize menu in connected mode, focus the Thread Details card and send `{"type":"key","bytes":"m"}` (or `{"type":"click","col":...,"row":...,"button":2}`), assert `Show in thread details`, toggle an item, and verify the scratch `client-settings.json` updated `threadDetailsItems` atomically.

## Gotchas

- `Ctrl+N` (`chat.new`) returns false when `state.activeProjectId` is null (offline / zero projects); use the sidebar `[]`/`[+]` button or `[+ Add project]` instead when no project is active.
- Do not `wait_text` for `"Add project"` alone when the sidebar already displays `[+ Add project]`; wait for `"Folder browsing unavailable offline"` (offline) or `"Creates folder if missing"` to prove the modal actually opened.
- Use the driver's named `ctrl+i` (`\x1b[105;5u`), not raw `\t` (`0x09`); raw `0x09` is parsed as `tab`.
- Inline Thread Details requires at least `54 + cardWidth + 2` columns inside the thread container (roughly 140+ total terminal columns when the sidebar is open, or 110+ with sidebar hidden). At 120 columns with the sidebar open, Thread Details falls back to a narrow popover.
- Thread Details requires an active thread (or draft); offline mode without an active thread has no details model to render.
- Always pass `--config-dir` to scratch storage when testing customize toggles or `[` / `]` reordering so real user settings are untouched.
- Do not submit a real folder path in `Add project` or send non-empty text in a Draft Thread during passive verification because both mutate live server state.
