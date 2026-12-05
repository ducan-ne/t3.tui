---
name: verify-t3-tui
description: Verify the real compiled t3.tui terminal application in a PTY. Use when changing or reviewing terminal UI behavior, native FFI loading, input handling, resize behavior, or user-visible parity.
---

# Verify t3.tui

This skill drives the real user surface: the compiled `./tui/dist/t3-tui` binary running in a pseudo-terminal. It does not use `createTestApp`, internal state setters, or a mock terminal. It captures terminal frames, raw ANSI, stderr, exit status, resize actions, and teardown details.

Prefer offline mode for deterministic smoke coverage. Use live mode for features that need real threads, models, usage, pull requests, terminal sessions, or workspace files. Never write to `~/.t3/userdata/`; that directory belongs to the T3 server and desktop app. TUI-owned state belongs under `~/.t3/tui/` or a temporary `T3_TUI_CONFIG_DIR`.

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

Do not move the binary away from those libraries. On this checkout they are loaded dynamically at runtime. `scripts/build-porf.ts` is the rebuild path, but do not run it as part of routine verification unless the task explicitly asks for a rebuilt Porffor binary.

Minimal offline launch:

```sh
python3 scripts/verify-tui-pty.py \
  --offline \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-evidence \
  --config-dir /tmp/verify-t3-tui-state/config
```

The default scenario waits for `t3.tui` in the first frame and writes a `boot` snapshot. Ready means the top bar contains `t3.tui`, the sidebar and composer are visible, and stderr is empty.

Live mode omits `--offline` and discovers the server from `~/.t3/userdata/server-runtime.json`:

```sh
python3 scripts/verify-tui-pty.py \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-live-evidence
```

For live mode, prefer the normal TUI config root unless a task requires a temporary one. A fresh config dir can trigger the app's normal local-token issuance path through the `t3` CLI. Do not copy tokens into evidence and do not print `local-session.json`.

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

The doctor is read-only with respect to the repository and `~/.t3/userdata/`. It checks:

1. `tui/dist/t3-tui` and its co-located native libraries.
2. `otool -L` on macOS or `ldd` on Linux, including the ghostty-vt wrapper's `@rpath/libghostty-vt.1.dylib` reference.
3. `~/.t3/userdata/server-runtime.json` and whether its pid is alive.
4. `./tui/dist/t3-tui --probe-connect` and the JSON payload's connected phase and counts.
5. TUI storage isolation from `~/.t3/userdata/`.
6. `scripts/check-test-parity.ts` when that script exists.

The verdict is both human-readable and machine-readable. The final lines are:

```text
DOCTOR_VERDICT: PASS
FAILING_CHECKS: none
DOCTOR_JSON {...}
```

A failed doctor exits nonzero and lists exact failing check names. A missing parity script is currently reported as `SKIP`, not as a failure.

## Drive

The driver accepts either a JSON file path or inline JSON in `--scenario`. The JSON is an array of steps, or an object with a `steps` array.

Supported steps:

```json
{"type":"wait","ms":300}
{"type":"wait_text","contains":"t3.tui","timeout_ms":3000}
{"type":"wait_exit","timeout_ms":1500}
{"type":"key","name":"ctrl+k"}
{"type":"key","bytes":"x"}
{"type":"key","bytes_hex":"0b"}
{"type":"type","text":"Open settings"}
{"type":"click","col":34,"row":30,"button":0}
{"type":"wheel","col":50,"row":10,"direction":"down","ticks":3}
{"type":"resize","cols":72,"rows":26}
{"type":"snapshot","name":"after-resize"}
```

Named keys include `ctrl+k`, `ctrl+j`, `ctrl+b`, `ctrl+d`, `ctrl+n`, `ctrl+p`, `ctrl+f`, `ctrl+c`, `ctrl+u`, `ctrl+shift+t`, `down`, `up`, `right`, `left`, `enter`, `escape`, `tab`, `shift+tab`, `backspace`, `delete`, `home`, `end`, `pageup`, `pagedown`, and `space`.

Terminal input details that matter:

- `ctrl+j` is sent as the kitty keyboard protocol sequence for Ctrl+J. A raw LF byte is not equivalent in this application.
- Click and wheel `col` and `row` are one-based terminal cells. The driver emits SGR mouse press and release for clicks.
- `resize` performs `ioctl(TIOCSWINSZ)` and sends `SIGWINCH` to only the child pid. The action in `report.json` records `tiocswinsz`, `sigwinch_sent`, and output byte deltas.
- `snapshot` writes `<name>.plain.txt` and `<name>.raw.ansi`, then fails the run if stderr is non-empty unless `--allow-stderr` was passed.

A deterministic terminal-drawer smoke scenario is:

```json
[
  {"type":"wait_text","contains":"t3.tui","timeout_ms":5000},
  {"type":"snapshot","name":"boot"},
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
python3 scripts/verify-tui-pty.py \
  --offline \
  --cols 120 \
  --rows 32 \
  --evidence-dir /tmp/verify-t3-tui-smoke \
  --config-dir /tmp/verify-t3-tui-smoke-config \
  --scenario /tmp/verify-t3-tui-scenario.json
```

Drive one user-visible assertion at a time. For connected data, first use `--probe-connect` through the doctor and choose text that exists in the current user's data. Do not assume a particular thread title, provider model, pull request, or usage bucket exists.

## Evidence

Evidence must survive process teardown. The driver writes these files in `--evidence-dir`:

- `<name>.plain.txt`: the reconstructed visible screen at a snapshot, with ANSI styling removed.
- `<name>.raw.ansi`: cumulative raw bytes received from the child up to that snapshot.
- `stderr.log`: everything the child wrote to stderr.
- `session.raw.ansi`: the complete raw output stream captured by the driver.
- `report.json`: machine-readable command, pid, actions, snapshot metadata, output deltas, exit code, teardown signals, errors, and artifact paths.

A valid proof exercises the real user path. Capture both the action and resulting state. For example, capture the screen before Ctrl+J, the terminal drawer after it opens, and the composer layout after Escape closes it. Use `wait_text` rather than fixed sleeps for visible state where possible.

For side effects, inspect normal user-visible storage or server-visible outcomes rather than implementation internals. Do not place secrets in evidence. In particular, never copy `~/.t3/tui/local-session.json` or any server token into an evidence directory.

FFI proof is observable in the terminal drawer header as `ghostty-vt` when the native backend loads. Markdown native highlighting does not print a backend label in the main screen; use the doctor's library checks plus absence of stderr, and use connected thread content for visual markdown behavior.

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
```

Useful focused commands:

```sh
./tui/dist/t3-tui --help
./tui/dist/t3-tui --probe-connect
otool -L tui/dist/t3-tui
otool -L tui/dist/libt3-ghostty-vt.dylib
```

Feature-specific verification recipes live in `features/README.md`. Extend those files when a user-visible surface changes. Keep `/maintain-verification-skill` in mind for the maintenance loop.
