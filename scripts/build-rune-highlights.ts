#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const crateDir = join(rootDir, "native", "rune-highlights-ffi");
const targetDir = join(crateDir, "target");
const releaseDir = join(targetDir, "release");
const distDir = join(crateDir, "dist");

const sharedLibraryNames = [
  "librune_highlights_ffi.dylib",
  "librune_highlights_ffi.so",
  "rune_highlights_ffi.dll",
  "librune_highlights_ffi.dll",
];
const staticLibraryNames = ["librune_highlights_ffi.a", "rune_highlights_ffi.lib"];

function run(command: string, args: string[], cwd: string): void {
  const started = Date.now();
  console.log(`→ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
  console.log(`✓ finished in ${((Date.now() - started) / 1000).toFixed(2)}s`);
}

function copyArtifacts(names: string[]): string[] {
  const copied: string[] = [];
  for (const name of names) {
    const source = join(releaseDir, name);
    if (!existsSync(source)) continue;
    const destination = join(distDir, basename(name));
    copyFileSync(source, destination);
    copied.push(destination);
  }
  return copied;
}

function describe(paths: string[]): Array<{ path: string; sizeMb: string }> {
  return paths.map((path) => ({ path, sizeMb: (statSync(path).size / (1024 * 1024)).toFixed(2) }));
}

console.log("Building rune-highlights native FFI library...");
run("cargo", ["build", "--release", "--target-dir", targetDir], crateDir);

mkdirSync(distDir, { recursive: true });
const shared = copyArtifacts(sharedLibraryNames);
const staticLibraries = copyArtifacts(staticLibraryNames);

const tuiDistDir = join(rootDir, "tui", "dist");
if (existsSync(tuiDistDir)) {
  for (const name of sharedLibraryNames) {
    const source = join(releaseDir, name);
    if (!existsSync(source)) continue;
    copyFileSync(source, join(tuiDistDir, basename(name)));
  }
}

if (shared.length === 0) {
  console.error(`No shared rune-highlights library found in ${releaseDir}`);
  process.exit(1);
}
if (staticLibraries.length === 0) {
  console.error(`No static rune-highlights archive found in ${releaseDir}`);
  process.exit(1);
}

console.log("✓ Native shared libraries:");
for (const item of describe(shared)) console.log(`  ${item.path} (${item.sizeMb} MB)`);
console.log("✓ Native static archives:");
for (const item of describe(staticLibraries)) console.log(`  ${item.path} (${item.sizeMb} MB)`);
