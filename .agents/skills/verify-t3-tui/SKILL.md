---
name: verify-t3-tui
description: Verify the real compiled t3.tui terminal application in a PTY. Use when changing or reviewing terminal UI behavior, native FFI loading, input handling, resize behavior, or user-visible parity.
---

# Verify t3.tui

This skill drives the real user surface: the compiled `./tui/dist/t3-tui` binary running in a pseudo-terminal. It does not use `createTestApp`, internal state setters, or a mock terminal. It captures terminal frames, raw ANSI, ANSI telemetry, stderr, exit status, resize actions, mouse events, and teardown details.

Prefer offline mode for deterministic smoke coverage and layout/chrome checks. Use live mode for features that need real threads, models, usage, pull requests, issues, workflows, terminal sessions, or workspace files. Never write to `~/.t3/userdata/`; that directory belongs to the T3 server and desktop app. TUI-owned state belongs under `~/.t3/tui/` or a temporary `T3_TUI_CONFIG_DIR`.

## Launch

The primary launch command is embedded in the driver and defaults to:

```sh
./tui/dist/t3-tui
```

The binary must remain beside its native libraries in `tui/dist/`:

```text
tui/dist/t3-tui
tui/dist/librune_highlights_ffi.dylib
tui/dist/libt3-ghostty-vt.dylib
tui/dist/libghostty-vt.1.0.2.dylib
```

Do not move the binary away from those libraries. On this checkout they are loaded dynamically at runtime. `scripts/build-porf.ts` is the rebuild path, but do not run it as part of routine verification unless the task explicitly asks for a rebuilt Porffor binary (or `doctor-tui.ts` flags `binary_freshness` as stale).

Minimal offline launch:

```sh
TERM=xterm-256color TERM_PROGRAM=rex \
python3 scripts/verify-tui-pty.py \
  --offline \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-evidence \
  --config-dir /tmp/verify-t3-tui-state/config
```

The default scenario waits for `t3.tui` in the first frame and writes a `boot` snapshot. Ready means the top bar contains `t3.tui`, the sidebar and composer (`Ask anything...`) are visible, and stderr is empty. Live TTY boots default to Nerd Font chrome icons (`T3_TUI_ICONS=unicode` switches to plain Unicode fallback). Passing `TERM_PROGRAM=rex` (or `kitty`/`ghostty`/`WezTerm`) enables Kitty graphics protocol overlays.

P0 isolation behavior in `scripts/verify-tui-pty.py`:

- The driver always sets `T3_TUI_CONFIG_DIR` to `--config-dir` (or `<evidence-dir>/isolated-tui-config`) and refuses any path inside `~/.t3`.
- In `--offline` mode, the driver also sets `T3_HOME=<evidence-dir>/isolated-t3-home` so `~/.t3/userdata/` is never accessed.
- When neither `--token`/`--url` nor `T3_AUTH_TOKEN`/`T3_SERVER_URL`/`T3_ORIGIN` is supplied, the driver sets `T3_TUI_NO_AUTO_ISSUE_TOKEN=1` so automated runs do not mint or persist tokens silently.

Live mode omits `--offline` and discovers the server from `~/.t3/userdata/server-runtime.json`, authenticating via an explicit `T3_AUTH_TOKEN` (or `--token`) because the driver isolates `T3_TUI_CONFIG_DIR`:

```sh
T3_AUTH_TOKEN="<session-token>" \
python3 scripts/verify-tui-pty.py \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-live-evidence
```

Never copy tokens or `~/.t3/tui/local-session.json` into evidence, logs, or scenarios.

A source launch is useful only for diagnosis of the harness itself:

```sh
python3 scripts/verify-tui-pty.py \
  --cmd 'bun tui/src/main.ts' \
  --offline \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-source-evidence
```

## Doctor

Run this first whenever the binary, FFI loading, server connectivity, or verification result looks wrong:

```sh
bun scripts/doctor-tui.ts
```

For isolated offline verification (without touching `~/.t3/userdata/` or probing a live server):

```sh
T3_HOME=/tmp/verify-t3-home bun scripts/doctor-tui.ts --offline
```

The doctor is read-only with respect to the repository and `~/.t3/userdata/`. It checks:

1. `binary_and_colocated_native_libraries`: `tui/dist/t3-tui` and its 5 co-located native library paths.
2. `binary_freshness`: `tui/dist/t3-tui` mtime is at least as new as every `.ts`/`.tsx` file under `tui/src/`.
3. `dynamic_linkage`: `otool -L` on macOS or `ldd` on Linux, including the ghostty-vt wrapper's `@rpath/libghostty-vt.1.dylib` reference.
4. `server_runtime_file`: `${T3_HOME:-~/.t3}/userdata/server-runtime.json` and whether its pid is alive (`SKIP` under `--offline`).
5. `probe_connect`: `./tui/dist/t3-tui --probe-connect --no-auto-issue-token` (read-only using existing `local-session.json` or `T3_AUTH_TOKEN`, `SKIP` under `--offline`) and checks the JSON payload's connected phase, counts, and native backend flags.
6. `userdata_isolation`: confirms no TUI-owned storage root exists under `${T3_HOME:-~/.t3}/userdata/`.
7. `test_parity`: runs `scripts/check-test-parity.ts` when present and verifies `tui/test/oracles/`.

The verdict is both human-readable and machine-readable. The final lines are:

```text
DOCTOR_VERDICT: PASS
FAILING_CHECKS: none
DOCTOR_JSON {...}
```

A failed doctor exits nonzero and lists exact failing check names.

## Drive

The driver accepts either a JSON file path or inline JSON in `--scenario`. The JSON is an array of steps, or an object with a `steps` array.

Supported steps:

```json
{"type":"wait","ms":300}
{"type":"wait_text","contains":"Ask anything...","timeout_ms":3000}
{"type":"wait_exit","timeout_ms":1500}
{"type":"key","name":"ctrl+k"}
{"type":"key","bytes":"x"}
{"type":"key","bytes_hex":"0b"}
{"type":"type","text":"Open settings"}
{"type":"click","col":38,"row":30,"button":0}
{"type":"hover","col":29,"row":16}
{"type":"drag","from_col":29,"from_row":16,"to_col":35,"to_row":16,"button":0,"steps":4}
{"type":"wheel","col":50,"row":10,"direction":"down","ticks":3}
{"type":"resize","cols":72,"rows":26}
{"type":"snapshot","name":"after-resize"}
```

Named keys include `ctrl+k`, `ctrl+j`, `ctrl+i`, `ctrl+,`, `ctrl+.`, `ctrl+b`, `ctrl+d`, `ctrl+n`, `ctrl+p`, `ctrl+f`, `ctrl+c`, `ctrl+q`, `ctrl+r`, `ctrl+u`, `ctrl+w`, `ctrl+shift+t`, `ctrl+alt+e`, `alt+1`..`alt+9`, `alt+left`, `alt+right`, `down`, `up`, `right`, `left`, `enter`, `escape`/`esc`, `tab`, `shift+tab`, `backspace`, `delete`, `home`, `end`, `pageup`, `pagedown`, and `space`.

Terminal input details that matter:

- `ctrl+j`, `ctrl+i`, `ctrl+,`, `ctrl+.`, `ctrl+shift+t`, `ctrl+alt+e`, and `alt+1`..`alt+9` are encoded as Kitty keyboard CSI-u sequences so they are unambiguous (for example, raw LF is not `ctrl+j` and raw Tab `0x09` is not `ctrl+i`).
- `click`, `hover` (`move`), `drag`, and `wheel` coordinates (`col`, `row`) are one-based terminal cells using SGR mouse reporting (`button`: `0` left, `1` middle, `2` right; `hover` emits SGR motion code `35`).
- `resize` performs `ioctl(TIOCSWINSZ)` and sends `SIGWINCH` to only the child pid. The action in `report.json` records `tiocswinsz`, `sigwinch_sent`, and output byte deltas.
- `snapshot` writes `<name>.plain.txt` and `<name>.raw.ansi`, then fails the run if stderr is non-empty unless `--allow-stderr` was passed.

A deterministic offline smoke scenario covering boot, splitter hover, terminal drawer, resize, and clean exit is:

```json
[
  {"type":"wait_text","contains":"Ask anything...","timeout_ms":5000},
  {"type":"snapshot","name":"boot"},
  {"type":"hover","col":29,"row":16},
  {"type":"wait","ms":200},
  {"type":"snapshot","name":"splitter-hover"},
  {"type":"hover","col":60,"row":16},
  {"type":"wait","ms":200},
  {"type":"key","name":"ctrl+j"},
  {"type":"wait_text","contains":"offline (no server): terminal sessions are unavailable.","timeout_ms":2500},
  {"type":"snapshot","name":"terminal-open-120x32"},
  {"type":"resize","cols":72,"rows":26},
  {"type":"wait","ms":350},
  {"type":"key","name":"escape"},
  {"type":"wait","ms":350},
  {"type":"snapshot","name":"terminal-closed-after-resize"},
  {"type":"key","name":"ctrl+c"},
  {"type":"wait_exit","timeout_ms":1500}
]
```

Save it as `/tmp/verify-t3-tui-scenario.json`, then run:

```sh
TERM=xterm-256color TERM_PROGRAM=rex \
python3 scripts/verify-tui-pty.py \
  --offline \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-smoke \
  --config-dir /tmp/verify-t3-tui-smoke-config \
  --scenario /tmp/verify-t3-tui-scenario.json
```

Drive one user-visible assertion at a time. For connected data, first run `bun scripts/doctor-tui.ts` and inspect a boot snapshot to choose visible text from the current account. Do not assume a particular thread title, provider model, pull request, or usage bucket exists.

## Evidence

Evidence must survive process teardown. The driver writes these files in `--evidence-dir`:

- `<name>.plain.txt`: the reconstructed visible screen at a snapshot, with ANSI styling removed.
- `<name>.raw.ansi`: cumulative raw bytes received from the child up to that snapshot.
- `stderr.log`: everything the child wrote to stderr.
- `session.raw.ansi`: the complete raw output stream captured by the driver.
- `report.json`: machine-readable command, pid, actions, snapshot metadata, output deltas, `ansi_telemetry` (`kitty_apc_count`, `mouse_1003h`, `mouse_1002h`, `truecolor_sgr_count`, `inverse_7m_count`, `osc8_link_count`, `total_output_bytes`), exit code, teardown signals, errors, and artifact paths.

A valid proof exercises the real user path. Capture both the action and resulting state. Use `wait_text` rather than fixed sleeps for visible state where possible.

For side effects, inspect normal user-visible storage or server-visible outcomes rather than implementation internals. Do not place secrets in evidence. Never copy `~/.t3/tui/local-session.json` or any server token into an evidence directory.

FFI proof is observable in the terminal drawer header as `ghostty-vt` when the native backend loads, and in `doctor-tui.ts` (`nativeHighlighter`, `nativeMarkdownAst`, `nativeTerminal`, `nativeWinsize`) plus `stderr_bytes: 0`. Visual markdown highlighting and Kitty graphics proof can additionally check `ansi_telemetry.truecolor_sgr_count > 0`, `ansi_telemetry.kitty_apc_count > 0` (with Kitty-capable `TERM_PROGRAM`), and `ansi_telemetry.mouse_1003h >= 1`.

## Cleanup

The driver always tears down only the child pid it spawned. It sends `SIGTERM`, waits up to `--kill-timeout-ms`, then sends `SIGKILL` to that same pid if needed. It never kills by process name. If Ctrl+C is part of the scenario, exit code 130 is expected and is recorded as an intentional child exit.

Remove only scratch state you created. Evidence must remain. For example:

```sh
rm -rf /tmp/verify-t3-tui-smoke-config /tmp/verify-t3-tui-scenario.json
```

Keep `/tmp/verify-t3-tui-smoke` until the proof has been reported. If a fixed smoke directory is part of a handoff, clean it only after the report is complete.

Do not delete or edit anything under `~/.t3/userdata/`. Do not delete the user's normal `~/.t3/tui/` state unless the user explicitly asks.

## Helpers

Executable helpers shipped by this repository:

```sh
python3 scripts/verify-tui-pty.py --help
bun scripts/doctor-tui.ts
bun scripts/doctor-tui.ts --offline
```

Useful focused commands:

```sh
./tui/dist/t3-tui --help
./tui/dist/t3-tui --probe-connect --no-auto-issue-token
otool -L tui/dist/t3-tui
otool -L tui/dist/libt3-ghostty-vt.dylib
```

Feature-specific verification recipes live in `features/README.md`. Extend those files when a user-visible surface changes. Keep `/maintain-verification-skill` in mind for the maintenance loop.
