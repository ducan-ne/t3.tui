# Parity audit — unit D2a: Settings: general, appearance (themes, typography), chat, diffs, threads, archived, worktrees, maintenance

You are auditing one domain of feature parity between the upstream T3 Code web client and t3.tui, a terminal client meant to fully replace it. Repository: `/Users/anduc/projects/t3.tui` (a shared checkout; other agents read it at the same time).

## Hard rules: READ-ONLY
- Do not create, edit, delete, move or format any file anywhere. No `git` command that writes (add, commit, checkout, stash, reset, restore, switch). No builds, tests, installs, servers, or network calls.
- Never read or touch `~/.t3/`.
- Allowed: reading files, `rg`/`grep`, `ls`, `sed -n`, `git log/show/blame/diff` (read-only), and `bun -e` snippets that only read JSON files.
- Your only output is your final message (format below).

## Background
- Upstream spec: the `t3/` submodule (pingdotgg/t3code at 7e2d295). Web client: `t3/apps/web/src`. Shared by web and TUI: `t3/packages/client-runtime/src` (commands, atoms, RPC wrappers), `t3/packages/contracts/src` (wire schemas, `WS_METHODS`, keybinding commands), `t3/packages/shared/src` (keybinding defaults and `when` parsing, `applyServerSettingsPatch`). Server: `t3/apps/server/src`.
- TUI: `tui/src` (product), `tui/test` (tests). Entry points worth knowing: `tui/src/app.ts` (key dispatch, views), `tui/src/platform/keybindings.ts`, `tui/src/composer/`, `tui/src/state/runtime.ts` (server reads and writes), `tui/src/state/serverSettingsSafety.ts` (a guard that blocks some settings writes), `tui/src/ui/` (sidebar, thread view, settings in `ui/settings/`, workspace panels), `tui/src/terminal/`, `tui/src/diff/`. The TUI reaches `@t3tools/*` only through `tui/src/t3-bridge/`.
- Goal: everything a user can do in upstream web must be doable in the TUI, with the same semantics and the same server write path (same RPC method and the same payload shape). Only what is physically impossible in a terminal (WebView, iframe, live web preview, pixel streams) may be exempt, and only as a proposal a human approves.
- Do not trust `PARITY.md`, `T3_TEST_PORT_MATRIX.*` or `.agents/skills/verify-t3-tui/features/*`; they are unverified claims. Verify against code.

## Machine-generated facts (trust these)
- `parity/domains.json` → your checklist: `domains[].id === "D2a"` has `files` (web files with user-action handler counts), `routes`, `keybindingCommands`, `serverSettings`, `clientSettings`, `rpcMethods`, `orchestrationCommands`, `webTests`. Print it with:
  `bun -e 'const d=JSON.parse(await Bun.file("parity/domains.json").text()); console.log(JSON.stringify(d.domains.find(x=>x.id==="D2a"),null,1))'`
- `parity/inventory.json` → details per item: `commands.static[]` (keybinding command, default bindings with `when`, web/tui references), `commands.paletteItems[]` (upstream command palette item `value`s like `action:add-project`), `settings.server[]` / `settings.client[]` (type, default, `patchSemantics` probed through the real `applyServerSettingsPatch`, `requiredScopes`, `webMentions`, `tuiMentions`), `settings.writePaths` (the `server.updateSettings` payload, including `providerInstanceMutation`), `rpc.methods[]` (payload schema, `webCallSites`, `tuiCallSites`), `rpc.orchestrationCommands[]` (dispatched through `orchestration.dispatchCommand` as `{type: ...}`), `handlers[]` (per web file: action handlers by kind, hotkey hooks). Example:
  `bun -e 'const i=JSON.parse(await Bun.file("parity/inventory.json").text()); console.log(JSON.stringify(i.settings.server.find(x=>x.key==="providerInstances"),null,1))'`

## Output: JSONL rows, one JSON object per line, exactly this shape
{ "id", "kind": "command|setting|route|action|rpc|layout", "upstream": "t3/...:line", "behavior": "<1 sentence>", "tui": "tui/src/...:line"|null, "tuiTest": "tui/test/...::<test name>"|null, "status": "ported|partial|missing|terminal-alt|n/a", "keymap": { "command": "<upstream id | tui.*>", "upstreamChord", "terminalChord", "encodable": bool }, "writePath": { "rpc", "payloadShape" }|null, "upstreamTests": ["t3/apps/web/..."], "priority": "P0|P1|P2", "note" }

Field rules:
- `id`: `D2a:<kind>:<slug>`, unique. Slug: the command id for commands; `server.<key>` / `client.<key>` for settings; the route path for routes; the method for rpc; `cmd.<type>` for an orchestration command (kind `rpc`); a kebab-case name for actions and layout.
- `upstream`: file:line in `t3/apps/web/src` of the control or handler that performs it (for a setting: the control that edits it; for rpc: a web call site).
- `behavior`: what the user does and what happens, one sentence.
- `tui`: file:line in `tui/src` implementing it, else null. `tuiTest`: an existing test in `tui/test` exercising it (`path::test name`), else null. Never invent paths or names.
- `status`: `ported` = same behavior and same write path in the TUI (tests are a separate field); `partial` = only part of it (say exactly what is missing in `note`); `missing` = absent; `terminal-alt` = impossible as-is in a terminal, and `note` proposes a concrete terminal alternative plus a TUI setting name to toggle it (e.g. `tui.images.renderMode`); `n/a` = nothing to port, with the reason in `note` (e.g. browser-only chrome, server-only command, no web entry point). `terminal-alt` and `n/a` are proposals; be conservative with them.
- `keymap`: required for every row with a user action (kinds action, command, setting, route); null for pure rpc rows. `command` = the upstream keybinding command id if one exists (`commands.static`), else the upstream palette item value (`commands.paletteItems`), else a proposed `tui.<area>.<verb>`. `upstreamChord` = upstream default chord or null. `terminalChord` = the TUI chord today or null. `encodable` = whether the upstream chord can reach a terminal app unambiguously: false for mod/cmd/super chords and for ctrl+i (≡tab), ctrl+m (≡enter), ctrl+j (≡LF), ctrl+[ (≡esc), ctrl+h (≡backspace) without the kitty keyboard protocol.
- `writePath`: required for every row that changes server state (a write over RPC); client-only state (UI state, local storage, TUI-local files) has `writePath: null` and says so in `note`. `rpc` = method (e.g. `server.updateSettings`, `orchestration.dispatchCommand`), `payloadShape` = the exact upstream payload shape with discriminators, e.g. `{patch:{mcpServers:{[name]:entry|null}}}`, `{patch:{}, providerInstanceMutation:{operation:"upsert", instanceId, instance}}`, `{type:"thread.archive", commandId, threadId}`. Compare the TUI's payload with web's: a different method or payload shape is not `ported`. Settings patches must be built from the latest server state; note where either side does not.
- `upstreamTests`: web test files from your checklist that cover this behavior.
- `priority`: P0 = core to replacing the desktop app, P1 = important, P2 = rare or cosmetic.
- `note`: short and concrete; cite evidence (file:line) for anything non-obvious.

## Coverage rules
1. Every checklist item appears: each route (kind `route`), each settings key (kind `setting`), each rpc method and orchestration command (kind `rpc`; if an action row already covers it, still add the rpc row and point to the action id in `note`), each keybinding command (kind `command`), and each web test in at least one row's `upstreamTests` (if a test covers behavior that has no row yet, add the row).
2. Every user action in every checklist file: buttons, menu and context-menu items, form fields, toggles, drags, hover affordances, keyboard handlers, dialogs and their confirm/cancel paths. A file's `actionHandlers` count is a floor: a file with 20 handlers usually holds many distinct actions. Do not stop at the main flows.
3. Every action needs a keyboard path in the TUI mapped to an upstream command id (see `keymap`). Propose `tui.*` ids only when upstream has none.
4. `partial` is not done. Be strict: `ported` needs the same semantics and the same write path.
5. Flag TUI guards that block upstream writes (e.g. `tui/src/state/serverSettingsSafety.ts`) in the `note` of every affected row.

## Final message
Only the JSONL rows: no prose, no headings, no code fences. If you must stop early, end with one line `{"id":"D2a:meta:truncated","note":"<what remains>"}`.

## Unit notes (D2a)
- `components/settings/SettingsPanels.tsx` holds the General, Chat, Diffs, Threads and Maintenance panels; Appearance is `AppearanceSettingsPanel` plus the theme editor/import/CSS files and typography/font pickers. Archived threads (`ArchivedThreadsPanel`) writes orchestration commands; worktrees (`WorktreesSettings`).
- Client settings (most of your `clientSettings`) persist locally in web (`persistClientSettingsPatch` shallow merge in `hooks/useSettings.ts`); keys that also exist in ServerSettings go to `server.updateSettings` via `splitPatch`. Find where the TUI stores its client settings and whether it uses the same merge.
- Web-only visuals (CSS themes, fonts, animations) are candidates for `terminal-alt` (e.g. map the theme palette to terminal colors) — propose concretely, don't wave them away.
- TUI to read first: `tui/src/ui/settings/` (`catalog.ts`, `twoPane.ts`, `shared.ts`), `tui/src/ui/theme.ts`, `tui/src/state/serverSettingsSafety.ts`.
