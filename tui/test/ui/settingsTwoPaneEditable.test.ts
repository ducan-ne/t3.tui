import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  T3Shared,
  type ClientSettings,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setActiveTerminalPolarity } from "../../src/platform/terminalTheme.ts";
import { widthOf } from "tui";
import { NERD_UI_ICONS, UNICODE_UI_ICONS, setActiveUiIconStyle } from "../../src/ui/icons.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { settingsEnvironmentId } from "../../src/ui/settings/shared.ts";
import { FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS } from "../../src/state/serverSettingsSafety.ts";
import type { TuiAppState } from "../../src/ui/index.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const CATEGORY_INDEX = {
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

type Category = keyof typeof CATEGORY_INDEX;
type TestApp = ReturnType<typeof createUiTestApp>;

function serverConfig(settingsPatch: Record<string, unknown> = {}, providers: ServerConfig["providers"] = []): ServerConfig {
  return {
    environment: {
      label: "test-env",
      serverVersion: "3.0.0",
      capabilities: {},
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings: [],
    issues: [],
    providers,
  } as unknown as ServerConfig;
}

function liveProviderConfig(settingsPatch: Record<string, unknown> = {}): ServerConfig {
  const providers = [
    {
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      status: "ready",
      availability: "available",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false }],
    },
    {
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      displayName: "Claude Agent",
      status: "ready",
      availability: "available",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6", isCustom: false }],
    },
  ] as unknown as ServerConfig["providers"];
  return serverConfig(
    {
      providerInstances: {
        codex: { driver: "codex", enabled: true },
        claudeAgent: { driver: "claudeAgent", enabled: true },
      },
      ...settingsPatch,
    },
    providers,
  );
}

function augmentHarness(harness: UiHarness): UiHarness {
  harness.actions.updateClientSettings = (patch) => {
    harness.calls.push(["updateClientSettings", patch]);
    harness.state = {
      ...harness.state,
      clientSettings: {
        ...(harness.state.clientSettings ?? DEFAULT_CLIENT_SETTINGS),
        ...patch,
      } as ClientSettings,
    };
  };
  harness.actions.updateServerSettings = (patch, environmentId) => {
    harness.calls.push([
      "updateServerSettings",
      patch,
      ...(environmentId === undefined ? [] : [environmentId]),
    ]);
    if (harness.state.serverConfig) {
      harness.state = {
        ...harness.state,
        serverConfig: {
          ...harness.state.serverConfig,
          settings: { ...harness.state.serverConfig.settings, ...patch },
        } as ServerConfig,
      };
    }
  };
  harness.actions.upsertProviderInstance = (instanceId, instance, environmentId) => {
    harness.calls.push([
      "upsertProviderInstance",
      instanceId,
      instance,
      ...(environmentId === undefined ? [] : [environmentId]),
    ]);
  };
  harness.actions.upsertKeybinding = (rule, environmentId) => {
    harness.calls.push([
      "upsertKeybinding",
      rule,
      ...(environmentId === undefined ? [] : [environmentId]),
    ]);
  };
  harness.actions.removeKeybinding = (target, environmentId) => {
    harness.calls.push([
      "removeKeybinding",
      target,
      ...(environmentId === undefined ? [] : [environmentId]),
    ]);
  };
  return harness;
}

function createSettingsHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  return augmentHarness(
    createHarness({
      modal: { kind: "settings" },
      clientSettings: DEFAULT_CLIENT_SETTINGS,
      ...initial,
    }),
  );
}

function openCategory(harness: UiHarness, category: Category, options: { columns?: number; rows?: number } = {}): TestApp {
  const app = createUiTestApp(harness, { columns: options.columns ?? 110, rows: options.rows ?? 34 });
  for (let count = 0; count < CATEGORY_INDEX[category]; count++) app.press("down");
  return app;
}

function clickText(app: TestApp, label: string): void {
  const position = app.find(label);
  if (!position) throw new Error(`label not visible: ${label}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

function clickTextOnLine(app: TestApp, lineNeedle: string, label: string): void {
  const lines = app.screen();
  const y = lines.findIndex((line) => line.includes(lineNeedle) && line.includes(label));
  if (y < 0) throw new Error(`line containing ${lineNeedle} and ${label} not visible\n${screenText(app)}`);
  const x = lines[y]?.indexOf(label) ?? -1;
  if (x < 0) throw new Error(`label x not found: ${label}`);
  app.click(x, y);
}

function serverPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) =>
    call[0] === "updateServerSettings" ? [call[1] as Record<string, unknown>] : [],
  );
}

function expectNoForbiddenServerPatchKeys(harness: UiHarness): void {
  for (const patch of serverPatches(harness)) {
    for (const key of Object.keys(patch)) {
      expect(FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS.has(key)).toBe(false);
    }
  }
}

describe("settings two-pane redesigned shell", () => {
  test("renders desktop-aligned grouped navigation, right-pane search, breadcrumb, and mouse close", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const screen = screenText(app);
    expect(app.focused()).toBe("t3-settings-tabs/list");
    expect(screen).toContain("/ Search");
    expect(screen).not.toContain("Search settings...");
    expect(screen).toContain("Settings / General");
    expect(screen).toContain("[× Close]");
    for (const expected of [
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
    ]) {
      expect(screen).toContain(expected);
    }
    for (const heading of ["Agents", "Code", "Connections"]) expect(screen).toContain(heading);
    for (const removed of ["Preferences", "Workspace", "System", "↑↓ categories", "Scope:"]) expect(screen).not.toContain(removed);
    expect(screen).not.toMatch(/[A-Za-z] +\d+ *│/);

    clickText(app, "[× Close]");
    expect(harness.state.modal).toEqual({ kind: "none" });
    expect(harness.calls).toContainEqual(["setModal", { kind: "none" }]);
  });

  test("general no longer contains connection status, dead preferred editor, or duplicated control text", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const screen = screenText(app);
    expect(screen).not.toContain("Preferred Editor");
    expect(screen).not.toContain("On [On]");
    expect(screen).not.toContain("Off [Off]");
    expect(screen).not.toContain("Connection phase");
    expect(screen).not.toContain("Reconnect now");
    expect(screen).not.toContain("Browser Access");
  });

  test("search renders wide right-pane two-line results, skips info rows, and jumps by Enter or mouse", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });

    app.press("/");
    expect(screenText(app)).not.toContain("/ /▏");
    app.type("branch name prefix");
    expect(screenText(app)).toContain("Branch Name Prefix");
    expect(screenText(app)).toContain("[Worktrees]");
    expect(screenText(app)).toContain("Prefix used for statically generated worktree branches.");
    app.press("enter");
    expect(screenText(app)).toContain("Settings / Worktrees");
    expect(app.focused()).toBe("t3-settings-worktrees-rows/content");
    expect(screenText(app)).toContain("Branch Name Prefix");

    app.press("/");
    app.type("session storage");
    expect(screenText(app)).toContain("No settings found");
    expect(screenText(app)).not.toContain("[TUI]");
    clickTextOnLine(app, "/ session storage", "[×]");
    expect(screenText(app)).toContain("/ Search");
    expect(screenText(app)).not.toContain("/ session storage");
    expect(screenText(app)).toContain("Settings / Worktrees");

    app.press("escape");
    app.press("/");
    app.type("word wrap");
    const result = app.find("Word Wrap");
    expect(result).not.toBeNull();
    app.click(result!.x, result!.y);
    expect(screenText(app)).toContain("Settings / Appearance");
    expect(app.focused()).toBe("t3-settings-appearance-rows/content");
  });

  test("category search for hidden-heading groups never prints an undefined group label", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    app.press("/");
    app.type("maintenance");
    expect(screenText(app)).not.toContain("undefined");
    expect(screenText(app)).toContain("[Maintenance]");
  });

  test("idle settings show rows directly under the breadcrumb with no scope line or extra rule", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const lines = app.screen();
    const crumb = lines.findIndex((line) => line.includes("Settings / General"));
    expect(crumb).toBeGreaterThanOrEqual(0);
    expect(lines[crumb + 1]).toMatch(/─{10,}/);
    expect(lines[crumb + 2]).toContain("Notifications");
    expect(screenText(app)).not.toContain("Scope:");
  });
});

describe("settings two-pane correctness and editing", () => {
  test("thread notification choices use exact contract literals", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    app.press("tab");
    app.press("down");
    app.press("right");
    expect(harness.calls).toContainEqual(["updateClientSettings", { notificationMode: "notifications" }]);
    app.press("right");
    expect(harness.calls).toContainEqual(["updateClientSettings", { notificationMode: "sound" }]);
    app.press("right");
    expect(harness.calls).toContainEqual(["updateClientSettings", { notificationMode: "notifications-and-sound" }]);
    expect(screenText(app)).toContain("Notifications & Sound");
  });

  test("theme polarity uses the TUI polarity action rather than writing a theme client-settings key", () => {
    const harness = createSettingsHarness();
    harness.actions.setTuiThemePolarity = (polarity) => {
      harness.calls.push(["setTuiThemePolarity", polarity]);
    };
    const app = openCategory(harness, "tui");
    app.press("tab");
    app.press("right");
    expect(harness.calls).toContainEqual(["setTuiThemePolarity", "light"]);
    expect(harness.calls.some(([name, patch]) =>
      name === "updateClientSettings" && typeof patch === "object" && patch !== null && Object.hasOwn(patch, "theme")
    )).toBe(false);
  });

  test("server scalar writes pass the selected multi-environment id", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ branchNamePrefix: "t3" }) });
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) =>
        thread.id === harness.state.activeThreadId ? { ...thread, environmentId: "env-remote" } : thread,
      ),
    };
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    app.press("/");
    app.type("branch name prefix");
    app.press("enter");
    app.press("enter");
    app.press("ctrl+u");
    app.type("feature/");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateServerSettings", { branchNamePrefix: "feature/" }, "env-remote"]);
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("numeric editing validates invalid input inline, then saves a valid value", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ sidebarAutoSettleAfterDays: 30 }) });
    const app = openCategory(harness, "threads");
    activate(app, "Days of inactivity before auto-settle");
    expect(screenText(app)).toContain("Editing inline");
    app.press("ctrl+u");
    app.type("30abc");
    app.press("enter");
    expect(screenText(app)).toContain("Enter a whole number.");
    expect(screenText(app)).toContain("Editing inline");
    expect(serverPatches(harness)).toEqual([]);
    app.press("ctrl+u");
    app.type("120");
    app.press("enter");
    expect(screenText(app)).toContain("Enter at most 90.");
    expect(serverPatches(harness)).toEqual([]);
    app.press("ctrl+u");
    app.type("14");
    app.press("enter");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { sidebarAutoSettleAfterDays: 14 },
      "env",
    ]);
    expect(screenText(app)).not.toContain("Enter a whole number.");
  });

  test("inline edit Save and Cancel buttons are mouse-clickable", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ worktreesDirectory: "/tmp/worktrees" }) });
    const app = openCategory(harness, "worktrees");
    app.press("tab");
    app.press("enter");
    app.press("ctrl+u");
    app.type("/tmp/agent-worktrees");
    clickText(app, "[Save]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { worktreesDirectory: "/tmp/agent-worktrees" },
      "env",
    ]);

    const patchCount = serverPatches(harness).length;
    app.press("enter");
    app.type("cancelled");
    clickText(app, "[Cancel]");
    expect(serverPatches(harness)).toHaveLength(patchCount);
    expect(screenText(app)).not.toContain("Editing inline");
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("pasted multiline instruction text is preserved instead of flattened", () => {
    const harness = createSettingsHarness({
      serverConfig: serverConfig({ branchNamingMode: "custom", branchNameInstructions: "" }),
    });
    const app = openCategory(harness, "worktrees");
    app.press("tab");
    app.press("down");
    app.press("down");
    app.press("down");
    app.press("down");
    app.press("enter");
    app.input("\x1b[200~first line\nsecond line\x1b[201~");
    app.press("enter");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { branchNameInstructions: "first line\nsecond line" },
      "env",
    ]);
  });

  test("async server write rejection surfaces inline without throwing", async () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    harness.actions.updateServerSettings = (patch, environmentId) => {
      harness.calls.push([
        "updateServerSettings",
        patch,
        ...(environmentId === undefined ? [] : [environmentId]),
      ]);
      return Promise.reject(new Error("server write exploded"));
    };
    const app = openCategory(harness, "worktrees");
    app.press("tab");
    app.press("down");
    app.press("enter");
    await Promise.resolve();
    await Promise.resolve();
    app.press("down");
    expect(screenText(app)).toContain("Server settings update failed: server write exploded");
  });
});

describe("settings providers, models, keybindings, and mouse controls", () => {
  test("provider status/icon area and enable control emit only upsertProviderInstance", () => {
    const harness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const app = openCategory(harness, "providers");
    expect(screenText(app)).toContain("● Codex");
    expect(screenText(app)).toContain("authenticated · 1 model · 0 ★");

    clickText(app, "[● On]");
    const call = harness.calls.find(([name]) => name === "upsertProviderInstance");
    expect(call?.[1]).toBe("codex");
    expect(call?.[2]).toMatchObject({ driver: "codex", enabled: false });
    expect(call?.[3]).toBe("env");
    expect(serverPatches(harness)).toEqual([]);
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("model rows expose separate clickable favorite and hide hit zones with incremental deltas", () => {
    const harness = createSettingsHarness({
      serverConfig: liveProviderConfig({ favorites: [{ provider: "codex", model: "gpt-5.4" }] }),
    });
    const app = openCategory(harness, "providers");
    expect(screenText(app)).toContain("Favorites");
    clickText(app, "[★]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelFavorites: [{ provider: "codex", model: "gpt-5.4", favorite: false }] },
      "env",
    ]);
    clickText(app, "[Hide]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelsHidden: [{ provider: "codex", model: "gpt-5.4", hidden: true }] },
      "env",
    ]);
    for (const patch of serverPatches(harness)) {
      expect(Object.hasOwn(patch, "providerInstances")).toBe(false);
      expect(Object.hasOwn(patch, "favorites")).toBe(false);
      expect(Object.hasOwn(patch, "providerModelPreferences")).toBe(false);
    }
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("keybinding reset passes the exact key command when object through a clickable reset button", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
    ]);
    const harness = createSettingsHarness({ resolvedKeybindings: custom });
    const app = openCategory(harness, "keybindings");
    clickText(app, "[Reset]");
    expect(harness.calls).toContainEqual([
      "removeKeybinding",
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      "env",
    ]);
  });

  test("clickable rebind captures Space and F5 with replacement semantics", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
    ]);
    const harness = createSettingsHarness({ resolvedKeybindings: custom });
    const app = openCategory(harness, "keybindings");

    clickText(app, "[Rebind]");
    expect(screenText(app)).toContain("Press new shortcut");
    app.press(" ");
    expect(harness.calls).toContainEqual([
      "upsertKeybinding",
      {
        key: "space",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
      "env",
    ]);

    clickText(app, "[Rebind]");
    app.press("f5");
    expect(harness.calls).toContainEqual([
      "upsertKeybinding",
      {
        key: "f5",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
      "env",
    ]);

    clickText(app, "[Rebind]");
    app.press("tab");
    expect(harness.calls).toContainEqual([
      "upsertKeybinding",
      {
        key: "tab",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
      "env",
    ]);
    clickText(app, "[Rebind]");
    app.press("shift+tab");
    expect(harness.calls).toContainEqual([
      "upsertKeybinding",
      {
        key: "shift+tab",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
      "env",
    ]);
  });

  test("shortcut conflicts show an explicit overwrite warning before saving", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      { key: "ctrl+alt+j", command: "sidebar.toggle" },
    ]);
    const harness = createSettingsHarness({ resolvedKeybindings: custom });
    const app = openCategory(harness, "keybindings");

    clickText(app, "[Rebind]");
    app.press("ctrl+alt+j");
    expect(screenText(app)).toContain("Conflicts with sidebar.toggle");
    expect(screenText(app)).toContain("[Overwrite]");
    expect(harness.calls.some(([name]) => name === "upsertKeybinding")).toBe(false);
    clickText(app, "[Overwrite]");
    expect(harness.calls).toContainEqual([
      "upsertKeybinding",
      {
        key: "ctrl+alt+j",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
      "env",
    ]);
  });

  test("mouse wheel scrolls content without changing the active category or selected row", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "diffs");
    app.press("tab");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    const before = screenText(app);
    app.wheel(80, 15, "down");
    app.wheel(80, 15, "down");
    app.wheel(80, 15, "up");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    expect(app.focused()).toBe("t3-settings-diffs-rows/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateClientSettings", { diffIgnoreWhitespace: false }]);
    expect(before).toContain("Diff Ignore Whitespace");
  });
});

/** Rows of the right pane that carry the selected highlight, with their horizontal extent. */
function selectedRowSpans(app: TestApp): { readonly ys: number[]; readonly x0: number; readonly x1: number; readonly selectedBg: unknown; readonly modalBg: unknown } {
  const crumb = app.find("Settings / ");
  const close = app.find("[× Close]");
  if (!crumb || !close) throw new Error(`settings header not visible\n${screenText(app)}`);
  const modalBg = app.cell(crumb.x, crumb.y).bg;
  const x0 = crumb.x;
  const x1 = close.x + "[× Close]".length - 2;
  const ys: number[] = [];
  let selectedBg: unknown = "";
  for (let y = crumb.y + 2; y < app.screen().length - 3; y++) {
    const bg = app.cell(x0 + 1, y).bg;
    if (bg !== modalBg) {
      ys.push(y);
      selectedBg = bg;
    }
  }
  return { ys, x0, x1, selectedBg, modalBg };
}

function expectSelectedRowUsesOnePalette(app: TestApp): void {
  const { ys, x0, x1, selectedBg, modalBg } = selectedRowSpans(app);
  expect(ys.length).toBeGreaterThan(0);
  expect(Object.is(selectedBg, modalBg)).toBe(false);
  for (const y of ys) {
    for (let x = x0; x <= x1; x++) {
      const bg = app.cell(x, y).bg;
      expect(Object.is(bg, selectedBg), `cell ${x},${y} must share the selected row background (no modal.bg pill)`).toBe(true);
    }
  }
}

describe("settings selected rows use a single palette (no modal.bg pills on the blue row)", () => {
  test("choice, boolean, provider, model, and keybinding controls inherit the selected background", () => {
    const appearance = openCategory(createSettingsHarness(), "appearance");
    appearance.press("tab");
    expect(screenText(appearance)).toContain("‹ Comfortable ›");
    expectSelectedRowUsesOnePalette(appearance);

    const general = openCategory(createSettingsHarness(), "general");
    general.press("tab");
    expectSelectedRowUsesOnePalette(general);

    const providers = openCategory(createSettingsHarness({ serverConfig: liveProviderConfig() }), "providers");
    providers.press("tab");
    expectSelectedRowUsesOnePalette(providers);
    providers.press("down");
    expect(screenText(providers)).toContain("[● On]");
    expectSelectedRowUsesOnePalette(providers);
    providers.press("down");
    expect(screenText(providers)).toContain("[Hide]");
    expectSelectedRowUsesOnePalette(providers);

    const keybindings = openCategory(createSettingsHarness(), "keybindings");
    keybindings.press("tab");
    expect(screenText(keybindings)).toContain("[Rebind]");
    expectSelectedRowUsesOnePalette(keybindings);
  });

  test("inline edit controls, typed value, and validation error stay on the selected palette", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ sidebarAutoSettleAfterDays: 30 }) });
    const app = openCategory(harness, "threads");
    activate(app, "Days of inactivity before auto-settle");
    expect(screenText(app)).toContain("[Save] [Cancel]");
    expectSelectedRowUsesOnePalette(app);
    app.press("ctrl+u");
    app.type("30abc");
    app.press("enter");
    expect(screenText(app)).toContain("Enter a whole number.");
    expect(screenText(app)).toContain("30abc");
    expectSelectedRowUsesOnePalette(app);
  });

  test("search result highlight shares one palette too", () => {
    const app = openCategory(createSettingsHarness(), "general");
    app.type("wrap");
    expect(screenText(app)).toContain("Word Wrap");
    expectSelectedRowUsesOnePalette(app);
  });
});

describe("settings review fixes", () => {
  test("info rows never push select hit regions and never clobber the selection when clicked", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const app = openCategory(harness, "environments");
    app.press("tab");
    const ui = debugSettingsUiState(harness.actions);
    const before = ui.rowHighlights.environments;
    expect(before).toBeGreaterThanOrEqual(0);
    expect(ui.rowHits.some((hit) => ui.categoryRows[hit.rowIndex]?.kind === "info")).toBe(false);
    const info = app.find("Server version");
    expect(info).not.toBeNull();
    app.click(info!.x, info!.y);
    expect(ui.rowHighlights.environments).toBe(before);
  });

  test("categories without actionable rows have no highlighted row", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "about");
    app.press("tab");
    const ui = debugSettingsUiState(harness.actions);
    expect(ui.rowHighlights.about).toBe(-1);
    const info = app.find("Version");
    expect(info).not.toBeNull();
    app.click(info!.x, info!.y);
    expect(ui.rowHighlights.about).toBe(-1);
    expect(screenText(app)).toContain("Settings / About");
  });

  test("search results are not capped at ten and wheel scrolling is not snapped back to the selected result", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    app.type("e");
    const status = screenText(app).match(/(\d+) results/);
    expect(status).not.toBeNull();
    const total = Number(status![1]);
    expect(total).toBeGreaterThan(12);
    const position = (): number => Number(screenText(app).match(/ (\d+)\/(\d+) /)?.[1] ?? 0);
    const first = position();
    app.wheel(80, 15, "down");
    app.wheel(80, 15, "down");
    app.wheel(80, 15, "down");
    expect(position()).toBe(first + 3);
    for (let count = 0; count < total; count++) app.wheel(80, 15, "down");
    expect(position()).toBe(total);
  });

  test("scroll position lives in the footer and never overwrites row text", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "keybindings");
    const lines = app.screen();
    const footer = lines.find((line) => line.includes("Enter rebind"));
    expect(footer).toMatch(/\d+\/\d+/);
    const crumb = app.find("Settings / ");
    const close = app.find("[× Close]");
    const footerIndex = lines.indexOf(footer ?? "");
    for (let y = crumb!.y + 4; y < footerIndex; y++) {
      const body = (lines[y] ?? "").slice(crumb!.x, close!.x + 9);
      expect(body).not.toMatch(/\s\d+\/\d+\s*│?$/);
    }
  });

  test("footer divider closes with a ┴ junction", () => {
    const app = openCategory(createSettingsHarness(), "general");
    const footer = app.screen().find((line) => line.includes("↑↓ navigate")) ?? "";
    expect(footer).toContain("┴");
    expect(footer).not.toContain("┼");
  });

  test("provider rows show a status dot, a summary, and a right-aligned On/Off switch", () => {
    const harness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const app = openCategory(harness, "providers");
    const screen = screenText(app);
    expect(screen).toContain("● Codex");
    expect(screen).toContain("authenticated · 1 model · 0 ★");
    expect(screen).toContain("[● On]");
    expect(screen).not.toContain("[Disable]");
  });

  test("a provider disabled inside config re-enables config.enabled too", () => {
    const providers = [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        status: "ready",
        availability: "available",
        enabled: false,
        installed: true,
        auth: { status: "authenticated" },
        models: [],
      },
    ] as unknown as ServerConfig["providers"];
    const harness = createSettingsHarness({
      serverConfig: serverConfig({ providerInstances: { codex: { driver: "codex", config: { enabled: false, home: "/x" } } } }, providers),
    });
    const app = openCategory(harness, "providers");
    expect(screenText(app)).toContain("○ Codex");
    clickText(app, "[○ Off]");
    const call = harness.calls.find(([name]) => name === "upsertProviderInstance");
    expect(call?.[2]).toMatchObject({ driver: "codex", enabled: true, config: { enabled: true, home: "/x" } });
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("offline and live model rows show a Default marker plus slug metadata", () => {
    const live = createSettingsHarness({
      serverConfig: liveProviderConfig(),
      settings: { ...createSettingsHarness().state.settings, defaultModel: "gpt-5.4", defaultProvider: "codex" },
    });
    const liveApp = openCategory(live, "providers");
    expect(screenText(liveApp)).toContain("[Default]");
    expect(screenText(liveApp)).toContain("✓ Default");
    expect(screenText(liveApp)).toContain("gpt-5.4");
    expect(screenText(liveApp)).not.toContain("claude-opus-4-6");
    clickText(liveApp, "[Expand all]");
    expect(screenText(liveApp)).toContain("claude-opus-4-6");
    expect(screenText(liveApp)).toContain("[Set default]");
  });

  test("settingsEnvironmentId prefers the active environment id over the display label", () => {
    const base = createSettingsHarness().state;
    expect(settingsEnvironmentId({ ...base, activeEnvironmentId: "env-active", settings: { ...base.settings, environmentName: "Pretty Label" } })).toBe("env-active");
    const noActive = settingsEnvironmentId({ ...base, activeEnvironmentId: null, environments: [], settings: { ...base.settings, environmentName: "Pretty Label" } });
    expect(noActive).not.toBe("Pretty Label");
  });

  test("idle compaction resolves like upstream when unset, and merge copy is honest", () => {
    const unset = createSettingsHarness({ serverConfig: serverConfig({ compactIdleThreads: false, idleCompaction: undefined }) });
    expect(screenText(openCategory(unset, "threads"))).not.toContain("‹ Off ›");
    const harness = createSettingsHarness({ serverConfig: serverConfig({ compactIdleThreads: true, idleCompaction: undefined }) });
    const threads = openCategory(harness, "threads");
    threads.press("tab");
    threads.press("end");
    expect(screenText(threads)).toContain("Before cache expires");
    const source = openCategory(createSettingsHarness({ serverConfig: serverConfig({ pullRequestMergeMethod: "rebase" }) }), "source-control");
    source.press("tab");
    source.press("enter");
    expect(screenText(source)).toContain("Fast-forward");
  });

  test("Esc while editing the live model filter restores the previous filter", () => {
    const harness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const app = openCategory(harness, "providers");
    app.press("tab");
    app.press("up");
    app.press("enter");
    app.type("claude");
    expect(screenText(app)).not.toContain("GPT-5.4");
    expect(screenText(app)).toContain("Claude Opus 4.6");
    app.press("escape");
    expect(screenText(app)).toContain("GPT-5.4");
    expect(screenText(app)).toContain("/ Filter models…");
  });

  test("cold start reads the persisted Theme Polarity", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-polarity-"));
    const previous = process.env.T3_TUI_CONFIG_DIR;
    const previousTheme = process.env.T3_TUI_THEME;
    try {
      writeFileSync(join(dir, "theme-polarity.json"), JSON.stringify({ polarity: "light" }));
      process.env.T3_TUI_CONFIG_DIR = dir;
      delete process.env.T3_TUI_THEME;
      const app = openCategory(createSettingsHarness(), "tui");
      expect(screenText(app)).toContain("‹ Light ›");
    } finally {
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      if (previousTheme !== undefined) process.env.T3_TUI_THEME = previousTheme;
      setActiveTerminalPolarity(null);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("settings rows backed by newly allowlisted safe keys", () => {
  test("usage-limit, auto-settle, guest-link, and writing-style rows emit only safe scalar patches", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ sidebarAutoSettleAfterDays: 7 }) });
    const threads = openCategory(harness, "threads");
    activate(threads, "Auto-resume Limited Threads");
    activate(threads, "Snooze Limited Threads");
    activate(threads, "Auto-settle inactive threads");
    expect(serverPatches(harness)).toContainEqual({ autoResumeLimitedThreads: true });
    expect(serverPatches(harness)).toContainEqual({ snoozeLimitedThreads: true });
    expect(serverPatches(harness)).toContainEqual({ sidebarAutoSettleAfterDays: null });

    const labs = openCategory(createSettingsHarness({ serverConfig: serverConfig() }), "labs");
    activate(labs, "Guest Links");
    expect(screenText(labs)).not.toContain("not exposed");

    const source = createSettingsHarness({ serverConfig: serverConfig() });
    const sourceApp = openCategory(source, "source-control");
    activate(sourceApp, "Writing Style");
    expect(serverPatches(source)).toContainEqual({
      sourceControlWritingStyle: { mode: "conventional_commits", customInstructions: "", followChangeRequestTemplates: true },
    });
    for (const call of [harness, source]) expectNoForbiddenServerPatchKeys(call);
  });
});

function activate(app: TestApp, label: string): void {
  app.press("/");
  app.type(label);
  app.press("enter");
  app.press("enter");
}

function threeProviderConfig(settingsPatch: Record<string, unknown> = {}): ServerConfig {
  const live = liveProviderConfig(settingsPatch);
  const providers = [
    ...live.providers,
    {
      instanceId: "cursor",
      driver: "cursor",
      displayName: "Cursor",
      status: "ready",
      availability: "available",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug: "composer-2", name: "Composer 2", isCustom: false }],
    },
  ] as unknown as ServerConfig["providers"];
  return { ...live, providers } as ServerConfig;
}

describe("settings Providers accordions, filter bar, and action pills", () => {
  test("only the default provider is expanded by default; Expand all / Collapse all fold every provider", () => {
    const harness = createSettingsHarness({
      serverConfig: threeProviderConfig(),
      settings: { ...createSettingsHarness().state.settings, defaultModel: "claude-opus-4-6", defaultProvider: "claudeAgent" },
    });
    const app = openCategory(harness, "providers");
    expect(screenText(app)).toContain("Claude Opus 4.6");
    expect(screenText(app)).not.toContain("GPT-5.4");
    expect(screenText(app)).not.toContain("Composer 2");
    clickText(app, "[Expand all]");
    for (const model of ["Claude Opus 4.6", "GPT-5.4", "Composer 2"]) expect(screenText(app)).toContain(model);
    clickText(app, "[Collapse all]");
    for (const model of ["Claude Opus 4.6", "GPT-5.4", "Composer 2"]) expect(screenText(app)).not.toContain(model);
    expect(serverPatches(harness)).toEqual([]);
  });

  test("clicking a provider row or pressing Enter / Right folds its models inline; the switch only toggles enabled", () => {
    const harness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const app = openCategory(harness, "providers");
    expect(screenText(app)).toContain("GPT-5.4");
    expect(screenText(app)).not.toContain("Claude Opus 4.6");

    clickText(app, "Claude Agent");
    expect(screenText(app)).toContain("Claude Opus 4.6");
    expect(harness.calls.some(([name]) => name === "upsertProviderInstance")).toBe(false);
    clickText(app, "Claude Agent");
    expect(screenText(app)).not.toContain("Claude Opus 4.6");

    const keyboardHarness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const keyboard = openCategory(keyboardHarness, "providers");
    keyboard.press("tab");
    keyboard.press("enter");
    expect(screenText(keyboard)).not.toContain("GPT-5.4");
    keyboard.press("right");
    expect(screenText(keyboard)).toContain("GPT-5.4");
    keyboard.press("left");
    expect(screenText(keyboard)).not.toContain("GPT-5.4");
    expect(keyboardHarness.calls.some(([name]) => name === "upsertProviderInstance")).toBe(false);

    clickText(keyboard, "[● On]");
    expect(keyboardHarness.calls.filter(([name]) => name === "upsertProviderInstance")).toHaveLength(1);
    expect(serverPatches(keyboardHarness)).toEqual([]);
    expectNoForbiddenServerPatchKeys(keyboardHarness);
  });

  test("the filter bar is always visible, types on click, auto-expands matches across providers, and [×] clears it", () => {
    const harness = createSettingsHarness({ serverConfig: threeProviderConfig() });
    const app = openCategory(harness, "providers");
    expect(screenText(app)).toContain("/ Filter models…");
    clickText(app, "/ Filter models…");
    app.type("composer");
    expect(screenText(app)).toContain("Composer 2");
    expect(screenText(app)).not.toContain("GPT-5.4");
    expect(screenText(app)).toContain("[×]");
    app.press("enter");
    expect(debugSettingsUiState(harness.actions).modelFilter).toBe("composer");
    expect(screenText(app)).toContain("Composer 2");
    clickTextOnLine(app, "/ composer", "[×]");
    expect(debugSettingsUiState(harness.actions).modelFilter).toBe("");
    expect(screenText(app)).toContain("/ Filter models…");
    expect(screenText(app)).toContain("GPT-5.4");
    expect(serverPatches(harness)).toEqual([]);
  });

  test("model rows expose single-click [Set default], ★ and Hide/Show pills with separate hitboxes", () => {
    const harness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const selected: Array<readonly [string, string]> = [];
    harness.actions.selectProviderModel = (provider, model) => {
      selected.push([provider, model]);
    };
    const app = openCategory(harness, "providers");
    const screen = screenText(app);
    for (const pill of ["[Set default]", "[☆]", "[Hide]"]) expect(screen).toContain(pill);
    clickText(app, "[Set default]");
    expect(selected).toEqual([["codex", "gpt-5.4"]]);
    clickText(app, "[☆]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelFavorites: [{ provider: "codex", model: "gpt-5.4", favorite: true }] },
      "env",
    ]);
    clickText(app, "[Hide]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelsHidden: [{ provider: "codex", model: "gpt-5.4", hidden: true }] },
      "env",
    ]);
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("rows are built once per state/filter/fold/icon change, not once per frame", () => {
    const harness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const app = openCategory(harness, "providers");
    const ui = debugSettingsUiState(harness.actions);
    const memo = ui.rowsMemo;
    expect(memo).toBeDefined();
    app.press("tab");
    app.press("down");
    app.press("up");
    expect(ui.rowsMemo).toBe(memo);
    clickText(app, "Claude Agent");
    expect(ui.rowsMemo).not.toBe(memo);
  });
});

describe("settings Icon Style", () => {
  test("TUI category cycles Nerd Font / Unicode live, persists in the TUI config dir, and rail icons come from the active set", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-icon-style-"));
    const previous = process.env.T3_TUI_CONFIG_DIR;
    try {
      process.env.T3_TUI_CONFIG_DIR = dir;
      setActiveUiIconStyle("unicode", { overrideEnv: false });
      const harness = createSettingsHarness();
      const app = openCategory(harness, "tui");
      expect(screenText(app)).toContain("‹ Unicode ›");
      expect(screenText(app)).toContain(`${UNICODE_UI_ICONS.categoryProviders} Providers`);
      app.press("tab");
      app.press("down");
      app.press("enter");
      expect(screenText(app)).toContain("‹ Nerd Font ›");
      expect(screenText(app)).toContain(`${NERD_UI_ICONS.categoryProviders} Providers`);
      expect(JSON.parse(readFileSync(join(dir, "icon-style.json"), "utf8"))).toEqual({ style: "nerd" });
      app.press("enter");
      expect(screenText(app)).toContain("‹ Unicode ›");
      expect(JSON.parse(readFileSync(join(dir, "icon-style.json"), "utf8"))).toEqual({ style: "unicode" });
      expect(serverPatches(harness)).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      setActiveUiIconStyle("unicode", { overrideEnv: false });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every UI icon in both sets is exactly one cell wide", () => {
    for (const icons of [NERD_UI_ICONS, UNICODE_UI_ICONS]) {
      for (const [key, glyph] of Object.entries(icons)) {
        if (key === "style") continue;
        expect(widthOf(glyph as string), `${icons.style}.${key}`).toBe(1);
      }
    }
  });
});

describe("settings sources contain no wide glyphs", () => {
  test("composerContext, catalog, twoPane, and icons only use width-1 characters", () => {
    const root = join(import.meta.dir, "../../src/ui");
    for (const file of ["composerContext.ts", "settings/catalog.ts", "settings/twoPane.ts", "icons.ts"]) {
      const source = readFileSync(join(root, file), "utf8");
      for (const char of new Set([...source])) {
        if (char.codePointAt(0)! < 0x80) continue;
        expect(widthOf(char), `${file}: U+${char.codePointAt(0)!.toString(16)} (${char})`).toBe(1);
      }
    }
  });
});

/** Four providers, three models each; Codex is the first enabled (auto-expanded) one and Gemini is disabled. */
function accordionConfig(settingsPatch: Record<string, unknown> = {}): ServerConfig {
  const definitions = [
    { id: "codex", name: "Codex" },
    { id: "claudeAgent", name: "Claude Agent" },
    { id: "gemini", name: "Gemini" },
    { id: "cursor", name: "Cursor" },
  ] as const;
  const providers = definitions.map(({ id, name }) => ({
    instanceId: id,
    driver: id,
    displayName: name,
    status: "ready",
    availability: "available",
    enabled: id !== "gemini",
    installed: true,
    auth: { status: "authenticated" },
    models: [1, 2, 3].map((index) => ({ slug: `${id}-m${index}`, name: `${id} Model ${index}`, isCustom: false })),
  })) as unknown as ServerConfig["providers"];
  return serverConfig(
    {
      providerInstances: Object.fromEntries(definitions.map(({ id }) => [id, { driver: id, enabled: id !== "gemini" }])),
      ...settingsPatch,
    },
    providers,
  );
}

describe("settings Providers accordion", () => {
  test("only the first enabled provider starts expanded and clicking a provider body folds its models inline", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = openCategory(harness, "providers");
    let screen = screenText(app);
    expect(screen).toContain("▾ ");
    expect(screen).toContain("codex Model 1");
    expect(screen).not.toContain("claudeAgent Model 1");
    expect(screen).not.toContain("gemini Model 1");
    expect(screen).toContain("Providers (4)");
    expect(screen).toContain("authenticated · 3 models · 0 ★");

    clickText(app, "Claude Agent");
    screen = screenText(app);
    expect(screen).toContain("claudeAgent Model 1");
    expect(screen).toContain("codex Model 1");
    // The models sit directly under their provider row, before the next provider.
    expect(screen.indexOf("claudeAgent Model 3")).toBeLessThan(screen.indexOf("Gemini"));

    clickText(app, "Codex");
    expect(screenText(app)).not.toContain("codex Model 1");
    expect(screenText(app)).toContain("claudeAgent Model 1");
    // Folding is UI-only: nothing was written anywhere.
    expect(harness.calls.some(([name]) => name === "upsertProviderInstance" || name === "updateServerSettings")).toBe(false);
  });

  test("the ●/○ switch and status dot toggle enabled via upsertProviderInstance without folding", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = openCategory(harness, "providers");

    clickText(app, "[○ Off]");
    const geminiCall = harness.calls.find(([name, id]) => name === "upsertProviderInstance" && id === "gemini");
    expect(geminiCall?.[2]).toMatchObject({ driver: "gemini", enabled: true });
    expect(screenText(app)).not.toContain("gemini Model 1");

    clickText(app, "● Cursor");
    const cursorCall = harness.calls.find(([name, id]) => name === "upsertProviderInstance" && id === "cursor");
    expect(cursorCall?.[2]).toMatchObject({ driver: "cursor", enabled: false });
    expect(screenText(app)).not.toContain("cursor Model 1");

    expect(serverPatches(harness)).toEqual([]);
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("keyboard: Enter and arrows fold, Space and t switch On/Off, Left on a model folds its provider", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = openCategory(harness, "providers");
    app.press("tab");

    app.press("enter");
    expect(screenText(app)).not.toContain("codex Model 1");
    app.press("right");
    expect(screenText(app)).toContain("codex Model 1");
    app.press("down");
    app.press("left");
    expect(screenText(app)).not.toContain("codex Model 1");

    app.press(" ");
    const spaceCall = harness.calls.find(([name]) => name === "upsertProviderInstance");
    expect(spaceCall?.[1]).toBe("codex");
    expect(spaceCall?.[2]).toMatchObject({ enabled: false });
    app.press("t");
    expect(harness.calls.filter(([name]) => name === "upsertProviderInstance")).toHaveLength(2);
    expect(serverPatches(harness)).toEqual([]);
  });

  test("Expand all / Collapse all pill in the Providers header", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = openCategory(harness, "providers");
    clickText(app, "[Expand all]");
    for (const id of ["codex", "claudeAgent", "gemini", "cursor"]) expect(screenText(app)).toContain(`${id} Model 1`);
    expect(screenText(app)).toContain("[Collapse all]");
    clickText(app, "[Collapse all]");
    for (const id of ["codex", "claudeAgent", "gemini", "cursor"]) expect(screenText(app)).not.toContain(`${id} Model 1`);
    expect(screenText(app)).toContain("[Expand all]");
  });

  test("Favorites stay on top even while their provider is collapsed", () => {
    const harness = createSettingsHarness({
      serverConfig: accordionConfig({ favorites: [{ provider: "cursor", model: "cursor-m2" }] }),
    });
    const app = openCategory(harness, "providers");
    const screen = screenText(app);
    expect(screen).toContain("Favorites (1)");
    expect(screen).toContain("cursor Model 2");
    expect(screen.indexOf("Favorites (1)")).toBeLessThan(screen.indexOf("Providers (4)"));
    expect(screen).toContain("1 ★");
    clickText(app, "[★]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelFavorites: [{ provider: "cursor", model: "cursor-m2", favorite: false }] },
      "env",
    ]);
  });

  test("model rows have separate Set default, favorite, and hide pills", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    harness.actions.selectProviderModel = (provider, model) => {
      harness.calls.push(["selectProviderModel", provider, model]);
    };
    const app = openCategory(harness, "providers");
    clickTextOnLine(app, "codex Model 2", "[Set default]");
    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "codex-m2"]);
    clickTextOnLine(app, "codex Model 3", "[☆]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelFavorites: [{ provider: "codex", model: "codex-m3", favorite: true }] },
      "env",
    ]);
    clickTextOnLine(app, "codex Model 1", "[Hide]");
    expect(harness.calls).toContainEqual([
      "updateServerSettings",
      { setModelsHidden: [{ provider: "codex", model: "codex-m1", hidden: true }] },
      "env",
    ]);
    expectNoForbiddenServerPatchKeys(harness);
  });

  test("quick filter shows matching models across every provider, folded or not, and [×] clears it", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = openCategory(harness, "providers");
    clickText(app, "Filter models");
    app.type("model 2");
    let screen = screenText(app);
    for (const id of ["codex", "claudeAgent", "gemini", "cursor"]) expect(screen).toContain(`${id} Model 2`);
    expect(screen).not.toContain("codex Model 1");
    expect(screen).toContain("Matching models (4)");
    expect(screen).not.toContain("Providers (4)");

    app.press("enter");
    expect(screenText(app)).toContain("4 models match");
    clickTextOnLine(app, "/ model 2", "[×]");
    screen = screenText(app);
    expect(screen).toContain("Filter models");
    expect(screen).toContain("Providers (4)");
    expect(screen).not.toContain("claudeAgent Model 2");
    expect(harness.calls.some(([name]) => name === "updateServerSettings" || name === "updateClientSettings")).toBe(false);
  });

  test("settings search into a folded provider expands it and highlights the model", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    app.press("/");
    app.type("gemini-m3");
    expect(screenText(app)).toContain("[Providers]");
    app.press("enter");
    expect(screenText(app)).toContain("Settings / Providers");
    expect(screenText(app)).toContain("gemini Model 3");
    const ui = debugSettingsUiState(harness.actions);
    const selected = ui.categoryRows[ui.rowHighlights.providers ?? -1];
    expect(selected?.id).toBe("model.gemini.gemini-m3");
  });

  test("rows are memoized: redraws, hover and key moves do not rebuild the settings rows", () => {
    const harness = createSettingsHarness({ serverConfig: accordionConfig() });
    const app = openCategory(harness, "providers");
    app.press("tab");
    const ui = debugSettingsUiState(harness.actions);
    const memo = ui.allRows;
    app.press("down");
    app.press("down");
    app.wheel(80, 15, "down");
    expect(ui.allRows).toBe(memo);
    clickText(app, "Claude Agent");
    expect(ui.allRows).not.toBe(memo);
  });
});

describe("settings Icon Style persistence and live switching", () => {
  test("switches nerd and unicode live, persists only in the TUI config dir, and never writes server settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-icon-style-"));
    const previous = process.env.T3_TUI_CONFIG_DIR;
    try {
      process.env.T3_TUI_CONFIG_DIR = dir;
      setActiveUiIconStyle("unicode", { overrideEnv: false });
      const harness = createSettingsHarness({ serverConfig: serverConfig() });
      const app = openCategory(harness, "tui");
      expect(screenText(app)).toContain("⚙ General");
      expect(screenText(app)).toContain("Icon Style");
      expect(screenText(app)).toContain("‹ Unicode ›");

      app.press("tab");
      app.press("down");
      app.press("right");
      expect(screenText(app)).toContain("‹ Nerd Font ›");
      expect(screenText(app)).toContain("\uEB51 General");
      expect(screenText(app)).not.toContain("⚙ General");
      expect(JSON.parse(readFileSync(join(dir, "icon-style.json"), "utf8"))).toEqual({ style: "nerd" });

      clickTextOnLine(app, "Icon Style", "›");
      expect(screenText(app)).toContain("‹ Unicode ›");
      expect(screenText(app)).toContain("⚙ General");
      expect(JSON.parse(readFileSync(join(dir, "icon-style.json"), "utf8"))).toEqual({ style: "unicode" });

      expect(harness.calls.some(([name]) => name === "updateServerSettings" || name === "upsertProviderInstance")).toBe(false);
      expect(harness.calls.some(([name]) => name === "updateClientSettings")).toBe(false);
    } finally {
      setActiveUiIconStyle("unicode", { overrideEnv: false });
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
