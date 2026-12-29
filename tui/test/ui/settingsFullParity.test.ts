import { afterEach, describe, expect, test } from "bun:test";
import { resolveTuiConfigDir } from "../../src/platform/index.ts";
import { setActiveTerminalPolarity } from "../../src/platform/terminalTheme.ts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, type ClientSettings, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { clickText } from "./keybindingsPageHarness.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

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

afterEach(() => setActiveTerminalPolarity(null));

function openCategory(category: keyof typeof CATEGORY_INDEX) {
  const harness = createHarness({
    modal: { kind: "settings" },
    serverConfig: {
      environment: { label: "test-env", serverVersion: "3.0.0", capabilities: {} },
      settings: DEFAULT_SERVER_SETTINGS,
      keybindings: [],
      keybindingsConfigPath: "/home/test/.t3/keybindings.json",
      availableEditors: [],
      issues: [],
      providers: [],
    } as unknown as ServerConfig,
  });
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
  harness.actions.setTuiThemePolarity = (polarity) => {
    harness.calls.push(["setTuiThemePolarity", polarity]);
  };
  (harness.actions as { keybindings: unknown }).keybindings = {
    save: async (input: unknown) => {
      harness.calls.push(["keybindings.save", input]);
      return true;
    },
    remove: async () => undefined,
    openFile: async () => undefined,
    canWrite: () => true,
  };
  const app = createUiTestApp(harness, { columns: 110, rows: 34 });
  for (let count = 0; count < CATEGORY_INDEX[category]; count++) app.press("down");
  return { harness, app };
}

function scrollRowsToBottom(app: ReturnType<typeof createUiTestApp>): void {
  for (let count = 0; count < 24; count++) app.wheel(80, 15, "down");
}

describe("settings full parity", () => {
  test("appearance exposes the web Interface section and keeps TUI-only controls out", () => {
    const { app } = openCategory("appearance");
    expect(screenText(app)).toContain("Settings / Appearance");
    for (const expected of ["Interface", "Chat width", "Word wrap", "Render math"]) {
      expect(screenText(app)).toContain(expected);
    }
    scrollRowsToBottom(app);
    // Sidebar row layout is terminal-only, so it lives in TUI and never leaks into Appearance.
    for (const absent of ["Theme Polarity", "Icon Style", "Rich text composer", "Sidebar row layout", "Sidebar branch row"]) {
      expect(screenText(app)).not.toContain(absent);
    }
    const tui = openCategory("tui");
    for (const expected of ["Sidebar row layout", "Sidebar branch row"]) {
      expect(screenText(tui.app)).toContain(expected);
    }
  });

  test("chat exposes composer, follow-ups, activity, and screen reader controls", () => {
    const { app } = openCategory("chat");
    expect(screenText(app)).toContain("Settings / Chat");
    for (const expected of ["Composer", "Rich text composer", "Send shortcut", "Show skills in slash menu", "Follow-ups", "Follow-up behavior"]) {
      expect(screenText(app)).toContain(expected);
    }
    scrollRowsToBottom(app);
    for (const expected of ["Activity", "Tool calls in chat", "Screen reader", "Screen reader announcements", "Screen reader window title"]) {
      expect(screenText(app)).toContain(expected);
    }
  });

  test("theme polarity lives in the TUI category and cycles through the live TUI polarity action, not clientSettings.theme", () => {
    const { harness, app } = openCategory("tui");
    expect(screenText(app)).toContain("Settings / TUI");
    expect(screenText(app)).toContain("Interface");
    expect(screenText(app)).toContain("Icon Style");
    const target = app.find("‹ System ›");
    expect(target).not.toBeNull();
    app.click(target!.x + 3, target!.y);
    expect(harness.calls).toContainEqual(["setTuiThemePolarity", "light"]);
    expect(harness.calls.some(([name]) => name === "updateClientSettings")).toBe(false);
    expect(screenText(app)).toContain("‹ Light ›");
  });

  test("general exposes notifications, sidebar, confirmations, and display preferences with client patches", () => {
    const { harness, app } = openCategory("general");
    expect(screenText(app)).toContain("Settings / General");
    for (const expected of ["Notifications", "In-app notifications", "Thread notifications", "Sidebar", "Project grouping"]) {
      expect(screenText(app)).toContain(expected);
    }
    scrollRowsToBottom(app);
    for (const expected of ["Delete confirmation", "Terminal close confirmation", "Time format"]) {
      expect(screenText(app)).toContain(expected);
    }
    app.press("tab");
    app.press("down");
    app.press("down");
    app.press("enter");
    expect(harness.calls.find(([name]) => name === "updateClientSettings")?.[1]).toMatchObject({
      inAppNotificationsEnabled: expect.any(Boolean),
    });
  });

  test("environments expose connection status and the reconnect action", () => {
    const { harness, app } = openCategory("environments");
    expect(screenText(app)).toContain("Settings / Environments");
    for (const expected of ["Connection", "Status", "Server", "Environment", "Reconnect now", "Server version", "Capabilities"]) {
      expect(screenText(app)).toContain(expected);
    }
    expect(screenText(app)).not.toContain("Connection phase");
    app.press("tab");
    app.press("enter");
    expect(harness.calls).toContainEqual(["reconnect"]);
  });

  test("keybinding rebind capture saves Ctrl+Alt+J with replace semantics and Escape cancels", () => {
    const { harness, app } = openCategory("keybindings");
    expect(screenText(app)).toContain("Settings / Keybindings");
    // Settings search lands on the command's row whatever rows precede it in the category.
    app.press("/");
    app.type("commandPalette.toggle");
    app.press("enter");
    expect(app.focused()).toBe("t3-settings-keybindings-list/content");
    app.press("enter");
    expect(screenText(app)).toContain("Edit keybinding · Command Palette: Toggle");
    clickText(app, "[Press shortcut]");
    app.press("ctrl+alt+j");
    // Nothing is written until Save.
    expect(harness.calls.some(([name]) => name === "keybindings.save")).toBe(false);
    clickText(app, "[Save]");
    expect(harness.calls.find(([name]) => name === "keybindings.save")?.[1]).toMatchObject({
      key: "mod+alt+j",
      replace: { command: "commandPalette.toggle" },
    });

    const savedCount = harness.calls.filter(([name]) => name === "keybindings.save").length;
    app.press("enter");
    expect(screenText(app)).toContain("Edit keybinding");
    app.press("escape");
    expect(screenText(app)).not.toContain("Edit keybinding");
    expect(harness.calls.filter(([name]) => name === "keybindings.save")).toHaveLength(savedCount);
  });

  test("maintenance exposes only the background activity rows", () => {
    const { app } = openCategory("maintenance");
    expect(screenText(app)).toContain("Settings / Maintenance");
    for (const expected of ["Background activity", "Keep awake while agents work"]) {
      expect(screenText(app)).toContain(expected);
    }
    expect(screenText(app)).not.toContain("Usage History Retention Days");
  });

  test("TUI category reports runtime, native backends, kitty probe, and the resolved config paths", () => {
    const { app } = openCategory("tui");
    expect(screenText(app)).toContain("Settings / TUI");
    const top = screenText(app);
    for (const expected of ["Interface", "Theme Polarity", "Icon Style", "Runtime", "TUI version", "Native backends", "rune-highlights"]) {
      expect(top).toContain(expected);
    }
    scrollRowsToBottom(app);
    const bottom = screenText(app);
    const configDir = resolveTuiConfigDir(process.env);
    for (const expected of ["Storage", "Kitty graphics", "Config dir", configDir, "local-session.json", "Cache dir"]) {
      expect(bottom).toContain(expected);
    }
    expect(bottom).not.toContain("~/.t3/tui");
  });
});
