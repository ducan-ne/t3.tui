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
