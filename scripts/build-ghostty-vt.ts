#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const ffiDir = join(rootDir, "native", "ghostty-vt-ffi");
const buildDir = join(ffiDir, ".build");
const sourceDir = join(buildDir, "src");
const depsDir = join(buildDir, "deps");
const downloadsDir = join(buildDir, "downloads");
const installDir = join(buildDir, "install");
const outputDir = join(ffiDir, "lib");
const version = "1.0.2";
const sourceArchive = join(downloadsDir, `libghostty-vt-${version}.tar.gz`);
const depsArchive = join(downloadsDir, `libghostty-vt-${version}-deps.tar.gz`);
const zig = process.env.ZIG ?? "zig";
const isMac = process.platform === "darwin";
const upstreamShared = isMac ? "libghostty-vt.dylib" : "libghostty-vt.so";
const wrapperShared = isMac ? "libt3-ghostty-vt.dylib" : "libt3-ghostty-vt.so";

function run(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): void {
  console.log(`→ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit", env: env ? { ...process.env, ...env } : process.env });
}

function download(url: string, destination: string): void {
  if (existsSync(destination)) return;
  mkdirSync(downloadsDir, { recursive: true });
  run("curl", ["-fsSL", url, "-o", destination], rootDir);
}

function extract(archive: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  if (existsSync(join(destination, "build.zig")) || readdirSync(destination).length > 0) return;
  run("tar", ["-xzf", archive, "-C", destination, "--strip-components=1"], rootDir);
}

function copyLibraryTree(): void {
  mkdirSync(outputDir, { recursive: true });
  const installLib = join(installDir, "lib");
  const upstreamPath = join(installLib, upstreamShared);
  if (!existsSync(upstreamPath)) throw new Error(`missing ${upstreamPath}`);
  copyFileSync(upstreamPath, join(outputDir, upstreamShared));
  if (isMac) {
    const real = readdirSync(installLib).find((name) => /^libghostty-vt\.\d+\.\d+\.\d+\.dylib$/u.test(name));
    if (real) {
      copyFileSync(join(installLib, real), join(outputDir, real));
      for (const [name, target] of [["libghostty-vt.1.dylib", real], ["libghostty-vt.dylib", "libghostty-vt.1.dylib"]] as const) {
        const link = join(outputDir, name);
        try { unlinkSync(link); } catch {}
        symlinkSync(target, link);
      }
    }
  }
}

console.log(`Zig version: ${execFileSync(zig, ["version"], { encoding: "utf8" }).trim()}`);
mkdirSync(buildDir, { recursive: true });
mkdirSync(depsDir, { recursive: true });
download(`https://release.files.ghostty.org/libghostty-vt/${version}/libghostty-vt-${version}.tar.gz`, sourceArchive);
download(`https://release.files.ghostty.org/libghostty-vt/${version}/libghostty-vt-${version}-deps.tar.gz`, depsArchive);
extract(sourceArchive, sourceDir);
extract(depsArchive, depsDir);

// The upstream build derives its version from `git describe`. Stop git's repo discovery at `ffiDir`
// so it never finds this repository, whose own `v*` release tags would otherwise trip an upstream check.
run(zig, ["build", "--system", depsDir, "-Doptimize=ReleaseFast", "--prefix", installDir], sourceDir, {
  ZIG_GLOBAL_CACHE_DIR: join(buildDir, "zig-global-cache"),
  GIT_CEILING_DIRECTORIES: ffiDir,
});
copyLibraryTree();

const includeDir = join(installDir, "include");
const installLib = join(installDir, "lib");
const wrapperSource = join(ffiDir, "src", "t3_ghostty_vt.c");
const wrapperOutput = join(outputDir, wrapperShared);
const args = [
  isMac ? "-dynamiclib" : "-shared",
  "-O2",
  "-fPIC",
  `-I${includeDir}`,
  wrapperSource,
  `-L${installLib}`,
  "-lghostty-vt",
  isMac ? "-Wl,-rpath,@loader_path" : "-Wl,-rpath,$ORIGIN",
  "-o",
  wrapperOutput,
];
run(zig, ["cc", ...args], ffiDir);
copyLibraryTree();

// Static archives, linked into the native t3-tui binary (scripts/build-porf.ts). The wrapper object comes from the
// system C compiler that also does that link, so both target the same OS version.
const wrapperObject = join(buildDir, "t3_ghostty_vt.o");
const wrapperArchive = join(outputDir, "libt3-ghostty-vt.a");
run("cc", ["-c", "-O2", "-fPIC", `-I${includeDir}`, wrapperSource, "-o", wrapperObject], ffiDir);
rmSync(wrapperArchive, { force: true });
run("ar", ["rcs", wrapperArchive, wrapperObject], ffiDir);
copyFileSync(join(installLib, "libghostty-vt.a"), join(outputDir, "libghostty-vt.a"));

console.log(`✓ built ${wrapperOutput} and ${wrapperArchive}`);
console.log(`✓ bundled ${join(outputDir, upstreamShared)} and libghostty-vt.a`);
