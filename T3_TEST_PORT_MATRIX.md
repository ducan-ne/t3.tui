# T3 test port matrix

## Scope and method

This audit covers 756 test files under `t3/apps/web`, 100 percent of the `*.test.*` and `*.spec.*` files found on disk. The machine-readable source of truth is `T3_TEST_PORT_MATRIX.json`.

Classifications are behavior-level, not filename-level. A file is `ported` only when the user behavior asserted by the web test is genuinely covered by TUI tests. A file is `partial` when at least one material behavior is covered but important assertions remain missing. Implementation reuse does not count as coverage. Tests in `t3/packages/client-runtime` were inspected for overlap, but no web test met the strict full-coverage bar for `client-runtime-covered`; several have overlapping client-runtime logic while retaining uncovered web-facing assertions, so they remain `partial` or `unported` in this TUI port matrix.

Portable parity uses only complete coverage:

`(ported + client-runtime-covered) / (total - non-applicable-web)`

Partial files do not count toward portable parity. This intentionally makes the metric strict.

## Verification summary

Exact output of `bun scripts/check-test-parity.ts`:

```text
total: 756
applicable portable: 610
ported: 1
partial: 217
unported: 392
client-runtime-covered: 0
non-applicable-web: 146
P0 remaining: 298
portable parity: 0.2% (1/610)
test parity check passed
```

The 217 partial files represent partial behavioral overlap for 35.6 percent of the 610 applicable portable files. They are not counted as fully ported.

## Classification breakdown

| Classification | Count | Share of all web tests |
|---|---:|---:|
| ported | 1 | 0.1% |
| partial | 217 | 28.7% |
| unported | 392 | 51.9% |
| client-runtime-covered | 0 | 0.0% |
| non-applicable-web | 146 | 19.3% |
| total | 756 | 100.0% |

## Area breakdown

| Area | Total | Applicable portable | Ported | Partial | Unported | Client runtime covered | Non applicable | Portable parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| auth-clerk | 4 | 0 | 0 | 0 | 0 | 0 | 4 | N/A |
| browser-only | 39 | 0 | 0 | 0 | 0 | 0 | 39 | N/A |
| chat | 123 | 116 | 0 | 54 | 62 | 0 | 7 | 0.0% |
| command-palette | 6 | 6 | 0 | 4 | 2 | 0 | 0 | 0.0% |
| composer | 67 | 66 | 0 | 36 | 30 | 0 | 1 | 0.0% |
| connection | 44 | 42 | 0 | 14 | 28 | 0 | 2 | 0.0% |
| device-3d | 14 | 0 | 0 | 0 | 0 | 0 | 14 | N/A |
| diff | 20 | 20 | 0 | 7 | 13 | 0 | 0 | 0.0% |
| electron-only | 17 | 0 | 0 | 0 | 0 | 0 | 17 | N/A |
| files | 47 | 31 | 0 | 13 | 18 | 0 | 16 | 0.0% |
| issue | 7 | 7 | 0 | 5 | 2 | 0 | 0 | 0.0% |
| other | 109 | 87 | 0 | 9 | 78 | 0 | 22 | 0.0% |
| pull-request | 43 | 43 | 0 | 8 | 35 | 0 | 0 | 0.0% |
| right-panel | 8 | 8 | 0 | 7 | 1 | 0 | 0 | 0.0% |
| settings | 78 | 76 | 0 | 5 | 71 | 0 | 2 | 0.0% |
| shortcuts | 19 | 19 | 0 | 10 | 9 | 0 | 0 | 0.0% |
| sidebar | 36 | 30 | 1 | 15 | 14 | 0 | 6 | 3.3% |
| speech | 12 | 0 | 0 | 0 | 0 | 0 | 12 | N/A |
| terminal | 21 | 20 | 0 | 14 | 6 | 0 | 1 | 0.0% |
| theme | 16 | 13 | 0 | 1 | 12 | 0 | 3 | 0.0% |
| usage | 17 | 17 | 0 | 8 | 9 | 0 | 0 | 0.0% |
| workflows | 9 | 9 | 0 | 7 | 2 | 0 | 0 | 0.0% |

## Priority breakdown

| Priority | Count | Partial | Unported | Non applicable |
|---|---:|---:|---:|---:|
| P0 | 299 | 144 | 154 | 0 |
| P1 | 219 | 64 | 155 | 0 |
| P2 | 92 | 9 | 83 | 0 |
| N/A | 146 | 0 | 0 | 146 |

## Why full portable parity is only 0.2 percent

The TUI has meaningful partial coverage, especially in composer logic, thread feed rendering, sidebar inbox behavior, right-panel surfaces, terminal control, settings persistence, and workspace projections. Exactly one web test file currently meets the strict full-coverage bar: `src/state/olderSettledShelf.browser.test.tsx`, whose single project-reorder page-retention behavior is covered by `tui/test/ui/sidebarOlderSettledParity.test.ts`. The other applicable files still have important unproven assertions.

Examples of the strict gaps:

- `src/composer-logic.test.ts` is partially covered, but live file matching, PR token boundaries, complex collapsed citation offsets, Unicode normalization, and subcommand lifecycle cases remain unproven.
- `src/keybindings.test.ts` is partially covered, but browser keyboard layouts, AltGr and non-Latin input, preview routing, browser-tab conflict handling, and additional focus rules remain unproven.
- Sidebar tests cover inbox partitioning and thread operations, but detailed ordering, pinned boundaries, scroll reveal, route history, row rendering behavior, and sheet interactions remain unproven.
- Terminal tests cover real RPC writes and no local echo, but most Ghostty web runtime, terminal-link, split-layout, focus, and persistent session assertions remain unproven.
- Right-panel tests cover integrated terminal, file, pull-request, issue, thread, and workflow surfaces, but not the detailed store migration, split terminal, browser reconciliation, and rich file review matrix.

## P0 unported and partial test port queue

There are 298 P0 files remaining: 154 unported and 144 partial. The waves below partition all 298 files exactly once.

| Wave | Files | Unported | Partial | Scope |
|---|---:|---:|---:|---|
| 1. Composer correctness | 66 | 30 | 36 | All portable composer tests: editor logic, mentions, citations, undo, drafts, history, stash, attachments, provider and model state, send and submission behavior |
| 2. Chat transcript and thread interaction core | 31 | 6 | 25 | P0 chat tests: ChatView, timeline rendering and scrolling, pending user input, queued runs, proposed plans, thread find, composer-facing thread behavior, worktree cards, and error banners |
| 3. Sidebar, thread operations, and command palette | 35 | 16 | 19 | Sidebar rows and ordering, thread actions, settle and snooze flows, boring grouping, settled paging, search, route behavior, and command palette navigation and ranking |
| 4. Right panel, diff, and files | 59 | 32 | 27 | Right-panel persistence and surfaces, diff parsing and review interactions, file explorer and preview behavior, file revision and save flows, project file picking, and workspace content search |
| 5. Terminal | 20 | 6 | 14 | Terminal input writer acknowledgements, links, Ghostty-compatible behavior, focus and reveal, close semantics, terminal session reconciliation, splits, and persistent terminal UI state |
| 6. Settings and keybindings | 57 | 43 | 14 | Core settings panels, project settings, connection settings, snooze presets, client settings, editor preferences, keybinding capture and resolution, shortcut routing, and resizing shortcuts |
| 7. Usage and theme | 30 | 21 | 9 | Usage dashboard data and preferences, usage access, provider charts and limits, theme palettes, theme backgrounds, theme import and editing, typography, and appearance behavior |

### Wave 1: composer correctness

Port these as the first wave because the composer is the highest-frequency user surface.

Concrete clusters:

1. Core parsing and editing: `src/composer-logic.test.ts`, `src/composer-editor-mentions.test.ts`, `src/composer-undo-grouping.test.ts`, rich text and code block helpers.
2. Durable composer state: `src/composerDraftStore.test.ts`, `src/promptStashStore.test.ts`, prompt history, stash restore, context undo, and thread-local draft ownership.
3. Submission and dispatch: send modes, steer and queue inversion, attachment preparation, upload failure, context-size rejection, approval interaction, and prompt suggestion behavior.
4. Mentions and context: file, folder, thread, terminal, citation, image, skill, and context-chip lifecycle, including paste, insertion, serialization, and removal.
5. Provider and model state: hidden models, aliases, custom models, sticky options, effort descriptors, runtime mode settings, provider instance state, and queued-edit model isolation.

### Wave 2: chat transcript and thread interaction core

Concrete clusters:

1. ChatView creation, routing, model picks, queued edits, citation drafts, compaction handoff, and thread lifecycle shortcuts.
2. MessagesTimeline entries, active tool state, folding, compaction, remote subagent presentation, accessibility, and scroll anchoring.
3. Pending user input projection, multi-select keyboard behavior, displaced custom answers, attachments, directional input, and multi-question navigation.
4. Transcript find store, highlights, match navigation, cross-route retention, and viewport positioning.
5. Proposed plans, queued-run editing, error and usage-limit banners, provider status, worktree setup, and thread visit watermarks.

### Wave 3: sidebar, thread operations, and command palette

Concrete clusters:

1. Sidebar logic: strict ordering, pinned and keyed boundaries, active and working status pills, offline rows, archived behavior, folder reveal, scoping, and project grouping.
2. Thread actions: pin, settle, archive, delete, snooze, undo, move draft, worktree cleanup, permission revocation, partial failure, and reverse-state coverage.
3. Sidebar browser behavior: route history, scroll reveal, search persistence, keyboard provenance, row opening, sheet closure, and focus after mutation.
4. Command palette: nested pickers, pull-request search sessions, project and thread ranking, message matches, query restoration, environment-specific identities, and keyboard entry behavior.

### Wave 4: right panel, diff, and files

Concrete clusters:

1. Right panel store: persistence, migration, manual tab identity, close and reopen semantics, browser reconciliation, terminal splits, workspace lifetime, and tab ordering.
2. Diff state and rendering: repository filters, nested repositories, base and branch selection, whitespace-insensitive content, fold persistence, hunk offsets, turn diff trees, and file-tree ordering.
3. Review behavior: diff annotations, comment drafting, review patches, viewed files, context expansion, and scroll restoration.
4. File explorer and preview: navigation, lazy directory loading, path normalization, line reveal, revisions, full text retrieval, dirty editing, save coordination, and dismissal.
5. Project file picking and content search, including permission denial and query revision behavior.

### Wave 5: terminal

Concrete clusters:

1. `terminalInputWriter`: bracketed paste chunks, acknowledgement round trips, interrupted framing recovery, cancellation, and retry suppression.
2. Terminal links: paths, URLs, wrapping, compiler positions, Windows paths, quoting, and OSC 8.
3. Ghostty behavior: key codes, Unicode, keyboard layouts, Kitty protocol, IME, selection, links, palette and OSC behavior, scrollback, and surface lifecycle.
4. Terminal UI state: split panes, persistence, scoped layout reconciliation, focus cycling, reveal behavior, close confirmation, and server snapshot matching.
5. Drawer integration: focus handoff, sizing, browser-independent keyboard behavior, and right-panel or shell interactions.

### Wave 6: settings and keybindings

Concrete clusters:

1. Core settings navigation and panels: settings paths, scoped navigation, project editing, defaults, tracked folders, script settings, connection rows, and host checks.
2. Keybindings: capture, conflict resolution, browser keyboard layouts, Option and AltGr, non-Latin layouts, terminal focus routing, preview routing, and platform modifiers.
3. Snooze presets and thread-operation settings: editing, ordering, persistence, validation, and interaction with settled behavior.
4. Client settings and editor preferences: storage adapters, hydration, favorites, editor defaults, migration, and invalid-patch behavior.
5. Resizing and shortcut behavior: width persistence, constraints, palette conflicts, usage shortcuts, and reverse actions.

### Wave 7: usage and theme

Concrete clusters:

1. Usage: provider grouping, pricing, chart shaping, hidden providers, targets, pooled limits, provider-instance quotas, access controls, alerts, and page preferences.
2. Theme: palette parsing and validation, custom themes, environment overrides, background treatment, boot application, theme editor, typography, Open VSX and VS Code imports.
3. Appearance behavior that remains portable: theme search, theme selection persistence, syntax color application, and user-facing reset or reverse actions.

## Non applicable web tests

146 files are classified `non-applicable-web`. These are concentrated in embedded browser and preview surfaces, Electron shell integration, native device streaming and 3D device rendering, microphone and speech transcription, Clerk browser authentication, React DOM primitives, browser gestures, and rich image, video, PDF, EPUB, office-document, HTML, or iframe rendering.

This classification is per test file, not per directory. Portable logic colocated in those areas remains classified as `unported` or `partial` rather than being excluded by label alone.

## Re-running the check

From the repository root:

```bash
bun scripts/check-test-parity.ts
```

The script is deterministic. It scans `t3/apps/web` on every run, fails nonzero for missing or stale matrix entries, validates matrix shape and enum values, verifies that every listed `tuiTests` path exists, and prints the summary counts shown above.
