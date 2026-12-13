#!/usr/bin/env bun
/**
 * Parity drift guard. `parity/manifest.json` records, row by row, how t3.tui matches the upstream web
 * client pinned in `t3/`. This check fails when:
 *   - an upstream item has no row: keybinding command, server or client setting key, web route, RPC
 *     method, orchestration command, web test file, or web file with event handlers;
 *   - a row's keymap disagrees with the upstream default bindings of its command;
 *   - a row points at an upstream item or file that no longer exists;
 *   - a row is malformed: unknown status/kind/priority, `tui`/`tuiTest` references that do not
 *     resolve, a setting row whose settings-page reference no longer names its key, a ported row
 *     without a TUI test, or a terminal-alt/n/a row outside an approved exemption group;
 *   - a `tui` reference whose line is not its `tuiLine`: the line's text, trimmed, which must occur once in
 *     its file and be code (not blank, a lone brace or a comment). `--write` moves a reference whose text
 *     moved, so edits elsewhere in a file never leave a row pointing at the wrong line;
 *   - the manifest is not in canonical form, or PARITY.md is not the report generated from it.
 * After a `t3/` bump only rows that actually changed upstream fail, each named in the output.
 *
 *   bun scripts/check-test-parity.ts           check
 *   bun scripts/check-test-parity.ts --write   normalize parity/manifest.json and regenerate PARITY.md from it
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "..");
const manifestPath = path.join(repoRoot, "parity/manifest.json");
const reportPath = path.join(repoRoot, "PARITY.md");

const KINDS = ["command", "setting", "route", "action", "rpc", "layout"] as const;
const STATUSES = ["ported", "partial", "missing", "terminal-alt", "n/a"] as const;
const PRIORITIES = ["P0", "P1", "P2"] as const;
const EXEMPT = new Set<string>(["terminal-alt", "n/a"]);
const TEST_FILE = /\.(test|spec)\.[^.]+$/;
const DOMAIN_TITLES: Record<string, string> = {
  D1: "Providers",
  D2: "Settings",
  D3: "Keybindings, palette, navigation",
  D4: "Sidebar, projects, thread operations",
  D5: "Thread view",
  D6: "Composer",
  D7: "Right panel",
  D8: "Terminal",
  D9: "Connections, devices",
  D10: "Layout",
};

type Keymap = { command: string | null; upstreamChord: string | null; terminalChord: string | null; encodable: boolean | null };
type Row = {
  id: string;
  kind: string;
  status: string;
  priority: string;
  behavior: string;
  upstream: string;
  upstreamTests: string[];
  tui: string | null;
  /** The text of the `tui` line, trimmed: the anchor `--write` re-finds the line by. */
  tuiLine: string | null;
  tuiTest: string | null;
  keymap: Keymap | null;
  writePath: { rpc: string; payloadShape: string | null } | null;
  exemption?: string;
  note: string | null;
};
type ExemptionGroup = { key: string; title: string; alternative: string; setting: string | null; approvedAt: string | null };
type Manifest = {
  schemaVersion: number;
  upstream: { repository: string; commit: string };
  exemptionGroups: ExemptionGroup[];
  rows: Row[];
};

const manifestText = readFileSync(manifestPath, "utf8");
const manifest: Manifest = JSON.parse(manifestText);

const ROW_FIELDS = ["id", "kind", "status", "priority", "behavior", "upstream", "upstreamTests", "tui", "tuiLine", "tuiTest", "keymap", "writePath", "exemption", "note"] as const;

/** One row per line, rows sorted by id and fields in one order, so a diff shows exactly the rows that changed. */
function serializeManifest(value: Manifest): string {
  const sorted = [...value.rows]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((row) => {
      const known = ROW_FIELDS.filter((field) => field in row);
      const unknown = Object.keys(row).filter((field) => !(ROW_FIELDS as readonly string[]).includes(field));
      return Object.fromEntries([...known, ...unknown].map((field) => [field, row[field as keyof Row]]));
    });
  return [
    "{",
    `  "schemaVersion": ${value.schemaVersion},`,
    `  "upstream": ${JSON.stringify(value.upstream)},`,
    `  "exemptionGroups": [`,
    value.exemptionGroups.map((group) => `    ${JSON.stringify(group)}`).join(",\n"),
    "  ],",
    `  "rows": [`,
    sorted.map((row) => `    ${JSON.stringify(row)}`).join(",\n"),
    "  ]",
    "}",
    "",
  ].join("\n");
}
const rows = manifest.rows;
const errors: string[] = [];
const warnings: string[] = [];
const fail = (message: string) => errors.push(message);

const unitOf = (id: string) => id.slice(0, id.indexOf(":"));
const domainOf = (id: string) => unitOf(id).replace(/[a-z]$/, "");
const natural = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

// ---------------------------------------------------------------------------------------------
// Upstream inventory, computed from t3/ as it is checked out now.
const inventory = (() => {
  const directory = mkdtempSync(path.join(tmpdir(), "t3-tui-parity-"));
  const file = path.join(directory, "inventory.json");
  try {
    execFileSync("bun", [path.join(repoRoot, "scripts/parity-inventory.ts"), "--out", file], { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"] });
    return JSON.parse(readFileSync(file, "utf8"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
})();

// A chord is encodable when it reaches an application intact over legacy xterm input, reading `mod`
// as ctrl as the TUI does on every platform. Cmd/super never reach a terminal application.
const CSI_KEYS = /^(arrow(up|down|left|right)|home|end|pageup|pagedown|insert|delete|f\d{1,2})$/;
// ctrl+i, ctrl+m, ctrl+j, ctrl+h and ctrl+[ are the bytes of tab, enter, line feed, backspace and escape.
const CTRL_TWINS = new Set(["i", "m", "j", "h", "["]);
const CTRL_PUNCTUATION = new Set(["]", "\\", "/"]);
export function chordEncodable(chord: string): boolean {
  const parts = chord.toLowerCase().split("+");
  let key = parts.pop()!;
  if (key === "" && parts.at(-1) === "") {
    key = "+";
    parts.pop();
  }
  const mods = new Set(parts.map((part) => (part === "mod" ? "ctrl" : part)));
  if (mods.has("cmd") || mods.has("meta") || mods.has("super")) return false;
  if (CSI_KEYS.test(key)) return true;
  const ctrl = mods.has("ctrl");
  const shift = mods.has("shift");
  switch (key) {
    case "enter":
    case "backspace":
      return !ctrl && !shift;
    case "tab":
      return !ctrl;
    case "escape":
      return mods.size === 0;
    case "space":
      return !shift;
  }
  if (!ctrl) return true;
  if (shift) return false;
  if (/^[a-z]$/.test(key)) return !CTRL_TWINS.has(key);
  return CTRL_PUNCTUATION.has(key);
}

const defaultBindings = new Map<string, Array<{ key: string; when: string | null }>>(
  inventory.commands.static.map((command: any) => [command.id, command.defaultBindings]),
);
// A command without default bindings has no upstream chord to encode; `encodable` is the row's call.
function upstreamKeymap(command: string): Pick<Keymap, "upstreamChord" | "encodable"> | { upstreamChord: null; encodable?: undefined } {
  const bindings = defaultBindings.get(command)!;
  if (bindings.length === 0) return { upstreamChord: null };
  return {
    upstreamChord: bindings.map((binding) => (binding.when ? `${binding.key} [${binding.when}]` : binding.key)).join(" | "),
    encodable: bindings.some((binding) => chordEncodable(binding.key)),
  };
}

// ---------------------------------------------------------------------------------------------
// Row shape.
const ids = new Set<string>();
const groups = new Map(manifest.exemptionGroups.map((group) => [group.key, group]));
for (const group of manifest.exemptionGroups) {
  if (!group.approvedAt) fail(`exemption group ${group.key} is not approved (approvedAt is empty)`);
}

const fileCache = new Map<string, string | null>();
function readRepoFile(relative: string): string | null {
  if (!fileCache.has(relative)) {
    const absolute = path.join(repoRoot, relative);
    fileCache.set(relative, existsSync(absolute) ? readFileSync(absolute, "utf8") : null);
  }
  return fileCache.get(relative)!;
}
function checkLineRef(id: string, field: string, ref: string, root: string) {
  const match = /^(.+?):(\d+)(?:-(\d+))?$/.exec(ref);
  if (match === null || !match[1]!.startsWith(root)) {
    fail(`${id}: ${field} "${ref}" is not "${root}<path>:<line>"`);
    return;
  }
  const source = readRepoFile(match[1]!);
  if (source === null) {
    fail(`${id}: ${field} file ${match[1]} does not exist`);
    return;
  }
  const lines = source.split("\n").length;
  const last = Number(match[3] ?? match[2]);
  if (Number(match[2]) >= 1 && last <= lines) return;
  const message = `${id}: ${field} ${ref} is past the end of the file (${lines} lines)`;
  // Upstream edits move lines without changing what a row covers; only TUI references must stay exact.
  if (root === "t3/") warnings.push(message);
  else fail(message);
}

/** Settings pages build each row where they name its key, so a reference that drifted off the key fails. */
function checkSettingKeyRef(id: string, ref: string) {
  const key = /:setting:(?:server|client)\.([A-Za-z0-9_]+)/.exec(id)?.[1];
  const match = /^(.+?):(\d+)(?:-(\d+))?$/.exec(ref);
  const source = match === null ? null : readRepoFile(match[1]!);
  if (key === undefined || match === null || source === null) return;
  const lines = source.split("\n").slice(Number(match[2]) - 1, Number(match[3] ?? match[2]) + 2);
  if (!lines.some((line) => new RegExp(`\\b${key}\\b`).test(line))) {
    fail(`${id}: tui ${ref} does not name "${key}" on that line or the two after it`);
  }
}

const UNANCHORED_LINE = /^(?:[\s\]\)\};,]*|\/\/.*|\/\*.*|\*.*)$/;
const writing = process.argv.includes("--write");
const reanchored: string[] = [];
/**
 * The `tui` line must show `tuiLine`. When the text moved, `--write` moves the reference to it; a check names the
 * new line. Text that is gone, or no longer unique, needs a person to point the row at its code again.
 */
function checkTuiAnchor(row: Row) {
  const { id } = row;
  if (row.tui === null) {
    // Every row carries the field, so the canonical form adds it to a row without a reference.
    if (row.tuiLine === undefined) row.tuiLine = null;
    else if (row.tuiLine !== null) fail(`${id}: tuiLine is set without a tui reference`);
    return;
  }
  if (typeof row.tuiLine !== "string" || row.tuiLine.trim() === "") {
    fail(`${id}: tui ${row.tui} has no tuiLine (the trimmed text of that line)`);
    return;
  }
  const want = row.tuiLine;
  if (want !== want.trim()) fail(`${id}: tuiLine is not trimmed`);
  if (UNANCHORED_LINE.test(want)) fail(`${id}: tuiLine ${JSON.stringify(want)} is blank, a brace or a comment; point tui at the code`);
  const match = /^(.+?):(\d+)(?:-(\d+))?$/.exec(row.tui);
  const source = match === null ? null : readRepoFile(match[1]!);
  if (match === null || source === null) return;
  const lines = source.split("\n");
  const hits = lines.flatMap((line, index) => (line.trim() === want ? [index + 1] : []));
  if (hits.length > 1) {
    fail(`${id}: tuiLine ${JSON.stringify(want)} occurs ${hits.length} times in ${match[1]}; point tui at a line whose text is unique`);
    return;
  }
  const start = Number(match[2]);
  if (hits[0] === start) return;
  if (hits.length === 0) {
    fail(`${id}: ${match[1]} no longer has the tuiLine ${JSON.stringify(want)}; point tui and tuiLine at the row's code`);
    return;
  }
  const end = match[3] === undefined ? "" : `-${Number(match[3]) + hits[0]! - start}`;
  const moved = `${match[1]}:${hits[0]}${end}`;
  if (!writing) {
    fail(`${id}: tui ${row.tui} moved to ${moved}; run: bun scripts/check-test-parity.ts --write`);
    return;
  }
  reanchored.push(`${row.tui} -> ${moved}`);
  row.tui = moved;
}

for (const row of rows) {
  const { id } = row;
  if (ids.has(id)) fail(`${id}: duplicate row id`);
  for (const field of Object.keys(row)) {
    if (!(ROW_FIELDS as readonly string[]).includes(field)) fail(`${id}: unknown field "${field}"`);
  }
  ids.add(id);
  const kind = /^D\d+[a-z]?:([a-z]+):./.exec(id)?.[1];
  if (kind === undefined || !(KINDS as readonly string[]).includes(kind)) fail(`${id}: id is not "<unit>:<kind>:<key>"`);
  else if (row.kind !== kind) fail(`${id}: kind "${row.kind}" does not match the id`);
  if (!(STATUSES as readonly string[]).includes(row.status)) fail(`${id}: unknown status "${row.status}"`);
  if (!(PRIORITIES as readonly string[]).includes(row.priority)) fail(`${id}: unknown priority "${row.priority}"`);
  if (typeof row.behavior !== "string" || row.behavior.trim() === "") fail(`${id}: behavior is empty`);
  if (!Array.isArray(row.upstreamTests)) fail(`${id}: upstreamTests is not an array`);

  if (typeof row.upstream !== "string") fail(`${id}: upstream is missing`);
  else checkLineRef(id, "upstream", row.upstream, "t3/");
  for (const test of row.upstreamTests ?? []) {
    if (typeof test !== "string" || !TEST_FILE.test(test) || readRepoFile(test) === null) {
      fail(`${id}: upstream test ${JSON.stringify(test)} is not a test file in t3/`);
    }
  }

  checkTuiAnchor(row);
  if (row.tui !== null) checkLineRef(id, "tui", row.tui, "tui/");
  if (row.kind === "setting" && row.tui?.startsWith("tui/src/ui/settings/")) checkSettingKeyRef(id, row.tui);
  if (row.tuiTest !== null) {
    const [file, name] = row.tuiTest.split("::");
    const source = file === undefined ? null : readRepoFile(file);
    if (!file?.startsWith("tui/") || name === undefined || name === "") fail(`${id}: tuiTest "${row.tuiTest}" is not "tui/<path>::<test name>"`);
    else if (source === null) fail(`${id}: tuiTest file ${file} does not exist`);
    else if (!source.includes(name)) fail(`${id}: tuiTest ${file} has no test named "${name}"`);
  }
  if (row.status === "ported") {
    if (row.tui === null) fail(`${id}: ported without a tui reference`);
    if (row.tuiTest === null) fail(`${id}: ported without a tuiTest`);
  }

  if (EXEMPT.has(row.status)) {
    const group = row.exemption === undefined ? undefined : groups.get(row.exemption);
    if (group === undefined) fail(`${id}: ${row.status} row needs an approved exemption group (exemption: ${JSON.stringify(row.exemption ?? null)})`);
    else if (row.status === "terminal-alt" && group.setting === null) fail(`${id}: terminal-alt group ${group.key} names no terminal setting`);
  } else if (row.exemption !== undefined) {
    fail(`${id}: ${row.status} row carries exemption ${row.exemption}`);
  }

  if (row.writePath !== null && (typeof row.writePath?.rpc !== "string" || row.writePath.rpc === "")) fail(`${id}: writePath.rpc is empty`);
  if (row.keymap !== null && row.keymap.command !== null && defaultBindings.has(row.keymap.command)) {
    const expected = upstreamKeymap(row.keymap.command);
    if (
      row.keymap.upstreamChord !== expected.upstreamChord ||
      (expected.encodable !== undefined && row.keymap.encodable !== expected.encodable)
    ) {
      fail(
        `${id}: keymap of ${row.keymap.command} disagrees with upstream default bindings; expected upstreamChord ${JSON.stringify(expected.upstreamChord)}${expected.encodable === undefined ? "" : `, encodable ${expected.encodable}`}`,
      );
    }
  }
  if (kind === "command" && row.keymap?.command !== id.slice(id.indexOf(":command:") + ":command:".length)) {
    fail(`${id}: keymap.command must name the row's command`);
  }
}

// ---------------------------------------------------------------------------------------------
// Upstream items without rows (new upstream surface), and rows for items that are gone.
const keysOfKind = (kind: string) => new Set(rows.filter((row) => row.kind === kind).map((row) => row.id.slice(row.id.indexOf(`:${kind}:`) + kind.length + 2)));
const commandKeys = keysOfKind("command");
const settingKeys = keysOfKind("setting");
const routeKeys = keysOfKind("route");
const rpcKeys = keysOfKind("rpc");

const upstreamItems = {
  command: new Set<string>(inventory.commands.static.map((command: any) => command.id)),
  // Client keys the web routes to server.updateSettings are covered by their server row.
  setting: new Set<string>([
    ...inventory.settings.server.map((setting: any) => `server.${setting.key}`),
    ...inventory.settings.client.map((setting: any) => `${setting.routedTo === "server" ? "server" : "client"}.${setting.key}`),
  ]),
  route: new Set<string>(inventory.routes.map((route: any) => route.path)),
  rpc: new Set<string>([
    ...inventory.rpc.methods.map((method: any) => method.method),
    ...inventory.rpc.orchestrationCommands.map((command: any) => `cmd.${command.type}`),
  ]),
};
const rowKeys = { command: commandKeys, setting: settingKeys, route: routeKeys, rpc: rpcKeys };
const tuiOnlyCommand = (key: string) => key.startsWith("tui.");
for (const kind of ["command", "setting", "route", "rpc"] as const) {
  for (const item of [...upstreamItems[kind]].sort(natural)) {
    if (!rowKeys[kind].has(item)) fail(`NEW upstream ${kind} ${item} has no manifest row`);
  }
  for (const row of rows.filter((candidate) => candidate.kind === kind)) {
    const key = row.id.slice(row.id.indexOf(`:${kind}:`) + kind.length + 2);
    if (upstreamItems[kind].has(key) || (kind === "command" && tuiOnlyCommand(key))) continue;
    // `client.readAloud.speed` is a field of the `client.readAloud` struct setting.
    if (kind === "setting" && upstreamItems.setting.has(key.split(".").slice(0, 2).join("."))) continue;
    // Patterned command ids (script.<id>.run) and TUI-only rows kept by an approved group stay.
    if (kind === "command" && inventory.commands.patterns.some((pattern: any) => pattern.id === key)) continue;
    if (row.exemption === "tui-extra") continue;
    fail(`REMOVED ${row.id}: upstream has no ${kind} ${key}`);
  }
}

const referencedTests = new Set(rows.flatMap((row) => row.upstreamTests ?? []));
for (const test of inventory.webTests.map((entry: any) => entry.path).sort(natural)) {
  if (!referencedTests.has(test)) fail(`NEW upstream test ${test} is in no row's upstreamTests`);
}
const upstreamFiles = new Set(rows.map((row) => row.upstream.replace(/:\d+(-\d+)?$/, "")));
for (const entry of inventory.handlers) {
  if (entry.actionHandlers > 0 && !upstreamFiles.has(entry.file)) {
    fail(`NEW upstream file ${entry.file} has ${entry.actionHandlers} event handlers and no row points at it`);
  }
}

if (manifest.upstream.commit !== inventory.upstream.commit) {
  warnings.push(
    `t3/ is at ${inventory.upstream.commit.slice(0, 12)} but the manifest was last reconciled at ${manifest.upstream.commit.slice(0, 12)}; once the rows above are settled, set upstream.commit`,
  );
}

// ---------------------------------------------------------------------------------------------
// The report.
function renderReport(): string {
  const open = (row: Row) => row.status === "partial" || row.status === "missing";
  const counts = (list: Row[]) => [
    ...STATUSES.map((status) => list.filter((row) => row.status === status).length),
    list.length,
    ...PRIORITIES.map((priority) => list.filter((row) => open(row) && row.priority === priority).length),
  ];
  const header = `| | ${STATUSES.join(" | ")} | total | open P0 | open P1 | open P2 |\n|---|${[...STATUSES, "", "", "", ""].map(() => "---:").join("|")}|`;
  const table = (keys: string[], keyOf: (row: Row) => string, label: (key: string) => string) =>
    [
      header,
      ...keys.map((key) => `| ${label(key)} | ${counts(rows.filter((row) => keyOf(row) === key)).join(" | ")} |`),
      `| **total** | ${counts(rows).map((value) => `**${value}**`).join(" | ")} |`,
    ].join("\n");
  const domains = [...new Set(rows.map((row) => domainOf(row.id)))].sort(natural);
  const units = [...new Set(rows.map((row) => unitOf(row.id)))].sort(natural);
  const ported = rows.filter((row) => row.status === "ported").length;
  const writes = rows.filter((row) => row.writePath !== null);
  const clip = (text: string | null, length: number) => {
    const flat = String(text ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
    return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
  };
  const groupRows = (key: string) => rows.filter((row) => row.exemption === key);
  const openP0 = rows.filter((row) => open(row) && row.priority === "P0").sort((a, b) => natural(a.id, b.id));
  return `<!-- Generated by scripts/check-test-parity.ts --write from parity/manifest.json. Do not edit. -->
# t3.tui parity with the T3 Code web client

Upstream: \`${manifest.upstream.repository}@${manifest.upstream.commit}\`. Every number here comes from
[\`parity/manifest.json\`](parity/manifest.json), one row per upstream behavior, command, setting,
route and RPC. \`bun scripts/check-test-parity.ts\` fails CI when an upstream item has no row, a row
goes stale, or this file differs from the manifest.

Ported: ${ported} of ${rows.length} rows (${((ported / rows.length) * 100).toFixed(1)}%). Write operations: ${writes.length}, ported ${writes.filter((row) => row.status === "ported").length}.
A row is \`ported\` only with a passing TUI test that exercises it; \`partial\` rows are open work.

## Status by domain

${table(domains, (row) => domainOf(row.id), (key) => `${key} ${DOMAIN_TITLES[key] ?? ""}`.trim())}

## Status by audit unit

${table(units, (row) => unitOf(row.id), (key) => key)}

## Approved exemptions

Rows marked \`terminal-alt\` or \`n/a\` belong to a group approved on the date shown.

| group | rows | terminal-alt | n/a | terminal alternative | setting | approved |
|---|---:|---:|---:|---|---|---|
${manifest.exemptionGroups
  .map((group) => {
    const list = groupRows(group.key);
    return `| ${group.title} | ${list.length} | ${list.filter((row) => row.status === "terminal-alt").length} | ${list.filter((row) => row.status === "n/a").length} | ${clip(group.alternative, 200)} | ${group.setting === null ? "—" : `\`${clip(group.setting, 80)}\``} | ${group.approvedAt ?? "pending"} |`;
  })
  .join("\n")}

## Open P0 rows (${openP0.length})

| id | status | behavior |
|---|---|---|
${openP0.map((row) => `| ${row.id} | ${row.status} | ${clip(row.behavior, 160)} |`).join("\n")}
`;
}

const report = renderReport();
const canonical = serializeManifest(manifest);
if (writing) {
  writeFileSync(manifestPath, canonical);
  writeFileSync(reportPath, report);
  if (reanchored.length > 0) console.log(`moved ${reanchored.length} tui reference(s) to where their tuiLine is now`);
  console.log(`wrote ${path.relative(repoRoot, manifestPath)} (canonical form) and ${path.relative(repoRoot, reportPath)}`);
} else {
  if (manifestText !== canonical) fail("parity/manifest.json is not in canonical form; run: bun scripts/check-test-parity.ts --write");
  if (!existsSync(reportPath) || readFileSync(reportPath, "utf8") !== report) {
    fail("PARITY.md is not generated from the manifest; run: bun scripts/check-test-parity.ts --write");
  }
}

for (const warning of warnings) console.warn(`warning: ${warning}`);
if (errors.length > 0) {
  console.error(`parity check failed (${errors.length}):`);
  for (const error of errors.sort(natural)) console.error(`- ${error}`);
  process.exit(1);
}
const statusLine = STATUSES.map((status) => `${status} ${rows.filter((row) => row.status === status).length}`).join(", ");
console.log(`parity check passed: ${rows.length} rows (${statusLine}) at t3 ${inventory.upstream.commit.slice(0, 12)}`);
