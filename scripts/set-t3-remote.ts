#!/usr/bin/env bun
/**
 * Switches the t3 git submodule URL between the local t3code checkout (to save
 * disk/bandwidth during local development) and a remote GitHub URL before push.
 *
 * Usage:
 *   bun run t3:remote local
 *   bun run t3:remote origin   # https://github.com/pingdotgg/t3code.git
 *   bun run t3:remote fork     # https://github.com/ducan-ne/t3code.git
 *   bun run t3:remote <custom-url>
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const PRESETS: Record<string, string> = {
  local: "/Users/anduc/projects/github/t3code",
  origin: "https://github.com/pingdotgg/t3code.git",
  fork: "https://github.com/ducan-ne/t3code.git",
};

const arg = process.argv[2];
if (!arg) {
  console.error("Usage: bun run t3:remote <local|origin|fork|url>");
  process.exit(1);
}

const targetUrl = PRESETS[arg] ?? arg;

function git(args: string[]) {
  const res = spawnSync("git", args, { cwd: ROOT, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

git(["config", "-f", ".gitmodules", "submodule.t3.url", targetUrl]);
git(["submodule", "sync", "--", "t3"]);
console.log(`Updated submodule t3 URL to: ${targetUrl}`);
