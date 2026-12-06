#!/usr/bin/env bun
/**
 * Read-only preflight for driving the compiled t3.tui binary.
 */

import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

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

function checkBinaryAndLibraries(): void {
  const missing: string[] = [];
  const present: string[] = [];
  const binaryKind = fileDescription(binaryPath);
  if (binaryKind === null) missing.push(binaryPath);
  else present.push(`${binaryPath} (${binaryKind})`);

  const libraryNames = isMac
    ? [
        "librune_highlights_ffi.dylib",
        "libt3-ghostty-vt.dylib",
        "libghostty-vt.1.0.2.dylib",
        "libghostty-vt.1.dylib",
        "libghostty-vt.dylib",
      ]
    : [
        "librune_highlights_ffi.so",
        "libt3-ghostty-vt.so",
        "libghostty-vt.so.1.0.2",
        "libghostty-vt.so.1",
        "libghostty-vt.so",
      ];
  const libraryPaths: string[] = [];
  for (const name of libraryNames) {
    const path = join(distDir, name);
    const kind = fileDescription(path);
    if (kind === null) missing.push(path);
    else {
      present.push(`${path} (${kind})`);
      libraryPaths.push(path);
    }
  }

  if (missing.length > 0) {
    add(
      "binary_and_colocated_native_libraries",
      "FAIL",
      `missing ${missing.length} required path(s)`,
      [...present.map((path) => `present: ${path}`), ...missing.map((path) => `missing: ${path}`)],
    );
    return;
  }
  add(
    "binary_and_colocated_native_libraries",
    "PASS",
    `binary and ${libraryNames.length} native-library paths are present`,
    present,
  );
}

function checkLinkage(): void {
  if (!existsSync(binaryPath)) {
    add("dynamic_linkage", "SKIP", "binary is missing, so linkage cannot be inspected");
    return;
  }
  const tool = isMac ? "otool" : "ldd";
  const args = isMac ? ["-L", binaryPath] : [binaryPath];
  const binaryInspection = run(tool, args);
  const details = [`$ ${tool} ${args.join(" ")}`, binaryInspection.stdout.trim() || "(no stdout)"];
  if (!binaryInspection.ok) {
    add(
      "dynamic_linkage",
      "FAIL",
      `${tool} failed for the main binary`,
      [...details, binaryInspection.stderr.trim(), binaryInspection.error ?? ""].filter(Boolean),
    );
    return;
  }

  const wrapper = join(distDir, isMac ? "libt3-ghostty-vt.dylib" : "libt3-ghostty-vt.so");
  if (existsSync(wrapper)) {
    const wrapperInspection = run(tool, isMac ? ["-L", wrapper] : [wrapper]);
    details.push(`$ ${tool} ${isMac ? "-L " : ""}${wrapper}`, wrapperInspection.stdout.trim() || "(no stdout)");
    if (!wrapperInspection.ok) {
      add(
        "dynamic_linkage",
        "FAIL",
        `${tool} failed for the ghostty-vt wrapper`,
        [...details, wrapperInspection.stderr.trim(), wrapperInspection.error ?? ""].filter(Boolean),
      );
      return;
    }
    if (isMac && !wrapperInspection.stdout.includes("@rpath/libghostty-vt.1.dylib")) {
      add(
        "dynamic_linkage",
        "FAIL",
        "ghostty-vt wrapper does not reference @rpath/libghostty-vt.1.dylib",
        details,
      );
      return;
    }
  }

  add(
    "dynamic_linkage",
    "PASS",
    `${tool} inspection succeeded for the binary and available native wrapper`,
    details,
  );
}

function checkServerRuntime(): { runtimePath: string; origin: string | null } {
  const runtimePath = join(homedir(), ".t3", "userdata", "server-runtime.json");
  if (!existsSync(runtimePath)) {
    add("server_runtime_file", "FAIL", `missing ${runtimePath}`, [
      "live mode cannot discover the local T3 server without this file",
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
  if (!existsSync(binaryPath)) {
    add("probe_connect", "SKIP", "binary is missing");
    return;
  }
  const isolatedConfigDir = mkdtempSync(join(tmpdir(), "t3-tui-doctor-cfg-"));
  let probe: ReturnType<typeof spawnSync>;
  try {
    probe = spawnSync(binaryPath, ["--probe-connect", "--no-auto-issue-token"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        T3_TUI_CONFIG_DIR: isolatedConfigDir,
        T3_TUI_NO_AUTO_ISSUE_TOKEN: "1",
      },
    });
  } finally {
    rmSync(isolatedConfigDir, { recursive: true, force: true });
  }
  const stdout = typeof probe.stdout === "string" ? probe.stdout : "";
  const stderr = typeof probe.stderr === "string" ? probe.stderr : "";
  const details = [`$ ./tui/dist/t3-tui --probe-connect --no-auto-issue-token`, stdout.trim() || "(no stdout)"];
  if (stderr.trim().length > 0) details.push(`stderr: ${stderr.trim()}`);
  if (probe.error) details.push(`error: ${String(probe.error)}`);
  if (probe.status !== 0) {
    add("probe_connect", "FAIL", `probe exited with code ${probe.status ?? "null"}`, details);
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
  const userdata = join(homedir(), ".t3", "userdata");
  const forbidden = [
    join(userdata, "tui"),
    join(userdata, "t3-tui"),
    join(userdata, "t3.tui"),
    join(userdata, "local-session.json"),
  ];
  const existing = forbidden.filter((path) => existsSync(path));
  const expected = join(homedir(), ".t3", "tui");
  if (existing.length > 0) {
    add("userdata_isolation", "FAIL", "TUI-owned storage path(s) exist under ~/.t3/userdata", existing);
    return;
  }
  add("userdata_isolation", "PASS", "no TUI-owned storage root exists under ~/.t3/userdata", [
    `expected TUI config root: ${expected}`,
    "checked: ~/.t3/userdata/tui, ~/.t3/userdata/t3-tui, ~/.t3/userdata/t3.tui, ~/.t3/userdata/local-session.json",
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

checkBinaryAndLibraries();
checkLinkage();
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
