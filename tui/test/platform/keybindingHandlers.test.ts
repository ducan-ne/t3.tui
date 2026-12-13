import { describe, expect, test } from "bun:test";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import { invokeTuiKeybindingCommand } from "../../src/platform/keybindings.ts";
import { createHarness, createUiTestApp, screenText } from "../ui/testUtils.ts";

describe("dispatch handlers", () => {
  test("usage.open opens the usage page and closes it when it is already open", () => {
    const harness = createHarness();
    const views: string[] = [];
    harness.actions.setActiveView = (view) => {
      views.push(view);
    };
    expect(invokeTuiKeybindingCommand("usage.open", harness.state, harness.actions)).toBe(true);
    expect(invokeTuiKeybindingCommand("usage.open", { ...harness.state, activeView: "usage" }, harness.actions)).toBe(true);
    expect(views).toEqual(["usage", "threads"]);
  });

  test("usage.period.* sets the window, except on the limits metric, which has none (as on web)", () => {
    const harness = createHarness({ activeView: "usage" });
    const ranges: string[] = [];
    harness.actions.setUsageRange = (range) => {
      ranges.push(range);
    };
    const run = (command: Parameters<typeof invokeTuiKeybindingCommand>[0]) => invokeTuiKeybindingCommand(command, harness.state, harness.actions);
    expect(run("usage.period.day")).toBe(true);
    expect(run("usage.period.week")).toBe(true);
    expect(run("usage.period.month")).toBe(true);
    expect(run("usage.period.quarter")).toBe(true);
    expect(ranges).toEqual(["1d", "7d", "30d", "90d"]);
    expect(run("usage.limits")).toBe(true);
    expect(run("usage.period.day")).toBe(false);
    expect(run("usage.tokens")).toBe(true);
    expect(run("usage.period.day")).toBe(true);
    expect(ranges).toEqual(["1d", "7d", "30d", "90d", "1d"]);
  });

  test("thread, panel, editor, theme and script commands dispatch to their TUI actions", () => {
    const harness = createHarness();
    const calls: unknown[][] = [];
    harness.actions.regenerateThreadTitle = (threadId) => calls.push(["regenerateThreadTitle", threadId]);
    harness.actions.toggleThreadDetails = () => calls.push(["toggleThreadDetails"]);
    harness.actions.openEditor = () => calls.push(["openEditor"]);
    harness.actions.openSettingsCategory = (category) => calls.push(["openSettingsCategory", category]);
    harness.actions.runProjectScript = (scriptId) => calls.push(["runProjectScript", scriptId]);
    const run = (command: string) => invokeTuiKeybindingCommand(command as never, harness.state, harness.actions);
    expect(run("thread.regenerateTitle")).toBe(true);
    expect(run("threadPanel.toggle")).toBe(true);
    expect(run("editor.openFavorite")).toBe(true);
    expect(run("theme.select")).toBe(true);
    expect(run("script.build-all.run")).toBe(true);
    expect(calls).toEqual([
      ["regenerateThreadTitle", harness.state.activeThreadId],
      ["toggleThreadDetails"],
      ["openEditor"],
      ["openSettingsCategory", "tui"],
      ["runProjectScript", "build-all"],
    ]);
  });

  test("a command with no handler returns false", () => {
    const harness = createHarness();
    for (const command of ["preview.toggle", "composer.dictation", "navigation.back", "filePicker.toggle"]) {
      expect(invokeTuiKeybindingCommand(command as never, harness.state, harness.actions)).toBe(false);
    }
  });
});

describe("chat.find follows the keymap", () => {
  test("Ctrl+F opens find by default; a server rebinding moves it", () => {
    const byDefault = createUiTestApp(createHarness(), { columns: 100, rows: 30 });
    byDefault.press("ctrl+f");
    expect(screenText(byDefault)).toContain("Find in thread");

    const rebound = createHarness({
      resolvedKeybindings: T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ key: "alt+g", command: "chat.find" }]),
    });
    const app = createUiTestApp(rebound, { columns: 100, rows: 30 });
    app.press("ctrl+f");
    expect(screenText(app)).not.toContain("Find in thread");
    app.press("alt+g");
    expect(screenText(app)).toContain("Find in thread");
  });
});

describe("the thread panel chord", () => {
  test("Ctrl+I still toggles thread details through threadPanel.toggle", () => {
    const harness = createHarness();
    const calls: string[] = [];
    harness.actions.toggleThreadDetails = () => calls.push("toggle");
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    app.press("ctrl+i");
    app.press("alt+i");
    expect(calls).toEqual(["toggle", "toggle"]);
  });
});
