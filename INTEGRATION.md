# T3 Code Integration Ledger (`t3/` Submodule)

This document is the authoritative inventory of every dependency between `tui/` and the `t3/` git submodule (`t3code`).

## Golden Rules

1. **Single Import Boundary:** All imports from `@t3tools/*` MUST pass through `tui/src/t3-bridge/`. Never import `@t3tools/*` directly inside `tui/src/ui/`, `tui/src/composer/`, `tui/src/diff/`, or `tui/src/platform/` unless documented here and re-exported from `t3-bridge/`.
2. **Public Package Exports Only:** Only import from public `exports` of:
   - `@t3tools/contracts` (`t3/packages/contracts`)
   - `@t3tools/shared` (`t3/packages/shared`)
   - `@t3tools/client-runtime` (`t3/packages/client-runtime`)
   **NEVER** import runtime code from `t3/apps/web`, `t3/apps/desktop`, `t3/apps/mobile`, or `t3/apps/server`. (We may *port* pure logic/tests from `t3/apps/web/src/*` and `t3/apps/mobile-nitro/src/*` into `tui/src/` and `tui/test/`.)
3. **Isolated Local Cache:** Never open `~/.t3/userdata/statev2.sqlite` for writing. Store TUI caches, connection registrations, and credentials under `~/.config/t3-tui/` (or `T3_TUI_CONFIG_DIR`). Reading `~/.t3/userdata/client-settings.json` (read-only / optional watch) is allowed for shared UI preferences; `ServerSettings` auto-sync live over the T3 server RPC connection.
4. **Keep `INTEGRATION.md` Current:** Whenever a new `@t3tools/*` subpath is added to `tui/src/t3-bridge/`, record it in the table below.

---

## Submodule Workflow

### Local development (zero object duplication)
By default, `t3/` is cloned with `--reference /Users/anduc/projects/github/t3code` and `.gitmodules` points to the local checkout to avoid duplicating the ~1.6 GB `.git/objects` store.

### Updating `t3/` and syncing Bun workspace
Whenever `t3/` advances to a new commit:
```bash
git -C t3 pull --ff-only
bun run sync:t3
bun install
bun run typecheck
bun test
```

`scripts/sync-t3-workspace.ts` automatically:
- Computes the transitive `workspace:*` package closure of `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` from `t3/packages/*`.
- Syncs matching `catalog:` versions from `t3/pnpm-workspace.yaml` into root `package.json`.
- Syncs matching `patchedDependencies` (notably `t3/patches/@pierre__diffs@1.7.0-beta.4.patch` and `t3/patches/effect@4.2.0.patch`).

### Switching `.gitmodules` before pushing
```bash
bun run t3:remote origin   # https://github.com/pingdotgg/t3code.git
# or:
bun run t3:remote fork     # https://github.com/ducan-ne/t3code.git
# switch back to local:
bun run t3:remote local
```

---

## Subpath Dependency Ledger

### `@t3tools/contracts`
| Subpath | Bridge File | Purpose |
| --- | --- | --- |
| `@t3tools/contracts` | `tui/src/t3-bridge/contracts.ts` | Core wire types (`EnvironmentId`, `ProjectId`, `ThreadId`, `TurnItemId`, `RunId`, `OrchestrationV2*`, `ResolvedKeybindingsConfig`, `AssistantCitation`, etc.) |
| `@t3tools/contracts/settings` | `tui/src/t3-bridge/contracts.ts` | `ServerSettings`, `ClientSettings`, defaults & schema helpers |

### `@t3tools/shared`
| Subpath | Bridge File | Purpose |
| --- | --- | --- |
| `@t3tools/shared/composerTrigger` | `tui/src/t3-bridge/shared.ts` | Composer trigger detection (`detectComposerPullRequestTrigger`, `isCurrencyAmountQuery`, `isPathWord`) |
| `@t3tools/shared/composerInlineTokens` | `tui/src/t3-bridge/shared.ts` | Inline composer tokens & parsing |
| `@t3tools/shared/composerContextReferences` | `tui/src/t3-bridge/shared.ts` | Context file/PR references |
| `@t3tools/shared/composerPullRequestMatches` | `tui/src/t3-bridge/shared.ts` | PR match helpers for `#` triggers |
| `@t3tools/shared/assistantCitations` | `tui/src/t3-bridge/shared.ts` | Citation serialization & comment helpers |
| `@t3tools/shared/keybindings` | `tui/src/t3-bridge/shared.ts` | Keybinding resolution & defaults |
| `@t3tools/shared/keybindingMatching` | `tui/src/t3-bridge/shared.ts` | Shortcut matching logic |
| `@t3tools/shared/toolActivity` | `tui/src/t3-bridge/shared.ts` | Tool classification & file path collection |
| `@t3tools/shared/toolActivityCopy` | `tui/src/t3-bridge/shared.ts` | Human-readable tool labels |
| `@t3tools/shared/toolOutput` | `tui/src/t3-bridge/shared.ts` | Structured tool output extractors |
| `@t3tools/shared/diffCutLines` | `tui/src/t3-bridge/shared.ts` | Diff hunk / cut line helpers |
| `@t3tools/shared/diffExcerpt` | `tui/src/t3-bridge/shared.ts` | Diff excerpt extraction |
| `@t3tools/shared/gitPatchPath` | `tui/src/t3-bridge/shared.ts` | Patch path normalization |
| `@t3tools/shared/terminalOutput` | `tui/src/t3-bridge/shared.ts` | Terminal ANSI / pen state parsing |
| `@t3tools/shared/themePalettes` | `tui/src/t3-bridge/shared.ts` | T3 theme color palettes |
| `@t3tools/shared/messageTimestamp` | `tui/src/t3-bridge/shared.ts` | Consistent timestamp formatting |
| `@t3tools/shared/model` | `tui/src/t3-bridge/shared.ts` | Model selection & display helpers |

### `@t3tools/client-runtime`
| Subpath | Bridge File | Purpose |
| --- | --- | --- |
| `@t3tools/client-runtime/connection` | `tui/src/t3-bridge/connection.ts` | `Connection`, `EnvironmentRegistry`, `EnvironmentSupervisor`, `Connectivity`, `CredentialStore`, `ProfileStore`, `Wakeups`, `ConnectionOnboarding` |
| `@t3tools/client-runtime/platform` | `tui/src/t3-bridge/connection.ts` | `Persistence`, `ClientCapabilities`, `PlatformConnectionSource`, cache codecs |
| `@t3tools/client-runtime/rpc` | `tui/src/t3-bridge/connection.ts` | `layerRemoteHttpClient` and RPC helpers |
| `@t3tools/client-runtime/state/shell` | `tui/src/t3-bridge/state.ts` | `ShellSnapshotLoader`, shell / sidebar structure |
| `@t3tools/client-runtime/state/threads` | `tui/src/t3-bridge/state.ts` | `BoundedThreadSnapshotLoader`, `ThreadHistoryController`, thread state atoms |
| `@t3tools/client-runtime/state/server` | `tui/src/t3-bridge/state.ts` | Server environment & `ServerSettings` live sync atoms |
| `@t3tools/client-runtime/state/shared-settings` | `tui/src/t3-bridge/state.ts` | Cross-environment settings sync |
| `@t3tools/client-runtime/state/models` | `tui/src/t3-bridge/state.ts` | Active models & thread working timestamps |
| `@t3tools/client-runtime/state/projects` | `tui/src/t3-bridge/state.ts` | Project list & metadata |
| `@t3tools/client-runtime/state/thread-list` | `tui/src/t3-bridge/state.ts` | Thread list ordering & grouping |
| `@t3tools/client-runtime/state/thread-status` | `tui/src/t3-bridge/state.ts` | Thread status & activity state |
| `@t3tools/client-runtime/state/pending-user-input` | `tui/src/t3-bridge/state.ts` | Pending approval & user-input prompts |
| `@t3tools/client-runtime/state/composer-dispatch` | `tui/src/t3-bridge/state.ts` | Composer message dispatch |
| `@t3tools/client-runtime/state/terminal` | `tui/src/t3-bridge/state.ts` | Embedded terminal session streams |
| `@t3tools/client-runtime/state/git` | `tui/src/t3-bridge/state.ts` | Git status / diff state |
| `@t3tools/client-runtime/work-log/thread-feed` | `tui/src/t3-bridge/workLog.ts` | Thread timeline feed construction |
| `@t3tools/client-runtime/work-log/tool-presentation` | `tui/src/t3-bridge/workLog.ts` | Tool activity grouping & labels |
| `@t3tools/client-runtime/work-log/presentation` | `tui/src/t3-bridge/workLog.ts` | Work-log formatting & failure indicators |
| `@t3tools/client-runtime/work-log/item-detail` | `tui/src/t3-bridge/workLog.ts` | Turn item detail revision helpers |
| `@t3tools/client-runtime/work-log/user-input` | `tui/src/t3-bridge/workLog.ts` | User input prompt formatting |
| `@t3tools/client-runtime/diff-count` | `tui/src/t3-bridge/workLog.ts` | Diff addition/deletion counts |

---

## External Rendering & Highlighting Dependencies

| Package | Purpose | Notes |
| --- | --- | --- |
| `tui` (`vercel-labs/tui`) | Terminal renderer, input/mouse/clipboard, immediate-mode primitives, `createTestApp` | Node >=24 / Bun; future `scriptc` native target |
| `@pierre/diffs` | Patch parsing (`@pierre/diffs/utils/parsePatchFiles`, `getFiletypeFromFileName`) | Uses `t3/patches/@pierre__diffs@1.7.0-beta.4.patch` |
| `@pierre/highlights` | Syntax tokenization (`codeToTokens`, `createHighlighter`, `StreamTokenizer`) → `tui` `Line`/`Span[]` | Ships `highlights.wasm`; kept external in `rolldown.config.ts`. Pure-TS fallback & future native C-ABI FFI (`rune-highlights` / `rune-mermaid`) remain drop-in behind `tui/src/diff/` interfaces. |
| `rolldown` | Bundles `tui/src/main.ts` → `tui/dist/main.mjs` | Fast ESM build for Node >=24 & Bun |

---

## Ported Reference Blueprints (Read-Only Reference in `t3/`)

| T3 Code Reference | Ported Into | Notes |
| --- | --- | --- |
| `t3/apps/mobile-nitro/src/connection/*` | `tui/src/platform/` & `tui/src/state/` | Blueprint for `Connection.layerWithOptions`, storage, cache, wakeups |
| `t3/apps/server/src/cli/runningServer.ts` | `tui/src/platform/discovery.ts` | Local running T3 server discovery |
| `t3/apps/web/src/composer-logic.ts` + `.test.ts` | `tui/src/composer/` | Trigger detection, slash commands, submission intent, ported unit tests |
| `t3/apps/web/src/composer-editor-mentions.ts` + `.test.ts` | `tui/src/composer/` | Prompt segment splitting & mention tokens |
| `t3/apps/web/src/composer-undo-grouping.ts` + `.test.ts` | `tui/src/composer/` | Undo/redo coalescing behavior |
| `t3/apps/web/src/keybindings.ts` + `.test.ts` | `tui/src/composer/` / `tui/src/ui/` | Shortcut command matching & ported unit tests |
