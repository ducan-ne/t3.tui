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
import type { TuiAppState } from "../../src/ui/index.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import { storedCustomModels } from "../../src/state/providerInstanceWrites.ts";
import {
  createHarness,
  createUiTestApp,
  recordSettingsWrites,
  scopedSettingsPatches,
  screenText,
  type UiHarness,
} from "./testUtils.ts";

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
  archived: 14,
  tui: 15,
} as const;

type Category = keyof typeof CATEGORY_INDEX;
type TestApp = ReturnType<typeof createUiTestApp>;

function serverConfig(
  settingsPatch: Record<string, unknown> = {},
  providers: ServerConfig["providers"] = [],
  keybindings: ServerConfig["keybindings"] = [],
): ServerConfig {
  return {
    environment: {
      label: "test-env",
      serverVersion: "3.0.0",
      capabilities: { worktreesDirectory: true },
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings,
    keybindingsConfigPath: "/home/test/.t3/keybindings.json",
    availableEditors: [],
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
  recordSettingsWrites(harness);
  const recordProviderWrite = (name: string) => async (...args: unknown[]) => {
    harness.calls.push([`providerInstances.${name}`, ...args]);
    return true;
  };
  (harness.actions as { providerInstances: unknown }).providerInstances = {
    create: recordProviderWrite("create"),
    update: recordProviderWrite("update"),
    enable: recordProviderWrite("enable"),
    remove: recordProviderWrite("remove"),
    resetDefault: recordProviderWrite("resetDefault"),
    writeProjectOverride: async (...args: unknown[]) => {
      harness.calls.push(["providerInstances.writeProjectOverride", ...args]);
    },
    refresh: async (...args: unknown[]) => {
      harness.calls.push(["providerInstances.refresh", ...args]);
    },
    customModels: (_environmentId: unknown, _instanceId: unknown, instance: Parameters<typeof storedCustomModels>[0]) =>
      storedCustomModels(instance),
    saveCustomModels: recordProviderWrite("saveCustomModels"),
    revision: () => 0,
  } as never;
  (harness.actions as { keybindings: unknown }).keybindings = {
    save: async (input: unknown) => {
      harness.calls.push(["keybindings.save", input]);
      return true;
    },
    remove: async (row: unknown) => {
      harness.calls.push(["keybindings.remove", row]);
    },
    openFile: async () => undefined,
    canWrite: () => true,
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

const serverPatches = scopedSettingsPatches;

describe("settings two-pane redesigned shell", () => {
  test("renders desktop-aligned grouped navigation, right-pane search, breadcrumb, and mouse close", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const screen = screenText(app);
    expect(app.focused()).toBe("t3-settings-tabs/list");
    expect(screen).toContain("/ Search");
    expect(screen).not.toContain("Search settings...");
    expect(screen).toContain("Settings / General");
    // One clean [×] on the dialog frame; no duplicate "[× Close]" in the pane header and no invented footer hint.
    expect(screen.split("[×]").length - 1).toBe(1);
    expect(screen).not.toContain("[× Close]");
    expect(screen).not.toContain("↑↓ navigate · Enter edit · ←/→ cycle · / search · Esc close");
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
    for (const removed of ["↑↓ categories", "Scope:"]) expect(screen).not.toContain(removed);
    for (const heading of ["Preferences", "Workspace", "System"]) expect(screen).not.toMatch(new RegExp(`│ ${heading}\\s+│`));
    expect(screen).not.toMatch(/[A-Za-z] +\d+ *│/);

    clickText(app, "[×]");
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

  test("search renders wide right-pane two-line results, includes info and section rows, and jumps by Enter or mouse", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });

    app.press("/");
    expect(screenText(app)).not.toContain("/ /▏");
    app.type("branch prefix");
    expect(screenText(app)).toContain("Branch prefix");
    expect(screenText(app)).toContain("[Worktrees]");
    expect(screenText(app)).toContain("For example, t3 or t3/ produces t3/add-search");
    app.press("enter");
    expect(screenText(app)).toContain("Settings / Worktrees");
    expect(app.focused()).toBe("t3-settings-worktrees-rows/content");
    expect(screenText(app)).toContain("Branch prefix");

    app.press("/");
    app.type("zzqqxx");
    expect(screenText(app)).toContain("No settings found");
    clickTextOnLine(app, "/ zzqqxx", "[×]");
    expect(screenText(app)).toContain("/ Search");
    expect(screenText(app)).not.toContain("/ zzqqxx");
    expect(screenText(app)).toContain("Settings / Worktrees");

    app.press("escape");
    app.press("/");
    app.type("word wrap");
    const result = app.find("Word wrap");
    expect(result).not.toBeNull();
    app.click(result!.x, result!.y);
    expect(screenText(app)).toContain("Settings / Appearance");
    expect(app.focused()).toBe("t3-settings-appearance-rows/content");

    // Info rows are searchable too and land the highlight on a neighbouring setting.
    app.press("/");
    app.type("session storage");
    expect(screenText(app)).toContain("Session storage");
    expect(screenText(app)).toContain("[TUI]");
    app.press("enter");
    expect(screenText(app)).toContain("Settings / TUI");
    expect(screenText(app)).toContain("Session storage");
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
    app.press("right");
    expect(harness.calls).toContainEqual(["updateClientSettings", { notificationMode: "notifications" }]);
    app.press("right");
    expect(harness.calls).toContainEqual(["updateClientSettings", { notificationMode: "sound" }]);
    app.press("right");
    expect(harness.calls).toContainEqual(["updateClientSettings", { notificationMode: "notifications-and-sound" }]);
    expect(screenText(app)).toContain("Notifications with sound");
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

  test("the scope picker narrows a page's writes to the chosen environment", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ branchNamePrefix: "t3" }) });
    const remote = { ...harness.state.environments![0]!, environmentId: "env-remote", label: "remote" };
    harness.state = { ...harness.state, environments: [...harness.state.environments!, remote] };
    const app = openCategory(harness, "worktrees");
    expect(screenText(app)).toContain("Applying settings for All projects across All environments");
    expect(settingsScopeContextOf(harness.state, "scoped").targets.map((target) => String(target.environmentId))).toEqual(["env", "env-remote"]);

    clickTextOnLine(app, "Environment", "›");
    expect(harness.calls).toContainEqual(["selectSettingsScope", { machine: "env" }]);
    clickTextOnLine(app, "Environment", "›");
    expect(harness.calls).toContainEqual(["selectSettingsScope", { machine: "env-remote" }]);
    expect(screenText(app)).toContain("Applying settings for All projects on remote");
    expect(settingsScopeContextOf(harness.state, "scoped").targets.map((target) => String(target.environmentId))).toEqual(["env-remote"]);

    app.press("/");
    app.type("branch prefix");
    app.press("enter");
    app.press("enter");
    app.press("ctrl+u");
    app.type("feature/");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateScopedSettings", { branchNamePrefix: "feature/" }]);
  });

  test("the project axis narrows a page to one project's overrides, and its checkouts appear as a third axis", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ branchNamePrefix: "t3" }) });
    const checkout = (id: string, workspaceRoot: string) => ({
      environmentId: "env",
      id,
      title: "app",
      workspaceRoot,
      repositoryIdentity: { canonicalKey: "github.com/acme/app", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/app.git" }, displayName: "app" },
    });
    harness.state = { ...harness.state, rawProjects: [checkout("project-a1", "/work/app"), checkout("project-a2", "/work/app-copy")] as never };
    const app = openCategory(harness, "worktrees");
    expect(screenText(app)).not.toContain("Checkout");

    clickTextOnLine(app, "Project", "›");
    const [project] = harness.calls.filter(([name]) => name === "selectSettingsScope").map(([, search]) => search as { project: string });
    expect(project?.project).toBeString();
    expect(screenText(app)).toContain("Applying settings for app across All environments in All chec");
    expect(screenText(app)).toMatch(/Project\s+‹ app ›/);
    expect(screenText(app)).toMatch(/Checkout\s+‹ All checkouts ›/);
    // The worktree location is environment-wide, so a project scope hides it, as on web.
    expect(screenText(app)).not.toContain("Worktree location");

    clickTextOnLine(app, "Checkout", "›");
    expect(screenText(app)).toContain("Applying settings for app on test-env in app");
    expect(screenText(app)).toMatch(/Checkout\s+‹ app ›/);
    expect(settingsScopeContextOf(harness.state, "scoped").scope.kind).toBe("checkout");

    activate(app, "Branch prefix");
    app.press("ctrl+u");
    app.type("feature/");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateScopedSettings", { branchNamePrefix: "feature/" }]);
  });

  test("a picked project stays picked across pages, its override says so, and r there clears the override", () => {
    const harness = createSettingsHarness({
      serverConfig: serverConfig({ branchNamePrefix: "t3", projectSettingsOverrides: { "project-a": { branchNamePrefix: "proj/" } } }),
    });
    const project = {
      environmentId: "env",
      id: "project-a",
      title: "app",
      workspaceRoot: "/work/app",
      repositoryIdentity: { canonicalKey: "github.com/acme/app", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/app.git" }, displayName: "app" },
    };
    harness.state = { ...harness.state, rawProjects: [project] as never };
    const branchPrefix = () => debugSettingsUiState(harness.actions).categoryRows.find((row) => row.id === "server.branchNamePrefix");
    const app = openCategory(harness, "worktrees");
    // Outside a project, the row names the projects that override it.
    expect(branchPrefix()?.valueText).toBe("t3");
    expect(branchPrefix()?.description).toStartWith("Overridden by app · ");

    clickTextOnLine(app, "Project", "›");
    expect(screenText(app)).toContain("Applying settings for app across All environments");
    expect(branchPrefix()?.valueText).toBe("proj/");
    expect(branchPrefix()?.description).toStartWith("Overridden for this project · ");

    // Web keeps the scope in the URL across settings pages; the TUI keeps it across categories.
    app.press("tab");
    for (let count = 0; count < CATEGORY_INDEX.worktrees - CATEGORY_INDEX.threads; count++) app.press("up");
    expect(screenText(app)).toContain("Applying settings for app across All environments");
    for (let count = 0; count < CATEGORY_INDEX.worktrees - CATEGORY_INDEX.threads; count++) app.press("down");

    app.press("/");
    app.type("Branch prefix");
    app.press("enter");
    app.press("r");
    expect(harness.calls).toContainEqual(["clearScopedSettings", ["branchNamePrefix"]]);
    expect(serverPatches(harness)).toEqual([]);
  });

  test("the worktree location row hides while an environment in scope cannot move worktrees, as on web", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const local = harness.state.environments![0]!;
    const older = { ...local, environmentId: "env-older", label: "older", serverConfig: { ...serverConfig(), environment: { ...serverConfig().environment, capabilities: {} } } as ServerConfig };
    harness.state = { ...harness.state, environments: [local, older] };
    const app = openCategory(harness, "worktrees");
    expect(screenText(app)).not.toContain("Worktree location");
    clickTextOnLine(app, "Environment", "›");
    expect(screenText(app)).toContain("Worktree location");
  });

  test("a folder path pasted into a folder setting replaces the draft and loses its shell quoting, as on web", () => {
    for (const [category, label, key] of [
      ["worktrees", "Worktree location", "worktreesDirectory"],
      ["threads", "Add project starts in", "addProjectBaseDirectory"],
    ] as const) {
      const harness = createSettingsHarness({ serverConfig: serverConfig({ [key]: "~/old" }) });
      const app = openCategory(harness, category);
      activate(app, label);
      app.input("\x1b[200~'/Users/me/my folder'\x1b[201~");
      app.press("enter");
      activate(app, label);
      app.press("ctrl+u");
      app.input("\x1b[200~/srv/agent\\ trees\x1b[201~");
      app.press("enter");
      expect(serverPatches(harness)).toEqual([{ [key]: "/Users/me/my folder" }, { [key]: "/srv/agent trees" }]);
    }
  });

  test("rows whose selected environments disagree show Mixed, and a mixed switch turns every one on", () => {
    const disagreeing = () => {
      const harness = createSettingsHarness({ serverConfig: serverConfig({ workflowsEnabled: true, worktreeSubmodules: "recursive" }) });
      const local = harness.state.environments![0]!;
      const remote = {
        ...local,
        environmentId: "env-remote",
        label: "remote",
        serverConfig: serverConfig({ workflowsEnabled: false, worktreeSubmodules: "skip" }),
      };
      harness.state = { ...harness.state, environments: [local, remote] };
      return harness;
    };
    const harness = disagreeing();
    const labs = openCategory(harness, "labs");
    expect(lineWith(labs, "Workflows")).toContain("◐ Mixed");
    expect(screenText(labs)).toContain("Mixed across selected environments");
    activate(labs, "Workflows");
    expect(serverPatches(harness)).toEqual([{ workflowsEnabled: true }]);
    expect(harness.state.environments!.map((environment) => environment.serverConfig?.settings.workflowsEnabled)).toEqual([true, true]);
    expect(lineWith(openCategory(disagreeing(), "worktrees"), "Submodules")).toContain("‹ Mixed ›");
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
      "updateScopedSettings",
      { sidebarAutoSettleAfterDays: 14 },
    ]);
    expect(screenText(app)).not.toContain("Enter a whole number.");
  });

  test("inline edit Save and Cancel buttons are mouse-clickable", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ worktreesDirectory: "/tmp/worktrees" }) });
    const app = openCategory(harness, "worktrees");
    activate(app, "Worktree location");
    app.press("ctrl+u");
    app.type("/tmp/agent-worktrees");
    clickText(app, "[Save]");
    expect(harness.calls).toContainEqual([
      "updateScopedSettings",
      { worktreesDirectory: "/tmp/agent-worktrees" },
    ]);

    const patchCount = serverPatches(harness).length;
    app.press("enter");
    app.type("cancelled");
    clickText(app, "[Cancel]");
    expect(serverPatches(harness)).toHaveLength(patchCount);
    expect(screenText(app)).not.toContain("Editing inline");
  });

  test("pasted multiline instruction text is preserved instead of flattened", () => {
    const harness = createSettingsHarness({
      serverConfig: serverConfig({ branchNamingMode: "custom", branchNameInstructions: "" }),
    });
    const app = openCategory(harness, "worktrees");
    activate(app, "Branch naming instructions");
    app.input("\x1b[200~first line\nsecond line\x1b[201~");
    app.press("enter");
    expect(harness.calls).toContainEqual([
      "updateScopedSettings",
      { branchNameInstructions: "first line\nsecond line" },
    ]);
  });

  test("a save that fails shows its notice in the status line", () => {
    const harness = createSettingsHarness({
      serverConfig: serverConfig(),
      settingsNotice: { level: "error", title: "Setting not saved", description: "Could not save on test-env: server write exploded" },
    });
    const app = openCategory(harness, "worktrees");
    expect(screenText(app)).toContain("Setting not saved: Could not save on test-env: server write");
  });
});

describe("settings providers, models, keybindings, and mouse controls", () => {

  const customPalette = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
    { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
  ]);
  const replaceCustomPalette = { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" };

  test("keybinding reset re-upserts the default key and when over the custom rule through a clickable reset button", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({}, [], customPalette) });
    const app = openCategory(harness, "keybindings");
    clickText(app, "[Reset]");
    expect(harness.calls).toContainEqual([
      "keybindings.save",
      { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus", replace: replaceCustomPalette },
    ]);
    expect(harness.calls.some(([name]) => name === "keybindings.remove")).toBe(false);
  });

  test("clickable rebind opens the editor; a recorded Space, F5, Tab and Shift+Tab save with replacement semantics", async () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({}, [], customPalette) });
    const app = openCategory(harness, "keybindings");

    for (const [pressed, key] of [[" ", "space"], ["f5", "f5"], ["tab", "tab"], ["shift+tab", "shift+tab"]] as const) {
      clickText(app, "[Rebind]");
      expect(screenText(app)).toContain("Edit keybinding · Command Palette: Toggle");
      clickText(app, "[Press shortcut]");
      app.press(pressed);
      clickText(app, "[Save]");
      expect(harness.calls).toContainEqual([
        "keybindings.save",
        { key, command: "commandPalette.toggle", when: "!terminalFocus", replace: replaceCustomPalette },
      ]);
      // A save that succeeds closes the editor.
      await new Promise((resolve) => setTimeout(resolve, 0));
      app.settle();
      expect(screenText(app)).toContain("Settings / Keybindings");
    }
  });

  test("a shortcut conflict shows web's inline warning in the editor and does not block Save", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      { key: "mod+alt+j", command: "sidebar.toggle" },
    ]);
    const harness = createSettingsHarness({ serverConfig: serverConfig({}, [], custom) });
    const app = openCategory(harness, "keybindings");

    clickText(app, "[Rebind]");
    clickText(app, "[Press shortcut]");
    app.press("ctrl+alt+j");
    expect(screenText(app)).toContain("Conflicts with Sidebar: Toggle.");
    expect(screenText(app)).not.toContain("[Overwrite]");
    expect(harness.calls.some(([name]) => name === "keybindings.save")).toBe(false);
    clickText(app, "[Save]");
    expect(harness.calls).toContainEqual([
      "keybindings.save",
      { key: "mod+alt+j", command: "commandPalette.toggle", when: "!terminalFocus", replace: replaceCustomPalette },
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
    expect(before).toContain("Hide whitespace changes");
  });
});

/** Rows of the right pane that carry the selected highlight, with their horizontal extent. */
function selectedRowSpans(app: TestApp): { readonly ys: number[]; readonly x0: number; readonly x1: number; readonly selectedBg: unknown; readonly modalBg: unknown } {
  const crumb = app.find("Settings / ");
  const close = app.find("[×]");
  if (!crumb || !close) throw new Error(`settings header not visible\n${screenText(app)}`);
  const modalBg = app.cell(crumb.x, crumb.y).bg;
  const x0 = crumb.x;
  const x1 = close.x;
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
    expect(screenText(appearance)).toContain("‹ Comfortable (default) ›");
    expectSelectedRowUsesOnePalette(appearance);

    const general = openCategory(createSettingsHarness(), "general");
    general.press("tab");
    expectSelectedRowUsesOnePalette(general);

    const providersHarness = createSettingsHarness({ serverConfig: liveProviderConfig() });
    const providers = openCategory(providersHarness, "providers");
    providers.press("tab");
    expect(screenText(providers)).toContain("● Signed in");
    expectSelectedRowUsesOnePalette(providers);
    const ui = debugSettingsUiState(providersHarness.actions);
    for (let step = 0; step < 60 && ui.categoryRows[ui.rowHighlights.providers ?? -1]?.kind !== "model"; step++) providers.press("down");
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
    expect(screenText(app)).toContain("Word wrap");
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
    const ui = debugSettingsUiState(harness.actions);
    const first = ui.searchOffset;
    app.wheel(80, 15, "down");
    app.wheel(80, 15, "down");
    app.wheel(80, 15, "down");
    expect(ui.searchOffset).toBe(first + 3);
    for (let count = 0; count < total; count++) app.wheel(80, 15, "down");
    expect(ui.searchOffset).toBeGreaterThan(first + 3);
    expect(ui.searchOffset).toBeLessThanOrEqual(total - 1);
  });

  test("no invented footer hint and no doubled bottom border", () => {
    for (const category of ["general", "providers", "keybindings"] as const) {
      const app = openCategory(createSettingsHarness(), category);
      const lines = app.screen();
      const screen = lines.join("\n");
      for (const hint of ["↑↓ navigate", "Enter rebind", "Enter fold · Space on/off", "Ctrl+U clears"]) expect(screen).not.toContain(hint);
      expect(screen).not.toContain("┴");
      const bottom = lines.findIndex((line) => line.includes("╰") && line.includes("╯") && line.includes("────────────────────"));
      expect(bottom).toBeGreaterThan(0);
      // The settings frame draws one bottom border; the row above it must not be a second full-width rule.
      expect((lines[bottom - 1] ?? "").replace(/[│ ]/g, "")).not.toMatch(/─{20,}/);
    }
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
    expect(screenText(app)).toContain("● Off");
    app.press("tab");
    for (let step = 0; step < 20 && debugSettingsUiState(harness.actions).categoryRows[debugSettingsUiState(harness.actions).rowHighlights.providers ?? -1]?.id !== "providers:enabled:codex"; step++) app.press("down");
    app.press("enter");
    const call = harness.calls.find(([name]) => name === "providerInstances.update");
    // As web's switch, an older `config.enabled: false` is turned back on too, or it would still be off.
    expect(call?.[4]).toEqual({ driver: "codex", enabled: true, config: { enabled: true, home: "/x" } });
  });

  test("idle compaction resolves like upstream when unset, and merge copy is honest", () => {
    const unset = createSettingsHarness({ serverConfig: serverConfig({ compactIdleThreads: false, idleCompaction: undefined }) });
    const unsetProviders = openCategory(unset, "providers");
    unsetProviders.press("tab");
    unsetProviders.press("end");
    expect(screenText(unsetProviders)).toContain("Compact idle threads");
    expect(screenText(unsetProviders)).toContain("When you return");
    expect(screenText(unsetProviders)).not.toContain("‹ Never ›");
    const harness = createSettingsHarness({ serverConfig: serverConfig({ compactIdleThreads: true, idleCompaction: undefined }) });
    const providers = openCategory(harness, "providers");
    providers.press("tab");
    providers.press("end");
    expect(screenText(providers)).toContain("Before the cache expires (beta)");
    const threads = openCategory(createSettingsHarness({ serverConfig: serverConfig() }), "threads");
    expect(screenText(threads)).not.toContain("Compact idle threads");
    const source = openCategory(createSettingsHarness({ serverConfig: serverConfig({ pullRequestMergeMethod: "rebase" }) }), "source-control");
    expect(screenText(source)).toContain("Rebase and merge");
    activate(source, "Default merge method");
    expect(screenText(source)).toContain("‹ Last selected ›");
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
    activate(threads, "Resume after usage limits");
    activate(threads, "Snooze until limits reset");
    activate(threads, "Auto-settle inactive threads");
    expect(serverPatches(harness)).toContainEqual({ autoResumeLimitedThreads: true });
    expect(serverPatches(harness)).toContainEqual({ snoozeLimitedThreads: true });
    expect(serverPatches(harness)).toContainEqual({ sidebarAutoSettleAfterDays: null });

    const labs = openCategory(createSettingsHarness({ serverConfig: serverConfig() }), "labs");
    activate(labs, "Guest links");
    expect(screenText(labs)).not.toContain("not exposed");

    const source = createSettingsHarness({ serverConfig: serverConfig() });
    const sourceApp = openCategory(source, "source-control");
    activate(sourceApp, "Commit and pull request writing");
    // Web sends only the changed field; the server merges it into the stored style.
    expect(serverPatches(source)).toContainEqual({ sourceControlWritingStyle: { mode: "conventional_commits" } });
  });
});

function lineWith(app: TestApp, needle: string): string {
  const line = app.screen().find((candidate) => candidate.includes(needle));
  if (line === undefined) throw new Error(`no line contains ${needle}\n${screenText(app)}`);
  return line;
}

function activate(app: TestApp, label: string): void {
  app.press("/");
  app.type(label);
  app.press("enter");
  app.press("enter");
}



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

      expect(harness.calls.some(([name]) => name === "updateScopedSettings" || name === "providerInstances.update")).toBe(false);
      expect(harness.calls.some(([name]) => name === "updateClientSettings")).toBe(false);
    } finally {
      setActiveUiIconStyle("unicode", { overrideEnv: false });
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
