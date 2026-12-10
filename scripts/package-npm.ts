#!/usr/bin/env bun
/**
 * Builds the npm packages for a release: one `t3-tui-<platform>` package per prebuilt native archive
 * (binary + co-located native libraries) and the `t3-tui` launcher package that depends on them
 * through `optionalDependencies`.
 *
 * Usage: bun scripts/package-npm.ts <version> <archives-dir> <out-dir>
 *   <archives-dir> contains t3-tui-<platform>.tar.gz files produced by the release build.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [version, archivesDirArg, outDirArg] = process.argv.slice(2);
if (!version || !archivesDirArg || !outDirArg) {
  console.error("Usage: bun scripts/package-npm.ts <version> <archives-dir> <out-dir>");
  process.exit(1);
}
const archivesDir = resolve(archivesDirArg);
const outDir = resolve(outDirArg);
const rootDir = resolve(import.meta.dir, "..");

const platforms = [
  { id: "darwin-arm64", os: "darwin", cpu: "arm64" },
  { id: "darwin-x64", os: "darwin", cpu: "x64" },
  { id: "linux-arm64", os: "linux", cpu: "arm64", libc: "glibc" },
  { id: "linux-x64", os: "linux", cpu: "x64", libc: "glibc" },
] as const;

const common = {
  version,
  license: "MIT",
  homepage: "https://github.com/ducan-ne/t3.tui",
  repository: { type: "git", url: "git+https://github.com/ducan-ne/t3.tui.git" },
  publishConfig: { access: "public" },
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const platform of platforms) {
  const packageName = `t3-tui-${platform.id}`;
  const packageDir = join(outDir, packageName);
  mkdirSync(packageDir, { recursive: true });
  execFileSync("tar", ["-xzf", join(archivesDir, `${packageName}.tar.gz`), "-C", packageDir]);

  // npm drops symlinks from tarballs, so replace each one with a copy of its target.
  for (const name of readdirSync(packageDir)) {
    const path = join(packageDir, name);
    if (!lstatSync(path).isSymbolicLink()) continue;
    const target = realpathSync(path);
    unlinkSync(path);
    copyFileSync(target, path);
  }
  chmodSync(join(packageDir, "t3-tui"), 0o755);

  writeFileSync(
    join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: packageName,
        description: `t3.tui native binary for ${platform.os} ${platform.cpu}`,
        ...common,
        os: [platform.os],
        cpu: [platform.cpu],
        ..."libc" in platform ? { libc: [platform.libc] } : {},
        preferUnplugged: true,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`✓ ${packageName}`);
}

const mainDir = join(outDir, "t3-tui");
mkdirSync(mainDir, { recursive: true });
cpSync(join(rootDir, "packaging", "npm", "bin"), join(mainDir, "bin"), { recursive: true });
copyFileSync(join(rootDir, "README.md"), join(mainDir, "README.md"));
copyFileSync(join(rootDir, "LICENSE"), join(mainDir, "LICENSE"));
writeFileSync(
  join(mainDir, "package.json"),
  `${JSON.stringify(
    {
      name: "t3-tui",
      description: "Native terminal UI frontend for T3 Code",
      keywords: ["t3", "t3code", "tui", "terminal"],
      ...common,
      bin: { "t3-tui": "bin/t3-tui.js" },
      optionalDependencies: Object.fromEntries(platforms.map((platform) => [`t3-tui-${platform.id}`, version])),
    },
    null,
    2,
  )}\n`,
);
console.log("✓ t3-tui");
