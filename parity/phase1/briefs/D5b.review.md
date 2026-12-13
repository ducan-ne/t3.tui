# Parity audit review — unit D5b: Thread view: approvals, user input and requests, plans, subagents and side threads, thread details, handoff, banners, MCP sign-in, guest share

You are adversarially re-checking another model's parity audit of one domain: the upstream T3 Code web client versus t3.tui, a terminal client meant to fully replace it. Repository: `/Users/anduc/projects/t3.tui` (a shared checkout; other agents read it at the same time).

## Hard rules: READ-ONLY
- Do not create, edit, delete, move or format any file anywhere. No `git` command that writes. No builds, tests, installs, servers, or network calls. Never read or touch `~/.t3/`.
- Allowed: reading files, `rg`/`grep`, `ls`, `sed -n`, `git log/show/blame/diff` (read-only), and `bun -e` snippets that only read files.
- Your only output is your final message (format below).

## Background
- Upstream spec: the `t3/` submodule (pingdotgg/t3code at 7e2d295): web client `t3/apps/web/src`; shared `t3/packages/client-runtime/src`, `t3/packages/contracts/src`, `t3/packages/shared/src`; server `t3/apps/server/src`. TUI: `tui/src`, tests `tui/test`.
- Parity means the same behavior with the same server write path (same RPC method, same payload shape). `terminal-alt` / `n/a` are only for what is physically impossible in a terminal or has nothing to port.
- Do not trust `PARITY.md`, `T3_TEST_PORT_MATRIX.*` or `.agents/skills/verify-t3-tui/features/*`.
- Facts: `parity/domains.json` (unit `D5b` checklist: files with handler counts, routes, keybindingCommands, serverSettings, clientSettings, rpcMethods, orchestrationCommands, webTests) and `parity/inventory.json` (per-item details: default keybindings and `when`, palette items, settings patch semantics, RPC payload schemas and call sites).

## Input
The auditor's rows: `parity/audit/D5b.audit.jsonl` and, when it exists, `parity/audit/D5b.coverage.jsonl` (a second pass over under-covered files); one JSON object per line, shape:
{ "id", "kind", "upstream", "behavior", "tui", "tuiTest", "status": "ported|partial|missing|terminal-alt|n/a", "keymap": { "command", "upstreamChord", "terminalChord", "encodable" }, "writePath": { "rpc", "payloadShape" }|null, "upstreamTests", "priority": "P0|P1|P2", "note" }

## Your job
Check EVERY row against the code. Assume the auditor is wrong until the code proves otherwise:
- `status`: `ported` needs the same behavior AND the same write path; find the TUI code and compare it with web. `missing`: search `tui/src` thoroughly before agreeing. `terminal-alt` / `n/a`: is it really impossible in a terminal, or just unported?
- `upstream` / `tui`: do the lines point at the behavior? `tuiTest`: does the test exist and exercise it?
- `writePath`: the exact RPC and payload shape from the web code, compared with what the TUI sends.
- `keymap`: the upstream command id and default chord (inventory), the chord the TUI really binds, `encodable` (false for mod/cmd/super chords and for ctrl+i/m/j/[/h without the kitty keyboard protocol).
- `priority`: P0 = core to replacing the desktop app.
- Coverage: checklist items without a row, and user actions in checklist files with no row (compare each file's handler count with the rows pointing at it).

## Output: JSONL verdicts, one JSON object per line
{ "id", "verdict": "agree|disagree|missing-row", "field", "proposed", "evidence", "note" }
- One `agree` or `disagree` per audited row; for `agree`, `field` and `proposed` are null.
- `disagree`: one line per wrong field (the same id may repeat). `field` = the field path (`status`, `tui`, `writePath.payloadShape`, `keymap.terminalChord`, ...), `proposed` = the corrected value, `evidence` = file:line proving it.
- `missing-row`: `id` = the new row id (`D5b:<kind>:<slug>`, same slug rules as the audit), `proposed` = the complete row in the audit shape, `evidence` = file:line.

## Final message
Only the JSONL verdict lines: no prose, no headings, no code fences. If you must stop early, end with `{"id":"D5b:meta:truncated","verdict":"agree","field":null,"proposed":null,"evidence":null,"note":"<what remains>"}`.

## Unit notes (D5b)
- Requests that block a run: approvals (including child-thread approvals), user input, feedback/link/secret/handoff request cards (`secrets.answerRequest`, `peerLinks.answerRequest`, orchestration commands), proposed plans (accept/implement), MCP sign-in (card, dialog, action).
- Subagents and side threads (`ThreadSubagentsPanel`, `ProviderSubagentBar`, `SideThreadPane`, `LinkedThreadPane`, `NativeChildWorkDialog`), thread details panel (PR rows, issues, tasks, usage, items menu), relationships, workspace dialog, handoff to another environment (`threadHandoff.*`), banners (provider status, errors, usage-limit recovery, worktree setup, project clone), guest share, automations and servers panels.
- Orchestration commands placed here that only the server dispatches still need a row each (`n/a` with "server-only" if web never sends them: check `rpc.orchestrationCommands[].webCallSites`).
- TUI to read first: `tui/src/ui/threadView.ts`, `tui/src/ui/threadDetails/`, `tui/src/ui/prompts.ts`, `tui/src/ui/modals.ts`, `tui/src/state/runtime.ts`.
