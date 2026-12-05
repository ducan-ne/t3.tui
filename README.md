# t3.tui

Terminal UI frontend for [T3 Code](https://github.com/pingdotgg/t3code), built on [`vercel-labs/tui`](https://github.com/vercel-labs/tui) and connected directly to the T3 server using `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` via the `t3/` git submodule.

## Architecture

- `t3/` — Git submodule of `t3code` (local `--reference` checkout during development; switch with `bun run t3:remote origin|fork` before pushing).
- `tui/src/t3-bridge/` — Single import boundary into `@t3tools/*` (tracked in [`INTEGRATION.md`](./INTEGRATION.md)).
- `tui/src/platform/` — Node/Bun persistence (`~/.config/t3-tui`), local T3 server discovery, DPoP/token auth, connectivity & wakeups.
- `tui/src/state/` — `AtomRegistry` reactive bridge, `Connection` runtime, `ServerSettings` live sync, and TUI view-model store.
- `tui/src/composer/` — Self-built multiline TUI composer primitive with triggers (`@`, `/`, `$`, `#`), inline mention segments, undo grouping, keybindings, and tests ported from `t3code`.
- `tui/src/diff/` — Terminal diff & syntax highlighting powered by `@pierre/diffs` + `@pierre/highlights` (with pure-TS fallback and clean highlighter interface for future FFI engines like `rune-highlights`).
- `tui/src/ui/` — Immediate-mode terminal UI built with `vercel-labs/tui` (sidebar, streaming thread feed, tool cards, approval/user-input prompts, diff viewer, command palette, settings dialog).

## Commands

```bash
bun install           # Install workspace dependencies + apply t3 patches
bun run dev           # Run TUI with Bun
bun run dev:node      # Run TUI with Node >=24
bun run build         # Bundle tui/src/main.ts -> tui/dist/main.mjs with Rolldown
bun run start         # Run bundled dist/main.mjs
bun run typecheck     # Type-check tui/
bun test              # Run unit and headless TUI snapshot tests
bun run sync:t3       # Re-sync workspace packages/catalog/patches after bumping t3/
bun run t3:remote     # Switch t3 submodule URL (local | origin | fork)
```
