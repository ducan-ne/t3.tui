# Settings, theme, diagnostics, safety, and usage

## Sub-features

- **Two-pane Settings modal (`Ctrl+,`, `/settings`, palette `Open settings`, sidebar footer `Settings`)**:
  - Left category rail with `/ Search` input (`/` or `Ctrl+F` focuses search; typing any printable character while the rail has focus also starts search; no per-category counts and no nav footer) and 15 categories in 5 T3 Code Web groups (`ui/settings/catalog.ts`, `twoPane.ts`):
    - *(Preferences — hidden heading)*: `General`, `Appearance`, `Chat`, `Diffs & pull requests`, `Keybindings`.
    - **Agents**: `Providers`, `Threads`.
    - **Code**: `Projects`, `Source control & issues`, `Worktrees`.
    - **Connections**: `Environments`.
    - *(More — hidden heading)*: `Maintenance`, `Labs`, `About`, **`TUI`** (single dedicated TUI config category).
  - Right detail pane: breadcrumb `Settings / <Category>` (or `Settings / Search`), `[× Close]`, rows starting directly below the breadcrumb (no `Scope: device + env` line when idle; transient status row appears only during capture/edit/search/error), and footer hints (`↑↓ navigate · Enter edit · ←/→ cycle · / search · Esc close`).
  - `Escape` unwinds in order: shortcut capture -> inline text edit -> search filter -> close modal. `Ctrl+,` also toggles Settings closed.
  - Category placement matching T3 Code Web: Time format and Confirmations in `General`; Chat Width, Word Wrap, Math Rendering, Sidebar Row Layout, and Sidebar Branch Row in `Appearance`; Composer (`Rich Text Composer`, `Send Shortcut`, `Show Skills in / Menu`), Follow-ups, `Tool Call Visibility`, and Screen reader in `Chat`; Diffs and Pull requests in `Diffs & pull requests`; Connection (`Status`, `Server`, `Environment`, `Reconnect`), `Server version`, and `Capabilities` in `Environments`; `Background Activity Profile` in `Maintenance`.
- **Dedicated `TUI` category**: holds all TUI-only preferences and runtime diagnostics — **Interface** (`Theme Polarity`, `Icon Style`), **Runtime** (`TUI version`, `Runtime`, `Native backends`, `Kitty graphics`), and **Storage** (`Config dir`, `Session storage`, `Cache dir`).
- **P0 Settings Safety (`state/serverSettingsSafety.ts`, `ui/settings/shared.ts`, `tui/test/ui/settingsSafety.test.ts`)**:
  - Server-scoped rows pass through `assertSafeServerSettingsPatch` (allowlist of scalar keys + `setModelFavorites`, `setModelsHidden`, `setProviderModelOrder`; blocks 17 forbidden container keys including `providerInstances`, `favorites`, `providerModelPreferences`, `projectSettingsOverrides`, `mcpServers`, `backgroundActivity`).
  - Enabling/disabling a provider in `Providers & Models` (`Space` or `t`; `Enter` folds models; `f` favorite; `h` hide) calls `actions.upsertProviderInstance` (`server.mutateProviderInstance`), NEVER `server.updateSettings`.
- **Local TUI config storage (`T3_TUI_CONFIG_DIR`)**:
  - `client-settings.json`: written atomically (temp + rename, mode `0600`), deep-merged over defaults + desktop settings except `ATOMIC_REPLACE_KEYS = {"threadDetailsItems"}` which replaces atomically.
  - `theme-polarity.json`: persists `Theme Polarity` (`system` / `light` / `dark`) live.
  - `icon-style.json`: persists `Icon Style` (`nerd` / `unicode`).
- **Theme resolution and solid surfaces (`platform/terminalTheme.ts`, `ui/theme.ts`)**:
  - Priority: `T3_TUI_THEME` (`light`/`dark`/`system`) > `clientSettings.theme` > `system`.
  - `system` polarity order: OSC 11 background probe (60 ms timeout, skipped on non-TTY / `T3_TUI_TEST`) -> `COLORFGBG` -> macOS `AppleInterfaceStyle` -> `dark`.
  - Elevated modals/popovers render with solid hex surface palettes (`styles.surfaces.modal`, `styles.surfaces.popover`) instead of terminal-default inverse fills.
- **About**: `Version` and `License`.
- **Usage dashboard (`ui/workspace/usageView.ts`, sidebar footer `Usage`, palette `Switch view: Usage`, `/usage`)**:
  - Header controls: `[refresh rates]`, `Range [7d] [30d] [90d] [all]` (`all` queries 3650 days and persists `usageRange` to `client-settings.json`), optional `[model: … ×]` chip, and `Environment: … · Model filter: … · since → until`.
  - Connected cards/sections: `Total Cost`, `Total Tokens`, `Cache Hit %`, `Active Window`, `Daily cost & tokens`, `Pooled rate limits` (or `No provider rate-limit windows reported.`), plus Provider/Model/Project tables.
  - Disconnected/loading states: `⚠ Environment disconnected`, `⚠ Environment error`, `Loading usage summary…`, `⚠ Usage data error`.

## How to get to it (user POV)

Press `Ctrl+,`, type `/settings`, click the sidebar footer settings button, or open the command palette (`Ctrl+K`) and run `Open settings`. Move through the 13 categories with `↑`/`↓`, press `Enter` or `→` to edit rows, press `/` or `Ctrl+F` to search across all settings, and press `Escape` to unwind and close. Open Usage via `/usage`, the sidebar footer button, or the command palette.

## Driving it with verify-tui-pty.py

Deterministic offline scenario verifying two-pane Settings (`Ctrl+,`), fuzzy search, and the dedicated `TUI` category (`Theme Polarity`, `Icon Style`, `Native backends`, `Config dir`) — always pass scratch `--config-dir` when testing mutations:

```json
[
  {"type":"wait_text","contains":"Ask anything...","timeout_ms":5000},
  {"type":"key","name":"ctrl+,"},
  {"type":"wait_text","contains":"Settings / General","timeout_ms":2500},
  {"type":"wait_text","contains":"Agents","timeout_ms":1500},
  {"type":"snapshot","name":"settings-general"},
  {"type":"type","text":"/Theme"},
  {"type":"wait_text","contains":"Settings / Search","timeout_ms":2000},
  {"type":"wait_text","contains":"Theme Polarity","timeout_ms":2000},
  {"type":"snapshot","name":"settings-search"},
  {"type":"key","name":"escape"},
  {"type":"wait_text","contains":"Settings / General","timeout_ms":2000},
  {"type":"type","text":"/TUI"},
  {"type":"wait_text","contains":"TUI","timeout_ms":2000},
  {"type":"key","name":"enter"},
  {"type":"wait_text","contains":"Settings / TUI","timeout_ms":2000},
  {"type":"wait_text","contains":"Native backends","timeout_ms":2000},
  {"type":"snapshot","name":"settings-tui"},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"settings-closed"}
]
```

For P0 settings-safety proof alongside PTY checks, run `bun test tui/test/ui/settingsSafety.test.ts` (all 5 tests must pass, including the static audit forbidding `providerInstances` in `updateServerSettings`).

In connected mode:

- **Providers & Models**: verify folding (`Enter`) and only test `Space` toggle on a disposable/intended provider while asserting no `Blocked unsafe raw server.updateSettings patch` error appears.
- **Usage**: open via `/usage` or sidebar `Usage`, click `[7d]` / `[90d]` / `[all]` and `[refresh rates]`, and assert visible headings (`Total Cost`, `Daily cost & tokens`, `Pooled rate limits`) and date-window updates rather than exact cost numbers.

## Gotchas

- The old tabs (`Connection`, `Models`, `Display`) no longer exist at top level; do not `wait_text` for `Connection` on opening Settings (wait for `Settings / General` or `Preferences`).
- `T3_TUI_THEME` takes precedence over persisted `theme-polarity.json` and OSC 11 probing; unset it when testing live `Theme Polarity` changes.
- Editing local settings writes to `client-settings.json`, `theme-polarity.json`, or `icon-style.json` inside `T3_TUI_CONFIG_DIR`. Always use scratch `--config-dir` (automatic in `verify-tui-pty.py`).
- Offline/disconnected Usage renders `⚠ Environment disconnected`, which proves error handling only, not the live Usage dashboard.
- `Diagnostics` may display local filesystem paths (safe for local evidence), but never include session tokens or `~/.t3/tui/local-session.json`.
- `bun scripts/doctor-tui.ts` runs `scripts/check-test-parity.ts` automatically; diagnostics proof does not replace test-parity or `settingsSafety.test.ts`.
