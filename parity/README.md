# Parity manifest

`manifest.json` is the single record of how t3.tui matches the T3 Code web client pinned in `t3/`.
`PARITY.md` at the repository root is generated from it. Nothing else claims parity.

## Rows

One JSON object per line, sorted by id. The id is `<unit>:<kind>:<key>`; the unit is the audit unit
(`D1` … `D10`, with letter suffixes inside a domain), the kind one of `command`, `setting`, `route`,
`action`, `rpc`, `layout`, and the key names the upstream item (command id, `server.<key>` or
`client.<key>`, route path, RPC method or `cmd.<orchestration command>`, or a slug for an action).

| field | meaning |
|---|---|
| `status` | `ported` (same behavior and same write path as web, proven by `tuiTest`), `partial`, `missing`, `terminal-alt` or `n/a` |
| `priority` | `P0`, `P1`, `P2` |
| `behavior` | what the user can do upstream |
| `upstream`, `upstreamTests` | where web implements and tests it, in `t3/` |
| `tui`, `tuiTest` | where t3.tui implements it (`tui/<path>:<line>`) and the test that proves it (`tui/<path>::<test name>`) |
| `keymap` | `{command, upstreamChord, terminalChord, encodable}`; for upstream commands `upstreamChord` and `encodable` must equal the upstream default bindings |
| `writePath` | `{rpc, payloadShape}` for every operation that writes; `null` for reads |
| `exemption` | for `terminal-alt` and `n/a` rows only: the key of an approved group in `exemptionGroups` |
| `note` | evidence and remaining differences |

`terminal-alt` and `n/a` are exemptions: only things a terminal physically cannot do, in a group the
user approved (`approvedAt`). A `terminal-alt` group names the terminal setting that provides the
alternative.

## Updating

Edit rows by hand, then run `bun scripts/check-test-parity.ts --write` to normalize the file and
regenerate `PARITY.md`. `bun run check:parity` (in CI) fails when:

- an upstream command, default binding, setting, route, RPC method, orchestration command, web test
  file or web file with event handlers has no row (after a `t3/` bump this lists exactly the new
  upstream surface);
- a row points at an upstream item or file that is gone;
- a `tui`, `tuiTest` or `upstream` reference does not resolve, a `ported` row has no test, or an
  exemption is not in an approved group;
- the file is not in canonical form or `PARITY.md` is stale.

After a bump, settle the listed rows, then set `upstream.commit` to the new `t3/` commit.

`phase1/` is the record of the Phase 1 audit (2026-12-10/11) that produced the first manifest: the
inventory, audit and review rows per unit, the resolution of every disagreement, the auditor briefs
and the approved checkpoint. Nothing reads it.
