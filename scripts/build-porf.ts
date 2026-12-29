#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { NATIVE_FFI_SYMBOLS } from "./native-ffi.ts";

const rootDir = resolve(import.meta.dir, "..");
const tuiDir = join(rootDir, "tui");
const bundlePath = join(tuiDir, "dist", "main.mjs");
const outputPath = join(tuiDir, "dist", "t3-tui");

// From `bun run build:highlights` and `bun run build:vt`. The ghostty-vt wrapper precedes libghostty-vt, which
// resolves its references.
const nativeArchives = [
  join(rootDir, "native", "rune-highlights-ffi", "dist", "librune_highlights_ffi.a"),
  join(rootDir, "native", "ghostty-vt-ffi", "lib", "libt3-ghostty-vt.a"),
  join(rootDir, "native", "ghostty-vt-ffi", "lib", "libghostty-vt.a"),
];

const args = process.argv.slice(2);
const isDev = args.includes("--dev");
const optFlag = isDev ? "-O0" : "-O2";

function resolvePorfBinary(): string {
  const explicit = process.env.PORF_BIN?.trim();
  if (explicit && existsSync(explicit)) return explicit;

  const home = process.env.HOME ?? "";
  const candidates = [
    join(home, ".porffor", "bin", "porf"),
    join(home, ".local", "bin", "porf"),
    "/usr/local/bin/porf",
    "/opt/homebrew/bin/porf",
    "porf",
  ];
  for (const candidate of candidates) {
    if (candidate === "porf") return candidate;
    if (existsSync(candidate)) return candidate;
  }
  return "porf";
}

function run(command: string, commandArgs: string[], cwd: string): void {
  const started = Date.now();
  console.log(`→ ${command} ${commandArgs.join(" ")}`);
  execFileSync(command, commandArgs, { cwd, stdio: "inherit" });
  const elapsed = ((Date.now() - started) / 1000).toFixed(2);
  console.log(`✓ finished in ${elapsed}s`);
}

/**
 * Writes the `t3-tui-native` pkg-config package that `Porffor.link` adds to the link (tui/src/platform/nodeFfi.porf.ts):
 * the native archives, plus flags that keep and export every FFI symbol so the binary resolves them from itself.
 * Both platforms' flags fail the link when a symbol is missing.
 * On Linux `--defsym` does that in both GNU ld and lld; `--require-defined` is GNU ld only.
 */
function writeNativePkgConfig(directory: string): void {
  const symbolFlags = NATIVE_FFI_SYMBOLS.flatMap((symbol) =>
    process.platform === "darwin"
      ? [`-Wl,-exported_symbol,_${symbol}`]
      : [`-Wl,--defsym=t3_tui_requires_${symbol}=${symbol}`, `-Wl,--export-dynamic-symbol=${symbol}`],
  );
  writeFileSync(
    join(directory, "t3-tui-native.pc"),
    [
      "Name: t3-tui-native",
      "Description: rune-highlights and libghostty-vt, linked into t3-tui",
      "Version: 0",
      `Libs: ${[...symbolFlags, ...nativeArchives].join(" ")}`,
      "",
    ].join("\n"),
  );
}

const missingArchives = nativeArchives.filter((path) => !existsSync(path));
if (missingArchives.length > 0) {
  console.error(
    `Missing native archives; run \`bun run build:highlights && bun run build:vt\` first:\n  ${missingArchives.join("\n  ")}`,
  );
  process.exit(1);
}

console.log(`Building t3.tui native binary with Porffor (${isDev ? "dev -O0" : "release -O2"})...`);
process.env.T3_TUI_TARGET = "porf";
run("bun", ["run", "build"], tuiDir);

if (!existsSync(bundlePath)) {
  console.error(`Expected Rolldown bundle at ${bundlePath}`);
  process.exit(1);
}

const pkgConfigDir = mkdtempSync(join(tmpdir(), "t3-tui-pkgconfig-"));
writeNativePkgConfig(pkgConfigDir);
process.env.PKG_CONFIG_PATH = [pkgConfigDir, process.env.PKG_CONFIG_PATH].filter(Boolean).join(delimiter);

const porf = resolvePorfBinary();
try {
  run(porf, ["native", optFlag, "--no-flto", "-s", bundlePath, "-o", outputPath], rootDir);
} catch (error) {
  console.error(
    `Porffor build failed (binary: ${porf}). Install Porffor or set PORF_BIN=/path/to/porf.`,
  );
  throw error;
} finally {
  rmSync(pkgConfigDir, { recursive: true, force: true });
}

const sizeMb = (statSync(outputPath).size / (1024 * 1024)).toFixed(2);
console.log(`✓ Native binary ready: ${outputPath} (${sizeMb} MB)`);
