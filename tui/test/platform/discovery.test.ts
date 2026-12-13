import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  discoverLocalT3Server,
  normalizeServerOrigin,
  parseCliConnectionArgs,
  websocketBaseUrl,
} from "../../src/platform/discovery.ts";
import {
  loadServerLaunchAutoStart,
  resolveT3ServerLaunchCommand,
  saveServerLaunchAutoStart,
  startT3ServerDetached,
} from "../../src/platform/serverLaunch.ts";
import { makeTempDir } from "./testUtils.ts";

const runtimeRecord = (pid: number, origin = "http://127.0.0.1:3773") => ({
  version: 1,
  pid,
  port: 3773,
  origin,
  startedAt: new Date().toISOString(),
});

describe("parseCliConnectionArgs", () => {
  test("parses separated and inline CLI values", () => {
    expect(
      parseCliConnectionArgs([
        "--url",
        "http://localhost:3773",
        "--token=abc",
        "--base-dir",
        "/tmp/t3-home",
        "--other",
      ]),
    ).toEqual({ url: "http://localhost:3773", token: "abc", baseDir: "/tmp/t3-home" });
  });
});

describe("discoverLocalT3Server", () => {
  test("prefers explicit CLI URL and token over runtime files", () => {
    const baseDir = makeTempDir("t3-discovery-cli");
    mkdirSync(join(baseDir, "userdata"), { recursive: true });
    writeFileSync(join(baseDir, "userdata", "server-runtime.json"), JSON.stringify(runtimeRecord(123)));
    const found = discoverLocalT3Server({
      argv: ["--url", "https://example.test/base/", "--token", "secret", "--base-dir", baseDir],
      env: {},
      isProcessAlive: () => true,
    });
    expect(found?.source).toBe("cli");
    expect(found?.origin).toBe("https://example.test/base");
    expect(found?.token).toBe("secret");
    expect(found?.wsBaseUrl).toBe("wss://example.test/base");
  });

  test("uses a live userdata runtime record before dev", () => {
    const baseDir = makeTempDir("t3-discovery-runtime");
    mkdirSync(join(baseDir, "userdata"), { recursive: true });
    mkdirSync(join(baseDir, "dev"), { recursive: true });
    writeFileSync(join(baseDir, "userdata", "server-runtime.json"), JSON.stringify(runtimeRecord(42)));
    writeFileSync(join(baseDir, "dev", "server-runtime.json"), JSON.stringify(runtimeRecord(43, "http://127.0.0.1:4999")));
    const found = discoverLocalT3Server({
      argv: [],
      env: { T3_HOME: baseDir },
      isProcessAlive: (pid) => pid === 42,
    });
    expect(found?.source).toBe("runtime-file");
    expect(found?.origin).toBe("http://127.0.0.1:3773");
    expect(found?.runtimeStatePath).toEndWith(join("userdata", "server-runtime.json"));
  });

  test("ignores stale runtime records and reports no server", () => {
    const baseDir = makeTempDir("t3-discovery-stale");
    mkdirSync(join(baseDir, "userdata"), { recursive: true });
    writeFileSync(join(baseDir, "userdata", "server-runtime.json"), JSON.stringify(runtimeRecord(99)));
    expect(
      discoverLocalT3Server({ argv: [], env: { T3_HOME: baseDir }, isProcessAlive: () => false }),
    ).toBeNull();
  });

  test("normalizes origins and derives websocket URLs", () => {
    expect(normalizeServerOrigin("http://localhost:3773/?x=1#hash")).toBe("http://localhost:3773");
    expect(websocketBaseUrl("https://host.test/base")).toBe("wss://host.test/base");
  });
});


describe("local server onboarding launch command", () => {
  test("uses an installed t3 executable before npx", () => {
    const baseDir = makeTempDir("t3-server-launch-installed");
    const installed = join(baseDir, "bin", "t3");
    const command = resolveT3ServerLaunchCommand({
      baseDir,
      env: { PATH: "" },
      platform: "linux",
      homeDir: "/home/test",
      fileExists: (path) => path === installed,
    });
    expect(command).toMatchObject({
      command: installed,
      args: ["serve", "--no-browser", "--base-dir", baseDir],
      display: "t3 serve",
      usesNpx: false,
    });
  });

  test("falls back to non-interactive npx t3 serve", () => {
    const baseDir = makeTempDir("t3-server-launch-npx");
    const command = resolveT3ServerLaunchCommand({
      baseDir,
      env: { PATH: "" },
      platform: "linux",
      homeDir: "/home/test",
      fileExists: () => false,
    });
    expect(command).toMatchObject({
      command: "npx",
      args: ["-y", "t3", "serve", "--no-browser", "--base-dir", baseDir],
      display: "npx t3 serve",
      usesNpx: true,
    });
  });

  test("reports a launcher that exits before the server is ready", async () => {
    const root = makeTempDir("t3-server-launch-exit");
    const baseDir = join(root, "t3-home");
    const homeDir = join(root, "home");
    const installed = join(homeDir, ".bun", "bin", "t3");
    mkdirSync(join(homeDir, ".bun", "bin"), { recursive: true });
    writeFileSync(installed, "#!/bin/sh\nexit 42\n");
    chmodSync(installed, 0o755);
    const exited = new Promise<number | null>((resolve) => {
      const result = startT3ServerDetached({
        baseDir,
        env: { PATH: "" },
        platform: "linux",
        homeDir,
        onExit: (code) => resolve(code),
      });
      expect(result.ok).toBe(true);
    });
    await expect(exited).resolves.toBe(42);
  });

  test("the auto-start preference lives in the TUI config dir", () => {
    const root = makeTempDir("t3-server-launch-prefs");
    const env = { T3_TUI_CONFIG_DIR: join(root, "tui-config") };
    expect(loadServerLaunchAutoStart(env)).toBe(false);
    saveServerLaunchAutoStart(true, env);
    expect(loadServerLaunchAutoStart(env)).toBe(true);
  });
});
