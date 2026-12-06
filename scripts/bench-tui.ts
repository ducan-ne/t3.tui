#!/usr/bin/env bun
import { existsSync, statSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BINARY_PATH = join(REPO_ROOT, "tui", "dist", "t3-tui");
const args = new Set(process.argv.slice(2));
const jsonOutput = args.has("--json");
const includeLive = args.has("--live");
const startupRuns = (() => {
  const idx = process.argv.indexOf("--runs");
  if (idx >= 0) {
    const parsed = Number(process.argv[idx + 1]);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 20) return Math.floor(parsed);
  }
  return 5;
})();

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

interface PtyStartupResult {
  readonly ok: boolean;
  readonly firstFrameMs: number;
  readonly rssMb: number;
  readonly exitCode: number;
  readonly stderrBytes: number;
  readonly error?: string;
}

function measureOfflinePtyStartup(): PtyStartupResult {
  const isoHome = mkdtempSync(join(tmpdir(), "t3-bench-home-"));
  const isoCfg = mkdtempSync(join(tmpdir(), "t3-bench-cfg-"));
  const py = String.raw`
import fcntl, json, os, pty, re, select, signal, struct, subprocess, sys, termios, time

binary = sys.argv[1]
iso_home = sys.argv[2]
iso_cfg = sys.argv[3]
ESC = bytes([27])
ansi_re = re.compile(ESC + br"\[[0-9;?]*[ -/]*[@-~]|" + ESC + br"\].*?\x07|" + ESC + br"\].*?" + ESC + br"\\")

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 130, 0, 0))
env = os.environ.copy()
env["TERM"] = "xterm-256color"
env["COLORTERM"] = "truecolor"
env["T3_HOME"] = iso_home
env["T3_TUI_CONFIG_DIR"] = iso_cfg
env["T3_TUI_NO_AUTO_ISSUE_TOKEN"] = "1"
env.pop("T3_AUTH_TOKEN", None)

def preexec():
    os.setsid()
    if hasattr(termios, "TIOCSCTTY"):
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)

t0 = time.perf_counter()
proc = subprocess.Popen(
    [binary, "--offline"],
    stdin=slave, stdout=slave, stderr=subprocess.PIPE,
    env=env, close_fds=True, preexec_fn=preexec,
)
os.close(slave)
os.set_blocking(master, False)

buf = bytearray()
first_frame_ms = -1.0
deadline = t0 + 5.0
while time.perf_counter() < deadline:
    r, _, _ = select.select([master], [], [], 0.05)
    if r:
        try:
            chunk = os.read(master, 65536)
        except OSError:
            chunk = b""
        if chunk:
            buf.extend(chunk)
            plain = ansi_re.sub(b"", bytes(buf))
            if first_frame_ms < 0 and (b"T3 Code" in plain or b"Not connected" in plain or b"Projects & Threads" in plain):
                first_frame_ms = (time.perf_counter() - t0) * 1000.0
                break
    if proc.poll() is not None:
        break

rss_kb = 0
try:
    out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(proc.pid)], text=True).strip()
    rss_kb = int(out) if out else 0
except Exception:
    rss_kb = 0

try:
    os.write(master, bytes([3]))
except OSError:
    pass

exit_code = None
end_wait = time.perf_counter() + 2.0
while time.perf_counter() < end_wait:
    exit_code = proc.poll()
    if exit_code is not None:
        break
    time.sleep(0.02)
if exit_code is None:
    proc.terminate()
    exit_code = proc.wait(timeout=2)

stderr_bytes = len(proc.stderr.read() if proc.stderr else b"")
try:
    os.close(master)
except OSError:
    pass

print(json.dumps({
    "ok": first_frame_ms >= 0 and stderr_bytes == 0,
    "firstFrameMs": round(first_frame_ms, 2),
    "rssMb": round(rss_kb / 1024.0, 2),
    "exitCode": exit_code,
    "stderrBytes": stderr_bytes,
}))
`;
  try {
    const res = spawnSync("python3", ["-c", py, BINARY_PATH, isoHome, isoCfg], {
      encoding: "utf8",
      timeout: 15_000,
    });
    if (res.status !== 0 || !res.stdout.trim()) {
      return {
        ok: false,
        firstFrameMs: -1,
        rssMb: 0,
        exitCode: res.status ?? -1,
        stderrBytes: res.stderr?.length ?? 0,
        error: res.stderr?.trim() || "python3 PTY probe failed",
      };
    }
    return JSON.parse(res.stdout.trim()) as PtyStartupResult;
  } finally {
    rmSync(isoHome, { recursive: true, force: true });
    rmSync(isoCfg, { recursive: true, force: true });
  }
}

function measureLiveProbeConnect(): {
  readonly ok: boolean;
  readonly wallMs: number;
  readonly reportedElapsedMs?: number;
  readonly projectCount?: number;
  readonly threadCount?: number;
  readonly availableModelCount?: number;
  readonly error?: string;
} {
  const t0 = performance.now();
  const res = spawnSync(BINARY_PATH, ["--probe-connect", "--no-auto-issue-token"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const wallMs = performance.now() - t0;
  if (res.status !== 0) {
    return { ok: false, wallMs: Math.round(wallMs), error: res.stderr?.trim() || `exit ${res.status}` };
  }
  try {
    const parsed = JSON.parse(res.stdout.trim()) as {
      ok?: boolean;
      elapsedMs?: number;
      projectCount?: number;
      threadCount?: number;
      availableModelCount?: number;
    };
    return {
      ok: parsed.ok === true,
      wallMs: Math.round(wallMs),
      reportedElapsedMs: parsed.elapsedMs,
      projectCount: parsed.projectCount,
      threadCount: parsed.threadCount,
      availableModelCount: parsed.availableModelCount,
    };
  } catch {
    return { ok: false, wallMs: Math.round(wallMs), error: "invalid JSON from --probe-connect" };
  }
}

if (!existsSync(BINARY_PATH)) {
  console.error(`Missing native binary: ${BINARY_PATH}\nRun 'bun run build:porf' first.`);
  process.exit(1);
}

const binarySizeMb = Number((statSync(BINARY_PATH).size / (1024 * 1024)).toFixed(2));
const runs: PtyStartupResult[] = [];
for (let i = 0; i < startupRuns; i += 1) {
  runs.push(measureOfflinePtyStartup());
}

const validStartup = runs.filter((r) => r.ok && r.firstFrameMs >= 0).map((r) => r.firstFrameMs).sort((a, b) => a - b);
const rssSamples = runs.filter((r) => r.rssMb > 0).map((r) => r.rssMb).sort((a, b) => a - b);
const liveProbe = includeLive ? measureLiveProbeConnect() : undefined;

const summary = {
  version: 1,
  binaryPath: BINARY_PATH,
  binarySizeMb,
  offlineStartup: {
    runs: startupRuns,
    passed: validStartup.length,
    minMs: validStartup[0] ?? -1,
    p50Ms: percentile(validStartup, 50),
    p95Ms: percentile(validStartup, 95),
    maxMs: validStartup[validStartup.length - 1] ?? -1,
    rssP50Mb: percentile(rssSamples, 50),
    rssMaxMb: rssSamples[rssSamples.length - 1] ?? 0,
  },
  ...(liveProbe === undefined ? {} : { liveProbe }),
  verdict: validStartup.length === startupRuns && (!liveProbe || liveProbe.ok) ? "PASS" : "FAIL",
};

if (jsonOutput) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log("t3.tui native Porffor benchmark");
  console.log(`  binary: ${BINARY_PATH} (${summary.binarySizeMb} MB)`);
  console.log(
    `  cold startup (--offline PTY, n=${startupRuns}): min=${summary.offlineStartup.minMs}ms p50=${summary.offlineStartup.p50Ms}ms p95=${summary.offlineStartup.p95Ms}ms max=${summary.offlineStartup.maxMs}ms`,
  );
  console.log(
    `  resident memory (RSS): p50=${summary.offlineStartup.rssP50Mb}MB max=${summary.offlineStartup.rssMaxMb}MB`,
  );
  if (liveProbe) {
    console.log(
      `  live --probe-connect: ok=${liveProbe.ok} wall=${liveProbe.wallMs}ms server=${liveProbe.reportedElapsedMs ?? "?"}ms (${liveProbe.projectCount ?? 0} projects, ${liveProbe.threadCount ?? 0} threads, ${liveProbe.availableModelCount ?? 0} models)`,
    );
  }
  console.log(`BENCH_VERDICT: ${summary.verdict}`);
}

process.exit(summary.verdict === "PASS" ? 0 : 1);
