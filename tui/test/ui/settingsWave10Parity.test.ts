import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import { SAFE_SERVER_SETTINGS_PATCH_KEYS } from "../../src/state/serverSettingsSafety.ts";
import { buildSettingsRows, searchSettingsRows, type SettingRow } from "../../src/ui/settings/catalog.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import type { TuiAppState } from "../../src/ui/index.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type TestApp = ReturnType<typeof createUiTestApp>;

function liveServerConfig(settingsPatch: Record<string, unknown> = {}): ServerConfig {
  return {
    environment: { label: "test-env", serverVersion: "3.0.0", capabilities: {} },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings: [],
    issues: [],
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        status: "ready",
        availability: "available",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [
          { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false },
          { slug: "gpt-5.5", name: "GPT-5.5", isCustom: false },
        ],
      },
    ],
  } as unknown as ServerConfig;
}

function settingsHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = createHarness({
    modal: { kind: "settings" },
    clientSettings: DEFAULT_CLIENT_SETTINGS,
    serverConfig: liveServerConfig(),
    ...initial,
  });
  harness.actions.updateClientSettings = (patch) => {
    harness.calls.push(["updateClientSettings", patch]);
    harness.state = {
      ...harness.state,
      clientSettings: { ...(harness.state.clientSettings ?? DEFAULT_CLIENT_SETTINGS), ...patch } as ClientSettings,
    };
  };
  harness.actions.updateServerSettings = (patch, environmentId) => {
    harness.calls.push(["updateServerSettings", patch, ...(environmentId === undefined ? [] : [environmentId])]);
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
  return harness;
}

function rowsOf(harness: UiHarness, options?: Parameters<typeof buildSettingsRows>[2]): readonly SettingRow[] {
  return buildSettingsRows(harness.state, harness.actions, options);
}

function rowById(rows: readonly SettingRow[], id: string): SettingRow {
  const found = rows.find((row) => row.id === id);
  if (!found) throw new Error(`row ${id} not found; have ${rows.map((row) => row.id).join(", ")}`);
  return found;
}

function labelsOf(rows: readonly SettingRow[], category: SettingRow["category"]): string[] {
  return rows.filter((row) => row.category === category && row.kind !== "section").map((row) => row.label);
}

function sectionsOf(rows: readonly SettingRow[], category: SettingRow["category"]): string[] {
  return rows.filter((row) => row.category === category && row.kind === "section").map((row) => row.label);
}

function serverPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) => (call[0] === "updateServerSettings" ? [call[1] as Record<string, unknown>] : []));
}

function clientPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) => (call[0] === "updateClientSettings" ? [call[1] as Record<string, unknown>] : []));
}

const CATEGORY_INDEX: Record<string, number> = {
  general: 0, appearance: 1, chat: 2, diffs: 3, keybindings: 4, providers: 5, threads: 6, projects: 7,
  "source-control": 8, worktrees: 9, environments: 10, maintenance: 11, labs: 12, about: 13, tui: 14,
};

function openCategory(harness: UiHarness, category: string): TestApp {
  const app = createUiTestApp(harness, { columns: 110, rows: 36 });
  for (let count = 0; count < (CATEGORY_INDEX[category] ?? 0); count++) app.press("down");
  return app;
}

afterEach(() => {
  delete (process.versions as unknown as Record<string, unknown>).porffor;
});

describe("settings web copy and missing core rows", () => {
  test("General: project grouping switch remembers the last enabled mode, project order, notification and time labels", () => {
    const harness = settingsHarness({ clientSettings: { ...DEFAULT_CLIENT_SETTINGS, sidebarProjectGroupingMode: "repository_path" } as ClientSettings });
    let rows = rowsOf(harness);
    const grouping = rowById(rows, "client.sidebarProjectGroupingMode");
    expect(grouping.kind).toBe("boolean");
    expect(grouping.label).toBe("Project grouping");
    expect(grouping.valueText).toBe("On");
    grouping.run?.(1);
    expect(clientPatches(harness)).toContainEqual({ sidebarProjectGroupingMode: "separate" });
    rows = rowsOf(harness);
    const off = rowById(rows, "client.sidebarProjectGroupingMode");
    expect(off.valueText).toBe("Off");
    off.run?.(1);
    expect(clientPatches(harness).at(-1)).toEqual({ sidebarProjectGroupingMode: "repository_path" });

    const order = rowById(rows, "client.sidebarProjectSortOrder");
    expect(order.label).toBe("Project order");
    expect(order.valueText).toBe("Last user message");
    expect(order.choiceLabels).toEqual(["Last user message", "Created at", "Manual"]);
    order.run?.(1);
    expect(clientPatches(harness).at(-1)).toEqual({ sidebarProjectSortOrder: "created_at" });

    expect(rowById(rows, "client.notificationMode").choiceLabels).toEqual([
      "Off",
      "Notifications only",
      "Sound only",
      "Notifications with sound",
    ]);
    expect(rowById(rows, "client.timestampFormat").choiceLabels?.[0]).toBe("System default");
    expect(rowById(rows, "client.sidebarWorkingShelfEnabled").description).toContain("The boring sidebar in Labs has no Working section.");
  });

  test("Chat: side chats target and sentence-case web labels", () => {
    const rows = rowsOf(settingsHarness());
    const side = rowById(rows, "client.sideThreadOpenTarget");
    expect(side.label).toBe("Open subagents and side chats in");
    expect(side.choiceLabels).toEqual(["Side panel", "Main view"]);
    expect(sectionsOf(rows, "chat")).toContain("Subagents and side chats");
    expect(labelsOf(rows, "chat")).toEqual(expect.arrayContaining([
      "Rich text composer",
      "Send shortcut",
      "Follow-up behavior",
      "Tool calls in chat",
    ]));
    expect(rowById(rows, "client.screenReaderAnnouncements").choiceLabels).toEqual(["Status only", "Status and messages", "Everything"]);
    expect(rowById(rows, "client.sendShortcut").choiceLabels?.[0]).toBe("Enter");
  });

  test("Diffs & pull requests: sentence-case labels and exact option copy", () => {
    const harness = settingsHarness();
    const rows = rowsOf(harness);
    expect(labelsOf(rows, "diffs")).toEqual(expect.arrayContaining([
      "Diff layout",
      "Hide whitespace changes",
      "Default diff file state",
      "Diff colors",
      "Open pull requests and changes panels proactively",
      "Open pull requests in T3 Code",
    ]));
    const fileState = rowById(rows, "client.diffFilesCollapsed");
    expect(fileState.choiceLabels).toEqual(["Expanded", "Collapsed"]);
    fileState.run?.(1);
    expect(clientPatches(harness).at(-1)).toEqual({ diffFilesCollapsed: !DEFAULT_CLIENT_SETTINGS.diffFilesCollapsed });
    expect(rowById(rows, "client.diffColorScheme").choiceLabels).toEqual(["Red & green (default)", "Blue & orange"]);
  });

  test("Threads: permissions, response streaming, default workspace, and an actionable Default model", () => {
    const harness = settingsHarness();
    const rows = rowsOf(harness);
    expect(labelsOf(rows, "threads")).toEqual(expect.arrayContaining(["Default model", "Permissions", "Response streaming", "Default workspace"]));
    expect(labelsOf(rows, "threads")).not.toContain("Compact idle threads");
    expect(rowById(rows, "server.defaultThreadEnvMode").choiceLabels).toEqual(["Current checkout", "New worktree"]);
    expect(rowById(rows, "server.defaultThreadEnvMode").valueText).toBe("Current checkout");

    rowById(rows, "server.defaultRuntimeMode").run?.(1);
    expect(serverPatches(harness).at(-1)).toEqual({ defaultRuntimeMode: "approval-required" });
    rowById(rows, "server.responseStreamingMode").run?.(1);
    expect(serverPatches(harness).at(-1)).toEqual({ responseStreamingMode: "turn" });

    const model = rowById(rows, "server.defaultModelSelection");
    expect(model.kind).toBe("choice");
    expect(model.run).toBeDefined();
    model.run?.(1);
    expect(serverPatches(harness).at(-1)).toEqual({ defaultModelSelection: { instanceId: "codex", model: "gpt-5.4" } });
    const next = rowById(rowsOf(harness), "server.defaultModelSelection");
    expect(next.valueText).toContain("GPT-5.4");
    next.run?.(1);
    expect(serverPatches(harness).at(-1)).toEqual({ defaultModelSelection: { instanceId: "codex", model: "gpt-5.5" } });
    rowById(rowsOf(harness), "server.defaultModelSelection").reset?.();
    expect(serverPatches(harness).at(-1)).toEqual({ defaultModelSelection: null });

    for (const patch of serverPatches(harness)) expect(Object.hasOwn(patch, "providerInstances")).toBe(false);
  });

  test("providerInstances is still never allowlisted while the new structured keys are", () => {
    expect(SAFE_SERVER_SETTINGS_PATCH_KEYS.has("providerInstances")).toBe(false);
    for (const key of ["defaultModelSelection", "defaultRuntimeMode", "responseStreamingMode"]) {
      expect(SAFE_SERVER_SETTINGS_PATCH_KEYS.has(key)).toBe(true);
    }
  });

  test("Providers owns Compact idle threads with exact web option copy", () => {
    const rows = rowsOf(settingsHarness());
    const compact = rowById(rows, "server.idleCompaction");
    expect(compact.category).toBe("providers");
    expect(compact.label).toBe("Compact idle threads");
    expect(compact.choiceLabels).toEqual(["When you return", "Before the cache expires (beta)", "Never"]);
  });

  test("Source control & issues headings, merge method, and writing style copy", () => {
    const harness = settingsHarness();
    const rows = rowsOf(harness);
    expect(sectionsOf(rows, "source-control")).toEqual(["Repositories", "Commits & pull requests"]);
    const merge = rowById(rows, "server.pullRequestMergeMethod");
    expect(merge.valueText).toBe("Last selected");
    expect(merge.choiceLabels).toEqual(expect.arrayContaining(["Last selected", "Squash and merge", "Rebase and merge"]));
    merge.run?.(1);
    merge.run?.(-1);
    expect(serverPatches(harness)[0]).toEqual({ pullRequestMergeMethod: "merge" });
    expect(serverPatches(harness)[1]).toEqual({ pullRequestMergeMethod: "fast-forward" });
    const withSquash = settingsHarness({ serverConfig: liveServerConfig({ pullRequestMergeMethod: "squash" }) });
    const squash = rowById(rowsOf(withSquash), "server.pullRequestMergeMethod");
    expect(squash.valueText).toBe("Squash and merge");
    squash.reset?.();
    expect(serverPatches(withSquash).at(-1)).toEqual({ pullRequestMergeMethod: null });

    const writing = rowById(rows, "server.sourceControlWritingStyle");
    expect(writing.label).toBe("Commit and pull request writing");
    expect(writing.choiceLabels).toEqual(["Repository conventions", "Conventional Commits", "Custom instructions"]);
  });

  test("Worktrees, Maintenance, and Labs use the exact web labels", () => {
    const harness = settingsHarness({ serverConfig: liveServerConfig({ branchNamingMode: "static" }) });
    let rows = rowsOf(harness);
    expect(labelsOf(rows, "worktrees")).toEqual(expect.arrayContaining([
      "Worktree location",
      "Start from remote",
      "Submodules",
      "Worktree branch naming",
      "Branch prefix",
    ]));
    expect(rowById(rows, "server.worktreeSubmodules").choiceLabels).toEqual(["Recursive", "Top level only", "Skip"]);
    expect(rowById(rows, "server.branchNamingMode").choiceLabels).toEqual(["Static prefix", "Semantic prefix", "Custom instructions"]);
    rows = rowsOf(settingsHarness({ serverConfig: liveServerConfig({ branchNamingMode: "custom" }) }));
    expect(labelsOf(rows, "worktrees")).toContain("Branch naming instructions");

    expect(sectionsOf(rows, "maintenance")).toEqual(["Background activity"]);
    const awake = rowById(rows, "server.keepAwakeWhileAgentsWork");
    expect(awake.label).toBe("Keep awake while agents work");
    expect(awake.kind).toBe("boolean");
    expect(labelsOf(rows, "labs")).toEqual(expect.arrayContaining(["Boring sidebar (group by project)", "Workflows", "Suggest next prompt", "MCP gateway", "Guest links"]));
  });

  test("terminal-only sidebar layout rows live only in TUI and Runtime names Porffor when detectable", () => {
    const rows = rowsOf(settingsHarness());
    expect(rowById(rows, "client.sidebarRowLayout").category).toBe("tui");
    expect(rowById(rows, "client.sidebarBranchRow").category).toBe("tui");
    expect(labelsOf(rows, "appearance")).toEqual(["Chat width", "Word wrap", "Math rendering"]);
    expect(rowById(rows, "tui:info:runtime").valueText).not.toContain("Porffor");
    (process.versions as unknown as Record<string, string>).porffor = "0.61.0";
    expect(rowById(rowsOf(settingsHarness()), "tui:info:runtime").valueText).toBe("Porffor native 0.61.0");
  });

  test("search includes info and section rows", () => {
    const rows = rowsOf(settingsHarness());
    const info = searchSettingsRows("session storage", rows);
    expect(info.some((result) => result.rowId === "tui:info:session")).toBe(true);
    const section = searchSettingsRows("Commits & pull requests", rows);
    expect(section.some((result) => result.rowId === "source-control:section:commits-and-pull-requests")).toBe(true);
  });
});

describe("settings offline guard, errors, and keyboard", () => {
  test("offline server rows are read-only with a reconnect notice and never mutate defaults", () => {
    const harness = settingsHarness({
      connection: { phase: "disconnected", serverOrigin: "http://localhost:3777", environmentName: "test-env" },
    });
    const rows = rowsOf(harness);
    const permissions = rowById(rows, "server.defaultRuntimeMode");
    expect(permissions.readOnly).toBe(true);
    expect(permissions.run).toBeUndefined();
    const location = rowById(rows, "server.worktreesDirectory");
    expect(location.readOnly).toBe(true);
    expect(location.saveText).toBeUndefined();
    // Client settings stay editable offline.
    expect(rowById(rows, "client.wordWrap").readOnly).toBeUndefined();

    const app = openCategory(harness, "threads");
    expect(screenText(app)).toContain("Reconnect to change server settings");
    app.press("tab");
    app.press("enter");
    app.press("right");
    expect(serverPatches(harness)).toEqual([]);

    const online = settingsHarness();
    expect(screenText(openCategory(online, "threads"))).not.toContain("Reconnect to change server settings");
  });

  test("client and server settings errors are surfaced in the settings pane", () => {
    const harness = settingsHarness({
      clientSettingsError: "disk full",
      serverSettingsError: "revision conflict",
    });
    const screen = screenText(openCategory(harness, "general"));
    expect(screen).toContain("Client settings update failed: disk full");
    expect(screen).toContain("Server settings update failed: revision conflict");
  });

  test("Tab and Shift+Tab switch between the nav and rows panes", () => {
    const harness = settingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 36 });
    expect(app.focused()).toBe("t3-settings-tabs/list");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-general-rows/content");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-tabs/list");
    app.press("tab");
    app.press("shift+tab");
    expect(app.focused()).toBe("t3-settings-tabs/list");
  });

  test("r resets a non-default row back to its default and ignores default rows", () => {
    const harness = settingsHarness({ clientSettings: { ...DEFAULT_CLIENT_SETTINGS, wordWrap: !DEFAULT_CLIENT_SETTINGS.wordWrap } as ClientSettings });
    const rows = rowsOf(harness);
    expect(rowById(rows, "client.wordWrap").reset).toBeDefined();
    expect(rowById(rows, "client.mathRenderingEnabled").reset).toBeUndefined();
    const app = openCategory(harness, "appearance");
    app.press("tab");
    app.press("down");
    app.press("r");
    expect(clientPatches(harness)).toContainEqual({ wordWrap: DEFAULT_CLIENT_SETTINGS.wordWrap });
    const before = clientPatches(harness).length;
    app.press("down");
    app.press("r");
    expect(clientPatches(harness).length).toBe(before);
  });

  test("clicking another row cancels an active inline edit", () => {
    const harness = settingsHarness();
    const app = openCategory(harness, "worktrees");
    app.press("tab");
    app.press("enter");
    const ui = debugSettingsUiState(harness.actions);
    expect(ui.editing?.rowId).toBe("server.worktreesDirectory");
    const other = app.find("Start from remote");
    expect(other).not.toBeNull();
    app.click(other!.x, other!.y);
    expect(ui.editing).toBeUndefined();
    expect(serverPatches(harness).some((patch) => Object.hasOwn(patch, "worktreesDirectory"))).toBe(false);
  });
});
