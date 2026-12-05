import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import type { TuiAppState } from "../../src/ui/index.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function clientSettings(patch: Partial<ClientSettings> = {}): ClientSettings {
  return { ...DEFAULT_CLIENT_SETTINGS, ...patch };
}

function serverConfig(settingsPatch: Record<string, unknown> = {}): ServerConfig {
  return {
    environment: {
      label: "test-env",
      serverVersion: "3.0.0",
      capabilities: {},
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings: [],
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
  harness.actions.updateServerSettings = (patch) => {
    harness.calls.push(["updateServerSettings", patch]);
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
  harness.actions.upsertKeybinding = (rule) => {
    harness.calls.push(["upsertKeybinding", rule]);
  };
  harness.actions.removeKeybinding = (command) => {
    harness.calls.push(["removeKeybinding", command]);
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

function openDisplay(harness: UiHarness) {
  const app = createUiTestApp(harness, { columns: 110, rows: 34 });
  app.press("right");
  app.press("right");
  return app;
}

function clickText(app: ReturnType<typeof createUiTestApp>, label: string): void {
  const position = app.find(label);
  if (!position) throw new Error(`label not visible: ${label}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

function clientPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) =>
    call[0] === "updateClientSettings" ? [call[1] as Record<string, unknown>] : [],
  );
}

describe("editable client settings parity v3", () => {
  test("diff layout invokes both the layout action and the persisted client patch", () => {
    const harness = createSettingsHarness();
    const app = openDisplay(harness);
    clickText(app, "Split diff");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.calls).toContainEqual(["updateClientSettings", { diffLayout: "split" }]);
    clickText(app, "Unified diff");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "unified"]);
    expect(harness.calls).toContainEqual(["updateClientSettings", { diffLayout: "stacked" }]);
  });

  test("display preference rows write exact ClientSettings patch keys", () => {
    const harness = createSettingsHarness();
    const app = openDisplay(harness);
    const expectations = [
      ["Sidebar Mode: Inbox", { boringSidebarEnabled: true }],
      ["Working Shelf: On", { sidebarWorkingShelfEnabled: false }],
      ["Diff Ignore Whitespace: On", { diffIgnoreWhitespace: false }],
      ["Tool Call Visibility: showAll", { toolCallVisibility: "hideSuccessful" }],
      ["Timestamp Format: locale", { timestampFormat: "12-hour" }],
      ["Word Wrap: On", { wordWrap: false }],
    ] as const;
    for (const [label, patch] of expectations) clickText(app, label);
    for (const [, patch] of expectations) expect(clientPatches(harness)).toContainEqual(patch);
  });

  test("chat and composer preference rows write exact ClientSettings patch keys", () => {
    const harness = createSettingsHarness();
    const app = openDisplay(harness);
    const expectations = [
      ["Send Shortcut: enter", { sendShortcut: "mod-enter-multiline" }],
      ["Follow-Up Behavior: steer", { followUpBehavior: "queue" }],
      ["Show Skills in / Menu: On", { showSkillsInSlashMenu: false }],
      ["Confirm Thread Delete: On", { confirmThreadDelete: false }],
      ["Confirm Thread Archive: Off", { confirmThreadArchive: true }],
    ] as const;
    for (const [label, patch] of expectations) clickText(app, label);
    for (const [, patch] of expectations) expect(clientPatches(harness)).toContainEqual(patch);
  });

  test("boolean rows are live-editable in both directions", () => {
    const harness = createSettingsHarness();
    const app = openDisplay(harness);
    clickText(app, "Sidebar Mode: Inbox");
    expect(clientPatches(harness)).toContainEqual({ boringSidebarEnabled: true });
    expect(screenText(app)).toContain("Sidebar Mode: Projects (Boring)");
    clickText(app, "Sidebar Mode: Projects (Boring)");
    expect(clientPatches(harness)).toContainEqual({ boringSidebarEnabled: false });
  });

  test("sidebar width and terminal drawer controls remain intact", () => {
    const harness = createSettingsHarness();
    harness.actions.resizeSidebar = (columns) => {
      harness.calls.push(["resizeSidebar", columns]);
      harness.state = { ...harness.state, sidebarWidth: columns };
    };
    harness.actions.toggleTerminalDrawer = () => {
      harness.calls.push(["toggleTerminalDrawer"]);
      harness.state = { ...harness.state, terminalDrawerVisible: harness.state.terminalDrawerVisible !== true };
    };
    const app = openDisplay(harness);
    clickText(app, "- Sidebar width");
    expect(harness.calls).toContainEqual(["resizeSidebar", 27]);
    clickText(app, "Show terminal drawer");
    expect(harness.calls).toContainEqual(["toggleTerminalDrawer"]);
  });
});

describe("live server settings and keybindings parity v3", () => {
  test("server settings rows call updateServerSettings with exact patches", () => {
    const harness = createSettingsHarness({
      serverConfig: serverConfig({
        enableAgentBrowserAccess: true,
        enablePreviewTunnel: false,
      }),
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    expect(screenText(app)).toContain("Enable Agent Browser Access: On");
    clickText(app, "Enable Agent Browser Access: On");
    expect(harness.calls).toContainEqual(["updateServerSettings", { enableAgentBrowserAccess: false }]);
    expect(screenText(app)).toContain("Enable Agent Browser Access: Off");
    clickText(app, "Enable Preview Tunnel: Off");
    expect(harness.calls).toContainEqual(["updateServerSettings", { enablePreviewTunnel: true }]);
  });

  test("synchronous server mutation failures surface inline without destroying the overlay", () => {
    const harness = createSettingsHarness({ serverConfig: serverConfig() });
    harness.actions.updateServerSettings = () => {
      throw new Error("managed by organizational policy");
    };
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    clickText(app, "Enable Agent Browser Access");
    expect(screenText(app)).toContain("Server settings update failed: managed by organizational policy");
    expect(screenText(app)).toContain("Projects & Threads");
  });

  test("live resolved keybindings render in the Keybindings tab and reset overrides", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" },
    ]);
    const harness = createSettingsHarness({ resolvedKeybindings: custom });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    for (let index = 0; index < 3; index++) app.press("right");
    const screen = screenText(app);
    expect(screen).toContain("live server keybindings");
    expect(screen).toContain("Ctrl+X");
    expect(screen).toContain("Command palette");
    expect(screen).toContain("custom override");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-keybindings-list/content");
    app.press("enter");
    app.press("ctrl+alt+j");
    const call = harness.calls.find(([name]) => name === "upsertKeybinding");
    expect(call?.[1]).toMatchObject({ key: "ctrl+alt+j", command: "commandPalette.toggle" });
  });

  test("default keybinding rows enter capture and save a replacement shortcut", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    for (let index = 0; index < 3; index++) app.press("right");
    expect(screenText(app)).toContain("[Rebind · Enter]");
    app.press("tab");
    app.press("enter");
    expect(screenText(app)).toContain("Press new shortcut");
    app.press("ctrl+alt+j");
    const call = harness.calls.find(([name]) => name === "upsertKeybinding");
    expect(call).toBeDefined();
    expect(call?.[1]).toMatchObject({
      key: "ctrl+alt+j",
      command: "commandPalette.toggle",
      when: "!terminalFocus",
      replace: { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
    });
  });

  test("legacy informational shortcut rows stay visible behind the live table", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    for (let index = 0; index < 3; index++) app.press("right");
    const screen = screenText(app);
    expect(screen).toContain("Ctrl+J");
    expect(screen).toContain("Stop active run");
    expect(screen).toContain("Copy selected tool block");
    expect(screen).toContain("Command palette");
  });
});

describe("settings overlay structure v3", () => {
  test("preserves all six tab labels in order", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const tabsLine = app.screen().find((line) => line.includes("Connection") && line.includes("Diagnostics")) ?? "";
    expect(tabsLine.indexOf("Connection")).toBeLessThan(tabsLine.indexOf("Models"));
    expect(tabsLine.indexOf("Models")).toBeLessThan(tabsLine.indexOf("Display"));
    expect(tabsLine.indexOf("Display")).toBeLessThan(tabsLine.indexOf("Keybindings"));
    expect(tabsLine.indexOf("Keybindings")).toBeLessThan(tabsLine.indexOf("Projects"));
    expect(tabsLine.indexOf("Projects")).toBeLessThan(tabsLine.indexOf("Diagnostics"));
  });

  test("remains a floating opaque overlay over the sidebar, thread, and header", () => {
    const harness = createSettingsHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const lines = app.screen();
    const screen = lines.join("\n");
    expect(screen).toContain("◆ t3.tui");
    expect(screen).toContain("Projects & Threads");
    expect(screen).toContain("Implement TUI shell");
    expect(screen).toContain("❯ Ask T3 Code anything");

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
    expect(interior).toContain("Connection");
    expect(interior).toContain("Status: connected");
    for (const underlying of ["Projects & Threads", "Implement TUI shell", "❯ Ask T3 Code anything"]) {
      expect(interior).not.toContain(underlying);
    }
  });
});
