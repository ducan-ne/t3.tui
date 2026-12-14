import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, defaultUpgradeIO, isHomebrewInstall, parseVersion, runUpgrade, type UpgradeIO } from "../../src/platform/selfUpdate.ts";

describe("version helpers", () => {
  test("parses and compares versions", () => {
    expect(parseVersion("v0.1.2")).toEqual([0, 1, 2]);
    expect(parseVersion("1.10.0-beta.1")).toEqual([1, 10, 0]);
    expect(parseVersion("nope")).toBeNull();
    expect(compareVersions([0, 1, 2], [0, 1, 10])).toBeLessThan(0);
    expect(compareVersions([1, 0, 0], [0, 99, 99])).toBeGreaterThan(0);
    expect(compareVersions([0, 1, 1], [0, 1, 1])).toBe(0);
  });

  test("detects Homebrew installs by Cellar path", () => {
    expect(isHomebrewInstall("/opt/homebrew/Cellar/t3-tui/0.1.1/libexec/t3-tui")).toBe(true);
    expect(isHomebrewInstall("/home/me/.local/share/t3-tui/t3-tui")).toBe(false);
  });
});

describe("runUpgrade", () => {
  let root: string;
  let installDir: string;
  let archivePath: string;
  let logs: string[];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "t3-upgrade-test-"));
    installDir = join(root, "install");
    mkdirSync(installDir);
    writeFileSync(join(installDir, "t3-tui"), "old-binary");

    const staging = join(root, "staging");
    mkdirSync(staging);
    writeFileSync(join(staging, "t3-tui"), "new-binary");
    archivePath = join(root, "t3-tui-darwin-arm64.tar.gz");
    execFileSync("tar", ["-czf", archivePath, "-C", staging, "t3-tui"]);
    logs = [];
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function io(options: { latestTag?: string; checksum?: string } = {}): UpgradeIO {
    const checksum = options.checksum ?? createHash("sha256").update(readFileSync(archivePath)).digest("hex");
    return {
      resolveFinalUrl: () => `https://github.com/ducan-ne/t3.tui/releases/tag/${options.latestTag ?? "v0.2.0"}`,
      download: (url, destination) => {
        if (url.endsWith("SHA256SUMS")) writeFileSync(destination, `${checksum}  t3-tui-darwin-arm64.tar.gz\n`);
        else copyFileSync(archivePath, destination);
      },
      extract: defaultUpgradeIO().extract,
      log: (message) => logs.push(message),
    };
  }

  const run = (overrides: Partial<Parameters<typeof runUpgrade>[0]> & { io: UpgradeIO }) =>
    runUpgrade({
      version: "0.1.1",
      execPath: join(installDir, "t3-tui"),
      platform: "darwin",
      arch: "arm64",
      checkOnly: false,
      ...overrides,
    });

  test("replaces the binary from the release archive", () => {
    expect(run({ io: io() })).toBe(0);
    expect(readFileSync(join(installDir, "t3-tui"), "utf8")).toBe("new-binary");
    expect(readdirSync(installDir)).toEqual(["t3-tui"]);
    expect(logs.at(-1)).toContain("0.1.1 → 0.2.0");
  });

  test("replaces a renamed binary in place", () => {
    const execPath = join(installDir, "t3");
    writeFileSync(execPath, "old-binary");
    rmSync(join(installDir, "t3-tui"));
    expect(run({ execPath, io: io() })).toBe(0);
    expect(readFileSync(execPath, "utf8")).toBe("new-binary");
    expect(readdirSync(installDir)).toEqual(["t3"]);
  });

  test("refuses a checksum mismatch and leaves the install untouched", () => {
    expect(run({ io: io({ checksum: "0".repeat(64) }) })).toBe(1);
    expect(readFileSync(join(installDir, "t3-tui"), "utf8")).toBe("old-binary");
    expect(readdirSync(installDir)).toEqual(["t3-tui"]);
    expect(logs.join("\n")).toContain("checksum mismatch");
  });

  test("does nothing when already up to date", () => {
    expect(run({ io: io({ latestTag: "v0.1.1" }) })).toBe(0);
    expect(readFileSync(join(installDir, "t3-tui"), "utf8")).toBe("old-binary");
    expect(logs.join("\n")).toContain("up to date");
  });

  test("--check reports without installing", () => {
    expect(run({ checkOnly: true, io: io() })).toBe(0);
    expect(readFileSync(join(installDir, "t3-tui"), "utf8")).toBe("old-binary");
    expect(logs.join("\n")).toContain("Update available: 0.1.1 → 0.2.0");
  });

  test("defers to brew for Homebrew installs without touching the network", () => {
    const failing: UpgradeIO = { ...io(), resolveFinalUrl: () => { throw new Error("network"); } };
    const execPath = join(root, "Cellar", "t3-tui", "0.1.1", "libexec", "t3-tui");
    expect(run({ execPath, io: failing })).toBe(0);
    expect(logs.join("\n")).toContain("brew upgrade t3-tui");
  });

  test("rejects unsupported platforms", () => {
    expect(run({ platform: "win32", arch: "x64", io: io() })).toBe(1);
    expect(run({ platform: "darwin", arch: "x64", io: io() })).toBe(1);
    expect(existsSync(join(installDir, ".t3-tui-upgrade-"))).toBe(false);
  });
});
