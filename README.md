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
- macOS on Apple silicon, or Linux on x64 or arm64.
- Linux: glibc ≥ 2.38 and shared `libssl`/`libcrypto` ≥ 3.1, `libuv` ≥ 1.49, `libbrotli` and `libzstd` (e.g. Ubuntu 26.04, Debian 13, Fedora, Arch). On macOS they are linked in statically.
- A terminal with truecolor and mouse support. Kitty-graphics-capable terminals (Ghostty, Kitty, WezTerm) additionally get inline images and provider icons.

## Install

t3.tui ships as a single native binary (compiled with [Porffor](https://github.com/CanadaHonk/porffor)) with its native libraries linked in. It does not need Node or Bun at runtime.

**Homebrew** (macOS, Linux)

```bash
brew install ducan-ne/tap/t3-tui
```

**Manual** — download the archive for your platform (`darwin-arm64`, `linux-arm64`, `linux-x64`) from the [latest release](https://github.com/ducan-ne/t3.tui/releases/latest):

```bash
mkdir -p ~/.local/bin
curl -fsSL https://github.com/ducan-ne/t3.tui/releases/latest/download/t3-tui-darwin-arm64.tar.gz | tar xz -C ~/.local/bin
```

Then run `t3-tui` (with `~/.local/bin` on your `PATH`; any directory works). Verify manual downloads with `SHA256SUMS` from the release. Binaries are unsigned; if macOS Gatekeeper blocks a browser-downloaded file, run `xattr -d com.apple.quarantine t3-tui`.

### Upgrading

- Homebrew: `brew upgrade t3-tui`
- Manual installs: `t3-tui upgrade` downloads the latest release, verifies its checksum and replaces the binary in place (`t3-tui upgrade --check` only reports). It needs write access to the binary's directory.

## Usage

```text
t3-tui [options]

  --url <origin>            Explicit T3 server HTTP origin (e.g. http://127.0.0.1:3773)
  --token <token>           Bearer or one-time pairing token
  --base-dir <path>         Override T3 home directory (default: ~/.t3)
  --offline                 Run in local offline UI mode without connecting
  -v, --version             Print the t3-tui version
  -h, --help                Show this help message
```

With no flags, t3-tui discovers a local T3 server through `~/.t3/userdata/server-runtime.json` (or `$T3_HOME`) and mints a local session token via `t3 auth session issue`. If no local server is running, the first-run dialog can start `npx t3 serve` once or remember auto-start for this machine. TUI-owned state lives under `~/.t3/tui/` (override with `T3_TUI_CONFIG_DIR`); t3-tui never writes to the server's `~/.t3/userdata/`.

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

Every command is named as in T3 Code (`sidebar.toggle`, `chat.new`, …); the few the web client lacks are `tui.*` (`tui.settings.toggle`, `tui.view.pullRequests`, …). The effective keymap is T3 Code's defaults, overridden by your T3 server's keybindings, plus a terminal layer: chords a terminal can type for commands whose web chord it cannot (Cmd, Ctrl+Shift+letter, Ctrl+Enter, …). Override that layer in `~/.t3/tui/keybindings.json`, a list of `{ "key", "command", "when"? }` rules shaped like T3 Code's. Settings → Keybindings edits both the server chord and the terminal chord of every command, and the command palette lists every command with its chord, so a command with no chord you can type stays reachable.

## Development

Bun is used as the development toolchain (install, tests, bundling, dev runs). It is not a supported way to run t3.tui: the product is the native binary.

```bash
git clone --recurse-submodules https://github.com/ducan-ne/t3.tui
cd t3.tui
bun install
bun run build:highlights && bun run build:vt   # native libs (needs Rust and zig 0.17); required by the test suite and build:porf
bun run typecheck
bun test
bun run dev            # quick iteration: runs from source under Bun
bun run build:porf     # build the native binary at tui/dist/t3-tui (needs Porffor, see below)
```

`t3/` is a git submodule of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code), pinned to a specific commit. See [`INTEGRATION.md`](./INTEGRATION.md) for the import boundary, submodule workflow, and how to bump it.

### Native build

`bun run build:porf` bundles the app with Rolldown and compiles it to a native binary with `porf native`, statically linking the native libraries from `bun run build:highlights` (Rust) and `bun run build:vt` (zig) into the single file `tui/dist/t3-tui`. Release builds use Porffor `alpha-27` (set `PORF_BIN` to point at a specific `porf`). Porffor statically links OpenSSL, libuv, brotli and zstd, so their development packages must be installed on the build machine (`brew install openssl libuv brotli zstd` or the `-dev` packages on Linux). A release build takes 10+ minutes.

### Layout

- `tui/src/t3-bridge/` — single import boundary into `@t3tools/*`.
- `tui/src/platform/` — persistence, server discovery, auth, connectivity.
- `tui/src/state/` — reactive runtime and view-model projections.
- `tui/src/composer/` — multiline composer with triggers, mentions and undo.
- `tui/src/diff/` — diff, markdown and syntax highlighting.
- `tui/src/ui/` — immediate-mode UI (sidebar, thread feed, dialogs, panels).
- [`PARITY.md`](./PARITY.md) — parity with the T3 Code web client, generated from [`parity/manifest.json`](./parity/manifest.json) and enforced by `bun run check:parity`.

## Releasing

Bump `version` in `tui/package.json`, commit, then push a matching tag:

```bash
git tag v0.1.3 && git push origin v0.1.3
```

The release workflow runs the checks, builds native binaries for macOS (Apple silicon) and Linux (x64 and arm64), verifies the tag against the package version, and publishes `t3-tui-<platform>.tar.gz` archives with checksums. It then updates the Homebrew formula in [`ducan-ne/homebrew-tap`](https://github.com/ducan-ne/homebrew-tap) (needs the `HOMEBREW_TAP_TOKEN` secret). Run the workflow manually (`workflow_dispatch`) for a dry run that builds without publishing.

## License

[MIT](./LICENSE). Parts of the logic and tests are ported from [T3 Code](https://github.com/pingdotgg/t3code) (MIT, © T3 Tools Inc.), which is included as a submodule.
