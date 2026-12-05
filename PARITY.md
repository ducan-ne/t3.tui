# T3 Code behavior parity matrix

This matrix maps behavior covered by T3 Code Desktop/Web tests in `t3/apps/web/src/components/` to the integrated terminal implementation in `tui/src/` and the headless E2E parity suite in `tui/test/parity/`.

The parity suite mounts the real four-track integration surface: `renderT3App` + `createIntegratedRenderOptions` + `createGlobalKeyHandler` from `tui/src/app.ts`, driven through `vercel-labs/tui`'s `createTestApp`. The reusable stateful fixture harness is `tui/test/parity/harness.ts`; it includes multiple projects, all six thread statuses, streaming markdown/code, tool cards, pending prompts, realistic multi-file unified patches, models, and settings.

## Verification status

Last verified on 2026-12-05:

```bash
bun run typecheck
bun test tui/test/parity
```

Result: typecheck clean; **43 passing active E2E tests, 5 skipped bug/parity repros, 0 failures** (245 assertions).

## Behavior matrix

| T3 Code Desktop/Web behavior and reference suite | `t3.tui` implementation | Parity coverage | Status |
| --- | --- | --- | --- |
| Sidebar project folders and ordered thread grouping (`Sidebar.logic.test.ts`, `groupSidebarThreadsByProject`) | `tui/src/ui/sidebar.ts` flattens project rows followed by their threads | `sidebar.parity.test.ts` verifies project grouping, row order, counts, and project/thread hierarchy | Verified |
| Thread activity indicators (`Sidebar.logic.test.ts`, `ThreadStatusIndicators.test.ts`) | `statusGlyph` in `tui/src/ui/theme.ts`; rows in `sidebar.ts` | Same test verifies terminal glyphs for `idle`, `working`, `waiting_approval`, `waiting_input`, `error`, and `settled` | Verified; pills are represented as terminal glyphs |
| Sidebar mouse selection | `SidebarList` item press handling in `sidebar.ts` | Mouse-click test switches project/thread and focuses the sidebar list | Verified |
| Sidebar keyboard navigation and Enter selection | `createListNavigation` + typeahead in `sidebar.ts` | Keyboard test navigates rows and selects with Enter | Verified |
| Sidebar `/` filter, match highlighting, Enter chooses first match | `Input` + `createFilter` + `drawMatches` in `sidebar.ts` | Filter test checks focus, narrowed rows, bold match highlight, first-result selection, and focus return | Verified for contiguous substring filtering; web fuzzy ranking is broader (see adaptations) |
| New thread affordance (`n` and Ctrl+N) | `n` in `sidebar.ts`; Ctrl+N in `createGlobalKeyHandler` | Test covers both sidebar `n` and global Ctrl+N from composer focus | Verified; Ctrl+N remains list-navigation when the sidebar list itself is focused |
| Narrow terminal sidebar behavior and Ctrl+B | `resolveAppLayout` overlay mode in `tui/src/ui/layout.ts`; Ctrl+B global shortcut | Responsive test resizes below the breakpoint and toggles visibility with Ctrl+B | Verified; terminal adaptation uses an overlay rather than web/desktop panel collapse animation |
| Command palette open, query, action list, Esc close (`CommandPalette.logic.test.ts`) | `renderCommandPalette` in `tui/src/ui/modals.ts`; Ctrl+K in `createGlobalKeyHandler` | Palette test verifies Ctrl+K open, command/project/thread rows, Esc close, and composer focus fallback | Verified for open/Esc close; Ctrl+K close has a skipped bug repro |
| Command palette fuzzy filtering and execution | `filterRecords` in `modals.ts` | Tests execute sidebar toggle, diff toggle, settings, reconnect, project switch, and thread switch | Verified for contiguous substring filtering; full ranked fuzzy parity is a gap |
| Open settings from palette | `command:settings` action | Palette test opens Settings without transiently closing to `none` | Verified |
| Open connection dialog from palette | No dedicated action in `buildCommandPaletteActions` | Skipped repro in `commandPalette.parity.test.ts` | **Gap/bug** |
| Composer submit and optimistic user message (`ChatView.logic.test.ts`, `composerSubmission.test.ts`) | `T3Composer` wiring in `createIntegratedRenderOptions`; harness mirrors dispatch append/clear | Submit test checks Enter dispatch, draft clearing, and transcript append | Verified at UI-action level; provider input-size validation is outside the current TUI state model |
| Multiline composer growth and Shift+Enter | `T3Composer` newline handling + dynamic `composerRows` in `app.ts` | Test checks Shift+Enter newline, adjacent visible rows, and multiline Enter submission | Verified |
| Composer undo/redo (`composer-undo-grouping` blueprint) | `ComposerUndoHistory` inside `T3Composer` | Ctrl+Z / Ctrl+Shift+Z test | Verified for same-thread interactive editing |
| Per-thread composer drafts (`resolveThreadSwitchTimeline` / draft preservation behavior) | `ComposerDraftStore` + integrated thread-key restore in `app.ts` | Test types distinct drafts, switches away/back with mouse, and verifies restoration | Text preservation verified; cursor/selection/undo persistence has a skipped bug repro |
| Slash autocomplete `/set` + Tab + Enter | `buildComposerSuggestions` + `T3Composer` autocomplete trap | Autocomplete test completes `/settings ` and opens Settings | Verified |
| `@file` autocomplete | Current implementation completes paths from `diffFiles` | Test completes `@src/example.ts ` and submits it in a message | Verified for the TUI's current diff-file-backed source; workspace-wide file search parity is not yet present |
| `#thread` autocomplete | Threads from sidebar state are offered as references | Test completes `#thread-approval ` | Verified |
| Exact local slash commands | `tryHandleLocalSlashCommand` in `app.ts` | `/diff`, `/settings`, `/sidebar`, `/model gpt-5.3`, and `/clear` test; `/connect` completion workaround test | Mostly verified; direct single-Enter `/connect` has a skipped bug repro |
| Streaming assistant markdown and fenced code (`MessagesTimeline.logic.test.ts`) | `createHighlightedMarkdown` integration and transcript renderer | Test verifies streaming label/cursor, markdown, code lines, and final stream update | Verified |
| Tool card expand/collapse by mouse and keyboard | `ToolCards` primitive in `threadView.ts` | Tests click a card, use Tab focus + Enter, and verify detail visibility | Verified |
| Copy tool output and latest assistant reply | `c` tool copy and `[copy]` action in `threadView.ts` | Tests clipboard contents for selected tool detail and latest markdown reply | Verified |
| Pending approval prompt | `ApprovalPrompt` in `tui/src/ui/prompts.ts` | Tests number hotkeys, arrow navigation, and Enter | Verified |
| Pending user-input choices and freeform answers | `renderUserInputPrompt` in `prompts.ts` | Tests number hotkey, arrow + Enter, and freeform text submission | Verified for single-select/freeform; multi-select is implemented but not yet parity-covered |
| Settings dialog navigation | `renderSettingsDialog` tabs in `modals.ts`; Ctrl+, global shortcut; `/settings` command | Tests Ctrl+, and `/settings` entry points plus Connection/Models/Display/Keybindings navigation | Verified |
| Model selection (`ProviderModelPicker.logic.test.ts` behavioral equivalent) | Models tab list | Test moves to `claude-sonnet-4.5` and verifies state/action | Verified at settings-model level; provider-instance locking/catalog parity is outside the current TUI model |
| Diff layout preference in Settings | Display tab list | Test toggles unified → split | Verified |
| Reconnect from Settings and Connect dialog | Connection actions in `modals.ts` | Tests settings reconnect and connect dialog error/reconnect | Verified |
| Diff drawer opening | Ctrl+D global shortcut and `/diff` command; `DiffView` integration in `app.ts` | Test opens via both entry points | Verified |
| Diff rendering with gutters and intraline emphasis | Track 3 `DiffView` and parser/highlighter | Test checks file header, hunk header, line-number gutters, and exact emphasis background cells | Verified |
| Multi-file switching | `[`/`]` in `DiffView` | Integrated drawer test switches `src/example.ts` ↔ `lib/answer.py` | Verified |
| Hunk navigation | `n`/`p` in `DiffView` | Integrated drawer test jumps across three hunks and back | Verified |
| Copy current hunk | `y` in `DiffView` | Clipboard test includes hunk header and deletion/addition lines | Verified |
| Unified ↔ split layout and narrow fallback | `DiffView.effectiveLayout` | Wide modal test verifies split, narrow automatic unified fallback, and resize recovery | Verified in modal; drawer split has a skipped bug repro |
| Targeted diff modal | `modal: { kind: "diff", filePath }` | Test opens `lib/answer.py`, verifies selected file, and closes with Esc | Verified |

## Intentional terminal adaptations

- Rich web status pills, hover states, drag-and-drop, animations, and dense visual cards are represented by glyphs, focus inversion, flat terminal rows, and keyboard-first interactions.
- The sidebar becomes an overlay below 70 columns instead of using web panel collapse animation; Ctrl+B remains the explicit hide/show control.
- The diff drawer becomes an overlay below the three-pane breakpoint; split diff is reserved for sufficiently wide content, with unified fallback.
- `Enter` submits the composer and `Shift+Enter` inserts a newline by default. The integrated renderer accepts `submitShortcut: "mod+enter"` for terminal users who prefer the reverse.
- Palette and sidebar filtering currently use contiguous substring matching plus match highlighting. They do not yet use T3 Code's ranked/fuzzy `paletteSearch` scoring.
- `@` completion currently uses known changed-file paths rather than a live workspace file-search service.

## Resolved parity bugs (fixed & verified green)

All 5 bugs discovered during Track 6 have been fixed in `tui/src/**` and their repro tests unskipped and verified passing (`49/49` parity tests):

| Area | Fix applied | Status |
| --- | --- | --- |
| Missing palette Connect command | Added dedicated `Open connect` action in `tui/src/ui/modals.ts` (`buildCommandPaletteActions`) | Fixed & tested |
| Ctrl+K cannot close palette | Added `ModalShortcutTrap` in `tui/src/ui/modals.ts` for `Ctrl+K` / `Esc` (and `Ctrl+,` / `Esc` in Settings) | Fixed & tested |
| Exact `/connect` needs two Enters | Exact local slash command suppression now matches against `LOCAL_SLASH_COMMANDS` directly in `tui/src/app.ts` | Fixed & tested |
| ComposerDraftStore persistence was text-only | Wired `draftStore.editCurrent(...)` with edit cause metadata in `tui/src/app.ts` so cursor & undo stacks persist per thread | Fixed & tested |
| Split mode impossible inside drawer | Wide diff drawer expands up to 110 cols in split mode (`tui/src/ui/layout.ts`) while leaving room for sidebar + thread | Fixed & tested |
| Floating modal overlays | Removed full-screen `modalScrim` erase in `tui/src/ui/modals.ts` so Command Palette & dialogs float over visible sidebar + thread | Fixed & tested |

## Not yet covered by this E2E suite

The following web behaviors have no meaningful current terminal state surface or require live services beyond the headless harness: provider-instance locking and catalogs, workspace-wide file search, drag-and-drop sidebar ordering, pinned/project-scope grouping, PR correlation, timeline turn folding/minimap, attachments/citations/terminal-context pills, provider input-size validation, multi-select pending input, and live server-backed thread creation/dispatch. They should be added here only after the corresponding TUI state/actions exist; they should not be simulated as already-working behavior.

## Wave 2 integration parity

The Wave 2 shell now exercises all eight verticals through the same `renderT3App` + `createIntegratedRenderOptions` + `createGlobalKeyHandler` path used by the executable:

1. Shell/thread interaction parity, including mouse and keyboard navigation.
2. Rust `pulldown-cmark` markdown (`t3_md_render_json`) with `rune-kit` streaming stabilization and `rune-highlights` code tokens, plus a TypeScript fallback.
3. In-thread find and approval/user-input prompts, including multi-select.
4. Composer drafts, autocomplete, undo/redo, and controlled input behavior.
5. Composer controls bar, prompt history, and stash/pop workflow.
6. Adaptive right-panel Diff/Files/Turns tabs with direct modal diff behavior preserved.
7. `libghostty-vt` terminal drawer with `[+]`, per-tab close, clear, input echo/forwarding, resize propagation, and ANSI fallback.
8. PRs, Issues, Usage, Workflows, and Threads workspace views.

`PaneSplitter` parity includes mouse drag capture and keyboard resizing: `Alt+Left`/`Alt+Right` for the sidebar and `Alt+Shift+Left`/`Alt+Shift+Right` for the diff drawer. `tui/test/wave2Integration.test.ts` is the end-to-end integrated regression suite for these guarantees.

