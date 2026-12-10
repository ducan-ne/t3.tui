#!/usr/bin/env node
// Launcher only: runs the prebuilt native binary shipped in the platform package.
"use strict";

const { spawnSync } = require("node:child_process");
const { dirname, join } = require("node:path");

const platformPackage = `t3-tui-${process.platform}-${process.arch}`;

let binary;
try {
  binary = join(dirname(require.resolve(`${platformPackage}/package.json`)), "t3-tui");
} catch {
  console.error(
    `t3-tui: no prebuilt binary for ${process.platform}-${process.arch} ` +
      `(missing optional dependency "${platformPackage}"). ` +
      "Reinstall without --omit=optional / --no-optional, or download a release from " +
      "https://github.com/ducan-ne/t3.tui/releases.",
  );
  process.exit(1);
}

const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" });
if (result.error) {
  console.error(`t3-tui: failed to start ${binary}: ${result.error.message}`);
  process.exit(1);
}
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.status ?? 1);
