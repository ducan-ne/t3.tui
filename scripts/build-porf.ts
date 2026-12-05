#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const tuiDir = join(rootDir, "tui");
const bundlePath = join(tuiDir, "dist", "main.mjs");
const outputPath = join(tuiDir, "dist", "t3-tui");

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

console.log(`Building t3.tui native binary with Porffor (${isDev ? "dev -O0" : "release -O2"})...`);
process.env.T3_TUI_TARGET = "porf";
run("bun", ["run", "build"], tuiDir);

if (!existsSync(bundlePath)) {
  console.error(`Expected Rolldown bundle at ${bundlePath}`);
  process.exit(1);
}

const porf = resolvePorfBinary();
try {
  run(porf, ["native", optFlag, "--no-flto", "-s", bundlePath, "-o", outputPath], rootDir);
} catch (error) {
  console.error(
    `Porffor build failed (binary: ${porf}). Install Porffor or set PORF_BIN=/path/to/porf.`,
  );
  throw error;
}


function copyNativeLibraryTree(sourceDir: string, destinationDir: string, prefixes: readonly string[]): void {
  if (!existsSync(sourceDir)) return;
  mkdirSync(destinationDir, { recursive: true });
  for (const name of readdirSync(sourceDir)) {
    if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;
    const source = join(sourceDir, name);
    const destination = join(destinationDir, name);
    try {
      unlinkSync(destination);
    } catch {}
    if (lstatSync(source).isSymbolicLink()) {
      symlinkSync(readlinkSync(source), destination);
    } else {
      copyFileSync(source, destination);
    }
    console.log(`✓ Co-located native terminal library: ${destination}`);
  }
}

const sizeMb = (statSync(outputPath).size / (1024 * 1024)).toFixed(2);
console.log(`✓ Native binary ready: ${outputPath} (${sizeMb} MB)`);

const highlightDistDir = join(rootDir, "native", "rune-highlights-ffi", "dist");
for (const libName of [
  "librune_highlights_ffi.dylib",
  "librune_highlights_ffi.so",
  "rune_highlights_ffi.dll",
]) {
  const source = join(highlightDistDir, libName);
  if (existsSync(source)) {
    const dest = join(dirname(outputPath), libName);
    copyFileSync(source, dest);
    console.log(`✓ Co-located native highlighter: ${dest}`);
  }
}

copyNativeLibraryTree(
  join(rootDir, "native", "ghostty-vt-ffi", "lib"),
  dirname(outputPath),
  ["libt3-ghostty-vt.", "libghostty-vt.", "t3-ghostty-vt.", "ghostty-vt."],
);
