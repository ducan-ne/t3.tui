#!/usr/bin/env bun
/**
 * Read-only preflight for driving the compiled t3.tui binary.
 */

import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { NATIVE_FFI_SYMBOLS } from "./native-ffi.ts";

const cliArgs = process.argv.slice(2);
if (cliArgs.includes("--help") || cliArgs.includes("-h")) {
  console.log("Usage: bun scripts/doctor-tui.ts [--offline]");
  console.log("  --offline  Skip live server discovery and --probe-connect checks.");
  process.exit(0);
}
const offlineMode = cliArgs.includes("--offline");
const t3Home = process.env.T3_HOME ? resolve(process.env.T3_HOME) : join(homedir(), ".t3");

type Status = "PASS" | "FAIL" | "SKIP";

interface CheckResult {
  name: string;
  status: Status;
  summary: string;
  details: string[];
}

interface CommandResult {
  ok: boolean;
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  error?: string;
}

const repoRoot = resolve(new URL("..", import.meta.url).pathname);
const distDir = join(repoRoot, "tui", "dist");
const binaryPath = join(distDir, "t3-tui");
const isMac = platform() === "darwin";
const results: CheckResult[] = [];

function add(name: string, status: Status, summary: string, details: string[] = []): void {
  results.push({ name, status, summary, details });
}

function run(command: string, args: string[], timeoutMs = 10_000): CommandResult {
  const child = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: timeoutMs,
    env: process.env,
  });
  return {
    ok: child.error === undefined && child.status === 0,
    code: child.status,
    signal: child.signal,
    stdout: typeof child.stdout === "string" ? child.stdout : "",
    stderr: typeof child.stderr === "string" ? child.stderr : "",
    ...(child.error ? { error: String(child.error) } : {}),
  };
}

function fileDescription(path: string): string | null {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return "symlink";
    if (stat.isFile()) return "file";
    return "other";
  } catch {
    return null;
  }
}

function checkBinary(): void {
  const kind = fileDescription(binaryPath);
  if (kind === null) {
    add("binary", "FAIL", "binary is missing; build it with bun run build:porf", [`missing: ${binaryPath}`]);
    return;
  }
  add("binary", "PASS", "binary is present", [`present: ${binaryPath} (${kind})`]);
}

function checkLinkage(): void {
  if (!existsSync(binaryPath)) {
    add("dynamic_linkage", "SKIP", "binary is missing, so linkage cannot be inspected");
    return;
  }
  const tool = isMac ? "otool" : "ldd";
  const args = isMac ? ["-L", binaryPath] : [binaryPath];
  const inspection = run(tool, args);
  const details = [`$ ${tool} ${args.join(" ")}`, inspection.stdout.trim() || "(no stdout)"];
  if (!inspection.ok) {
    add(
      "dynamic_linkage",
      "FAIL",
      `${tool} failed for the binary`,
      [...details, inspection.stderr.trim(), inspection.error ?? ""].filter(Boolean),
    );
    return;
  }
  add("dynamic_linkage", "PASS", `${tool} inspection succeeded for the binary`, details);
}

/** The native libraries are linked in, so the binary must export every FFI symbol the app resolves from it. */
function checkEmbeddedNativeSymbols(): void {
  if (!existsSync(binaryPath)) {
    add("embedded_native_symbols", "SKIP", "binary is missing, so its symbols cannot be inspected");
    return;
  }
  const args = isMac ? ["-gU", binaryPath] : ["-D", "--defined-only", binaryPath];
  const inspection = run("nm", args);
  const details = [`$ nm ${args.join(" ")}`];
  if (!inspection.ok) {
    add(
      "embedded_native_symbols",
      "FAIL",
      "nm failed for the binary",
      [...details, inspection.stderr.trim(), inspection.error ?? ""].filter(Boolean),
    );
    return;
  }
  const exported = new Set(inspection.stdout.split("\n").map((line) => line.trim().split(/\s+/).at(-1)?.replace(/^_/, "")));
  const missing = NATIVE_FFI_SYMBOLS.filter((symbol) => !exported.has(symbol));
  if (missing.length > 0) {
    add(
      "embedded_native_symbols",
      "FAIL",
      `binary does not export ${missing.length} FFI symbol(s)`,
      [...details, ...missing.map((symbol) => `missing: ${symbol}`)],
    );
    return;
  }
  add("embedded_native_symbols", "PASS", `binary exports all ${NATIVE_FFI_SYMBOLS.length} FFI symbols`, details);
}

function newestSourceMtime(dir: string): { mtimeMs: number; file: string | null } {
  let newestMs = 0;
  let newestFile: string | null = null;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))) {
        try {
          const mtimeMs = statSync(full).mtimeMs;
          if (mtimeMs > newestMs) {
            newestMs = mtimeMs;
            newestFile = full;
          }
        } catch {
          // ignore race
        }
      }
    }
  }
  return { mtimeMs: newestMs, file: newestFile };
}

function checkBinaryFreshness(): void {
  if (!existsSync(binaryPath)) {
    add("binary_freshness", "SKIP", "binary is missing, so freshness cannot be inspected");
    return;
  }
  const binaryMtimeMs = statSync(binaryPath).mtimeMs;
  const srcRoot = join(repoRoot, "tui", "src");
  const newest = newestSourceMtime(srcRoot);
  if (newest.file === null) {
    add("binary_freshness", "SKIP", `no TypeScript source files found under ${srcRoot}`);
    return;
  }
  const binaryIso = new Date(binaryMtimeMs).toISOString();
  const sourceIso = new Date(newest.mtimeMs).toISOString();
  if (binaryMtimeMs + 1_000 < newest.mtimeMs) {
    add(
      "binary_freshness",
      "FAIL",
      `binary is older than ${newest.file} — rebuild with bun scripts/build-porf.ts`,
      [`binary mtime: ${binaryIso}`, `newest source: ${newest.file} (${sourceIso})`],
    );
    return;
  }
  add("binary_freshness", "PASS", "compiled binary is at least as new as tui/src/", [
    `binary mtime: ${binaryIso}`,
    `newest source: ${newest.file} (${sourceIso})`,
  ]);
}

function checkServerRuntime(): { runtimePath: string; origin: string | null } {
  const runtimePath = join(t3Home, "userdata", "server-runtime.json");
  if (offlineMode) {
    add("server_runtime_file", "SKIP", "--offline requested; skipped live server runtime check", [
      `runtime path (unchecked): ${runtimePath}`,
    ]);
    return { runtimePath, origin: null };
  }
  if (!existsSync(runtimePath)) {
    add("server_runtime_file", "FAIL", `missing ${runtimePath}`, [
      "live mode cannot discover the local T3 server without this file",
      "re-run with --offline when verifying offline surfaces",
    ]);
    return { runtimePath, origin: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(runtimePath, "utf8")) as {
      pid?: unknown;
      origin?: unknown;
      host?: unknown;
      port?: unknown;
      serverVersion?: unknown;
    };
    const origin = typeof parsed.origin === "string" && parsed.origin.length > 0 ? parsed.origin : null;
    const pid = typeof parsed.pid === "number" ? parsed.pid : null;
    if (origin === null || pid === null) {
      add("server_runtime_file", "FAIL", `${runtimePath} is missing a numeric pid or origin string`);
      return { runtimePath, origin };
    }
    let processAlive = false;
    try {
      process.kill(pid, 0);
      processAlive = true;
    } catch {
      processAlive = false;
    }
    if (!processAlive) {
      add("server_runtime_file", "FAIL", `${runtimePath} points at dead pid ${pid}`, [`origin: ${origin}`]);
      return { runtimePath, origin };
    }
    add("server_runtime_file", "PASS", `${runtimePath} points at live pid ${pid}`, [
      `origin: ${origin}`,
      `serverVersion: ${typeof parsed.serverVersion === "string" ? parsed.serverVersion : "unknown"}`,
    ]);
    return { runtimePath, origin };
  } catch (error) {
    add("server_runtime_file", "FAIL", `${runtimePath} is not valid JSON`, [String(error)]);
    return { runtimePath, origin: null };
  }
}

function checkProbeConnectivity(): void {
  if (offlineMode) {
    add("probe_connect", "SKIP", "--offline requested; skipped live server probe");
    return;
  }
  if (!existsSync(binaryPath)) {
    add("probe_connect", "SKIP", "binary is missing");
    return;
  }
  const existingConfigDir = process.env.T3_TUI_CONFIG_DIR
    ? resolve(process.env.T3_TUI_CONFIG_DIR)
    : join(t3Home, "tui");
  const hasCachedSession = existsSync(join(existingConfigDir, "local-session.json"));
  const hasExplicitToken = Boolean(process.env.T3_AUTH_TOKEN?.trim());
  const useIsolatedScratch = !hasCachedSession && !hasExplicitToken;
  const probeConfigDir = useIsolatedScratch
    ? mkdtempSync(join(tmpdir(), "t3-tui-doctor-cfg-"))
    : existingConfigDir;
  let probe: ReturnType<typeof spawnSync>;
  try {
    probe = spawnSync(binaryPath, ["--probe-connect", "--no-auto-issue-token"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        T3_HOME: t3Home,
        T3_TUI_CONFIG_DIR: probeConfigDir,
        T3_TUI_NO_AUTO_ISSUE_TOKEN: "1",
      },
    });
  } finally {
    if (useIsolatedScratch) {
      rmSync(probeConfigDir, { recursive: true, force: true });
    }
  }
  const stdout = typeof probe.stdout === "string" ? probe.stdout : "";
  const stderr = typeof probe.stderr === "string" ? probe.stderr : "";
  const details = [
    `$ ./tui/dist/t3-tui --probe-connect --no-auto-issue-token (config: ${useIsolatedScratch ? "isolated-empty" : existingConfigDir})`,
    stdout.trim() || "(no stdout)",
  ];
  if (stderr.trim().length > 0) details.push(`stderr: ${stderr.trim()}`);
  if (probe.error) details.push(`error: ${String(probe.error)}`);
  if (probe.status !== 0) {
    const hint = useIsolatedScratch
      ? [
          `no cached local-session.json in ${existingConfigDir} and T3_AUTH_TOKEN is unset; pass T3_AUTH_TOKEN or run with --offline`,
        ]
      : [];
    add("probe_connect", "FAIL", `probe exited with code ${probe.status ?? "null"}`, [...details, ...hint]);
    return;
  }
  try {
    const payload = JSON.parse(stdout) as {
      ok?: unknown;
      phase?: unknown;
      serverOrigin?: unknown;
      projectCount?: unknown;
      threadCount?: unknown;
      availableModelCount?: unknown;
    };
    const countsAreNumbers = [payload.projectCount, payload.threadCount, payload.availableModelCount].every(
      (value) => typeof value === "number" && Number.isFinite(value),
    );
    if (payload.ok !== true || payload.phase !== "connected" || !countsAreNumbers) {
      add("probe_connect", "FAIL", "probe JSON does not report a connected usable store", details);
      return;
    }
    add(
      "probe_connect",
      "PASS",
      `connected to ${String(payload.serverOrigin)} with ${payload.projectCount} projects, ${payload.threadCount} threads, ${payload.availableModelCount} models`,
      details,
    );
  } catch (error) {
    add("probe_connect", "FAIL", "probe stdout is not valid JSON", [...details, String(error)]);
  }
}

function checkUserdataIsolation(): void {
  const userdata = join(t3Home, "userdata");
  const forbidden = [
    join(userdata, "tui"),
    join(userdata, "t3-tui"),
    join(userdata, "t3.tui"),
    join(userdata, "local-session.json"),
  ];
  const existing = forbidden.filter((path) => existsSync(path));
  const expected = process.env.T3_TUI_CONFIG_DIR
    ? resolve(process.env.T3_TUI_CONFIG_DIR)
    : join(t3Home, "tui");
  if (existing.length > 0) {
    add("userdata_isolation", "FAIL", `TUI-owned storage path(s) exist under ${userdata}`, existing);
    return;
  }
  add("userdata_isolation", "PASS", `no TUI-owned storage root exists under ${userdata}`, [
    `expected TUI config root: ${expected}`,
    `checked: ${forbidden.join(", ")}`,
  ]);
}

function checkParity(): void {
  const parityScript = join(repoRoot, "scripts", "check-test-parity.ts");
  const oracleDir = join(repoRoot, "tui", "test", "oracles");
  if (!existsSync(parityScript)) {
    add("test_parity", "SKIP", "scripts/check-test-parity.ts is not present in this checkout", [
      "this check becomes mandatory when the parity script lands",
    ]);
    return;
  }
  const parity = run("bun", [parityScript], 120_000);
  const details = [`$ bun scripts/check-test-parity.ts`, parity.stdout.trim() || "(no stdout)"];
  if (parity.stderr.trim().length > 0) details.push(`stderr: ${parity.stderr.trim()}`);
  if (!existsSync(oracleDir)) {
    add("test_parity", "FAIL", "parity script exists but tui/test/oracles/ is missing", details);
    return;
  }
  let oracleCount = 0;
  try {
    oracleCount = readdirSync(oracleDir).length;
  } catch {
    oracleCount = 0;
  }
  if (!parity.ok) {
    add("test_parity", "FAIL", `parity script exited with code ${parity.code ?? "null"}`, details);
    return;
  }
  add("test_parity", "PASS", `parity script passed with ${oracleCount} oracle entries`, details);
}

checkBinary();
checkBinaryFreshness();
checkLinkage();
checkEmbeddedNativeSymbols();
checkServerRuntime();
checkProbeConnectivity();
checkUserdataIsolation();
checkParity();

const failures = results.filter((result) => result.status === "FAIL").map((result) => result.name);
const verdict = failures.length === 0 ? "PASS" : "FAIL";

console.log("t3.tui doctor");
for (const result of results) {
  console.log(`[${result.status}] ${result.name}: ${result.summary}`);
  for (const detail of result.details) {
    for (const line of detail.split("\n")) console.log(`  ${line}`);
  }
}
console.log(`DOCTOR_VERDICT: ${verdict}`);
console.log(`FAILING_CHECKS: ${failures.length === 0 ? "none" : failures.join(",")}`);
console.log(
  `DOCTOR_JSON ${JSON.stringify({
    version: 1,
    verdict,
    failingChecks: failures,
    checks: results,
  })}`,
);

process.exit(verdict === "PASS" ? 0 : 1);
