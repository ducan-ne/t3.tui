import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import type { TuiAppState } from "../../src/ui/index.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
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

function clientSettings(patch: Partial<ClientSettings> = {}): ClientSettings {
  return { ...DEFAULT_CLIENT_SETTINGS, ...patch };
}

function serverConfig(settingsPatch: Record<string, unknown> = {}, keybindings: ServerConfig["keybindings"] = []): ServerConfig {
  return {
    environment: {
      label: "test-env",
      serverVersion: "3.0.0",
      capabilities: {},
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings,
    keybindingsConfigPath: "/home/test/.t3/keybindings.json",
    availableEditors: [],
    issues: [],
    providers: [],
  } as unknown as ServerConfig;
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
      sidebarWidth: 30,
      terminalDrawerVisible: false,
      clientSettings: clientSettings(),
      ...initial,
    }),
  );
}

function openCategory(
  harness: UiHarness,
  category: keyof typeof CATEGORY_INDEX,
  options: { columns?: number; rows?: number } = {},
) {
  const app = createUiTestApp(harness, { columns: options.columns ?? 110, rows: options.rows ?? 34 });
  for (let count = 0; count < CATEGORY_INDEX[category]; count++) app.press("down");
  return app;
}

function clickText(app: ReturnType<typeof createUiTestApp>, label: string): void {
  const position = app.find(label);
  if (!position) throw new Error(`label not visible: ${label}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

/** Jumps to a setting through search (independent of scroll position), then activates it from the rows pane. */
function activateSetting(app: ReturnType<typeof createUiTestApp>, label: string): void {
  app.press("/");
  app.type(label);
  app.press("enter");
  app.press("enter");
}

function clientPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) =>
    call[0] === "updateClientSettings" ? [call[1] as Record<string, unknown>] : [],
  );
}

const serverPatches = scopedSettingsPatches;

describe("editable client settings parity v3", () => {
  test("diff layout invokes both the layout action and the persisted client patch", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "diffs");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    expect(screenText(app)).toContain("‹ Stacked ›");
    clickText(app, "‹ Stacked ›");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.calls).toContainEqual(["updateClientSettings", { diffLayout: "split" }]);
    clickText(app, "‹ Split ›");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "unified"]);
    expect(harness.calls).toContainEqual(["updateClientSettings", { diffLayout: "stacked" }]);
  });

  test("appearance preference rows write exact ClientSettings patch keys", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "appearance");
    expect(screenText(app)).toContain("Settings / Appearance");
    const defaults = DEFAULT_CLIENT_SETTINGS as unknown as Record<string, unknown>;
    const expectations: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["Chat width", { chatWidth: "wide" }],
      ["Word wrap", { wordWrap: defaults.wordWrap !== true }],
      ["Render math", { mathRenderingEnabled: defaults.mathRenderingEnabled !== true }],
    ];
    for (const [label] of expectations) activateSetting(app, label);
    for (const [, patch] of expectations) expect(clientPatches(harness)).toContainEqual(patch);
  });

  test("chat preference rows write exact ClientSettings patch keys", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "chat");
    expect(screenText(app)).toContain("Settings / Chat");
    const defaults = DEFAULT_CLIENT_SETTINGS as unknown as Record<string, unknown>;
    const expectations: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["Send shortcut", { sendShortcut: "mod-enter-multiline" }],
      ["Follow-up behavior", { followUpBehavior: "queue" }],
      ["Show skills in slash menu", { showSkillsInSlashMenu: defaults.showSkillsInSlashMenu !== true }],
      ["Rich text composer", { composerRichTextEnabled: defaults.composerRichTextEnabled !== true }],
      ["Tool calls in chat", { toolCallVisibility: "hideSuccessful" }],
    ];
    for (const [label] of expectations) activateSetting(app, label);
    for (const [, patch] of expectations) expect(clientPatches(harness)).toContainEqual(patch);
  });

  test("general confirmation and sidebar rows write exact ClientSettings patch keys", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "general");
    const defaults = DEFAULT_CLIENT_SETTINGS as unknown as Record<string, unknown>;
    const expectations: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["Delete confirmation", { confirmThreadDelete: defaults.confirmThreadDelete !== true }],
      ["Archive confirmation", { confirmThreadArchive: defaults.confirmThreadArchive !== true }],
      ["Unpin confirmation", { confirmThreadUnpin: defaults.confirmThreadUnpin !== true }],
      ["Working section", { sidebarWorkingShelfEnabled: defaults.sidebarWorkingShelfEnabled !== true }],
    ];
    for (const [label] of expectations) activateSetting(app, label);
    for (const [, patch] of expectations) expect(clientPatches(harness)).toContainEqual(patch);
  });

  test("boolean rows are live-editable in both directions", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "labs");
    expect(screenText(app)).toContain("Boring sidebar (group by project)");
    expect(screenText(app)).not.toContain("Two-line folder rows");
    activateSetting(app, "Boring sidebar (group by project)");
    expect(clientPatches(harness)).toContainEqual({ boringSidebarEnabled: true });
    for (let count = 0; count < 12; count++) app.wheel(80, 15, "down");
    expect(screenText(app)).toContain("Two-line folder rows");
    activateSetting(app, "Boring sidebar (group by project)");
    expect(clientPatches(harness)).toContainEqual({ boringSidebarEnabled: false });
  });

  test("sidebar width and terminal drawer controls stay out of Settings (header toggles own them)", () => {
    const harness = createSettingsHarness();
    const app = openCategory(harness, "appearance");
    for (const category of ["appearance", "general", "diffs"] as const) {
      void category;
      expect(screenText(app)).not.toContain("Sidebar width");
      expect(screenText(app)).not.toContain("Show terminal drawer");
      app.press("down");
    }
    expect(harness.calls.some(([name]) => name === "resizeSidebar" || name === "toggleTerminalDrawer")).toBe(false);
  });
});

describe("live server settings and keybindings parity v3", () => {
  test("server settings rows send exact patches through the scoped write path", () => {
    const harness = createSettingsHarness({
      serverConfig: serverConfig({
        workflowsEnabled: true,
        promptSuggestionsEnabled: false,
      }),
    });
    const app = openCategory(harness, "labs");
    expect(screenText(app)).toContain("Settings / Labs");
    expect(screenText(app)).toContain("Beta");
    expect(screenText(app)).not.toContain("Agent Browser Access");
    expect(screenText(app)).not.toContain("Preview Tunnel");
    activateSetting(app, "Workflows");
    expect(serverPatches(harness)).toContainEqual({ workflowsEnabled: false });
    activateSetting(app, "Suggest next prompt");
    expect(serverPatches(harness)).toContainEqual({ promptSuggestionsEnabled: true });
    activateSetting(app, "Guest links");
    expect(serverPatches(harness)).toContainEqual({ guestSharingEnabled: !DEFAULT_SERVER_SETTINGS.guestSharingEnabled });
  });

  test("Background compaction (LabsSettingsPanel BackgroundCompactionRow) is a server switch", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ backgroundCompactionEnabled: false }) });
    const app = openCategory(harness, "labs");
    activateSetting(app, "Background compaction");
    expect(serverPatches(harness)).toContainEqual({ backgroundCompactionEnabled: true });
  });

  test("Thread groups (LabsSettingsPanel ThreadGroupsRow) turns the machine's threadGroupsEnabled on through the scoped write path", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig({ threadGroupsEnabled: false }) });
    const app = openCategory(harness, "labs");
    expect(screenText(app)).toContain("Thread groups");
    activateSetting(app, "Thread groups");
    expect(serverPatches(harness)).toContainEqual({ threadGroupsEnabled: true });
  });

  test("live resolved keybindings render in the Keybindings category and reset overrides", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
    ]);
    const harness = createSettingsHarness({ serverConfig: serverConfig({}, custom) });
    const app = openCategory(harness, "keybindings");
    const screen = screenText(app);
    expect(screen).toContain("Settings / Keybindings");
    expect(screen).toContain("Ctrl+X");
    expect(screen).toContain("Command Palette");
    expect(screen).toContain("[Reset]");

    clickText(app, "[Reset]");
    expect(harness.calls).toContainEqual([
      "keybindings.save",
      {
        key: "mod+k",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
    ]);

    expect(app.focused()).toBe("t3-settings-keybindings-list/content");
    app.press("enter");
    expect(screenText(app)).toContain("Edit keybinding");
  });

  test("default keybinding rows open the editor and save a replacement shortcut", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const app = openCategory(harness, "keybindings");
    expect(screenText(app)).toContain("[Rebind]");
    app.press("/");
    app.type("commandPalette.toggle");
    app.press("enter");
    app.press("enter");
    expect(screenText(app)).toContain("Edit keybinding");
    clickText(app, "[Press shortcut]");
    app.press("ctrl+alt+j");
    clickText(app, "[Save]");
    const call = harness.calls.find(([name]) => name === "keybindings.save");
    expect(call).toBeDefined();
    expect(call?.[1]).toMatchObject({
      key: "mod+alt+j",
      command: "commandPalette.toggle",
      when: "!terminalFocus",
      replace: { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
    });
  });

  test("TUI-local and server shortcut rows are listed in one scrollable table", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    const app = openCategory(harness, "keybindings");
    const screen = screenText(app);
    expect(screen).toContain("Ctrl+K");
    expect(screen).toContain("Command Palette");
    const rows = debugSettingsUiState(harness.actions).categoryRows;
    expect(rows.some((row) => row.keybinding?.command === "thread.stop")).toBe(true);
    expect(rows.some((row) => row.keybinding?.command === "tui.settings.toggle")).toBe(true);
    // Far past the end of the table: its last row, the TUI-only Workflows view, shows however many commands precede it.
    for (let count = 0; count < 400; count++) app.wheel(80, 15, "down");
    expect(screenText(app)).toContain("tui.view.workflows");
    // No invented footer: the scrollbar alone marks position.
    expect(screenText(app)).not.toMatch(/\b(\d+)\/\1\b/);
  });
});

describe("settings overlay structure v3", () => {
  test("shows every grouped sidebar category in desktop order", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const lines = app.screen();
    const labels = [
      "General",
      "Appearance",
      "Chat",
      "Diffs & pull requests",
      "Keybindings",
      "Providers",
      "Threads",
      "Projects",
      "Source control & issues",
      "Worktrees",
      "Environments",
      "Maintenance",
      "Labs",
      "About",
      "Archive",
      "TUI",
    ];
    const navLine = (label: string) => lines.findIndex((line) => new RegExp(`\\s${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s{2,}`).test(line.slice(0, 40) + "  "));
    const positions = labels.map(navLine);
    for (const [index, label] of labels.entries()) {
      expect(positions[index], `${label} is visible in the settings sidebar`).toBeGreaterThanOrEqual(0);
    }
    for (let index = 1; index < positions.length; index++) {
      expect(positions[index]).toBeGreaterThan(positions[index - 1] ?? -1);
    }
    const screen = lines.join("\n");
    for (const heading of ["Agents", "Code", "Connections"]) expect(screen).toContain(heading);
    for (const hidden of ["Preferences", "Workspace", "System"]) expect(screen).not.toMatch(new RegExp(`│ ${hidden}\\s+│`));
    expect(screen).not.toContain("↑↓ categories");
    expect(screen).not.toContain("Scope:");
    expect(app.focused()).toBe("t3-settings-tabs/list");
  });

  test("remains a floating opaque overlay over the sidebar, thread, and header", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const lines = app.screen();
    const screen = lines.join("\n");
    expect(screen).toContain("T3 Code");
    expect(screen).toContain("Projects & Threads");
    expect(screen).toContain("Implement TUI shell");
    expect(screen).toContain("Ask anything");

    const topIndex = lines.findIndex((line) => line.includes("╭ Settings"));
    expect(topIndex).toBeGreaterThan(0);
    const top = lines[topIndex] ?? "";
    const left = top.indexOf("╭");
    const right = top.indexOf("╮", left);
    const bottomIndex = lines.findIndex((line, index) => index > topIndex && line.slice(left, right + 1).includes("╰"));
    expect(right).toBeGreaterThan(left);
    expect(bottomIndex).toBeGreaterThan(topIndex);

    const interior = lines
      .slice(topIndex + 1, bottomIndex)
      .map((line) => line.slice(left + 2, Math.max(left + 2, right - 1)))
      .join("\n");
    expect(interior).toContain("Settings / General");
    expect(interior).toContain("In-app notifications");
    for (const underlying of ["Projects & Threads", "Implement TUI shell", "❯ Ask T3 Code anything"]) {
      expect(interior).not.toContain(underlying);
    }
  });
});
