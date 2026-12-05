# T3 Code terminal parity status

This document records behavior parity between T3 Code Desktop and the terminal UI in `tui/src/`, verified by the headless integration suites in `tui/test/`. The suites mount the real shell (`renderT3App`, `createIntegratedRenderOptions`, and `createGlobalKeyHandler` from `tui/src/app.ts`) through `createTestApp` and assert observable behavior: rendered frames, focus, scroll movement, dispatched actions, and persisted settings.

Verification command:

```sh
bun run typecheck && bun test tui/test/wave4Integration.test.ts tui/test/wave3Integration.test.ts tui/test/wave2Integration.test.ts tui/test/oracles/ tui/test/diff/ && bun run build && T3_TUI_TARGET=porf bun run build
```

Current integrated verification: 118 tests, 0 failures, 78,667 assertions across 14 files. The non-overlapping groups are Wave 4 (11 tests), Wave 3 (10), Wave 2 (7), terminal oracles (5), and diff/right-panel/markdown tests (85).

## Sidebar inbox and boring project mode

The sidebar derives its model from upstream `T3State` thread-list logic in `tui/src/state/sidebarProjection.ts`. With `boringSidebarEnabled: false` it renders the inbox sections Pinned, Active, Working, Snoozed, and Settled, using upstream partition precedence, the working-exit grace tracker, and settled pagination of ten initial rows plus twenty-five per page. Pressing `g` with the sidebar focused switches to boring project mode, groups threads under logical repository projects, and persists the preference through `updateClientSettings`. Subagent and delegated children hidden upstream are hidden here. Coverage: `tui/test/ui/sidebarInboxParity.test.ts`, journey 1 of `tui/test/wave3Integration.test.ts`.

## Snooze, search, and draft-first thread creation

The snooze menu (`tui/src/ui/snoozeMenu.ts`) renders upstream-resolved presets, validates custom input inline through `T3State.ThreadSettledState` parsing, dispatches `snoozeThread` with exact preset timestamps, and offers Unsnooze for snoozed threads. Delete, archive, and unpin operations respect the confirmation settings and route through a floating confirmation dialog when enabled. Project scope filtering uses exact `environment:project` membership keys.

Thread search (`tui/src/ui/threadSearch.ts`) ranks local title matches first, merges server message matches in upstream `nextShownOrder` order, deduplicates by match key, and renders snippets. It is backed by the live `orchestration.threadSearch` atom family when connected and degrades to local-only results offline.

New thread creation is draft-first. Ctrl+N or the palette opens the floating configurator (`tui/src/ui/newThreadDialog.ts` over `tui/src/state/draftThreads.ts`) without dispatching any creation RPC. Confirming stores a local draft session. Submitting the first prompt promotes the draft through `createThreadWithOptions` with the chosen project, branch, worktree mode, model selection, runtime mode, and interaction mode, then sends the prompt as the first turn. Coverage: `tui/test/ui/threadOperations.test.ts`, `tui/test/parity/threadSearch.parity.test.ts`, journeys 2 to 4 of the Wave 3 integration suite.

## Thread feed and scrolling

The transcript renders `deriveThreadFeedPresentation` rows: messages, thinking blocks, work toggles, run folds, proposed plans with Implement Plan, subagent cards with child-thread navigation and stop, queued runs with Steer now and Cancel, runtime error rows, and command output resolved live from the orchestration projection. Wheel events over interactive rows forward to the transcript scroller at three rows per tick. PageUp and PageDown scroll the transcript even while the composer owns focus. Scroll offsets are remembered per thread. Coverage: `tui/test/parity/threadCanvasScroll.parity.test.ts`, journey 5.

## Composer

The composer resolves submission behavior through upstream `T3State.ComposerDispatchState`: `sendShortcut` (enter, mod-enter, mod-enter-multiline), follow-up behavior (steer versus queue), alternate-modifier inversion, and compaction steering blocks. Model, provider, and effort synchronize from the active thread on switch. Context chips and attachments survive submission through the structured `submitComposerPayload` path, including provider text separate from display text. Coverage: `tui/test/parity/composerDispatch.parity.test.ts`, `tui/test/composer/composerParityV3.test.ts`, journey 6.

## Right panel dock

The right panel (`tui/src/diff/rightPanel.ts` over `tui/src/state/rightPanelStore.ts`) keeps per-thread tab state. Diff, Files, and Turns tabs show untruncated counts next to a compact dock mode pill. Dynamic surfaces cover workspace files with syntax highlighting, terminals, pull requests, issues, threads, and workflow runs. Tabs close with `x` or the close button and reopen with Ctrl+Shift+T. Presentation modes cycle inline, sheet, and maximized. Workspace views open the matching pull request, issue, or workflow tab on click. File reads are bounded inside the active workspace root and capped at 512 KB. Coverage: `tui/test/diff/rightPanelDock.test.ts`, `tui/test/diff/rightPanel.test.ts`, journey 7.

## Live workspace projection

Pull requests, issues, usage summaries, and workflow runs project from the live server atoms in `tui/src/state/runtime.ts`, normalized at the boundary in `tui/src/state/workspaceProjection.ts`. Usage refresh and workflow stop dispatch through the server and orchestration command seams.

## Terminal

The terminal drawer uses `libghostty-vt` when the native library is present and an ANSI fallback otherwise. The live controller (`createLiveTerminalController`) dispatches real `terminal.open` and `terminal.write` RPCs and never echoes keystrokes locally; output arrives only through server subscriptions. The offline controller renders `offline (no server)` and also produces no echo. Coverage: `tui/test/terminal/liveController.test.ts`, journey 8.

## Settings and keybindings

Client settings persist under `~/.t3/tui/` only. Server-remapped keybindings resolve through `createKeybindingAwareGlobalHandler` with upstream `when` clause evaluation; TUI-only commands keep local fallback bindings. Coverage: `tui/test/platform/keybindings.test.ts`, journey 9.

## Markdown and highlighting

Markdown renders through the Rust `rune-highlights` AST FFI when available, with a TypeScript fallback otherwise. The AST path covers headings, paragraphs, emphasis, strikethrough, inline code, GFM alerts, tables, task lists, footnotes, horizontal rules, links, media references, and fenced code. Fenced code renders in opaque bordered boxes with language headers, native token colors, wrapped lines, and clickable copy controls. Workspace file paths, inline file paths, `t3-thread://` links, citations, composer context links, and external URLs resolve to structured targets; file links open the right panel, thread links navigate to child threads, and external links use the configured opener. Coverage: `tui/test/diff/nativeMarkdown.test.ts`, `tui/test/diff/chatMarkdownParity.test.ts`, and the Wave 4 integration suite.

## Wave 4 shell integration

The live application boots through `createLiveTtyOutput`, reads exact terminal geometry through the native `t3_tty_winsize` FFI when present, polls or observes resize without writing extra rows, and disposes the output during shutdown. `--probe-connect` reports native highlighter, markdown AST, terminal emulator, and winsize capability flags so silent fallback is visible. Startup probes OSC 11 terminal polarity without blocking and applies the detected light or dark polarity to elevated surfaces, popovers, code blocks, and syntax colors.

The shell uses `renderTopBar` over a subtle polarity-aware header gradient. Sidebar, environment, terminal, panel, and settings controls are mouse and keyboard addressable. The environment menu is opaque, shows connection state and active agent threads, and can switch environments or open the connect modal. Project headings use pixel project icons when graphics are available and deterministic glyph fallbacks otherwise.

The sidebar integrates the older-settled shelf controller. Collapsed settled rows report exact unloaded totals, expansion mounts only requested pages, Show more grows the page window, failure rows retry through the upstream seam, and collapse releases mounted older rows. Coverage: `tui/test/ui/sidebarOlderSettledParity.test.ts` and the Wave 4 integration suite.

The composer projection reads live `serverConfig` for provider skills and slash commands. `$` opens provider skills and `/` opens commands plus provider commands in opaque autocomplete. Rich provider model metadata reaches one grouped searchable model picker with provider icons, availability badges, keyboard navigation, mouse selection, and inline effort adjustment. Ctrl+J enters the terminal viewport through the terminal focus coordinator and returns focus to the composer when closed.

User messages render as accented elevated cards, assistant prose remains compact, proposed plans keep Implement Plan actions, and subagent cards navigate to child threads. The integrated transcript registers copy, workspace-file, thread, and external-url hit targets without stealing wheel scrolling. Resize from 120x32 to 72x26 reflows the shell without row overflow. Coverage: `tui/test/wave4Integration.test.ts`.

## Intentional terminal adaptations

- No embedded browser WebView or iframe. HTML renders and MCP apps surface as copyable references and openable URLs.
- The palette is terminal ANSI colors rather than CSS. Diff and status colors adapt to light and dark terminal themes without painted backgrounds where the terminal cannot support them.
- Web hover states, drag-and-drop, CSS animations, and rich pills become glyphs, focus inversion, and keyboard-first rows.
- Sidebar fuzzy filtering matches contiguous substrings; upstream ranked fuzzy matching is broader.
- Sheet and maximized right-panel modes are rectangular overlays; there is no animated panel transition.

## Known gaps

- Draft-first new threads hold their configuration internally until the first prompt promotes the thread; the thread header does not yet render a dedicated draft-thread banner row before promotion.
- Workspace-wide `@` file search falls back to diff-file entries when running offline without a live filesystem service.
