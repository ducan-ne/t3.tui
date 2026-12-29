import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { setActiveUiIconStyle } from "../../src/ui/icons.ts";
import type { TuiEnvironmentSummary } from "../../src/ui/index.ts";
import {
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

const SETTINGS_CATEGORY_INDEX = {
  general: 0,
  appearance: 1,
  chat: 2,
  diffs: 3,
  keybindings: 4,
  providers: 5,
  threads: 6,
  projects: 7,
  "source-control": 8,
  worktrees: 9,
  environments: 10,
  maintenance: 11,
  labs: 12,
  about: 13,
  archived: 14,
  tui: 15,
} as const;

/** A connected environment whose Codex instance is on and whose Claude instance is off. */
function providersEnvironment(): TuiEnvironmentSummary {
  const provider = (instanceId: string, enabled: boolean, models: readonly { slug: string; name: string }[]) => ({
    instanceId,
    driver: instanceId,
    displayName: instanceId,
    status: "ready",
    availability: "available",
    enabled,
    installed: true,
    checkedAt: "2026-12-11T10:00:00.000Z",
    auth: { status: "authenticated" },
    models: models.map((model) => ({ ...model, isCustom: false, capabilities: null })),
  });
  return {
    environmentId: "env-local",
    label: "Local T3",
    phase: "connected",
    serverConfig: {
      environment: { label: "Local T3", serverVersion: "3.0.0", capabilities: {}, platform: { os: "darwin", arch: "arm64" } },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: false } },
      },
      keybindings: [],
      issues: [],
      providers: [
        provider("codex", true, [
          { slug: "gpt-5.3", name: "GPT-5.3" },
          { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
        ]),
        provider("claudeAgent", false, [{ slug: "claude-sonnet-4.5", name: "Claude Sonnet 4.5" }]),
      ],
    } as unknown as ServerConfig,
    settingsWriteAllowed: true,
    providerOperateAccess: "granted",
    orchestrationReadAllowed: true,
  };
}

function navigateSettingsCategories(
  app: ReturnType<typeof mountParityApp>,
  category: keyof typeof SETTINGS_CATEGORY_INDEX,
): void {
  for (let count = 0; count < SETTINGS_CATEGORY_INDEX[category]; count++) app.press("down");
}

describe("settings two-pane parity", () => {
  test("Ctrl+, opens the redesigned two-pane settings shell and Diffs editing stays keyboard-driven", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("ctrl+,");
    expect(harness.state.modal.kind).toBe("settings");
    expect(app.focused()).toBe("t3-settings-tabs/list");
    expect(screenText(app)).toContain("/ Search");
    expect(screenText(app)).not.toContain("Search settings...");
    expect(screenText(app)).not.toContain("Scope:");
    expect(screenText(app)).toContain("Settings / General");
    expect(screenText(app)).toContain("[×]");

    const lines = app.screen();
    const labels = [
      "⚙ General",
      "◐ Appearance",
      "◧ Chat",
      "⊞ Diffs & pull requests",
      "⌨ Keybindings",
      "◆ Providers",
      "≡ Threads",
      "◫ Projects",
      "⑂ Source control & issues",
      "⎇ Worktrees",
      "◈ Environments",
      "◎ Maintenance",
      "✦ Labs",
      "ℹ About",
      "❯ TUI",
    ];
    const positions = labels.map((label) => lines.findIndex((line) => line.includes(label)));
    for (const [index, label] of labels.entries()) {
      expect(positions[index], `${label} is visible in the settings sidebar`).toBeGreaterThanOrEqual(0);
    }
    for (let index = 1; index < positions.length; index++) {
      expect(positions[index]).toBeGreaterThan(positions[index - 1] ?? -1);
    }

    navigateSettingsCategories(app, "diffs");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-diffs-rows/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.state.settings.diffLayout).toBe("split");

    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
  });

  test("settings search jumps to a provider's model, and a model row never sets the default model", () => {
    const harness = createParityHarness({ modal: { kind: "settings" }, environments: [providersEnvironment()] });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("/");
    expect(screenText(app)).not.toContain("/ /▏");
    app.type("gpt-5.3-codex");
    expect(screenText(app)).toContain("GPT-5.3 Codex");
    expect(screenText(app)).toContain("[Providers]");
    app.press("enter");

    expect(screenText(app)).toContain("Settings / Providers");
    expect(app.focused()).toBe("t3-settings-model-list/content");
    expect(app.screen().find((line) => line.includes("GPT-5.3 Codex"))).toContain("[Hide]");
    // Web's model rows show, hide, favourite and order models; only Threads → Default model persists a default.
    app.press("enter");
    expect(harness.calls.some(([name]) => name === "selectModel" || name === "updateScopedSettings")).toBe(false);
    expect(harness.state.settings.defaultModel).toBe("gpt-5.3");
    expect(screenText(app)).not.toContain("[Set default]");
  });

  test("Providers opens on the environment's instances, with the selected one's editor below", () => {
    const harness = createParityHarness({ modal: { kind: "settings" }, environments: [providersEnvironment()] });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    navigateSettingsCategories(app, "providers");

    const screen = screenText(app);
    expect(screen).toContain("Settings / Providers");
    expect(screen).toContain("Refresh provider status");
    // A list row shows its status; the switch is in the selected instance's detail (ProviderInstanceRow, ProviderInstanceDetail).
    expect(screen).toMatch(/▸ .*Codex +● Signed in/);
    expect(screen).toMatch(/Claude +● Off/);
    expect(screen).toMatch(/Enable Codex .*● On/);
    expect(screen).toContain("Add provider");
    expect(screen).not.toContain("[Set default]");
  });

  test("without a connected environment Providers says how to connect one and lists no offline models", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    navigateSettingsCategories(app, "providers");
    expect(screenText(app)).toContain("Connect an environment to set up its providers.");
    expect(screenText(app)).not.toContain("offline");
    expect(screenText(app)).not.toContain("Filter models");
    expect(harness.calls.some(([name]) => name === "updateScopedSettings" || name === "updateClientSettings")).toBe(false);
  });

  test("Icon Style switches Nerd Font and Unicode live without touching server or client settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-parity-icon-style-"));
    const previous = process.env.T3_TUI_CONFIG_DIR;
    try {
      process.env.T3_TUI_CONFIG_DIR = dir;
      setActiveUiIconStyle("unicode");
      const harness = createParityHarness({ modal: { kind: "settings" } });
      const app = mountParityApp(harness, { columns: 120, rows: 30 });
      navigateSettingsCategories(app, "tui");
      expect(screenText(app)).toContain("‹ Unicode ›");
      expect(screenText(app)).toContain("⚙ General");

      app.press("tab");
      app.press("down");
      app.press("right");
      expect(screenText(app)).toContain("‹ Nerd Font ›");
      expect(screenText(app)).toContain("\uEB51 General");
      app.press("left");
      expect(screenText(app)).toContain("‹ Unicode ›");
      expect(screenText(app)).toContain("⚙ General");

      expect(harness.calls.some(([name]) => name === "updateScopedSettings" || name === "updateClientSettings")).toBe(false);
    } finally {
      setActiveUiIconStyle("unicode");
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
