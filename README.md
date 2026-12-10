# t3.tui

A native terminal frontend for [T3 Code](https://github.com/pingdotgg/t3code). It connects to a running T3 server and gives you the T3 Code workflow — threads, agents, diffs, files, terminals — without leaving your terminal.

Built on [`vercel-labs/tui`](https://github.com/vercel-labs/tui) and the same `@t3tools/client-runtime`, `@t3tools/contracts` and `@t3tools/shared` packages the T3 Code apps use.

> **Status:** 0.1 — early release. Expect rough edges. This is an independent community project and is not affiliated with T3 Tools Inc.

## Features

- **Sidebar inbox** — Pinned / Active / Working / Snoozed / Settled sections, project grouping, search, snooze, archive.
- **Streaming thread view** — messages, thinking, tool cards, plans, subagents, approvals and user-input prompts, markdown with syntax highlighting, clickable links.
- **Composer** — multiline editor with `@` mentions, `/` commands, `$` skills, `#` references, undo, prompt history, stash, and a provider/model/effort/permissions picker.
- **Right panel** — workspace files, diffs, pull requests, issues, turns and side chat.
- **Terminal drawer** — real PTY sessions rendered through libghostty-vt.
- **Command palette, thread search, settings, usage dashboard** — settings stay in sync with the T3 server.
- **Offline mode** — explore the UI without a server.

## Requirements

- A running T3 Code server (desktop app or `t3` server) on the same machine, or a reachable remote one.
- [Node.js](https://nodejs.org) ≥ 24 to run the release bundle, or [Bun](https://bun.sh) to run from source.
- A terminal with truecolor and mouse support. Kitty-graphics-capable terminals (Ghostty, Kitty, WezTerm) additionally get inline images and provider icons.

## Install

Download `t3-tui.mjs` from the [latest release](https://github.com/ducan-ne/t3.tui/releases/latest):

```bash
curl -fsSL https://github.com/ducan-ne/t3.tui/releases/latest/download/t3-tui.mjs -o t3-tui
chmod +x t3-tui
./t3-tui
```

## Usage

```text
t3-tui [options]

  --url <origin>            Explicit T3 server HTTP origin (e.g. http://127.0.0.1:3773)
  --token <token>           Bearer or one-time pairing token
  --base-dir <path>         Override T3 home directory (default: ~/.t3)
  --offline                 Run in local offline UI mode without connecting
  --probe-connect           Connect headlessly, print JSON status snapshot, and exit
  --no-auto-issue-token     Never mint a local session token (read-only verification)
  --probe-timeout-ms <ms>   Timeout for --probe-connect (default: 8000)
  -v, --version             Print the t3-tui version
  -h, --help                Show this help message
```

With no flags, t3-tui discovers a local T3 server through `~/.t3/userdata/server-runtime.json` (or `$T3_HOME`) and mints a local session token via `t3 auth session issue`. TUI-owned state lives under `~/.t3/tui/` (override with `T3_TUI_CONFIG_DIR`); t3-tui never writes to the server's `~/.t3/userdata/`.

### Key bindings

| Key | Action |
| --- | --- |
| `Ctrl+K` | Command palette |
| `Ctrl+N` | New thread |
| `Ctrl+F` | Find in thread |
| `Ctrl+I` | Thread details |
| `Ctrl+D` | Right panel (files, diff, PRs, …) |
| `Ctrl+J` | Terminal drawer |
| `Alt+1`…`Alt+9` | Switch terminal tabs |
| `Ctrl+,` | Settings |
| `g` (sidebar) | Toggle inbox / project grouping |

Keybindings follow your T3 Code keybinding configuration where applicable.

## Development

```bash
git clone --recurse-submodules https://github.com/ducan-ne/t3.tui
cd t3.tui
bun install
bun run dev            # run from source with Bun
bun run dev:node       # run from source with Node >= 24
bun run typecheck
bun run build:highlights && bun run build:vt   # native libs, needed by the test suite
bun test
bun run build          # bundle to tui/dist/main.mjs
```

Tests exercise the optional native libraries, so build them first (see below) — CI does.

`t3/` is a git submodule of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code), pinned to a specific commit. See [`INTEGRATION.md`](./INTEGRATION.md) for the import boundary, submodule workflow, and how to bump it.

### Optional native acceleration

Two native libraries are used when present and have pure-TypeScript fallbacks otherwise:

```bash
bun run build:vt          # libghostty-vt terminal emulation (requires zig; set ZIG=/path/to/zig)
bun run build:highlights  # rune-highlights syntax highlighter (requires a Rust toolchain)
```

### Layout

- `tui/src/t3-bridge/` — single import boundary into `@t3tools/*`.
- `tui/src/platform/` — persistence, server discovery, auth, connectivity.
- `tui/src/state/` — reactive runtime and view-model projections.
- `tui/src/composer/` — multiline composer with triggers, mentions and undo.
- `tui/src/diff/` — diff, markdown and syntax highlighting.
- `tui/src/ui/` — immediate-mode UI (sidebar, thread feed, dialogs, panels).
- [`PARITY.md`](./PARITY.md) — behavior parity with T3 Code Desktop and how it is verified.

## Releasing

Bump `version` in `tui/package.json`, commit, then push a matching tag:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

The release workflow verifies the tag against the package version, runs checks, and publishes `t3-tui.mjs` with checksums.

## License

[MIT](./LICENSE). Parts of the logic and tests are ported from [T3 Code](https://github.com/pingdotgg/t3code) (MIT, © T3 Tools Inc.), which is included as a submodule.
