import { afterEach, describe, expect, test } from "bun:test";
import { resolveTuiConfigDir } from "../../src/platform/index.ts";
import { setActiveTerminalPolarity } from "../../src/platform/terminalTheme.ts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const CATEGORY_INDEX = {
  general: 0,
  appearance: 1,
  providers: 2,
  keybindings: 3,
  diffs: 4,
  worktrees: 5,
  "source-control": 6,
  threads: 7,
  projects: 8,
  environments: 9,
  labs: 10,
  diagnostics: 11,
  about: 12,
} as const;

afterEach(() => setActiveTerminalPolarity(null));

function openCategory(category: keyof typeof CATEGORY_INDEX) {
  const harness = createHarness({ modal: { kind: "settings" } });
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
  harness.actions.upsertKeybinding = (rule) => {
    harness.calls.push(["upsertKeybinding", rule]);
  };
  const app = createUiTestApp(harness, { columns: 110, rows: 34 });
  for (let count = 0; count < CATEGORY_INDEX[category]; count++) app.press("down");
  return { harness, app };
}

function scrollRowsToBottom(app: ReturnType<typeof createUiTestApp>): void {
  for (let count = 0; count < 24; count++) app.wheel(80, 15, "down");
}

describe("settings full parity", () => {
  test("appearance exposes theme polarity, chat width, wrapping, composer, and tool-call controls", () => {
    const { app } = openCategory("appearance");
    expect(screenText(app)).toContain("Settings / Appearance");
    for (const expected of ["Theme Polarity", "‹ System ›", "Chat Width", "Word Wrap", "Math Rendering", "Rich Text Composer"]) {
      expect(screenText(app)).toContain(expected);
    }
    scrollRowsToBottom(app);
    for (const expected of ["Send Shortcut", "Follow-Up Behavior", "Show Skills in / Menu", "Tool Call Visibility", "Screen Reader Announcements"]) {
      expect(screenText(app)).toContain(expected);
    }
    expect(screenText(app)).toContain("Settings / Appearance");
  });

  test("theme polarity cycles through the live TUI polarity action, not clientSettings.theme", () => {
    const { harness, app } = openCategory("appearance");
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
    for (const expected of ["Notifications", "In-app notifications", "Thread Notifications", "Sidebar", "Project grouping"]) {
      expect(screenText(app)).toContain(expected);
    }
    scrollRowsToBottom(app);
    for (const expected of ["Delete confirmation", "Terminal close confirmation", "Time format"]) {
      expect(screenText(app)).toContain(expected);
    }
    app.press("tab");
    app.press("enter");
    expect(harness.calls.find(([name]) => name === "updateClientSettings")?.[1]).toMatchObject({
      inAppNotificationsEnabled: expect.any(Boolean),
    });
  });

  test("environments expose connection status and the reconnect action", () => {
    const { harness, app } = openCategory("environments");
    expect(screenText(app)).toContain("Settings / Environments");
    for (const expected of ["Status", "Server", "Environment", "Reconnect now"]) {
      expect(screenText(app)).toContain(expected);
    }
    app.press("tab");
    app.press("enter");
    expect(harness.calls).toContainEqual(["reconnect"]);
  });

  test("keybinding rebind capture saves Ctrl+Alt+J with replace semantics and Escape cancels", () => {
    const { harness, app } = openCategory("keybindings");
    expect(screenText(app)).toContain("Settings / Keybindings");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-keybindings-list/content");
    app.press("enter");
    expect(screenText(app)).toContain("Press new shortcut");
    app.press("ctrl+alt+j");
    expect(harness.calls.find(([name]) => name === "upsertKeybinding")?.[1]).toMatchObject({
      key: "ctrl+alt+j",
      replace: { command: "commandPalette.toggle" },
    });

    const savedCount = harness.calls.filter(([name]) => name === "upsertKeybinding").length;
    app.press("enter");
    expect(screenText(app)).toContain("Press new shortcut");
    app.press("escape");
    expect(screenText(app)).not.toContain("Press new shortcut");
    expect(harness.calls.filter(([name]) => name === "upsertKeybinding")).toHaveLength(savedCount);
  });

  test("diagnostics report live connection, native backends, kitty probe, and the resolved config paths", () => {
    const { app } = openCategory("diagnostics");
    expect(screenText(app)).toContain("Settings / Diagnostics");
    const top = screenText(app);
    for (const expected of ["Server version", "Connection phase", "Projects / threads", "Native backends", "rune-highlights"]) {
      expect(top).toContain(expected);
    }
    scrollRowsToBottom(app);
    const bottom = screenText(app);
    const configDir = resolveTuiConfigDir(process.env);
    for (const expected of ["Kitty graphics", "Config dir", configDir, "local-session.json", "Cache dir"]) {
      expect(bottom).toContain(expected);
    }
    expect(bottom).not.toContain("~/.t3/tui");
  });
});
