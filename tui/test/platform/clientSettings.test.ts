import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadClientSettings } from "../../src/platform/clientSettings.ts";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/t3-bridge/index.ts";
import { makeTempDir } from "./testUtils.ts";

describe("loadClientSettings", () => {
  test("returns schema defaults when neither file exists", () => {
    const root = makeTempDir("t3-settings-empty");
    const result = loadClientSettings({ T3_HOME: join(root, ".t3"), T3_TUI_CONFIG_DIR: join(root, "tui") });
    expect(result.settings).toEqual(DEFAULT_CLIENT_SETTINGS);
    expect(result.desktopFound).toBe(false);
    expect(result.overrideFound).toBe(false);
  });

  test("deep-merges TUI overrides over desktop settings and validates", () => {
    const root = makeTempDir("t3-settings-merge");
    const t3Home = join(root, ".t3");
    const tuiHome = join(root, "tui");
    mkdirSync(join(t3Home, "userdata"), { recursive: true });
    mkdirSync(tuiHome, { recursive: true });
    writeFileSync(
      join(t3Home, "userdata", "client-settings.json"),
      JSON.stringify({ diffLayout: "split", fontSizeInterface: 18 }),
    );
    writeFileSync(join(tuiHome, "client-settings.json"), JSON.stringify({ fontSizeInterface: 14 }));
    const result = loadClientSettings({ T3_HOME: t3Home, T3_TUI_CONFIG_DIR: tuiHome });
    expect(result.errors).toEqual([]);
    expect(result.desktopFound).toBe(true);
    expect(result.overrideFound).toBe(true);
    expect(result.settings.diffLayout).toBe("split");
    expect(result.settings.fontSizeInterface).toBe(14);
  });

  test("invalid override values fall back to defaults with a diagnostic", () => {
    const root = makeTempDir("t3-settings-invalid");
    const tuiHome = join(root, "tui");
    mkdirSync(tuiHome, { recursive: true });
    writeFileSync(join(tuiHome, "client-settings.json"), JSON.stringify({ diffLayout: "bogus" }));
    const result = loadClientSettings({ T3_HOME: join(root, ".t3"), T3_TUI_CONFIG_DIR: tuiHome });
    expect(result.settings).toEqual(DEFAULT_CLIENT_SETTINGS);
    expect(result.errors.some((error) => error.includes("failed validation"))).toBe(true);
  });
});

describe("saveClientSettingsOverride", () => {
  test("writes only the TUI override file with private permissions", async () => {
    const { readFileSync, statSync } = await import("node:fs");
    const { saveClientSettingsOverride } = await import("../../src/platform/clientSettings.ts");
    const root = makeTempDir("t3-settings-save");
    const t3Home = join(root, ".t3");
    const tuiHome = join(root, "tui");
    mkdirSync(join(t3Home, "userdata"), { recursive: true });
    const desktopPath = join(t3Home, "userdata", "client-settings.json");
    writeFileSync(desktopPath, JSON.stringify({ diffLayout: "split", fontSizeInterface: 18 }));

    const result = saveClientSettingsOverride(
      { diffIgnoreWhitespace: false, fontSizeInterface: 15 },
      { T3_HOME: t3Home, T3_TUI_CONFIG_DIR: tuiHome },
    );

    const overridePath = join(tuiHome, "client-settings.json");
    expect(result.errors).toEqual([]);
    expect(result.settings.diffLayout).toBe("split");
    expect(result.settings.diffIgnoreWhitespace).toBe(false);
    expect(result.settings.fontSizeInterface).toBe(15);
    expect(JSON.parse(readFileSync(overridePath, "utf8"))).toEqual({
      diffIgnoreWhitespace: false,
      fontSizeInterface: 15,
    });
    expect(statSync(overridePath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(desktopPath, "utf8"))).toEqual({
      diffLayout: "split",
      fontSizeInterface: 18,
    });
  });

  test("deep-merges into the existing override instead of replacing nested values", async () => {
    const { readFileSync } = await import("node:fs");
    const { saveClientSettingsOverride } = await import("../../src/platform/clientSettings.ts");
    const root = makeTempDir("t3-settings-save-merge");
    const t3Home = join(root, ".t3");
    const tuiHome = join(root, "tui");
    mkdirSync(tuiHome, { recursive: true });
    const overridePath = join(tuiHome, "client-settings.json");
    writeFileSync(overridePath, JSON.stringify({ loadBalancingWeights: { alpha: 20 } }));

    const result = saveClientSettingsOverride(
      { loadBalancingWeights: { beta: 80 } },
      { T3_HOME: t3Home, T3_TUI_CONFIG_DIR: tuiHome },
    );

    expect(result.errors).toEqual([]);
    expect(result.settings.loadBalancingWeights).toEqual({ alpha: 20, beta: 80 });
    expect(JSON.parse(readFileSync(overridePath, "utf8"))).toEqual({
      loadBalancingWeights: { alpha: 20, beta: 80 },
    });
  });

  test("rejects an invalid patch without touching the last good override", async () => {
    const { readFileSync } = await import("node:fs");
    const { saveClientSettingsOverride } = await import("../../src/platform/clientSettings.ts");
    const root = makeTempDir("t3-settings-save-invalid");
    const t3Home = join(root, ".t3");
    const tuiHome = join(root, "tui");
    mkdirSync(tuiHome, { recursive: true });
    const overridePath = join(tuiHome, "client-settings.json");
    const good = { diffLayout: "split", fontSizeInterface: 14 };
    writeFileSync(overridePath, JSON.stringify(good));

    const result = saveClientSettingsOverride(
      { diffLayout: "bogus" },
      { T3_HOME: t3Home, T3_TUI_CONFIG_DIR: tuiHome },
    );

    expect(result.errors.some((error) => error.includes("override rejected"))).toBe(true);
    expect(result.settings.diffLayout).toBe("split");
    expect(result.settings.fontSizeInterface).toBe(14);
    expect(JSON.parse(readFileSync(overridePath, "utf8"))).toEqual(good);
  });
});
