import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  discoverLocalT3Server,
  normalizeServerOrigin,
  parseCliConnectionArgs,
  websocketBaseUrl,
} from "../../src/platform/discovery.ts";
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
