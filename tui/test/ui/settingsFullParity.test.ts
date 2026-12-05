import { describe, expect, test } from "bun:test";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function openTab(index: number) {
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
  harness.actions.upsertKeybinding = (rule) => {
    harness.calls.push(["upsertKeybinding", rule]);
  };
  const app = createUiTestApp(harness, { columns: 110, rows: 34 });
  for (let count = 0; count < index; count++) app.press("right");
  return { harness, app };
}

describe("settings full parity", () => {
  test("display exposes theme polarity, transcript, diff, composer, and unpin confirmation controls", () => {
    const { app } = openTab(2);
    const screen = screenText(app);
    for (const expected of ["Theme Polarity: system", "Sidebar Mode:", "Working Shelf:", "Tool Call Visibility:", "Timestamp Format:", "Word Wrap:", "Send Shortcut:", "Follow-Up Behavior:", "Show Skills in / Menu:", "Confirm Thread Delete:", "Confirm Thread Archive:", "Confirm Thread Unpin:"]) {
      expect(screen).toContain(expected);
    }
  });

  test("theme polarity cycles through client settings persistence", () => {
    const { harness, app } = openTab(2);
    const target = app.find("Theme Polarity: system");
    expect(target).not.toBeNull();
    app.click(target!.x, target!.y);
    expect(harness.calls).toContainEqual(["updateClientSettings", { theme: "light" }]);
  });

  test("connections expose session storage, snooze presets, environment overview, and server toggles", () => {
    const { app } = openTab(0);
    const screen = screenText(app);
    for (const expected of ["Session storage: ~/.t3/tui/local-session.json", "Snooze presets:", "Reconnect now", "Enable Agent Browser Access", "Enable Preview Tunnel", "Keep Awake While Agents Work", "Workflows Enabled"]) {
      expect(screen).toContain(expected);
    }
  });

  test("keybinding rebind capture saves Ctrl+Alt+J with replace semantics and Escape cancels", () => {
    const { harness, app } = openTab(3);
    app.press("tab");
    app.press("enter");
    expect(screenText(app)).toContain("Press new shortcut");
    app.press("ctrl+alt+j");
    expect(harness.calls.find(([name]) => name === "upsertKeybinding")?.[1]).toMatchObject({ key: "ctrl+alt+j", replace: { key: "mod+k", command: "commandPalette.toggle" } });
    app.press("enter");
    app.press("escape");
    expect(screenText(app)).not.toContain("Press new shortcut");
  });

  test("diagnostics report live connection, FFI backend, terminal polarity, and isolated storage paths", () => {
    const { app } = openTab(5);
    const screen = screenText(app);
    for (const expected of ["Server version:", "Connection phase: connected", "FFI rune-highlights:", "libghostty-vt:", "Terminal polarity:", "~/.t3/tui/local-session.json", "~/.t3/tui/cache"]) {
      expect(screen).toContain(expected);
    }
  });
});
