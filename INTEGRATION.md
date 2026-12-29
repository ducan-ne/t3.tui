# T3 Code Integration Ledger (`t3/` Submodule)

This document is the authoritative inventory of every dependency between `tui/` and the `t3/` git submodule (`t3code`).

## Golden Rules

1. **Single Import Boundary:** All imports from `@t3tools/*` MUST pass through `tui/src/t3-bridge/`. Never import `@t3tools/*` directly inside `tui/src/ui/`, `tui/src/composer/`, `tui/src/diff/`, or `tui/src/platform/` unless documented here and re-exported from `t3-bridge/`.
2. **Public Package Exports Only:** Only import from public `exports` of:
   - `@t3tools/contracts` (`t3/packages/contracts`)
   - `@t3tools/shared` (`t3/packages/shared`)
   - `@t3tools/client-runtime` (`t3/packages/client-runtime`)
   **NEVER** import runtime code from `t3/apps/web`, `t3/apps/desktop`, `t3/apps/mobile`, or `t3/apps/server`. (We may *port* pure logic/tests from `t3/apps/web/src/*` and `t3/apps/mobile-nitro/src/*` into `tui/src/` and `tui/test/`.)
3. **Isolated Local Cache (Zero-Config `~/.t3/tui/`):** Never open `~/.t3/userdata/statev2.sqlite` or Desktop files for writing. Store TUI caches, connection registrations, drafts, and local session tokens under `~/.t3/tui/` (overridable via `T3_TUI_CONFIG_DIR` or `$T3_HOME/tui`). Reading `~/.t3/userdata/server-runtime.json`, `client-settings.json`, and `connection-catalog.json` (read-only / watch) is allowed for zero-config discovery and shared UI preferences; `ServerSettings` auto-sync live over the T3 server RPC connection. On first run against a local runtime-discovered server, `t3 auth session issue --token-only` mints and caches a local bearer token in `~/.t3/tui/local-session.json` (`0o600`).
4. **Keep `INTEGRATION.md` Current:** Whenever a new `@t3tools/*` subpath is added to `tui/src/t3-bridge/`, record it in the table below.

---

## Submodule Workflow

`t3/` is a git submodule of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code), pinned to an exact commit. Clone with `git clone --recurse-submodules`, or run `git submodule update --init` afterwards.

To avoid re-downloading the large t3code object store while developing, point your local clone at an existing checkout (this only edits `.git/config`, not the tracked `.gitmodules`):

```bash
git config submodule.t3.url /path/to/your/t3code
```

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
- Syncs matching `patchedDependencies` (notably `t3/patches/@pierre__diffs@1.7.0-beta.4.patch` and `t3/patches/effect@4.2.2.patch`).

---

## Subpath Dependency Ledger

### `@t3tools/contracts`
| Subpath | Bridge File | Purpose |
| --- | --- | --- |
| `@t3tools/contracts/*` | `tui/src/t3-bridge/contracts.ts` | Core wire types (`EnvironmentId`, `ProjectId`, `ThreadId`, `TurnItemId`, `RunId`, `OrchestrationV2*`, `ResolvedKeybindingsConfig`, `AssistantCitation`, etc.). The package has no barrel: the bridge re-exports each module by its subpath |
| `t3/packages/contracts/package.json` | `tui/src/t3-bridge/contracts.ts` | The version this client was built against (`T3_CLIENT_VERSION`) |
| `@t3tools/contracts/settings` | `tui/src/t3-bridge/contracts.ts` | `ServerSettings`, `ClientSettings`, defaults & schema helpers |

### `@t3tools/shared`
| Subpath | Bridge File | Purpose |
| --- | --- | --- |
| `@t3tools/shared/composerTrigger` | `tui/src/t3-bridge/shared.ts` | Composer trigger detection (`detectComposerPullRequestTrigger`, `isCurrencyAmountQuery`, `isPathWord`) |
| `@t3tools/shared/composerInlineTokens` | `tui/src/t3-bridge/shared.ts` | Inline composer tokens & parsing |
| `@t3tools/shared/composerContextReferences` | `tui/src/t3-bridge/shared.ts` | Context file/PR references |
| `@t3tools/shared/composerPullRequestMatches` | `tui/src/t3-bridge/shared.ts` | PR match helpers for `#` triggers |
| `@t3tools/shared/assistantCitations` | `tui/src/t3-bridge/shared.ts` | Citation serialization & comment helpers |
| `@t3tools/shared/fileLinks` | `tui/src/t3-bridge/shared.ts` | File link target resolution & labels |
| `@t3tools/shared/markdownLinks` | `tui/src/t3-bridge/shared.ts` | Markdown destination/file-link parsing helpers |
| `@t3tools/shared/threadLinks` | `tui/src/t3-bridge/shared.ts` | Thread link parsing helpers |
| `@t3tools/shared/markdownFrontmatter` | `tui/src/t3-bridge/shared.ts` | YAML frontmatter masking |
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
| `@t3tools/shared/orchestrationV2PendingBackgroundWork` | `tui/src/t3-bridge/shared.ts` | Pending background work helpers |
| `@t3tools/shared/paletteSearch` | `tui/src/t3-bridge/shared.ts` | Command palette ranking & search |
| `@t3tools/shared/path` | `tui/src/t3-bridge/shared.ts` | Workspace path normalization helpers |
| `@t3tools/shared/threadPullRequests` | `tui/src/t3-bridge/shared.ts` | Thread pull-request correlation helpers |
| `@t3tools/shared/git` | `tui/src/t3-bridge/shared.ts` | Shared git/VCS helpers |
| `@t3tools/shared/projectScripts` | `tui/src/t3-bridge/shared.ts` | Project action/script helpers |
| `@t3tools/shared/pullRequestComposerTrigger` | `tui/src/t3-bridge/shared.ts` | Composer pull-request trigger helpers |
| `@t3tools/shared/searchRanking` | `tui/src/t3-bridge/shared.ts` | Search ranking primitives |
| `@t3tools/shared/terminalLabels` | `tui/src/t3-bridge/shared.ts` | Terminal tab/session labels |
| `@t3tools/shared/threadSearch` | `tui/src/t3-bridge/shared.ts` | Thread search helpers |
| `@t3tools/shared/String` | `tui/src/t3-bridge/shared.ts` | String truncation |
| `@t3tools/shared/agentTools` | `tui/src/t3-bridge/shared.ts` | Agent tool names |
| `@t3tools/shared/backgroundActivitySettings` | `tui/src/t3-bridge/shared.ts` | Background activity settings |
| `@t3tools/shared/codexArtifactTemplates` | `tui/src/t3-bridge/shared.ts` | Codex artifact templates |
| `@t3tools/shared/codexArtifactTemplatesCopy` | `tui/src/t3-bridge/shared.ts` | Codex artifact template copy |
| `@t3tools/shared/codexFileCitations` | `tui/src/t3-bridge/shared.ts` | Codex file citations |
| `@t3tools/shared/image` | `tui/src/t3-bridge/shared.ts` | Image types and names |
| `@t3tools/shared/inlineSkills` | `tui/src/t3-bridge/shared.ts` | Inline skill tokens |
| `@t3tools/shared/listedModels` | `tui/src/t3-bridge/shared.ts` | Models a provider lists |
| `@t3tools/shared/markdownTaskEdits` | `tui/src/t3-bridge/shared.ts` | Markdown task checkbox edits |
| `@t3tools/shared/mediaPreview` | `tui/src/t3-bridge/shared.ts` | Media preview kinds |
| `@t3tools/shared/orchestrationTimingCopy` | `tui/src/t3-bridge/shared.ts` | Run timing copy |
| `@t3tools/shared/pinOrderKey` | `tui/src/t3-bridge/shared.ts` | Pin order keys |
| `@t3tools/shared/preview` | `tui/src/t3-bridge/shared.ts` | Preview URLs |
| `@t3tools/shared/projectScriptsCopy` | `tui/src/t3-bridge/shared.ts` | Project script copy |
| `@t3tools/shared/projectSettings` | `tui/src/t3-bridge/shared.ts` | Project settings resolution |
| `@t3tools/shared/semver` | `tui/src/t3-bridge/shared.ts` | Version comparison |
| `@t3tools/shared/serverSettings` | `tui/src/t3-bridge/shared.ts` | Server settings patches |
| `@t3tools/shared/t3ProjectFile` | `tui/src/t3-bridge/shared.ts` | `t3.json` project file |
| `@t3tools/shared/url` | `tui/src/t3-bridge/shared.ts` | URL helpers |
| `@t3tools/shared/usageFormatCopy` | `tui/src/t3-bridge/shared.ts` | Usage number copy |
| `@t3tools/shared/usageLimits` | `tui/src/t3-bridge/shared.ts` | Usage limit windows |
| `@t3tools/shared/usageMerge` | `tui/src/t3-bridge/shared.ts` | Merging usage buckets |
| `@t3tools/shared/video` | `tui/src/t3-bridge/shared.ts` | Video types |
| `@t3tools/shared/workflowRunLinks` | `tui/src/t3-bridge/shared.ts` | Workflow run links |

### `@t3tools/client-runtime`
| Subpath | Bridge File | Purpose |
| --- | --- | --- |
| `@t3tools/client-runtime/connection` | `tui/src/t3-bridge/connection.ts` | `Connection`, `EnvironmentRegistry`, `EnvironmentSupervisor`, `Connectivity`, `CredentialStore`, `ProfileStore`, `Wakeups`, `ConnectionOnboarding` |
| `@t3tools/client-runtime/platform` | `tui/src/t3-bridge/connection.ts` | `Persistence`, `ClientCapabilities`, `PlatformConnectionSource`, cache codecs |
| `@t3tools/client-runtime/rpc` | `tui/src/t3-bridge/connection.ts` | `layerRemoteHttpClient` and RPC helpers |
| `@t3tools/client-runtime/authorization` | `tui/src/t3-bridge/connection.ts` | `TokenStore.RemoteDpopAccessTokenStore` and remote auth helpers |
| `@t3tools/client-runtime/relay` | `tui/src/t3-bridge/connection.ts` | `ManagedRelay` service tags & typed errors |
| `@t3tools/client-runtime/operations` | `tui/src/t3-bridge/connection.ts` | Environment & orchestration operations |
| `@t3tools/client-runtime/state/connections` | `tui/src/t3-bridge/state.ts` | Environment catalog & connection state atoms |
| `@t3tools/client-runtime/state/filesystem` | `tui/src/t3-bridge/state.ts` | Workspace file listing / search state |
| `@t3tools/client-runtime/state/runtime` | `tui/src/t3-bridge/state.ts` | Runtime lifecycle atoms |
| `@t3tools/client-runtime/state/shell` | `tui/src/t3-bridge/state.ts` | `ShellSnapshotLoader`, shell / sidebar structure |
| `@t3tools/client-runtime/state/threads` | `tui/src/t3-bridge/state.ts` | `BoundedThreadSnapshotLoader`, `ThreadHistoryController`, thread state atoms |
| `@t3tools/client-runtime/state/server` | `tui/src/t3-bridge/state.ts` | Server environment & `ServerSettings` live sync atoms |
| `@t3tools/client-runtime/state/shared-settings` | `tui/src/t3-bridge/state.ts` | Cross-environment settings sync |
| `@t3tools/client-runtime/state/models` | `tui/src/t3-bridge/state.ts` | Active models & thread working timestamps |
| `@t3tools/client-runtime/state/projects` | `tui/src/t3-bridge/state.ts` | Project list & metadata |
| `@t3tools/client-runtime/state/thread-activity-announcement` | `tui/src/t3-bridge/state.ts` | Thread activity announcements |
| `@t3tools/client-runtime/state/thread-alert-kinds` | `tui/src/t3-bridge/state.ts` | Which thread changes alert |
| `@t3tools/client-runtime/state/thread-list` | `tui/src/t3-bridge/state.ts` | Thread list ordering & grouping |
| `@t3tools/client-runtime/state/thread-search` | `tui/src/t3-bridge/state.ts` | Thread filtering & search |
| `@t3tools/client-runtime/state/thread-settled` | `tui/src/t3-bridge/state.ts` | Thread settled indicator logic |
| `@t3tools/client-runtime/state/thread-sort` | `tui/src/t3-bridge/state.ts` | Thread sort ordering |
| `@t3tools/client-runtime/state/thread-status` | `tui/src/t3-bridge/state.ts` | Thread status & activity state |
| `@t3tools/client-runtime/state/pending-user-input` | `tui/src/t3-bridge/state.ts` | Pending approval & user-input prompts |
| `@t3tools/client-runtime/state/composer-dispatch` | `tui/src/t3-bridge/state.ts` | Composer message dispatch |
| `@t3tools/client-runtime/state/terminal` | `tui/src/t3-bridge/state.ts` | Embedded terminal session streams |
| `@t3tools/client-runtime/state/git` | `tui/src/t3-bridge/state.ts` | Git status / diff state |
| `@t3tools/client-runtime/state/orchestration` | `tui/src/t3-bridge/state.ts` | Full thread diff, turn diff, search, command output, force stop |
| `@t3tools/client-runtime/state/vcs` | `tui/src/t3-bridge/state.ts` | VCS branches, refs, status subscriptions |
| `@t3tools/client-runtime/state/thread-checkpoints` | `tui/src/t3-bridge/state.ts` | Per-turn checkpoint summaries & changed file totals |
| `@t3tools/client-runtime/state/thread-workflows` | `tui/src/t3-bridge/state.ts` | Active run & queued run workflow state |
| `@t3tools/client-runtime/state/thread-execution` | `tui/src/t3-bridge/state.ts` | Run stop presentation & usage limit notices |
| `@t3tools/client-runtime/state/thread-subagents` | `tui/src/t3-bridge/state.ts` | Subagent turn activity tracking |
| `@t3tools/client-runtime/state/pull-requests` | `tui/src/t3-bridge/state.ts` | Pull request lists, checks, diffs, actions |
| `@t3tools/client-runtime/state/issues` | `tui/src/t3-bridge/state.ts` | Issue tracker lists & details |
| `@t3tools/client-runtime/state/command-output` | `tui/src/t3-bridge/state.ts` | Command output streaming state |
| `@t3tools/client-runtime/state/context-window` | `tui/src/t3-bridge/state.ts` | Latest context-window/token-usage snapshots |
| `@t3tools/client-runtime/state/session` | `tui/src/t3-bridge/state.ts` | Per-environment session preparation/config atoms |
| `@t3tools/client-runtime/state/subagent-display` | `tui/src/t3-bridge/state.ts` | Subagent display state |
| `@t3tools/client-runtime/state/thread-inbox` | `tui/src/t3-bridge/state.ts` | Thread inbox presentation state |
| `@t3tools/client-runtime/state/thread-list-environments` | `tui/src/t3-bridge/state.ts` | Thread-list environment grouping state |
| `@t3tools/client-runtime/state/thread-order` | `tui/src/t3-bridge/state.ts` | Thread ordering state |
| `@t3tools/client-runtime/state/thread-order-hold` | `tui/src/t3-bridge/state.ts` | Drag/reorder hold state |
| `@t3tools/client-runtime/state/thread-requests` | `tui/src/t3-bridge/state.ts` | Pending thread request state |
| `@t3tools/client-runtime/state/thread-visits` | `tui/src/t3-bridge/state.ts` | Upstream visit watermark/throttle tracker |
| `@t3tools/client-runtime/state/usage-access` | `tui/src/t3-bridge/state.ts` | Usage entitlement/access state |
| `@t3tools/client-runtime/state/usage-progress` | `tui/src/t3-bridge/state.ts` | Usage progress presentation state |
| `@t3tools/client-runtime/state/usage` | `tui/src/t3-bridge/state.ts` | Token & cost usage summaries |
| `@t3tools/client-runtime/state/project-grouping` | `tui/src/t3-bridge/state.ts` | Project grouping rules |
| `@t3tools/client-runtime/state/provider-instance-display` | `tui/src/t3-bridge/state.ts` | Provider display metadata |
| `@t3tools/client-runtime/diff-file-order` | `tui/src/t3-bridge/workLog.ts` | Canonical diff file ordering |
| `@t3tools/client-runtime/work-log/thread-feed` | `tui/src/t3-bridge/workLog.ts` | Thread timeline feed construction |
| `@t3tools/client-runtime/work-log/tool-presentation` | `tui/src/t3-bridge/workLog.ts` | Tool activity grouping & labels |
| `@t3tools/client-runtime/work-log/presentation` | `tui/src/t3-bridge/workLog.ts` | Work-log formatting & failure indicators |
| `@t3tools/client-runtime/work-log/item-detail` | `tui/src/t3-bridge/workLog.ts` | Turn item detail revision helpers |
| `@t3tools/client-runtime/work-log/user-input` | `tui/src/t3-bridge/workLog.ts` | User input prompt formatting |
| `@t3tools/client-runtime/turn-fold-replies` | `tui/src/t3-bridge/workLog.ts` | Folded reply presentation |
| `@t3tools/client-runtime/user-message` | `tui/src/t3-bridge/workLog.ts` | User message presentation |
| `@t3tools/client-runtime/worktree-setup` | `tui/src/t3-bridge/workLog.ts` | Worktree setup presentation |
| `@t3tools/client-runtime/diff-count` | `tui/src/t3-bridge/workLog.ts` | Diff addition/deletion counts |
| `@t3tools/client-runtime/composer-model-mentions` | `tui/src/t3-bridge/features.ts` | Composer model mention helpers (`T3Features`) |
| `@t3tools/client-runtime/composerThreadItems` | `tui/src/t3-bridge/features.ts` | Composer thread item helpers (`T3Features`) |
| `@t3tools/client-runtime/providerSkills` | `tui/src/t3-bridge/features.ts` | Provider skill discovery/presentation (`T3Features`) |
| `@t3tools/client-runtime/model-search` | `tui/src/t3-bridge/features.ts` | Model search/ranking helpers (`T3Features`) |
| `@t3tools/client-runtime/workflows` | `tui/src/t3-bridge/features.ts` | Workflow definitions/runs helpers (`T3Features`) |
| `@t3tools/client-runtime/pull-request-list` | `tui/src/t3-bridge/features.ts` | Pull-request list presentation (`T3Features`) |
| `@t3tools/client-runtime/pull-request-checks` | `tui/src/t3-bridge/features.ts` | Pull-request checks presentation (`T3Features`) |
| `@t3tools/client-runtime/issue-list` | `tui/src/t3-bridge/features.ts` | Issue list presentation (`T3Features`) |
| `@t3tools/client-runtime/issue-presentation` | `tui/src/t3-bridge/features.ts` | Issue presentation helpers (`T3Features`) |
| `@t3tools/client-runtime/acp-agents` | `tui/src/t3-bridge/providers.ts` | ACP registry agent search and config |
| `@t3tools/client-runtime/acp-sessions` | `tui/src/t3-bridge/providers.ts` | Native ACP session list and actions |
| `@t3tools/client-runtime/argument-rows` | `tui/src/t3-bridge/providers.ts` | Launch argument rows |
| `@t3tools/client-runtime/chatgpt-accounts` | `tui/src/t3-bridge/providers.ts` | ChatGPT accounts of the Codex connection |
| `@t3tools/client-runtime/checkout-branch` | `tui/src/t3-bridge/state.ts` | Branch checkout rules and errors |
| `@t3tools/client-runtime/codex-cli-switch` | `tui/src/t3-bridge/providers.ts` | Switch between a ChatGPT connection and the Codex CLI |
| `@t3tools/client-runtime/composer-shortcut-context` | `tui/src/t3-bridge/state.ts` | When-context of composer shortcuts |
| `@t3tools/client-runtime/contract-labels` | `tui/src/t3-bridge/state.ts` | Labels of contract enums |
| `@t3tools/client-runtime/custom-model-editor` | `tui/src/t3-bridge/providers.ts` | Custom model form rules |
| `@t3tools/client-runtime/environment` | `tui/src/t3-bridge/state.ts` | Scoped environment refs and keys |
| `@t3tools/client-runtime/errors` | `tui/src/t3-bridge/state.ts` | Client error messages |
| `@t3tools/client-runtime/feedback-request` | `tui/src/t3-bridge/features.ts` | Agent feedback request card |
| `@t3tools/client-runtime/handoff` | `tui/src/t3-bridge/state.ts` | Provider handoff state |
| `@t3tools/client-runtime/image-attachment-size` | `tui/src/t3-bridge/features.ts` | Image attachment size limits |
| `@t3tools/client-runtime/keybinding-when` | `tui/src/t3-bridge/state.ts` | Keybinding when-clause editing |
| `@t3tools/client-runtime/model-ordering` | `tui/src/t3-bridge/providers.ts` | Model order and favorites |
| `@t3tools/client-runtime/model-traits` | `tui/src/t3-bridge/features.ts` | Model option traits (effort, context, speed) |
| `@t3tools/client-runtime/new-provider` | `tui/src/t3-bridge/providers.ts` | New provider instance ids, checks and config |
| `@t3tools/client-runtime/operations/projects` | `tui/src/t3-bridge/state.ts` | Project operations |
| `@t3tools/client-runtime/provider-advanced` | `tui/src/t3-bridge/providers.ts` | Provider Advanced settings |
| `@t3tools/client-runtime/provider-clients` | `tui/src/t3-bridge/features.ts` | Provider client facts |
| `@t3tools/client-runtime/provider-environment-variables` | `tui/src/t3-bridge/providers.ts` | Provider environment variable rows |
| `@t3tools/client-runtime/provider-install` | `tui/src/t3-bridge/providers.ts` | Provider install steps |
| `@t3tools/client-runtime/provider-instance-ids` | `tui/src/t3-bridge/features.ts` | Provider instance ids |
| `@t3tools/client-runtime/provider-instance-saves` | `tui/src/t3-bridge/providers.ts` | Serialized provider instance saves |
| `@t3tools/client-runtime/provider-instance-settings` | `tui/src/t3-bridge/providers.ts` | Provider instance settings reads and patches |
| `@t3tools/client-runtime/provider-models` | `tui/src/t3-bridge/providers.ts` | Provider model list rows |
| `@t3tools/client-runtime/provider-settings-form` | `tui/src/t3-bridge/providers.ts` | Driver settings form fields |
| `@t3tools/client-runtime/provider-sign-in` | `tui/src/t3-bridge/providers.ts` | Provider sign-in status and choices |
| `@t3tools/client-runtime/provider-status` | `tui/src/t3-bridge/providers.ts` | Provider status summary |
| `@t3tools/client-runtime/provider-update` | `tui/src/t3-bridge/providers.ts` | Provider CLI update state |
| `@t3tools/client-runtime/provider-update-all` | `tui/src/t3-bridge/providers.ts` | Update all provider CLIs |
| `@t3tools/client-runtime/queued-run-edit` | `tui/src/t3-bridge/features.ts` | Queued message editing |
| `@t3tools/client-runtime/relative-time` | `tui/src/t3-bridge/providers.ts` | Relative time labels |
| `@t3tools/client-runtime/search-query-history` | `tui/src/t3-bridge/features.ts` | Recent search queries |
| `@t3tools/client-runtime/secret-request` | `tui/src/t3-bridge/features.ts` | Secret request card |
| `@t3tools/client-runtime/state/assets` | `tui/src/t3-bridge/state.ts` | Asset URLs |
| `@t3tools/client-runtime/state/attachment-uploads` | `tui/src/t3-bridge/state.ts` | Attachment upload queue |
| `@t3tools/client-runtime/state/attachments` | `tui/src/t3-bridge/state.ts` | Attachment commands and added order |
| `@t3tools/client-runtime/state/client-state` | `tui/src/t3-bridge/state.ts` | Client state layer the live subscriptions need |
| `@t3tools/client-runtime/state/entities` | `tui/src/t3-bridge/state.ts` | Entity atoms |
| `@t3tools/client-runtime/state/new-thread-project` | `tui/src/t3-bridge/state.ts` | Machine a new thread starts on |
| `@t3tools/client-runtime/state/scratch-project-title` | `tui/src/t3-bridge/state.ts` | Titles of project-less threads |
| `@t3tools/client-runtime/state/source-control` | `tui/src/t3-bridge/state.ts` | Source control commands |
| `@t3tools/client-runtime/state/thread-groups` | `tui/src/t3-bridge/state.ts` | Thread groups |
| `@t3tools/client-runtime/state/thread-history-merge` | `tui/src/t3-bridge/state.ts` | Merging loaded history |
| `@t3tools/client-runtime/state/thread-repositories` | `tui/src/t3-bridge/state.ts` | Repositories of a thread |
| `@t3tools/client-runtime/state/thread-undo` | `tui/src/t3-bridge/state.ts` | Undo of thread actions |
| `@t3tools/client-runtime/text-generators` | `tui/src/t3-bridge/providers.ts` | Text generator presets and names |
| `@t3tools/client-runtime/text-paste` | `tui/src/t3-bridge/features.ts` | Large paste rules |
| `@t3tools/client-runtime/thread-origin` | `tui/src/t3-bridge/state.ts` | Where a thread came from (parent, fork, workflow) |
| `@t3tools/client-runtime/thread-pull-requests` | `tui/src/t3-bridge/features.ts` | Pull requests of a thread |
| `@t3tools/client-runtime/thread-row-layout` | `tui/src/t3-bridge/features.ts` | Sidebar row layout |
| `@t3tools/client-runtime/usage-sources` | `tui/src/t3-bridge/providers.ts` | Usage limit sources |
| `@t3tools/client-runtime/work-log/run-folds` | `tui/src/t3-bridge/workLog.ts` | Folds of finished runs |

## Wave 3A live-state foundation

- `createLiveTuiStore` now constructs and exposes the real per-environment atom factories on `store.liveServices` (`server`, `projects`, thread shell/state/detail/commands, orchestration, filesystem, terminal, pull requests, issues, and VCS). Server keybindings are no longer omitted, so `serverConfig.keybindings` arrives live.
- `TuiAppState` carries additive faithful upstream slots (`environments`, `rawProjects`, `rawThreadShells`, active projection/queue/run-stop/subagents/context-window, keybindings, VCS, pull-request/issue/usage/terminal slots) without replacing the existing terminal projections.
- `saveClientSettingsOverride` atomically writes only the TUI-owned override at `~/.t3/tui/client-settings.json` (`0o600`, temp-file rename) and validates the exact merged settings before replacing the last good file.

---

## External Rendering, Highlighting & Native Build Dependencies

| Package | Purpose | Notes |
| --- | --- | --- |
| `tui` (`vercel-labs/tui`) | Terminal renderer, input/mouse/clipboard, immediate-mode primitives, `createTestApp` | Compiles cleanly through Rolldown + Porffor native |
| `@pierre/diffs` | Patch parsing (`@pierre/diffs/utils/parsePatchFiles`, `getFiletypeFromFileName`) | Uses `t3/patches/@pierre__diffs@1.7.0-beta.4.patch`; zero WASM |
| `rolldown` | Bundles `tui/src/main.ts` → single ESM `tui/dist/main.mjs` | Single-file output (`codeSplitting: false`), the input to the Porffor native compile |
| `porf` (`porffor`) | Ahead-of-time JS→C→native compiler (`bun run build:porf`) | Emits single ~11 MB native binary (`tui/dist/t3-tui`), ~70 ms full startup; uses pure-TS `NodeNetWebSocket` polyfill over `node:net`/`node:tls`/`node:crypto` |
| `rune-highlights` (native Rust C-ABI) | 80-language syntax highlighting (`native/rune-highlights-ffi/` + `tui/src/diff/runeBackend.ts`) | Built via `bun run build:highlights`; loaded from `librune_highlights_ffi.dylib` over `bun:ffi` (Bun), statically linked from `librune_highlights_ffi.a` and resolved over `node:ffi` (Porffor native); zero WASM, zero regex fallback |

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

## Wave 2 native integration

- **Native Rust markdown:** assistant Markdown is rendered through `t3_md_render_json` in the shared Rust `rune-highlights` library. The Rust renderer uses `pulldown-cmark` with GFM tables, task lists, footnotes, strikethrough, autolinks, `rune-kit` streaming stabilization, and `rune-highlights` syntax tokenization for fenced code. If the shared library is unavailable, the terminal falls back to the TypeScript markdown renderer without changing the application shell.
- **Embedded terminal:** `native/ghostty-vt-ffi/` builds the `libghostty-vt` FFI bridge and Zig compile cache. `lib/` and `.build/` are intentionally ignored. The TUI terminal drawer uses the native emulator when present and otherwise falls back to the ANSI emulator while preserving the same tab, resize, key-encoding, and scrollback API.
- **Adaptive diff right panel:** the diff drawer hosts the integrated Diff/Files/Turns right panel. It uses the shared syntax highlighter, canonical review ordering, adaptive dark/light/ANSI palettes, mouse and keyboard tab switching, hunk navigation/copying, compact file selection, and direct modal diff preservation.
- **Workspace views:** the shell switches the central workspace among Threads, PRs, Issues, Usage, and Workflows without leaving the integrated renderer.
- **Pane resizing:** `PaneSplitter` owns mouse drag capture across pane boundaries. `Alt+Left`/`Alt+Right` resize the sidebar and `Alt+Shift+Left`/`Alt+Shift+Right` resize the diff drawer.

### Wave 2 vertical parity matrix

| Vertical | Integrated surface | Status |
| --- | --- | --- |
| 1. Shell/thread interactions | Sidebar, transcript, prompts, modals, command palette | Integrated |
| 2. Native Rust markdown | Thread markdown + fenced syntax highlighting | Integrated with fallback |
| 3. Thread find and user input | `Ctrl+F`, match navigation, multi-select prompts | Integrated |
| 4. Composer infrastructure | Drafts, autocomplete, undo, controlled composer | Integrated |
| 5. Composer controls/history/stash | Model/effort/mode/runtime pills, prompt history, `/stash`, `/pop` | Integrated |
| 6. Adaptive diff right panel | Diff/Files/Turns drawer tabs and modal diffs | Integrated |
| 7. Ghostty VT terminal drawer | `Ctrl+J`, multi-tab terminal, resize/input forwarding | Integrated with fallback |
| 8. Workspace views | Threads/PRs/Issues/Usage/Workflows | Integrated |

Build the terminal FFI artifacts with `bun run build:vt`: shared libraries for Bun (`libt3-ghostty-vt` + `libghostty-vt`) and their static archives, which `scripts/build-porf.ts` links into `tui/dist/t3-tui` together with `librune_highlights_ffi.a`. The binary exports the C ABI symbols listed in `scripts/native-ffi.ts` and resolves them from itself, so it is a single file with no native libraries beside it.

