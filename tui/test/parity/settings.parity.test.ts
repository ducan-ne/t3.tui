import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setActiveUiIconStyle } from "../../src/ui/icons.ts";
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
  tui: 14,
} as const;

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

  test("settings search jumps across categories and the highlighted model never fakes a default", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("/");
    expect(screenText(app)).not.toContain("/ /▏");
    app.type("claude-sonnet");
    expect(screenText(app)).toContain("claude-sonnet-4.5");
    expect(screenText(app)).toContain("[Providers]");
    app.press("enter");

    expect(screenText(app)).toContain("Settings / Providers");
    expect(app.focused()).toBe("t3-settings-model-list/content");
    // Web Providers model rows have no default action: only Threads → Default model persists one.
    app.press("enter");
    expect(harness.calls.some(([name]) => name === "selectModel" || name === "updateServerSettings")).toBe(false);
    expect(harness.state.settings.defaultModel).toBe("gpt-5.3");
    expect(screenText(app)).not.toContain("[Set default]");
    expect(screenText(app)).not.toContain("Default model");
    expect(screenText(app)).toContain("claude-sonnet-4.5");
  });

  test("Providers opens with the filter bar, a provider accordion, and model action pills", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    navigateSettingsCategories(app, "providers");

    const screen = screenText(app);
    expect(screen).toContain("Settings / Providers");
    expect(screen).toContain("/ Filter models…");
    expect(screen).toMatch(/[▸▾]/);
    expect(screen).toMatch(/\[(Hide|☆|★)\]|✓ Default/);
    expect(screen).not.toContain("[Set default]");
  });

  test("offline Providers quick filter narrows the flat model list and never writes settings", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    navigateSettingsCategories(app, "providers");
    const modelRowCount = () => app.screen().filter((line) => /· offline/.test(line)).length;
    expect(modelRowCount()).toBeGreaterThan(1);

    const filter = app.find("Filter models");
    expect(filter).not.toBeNull();
    app.click(filter!.x, filter!.y);
    app.type("sonnet");
    expect(screenText(app)).toContain("claude-sonnet-4.5");
    expect(modelRowCount()).toBe(1);
    app.press("escape");
    expect(modelRowCount()).toBeGreaterThan(1);
    expect(harness.calls.some(([name]) => name === "updateServerSettings" || name === "updateClientSettings")).toBe(false);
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

      expect(harness.calls.some(([name]) => name === "updateServerSettings" || name === "updateClientSettings")).toBe(false);
    } finally {
      setActiveUiIconStyle("unicode");
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
