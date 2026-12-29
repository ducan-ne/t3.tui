import { describe, expect, test } from "bun:test";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import { createKeybindingAwareGlobalHandler, invokeTuiKeybindingCommand } from "../../src/platform/keybindings.ts";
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

describe("thread.stop on Escape (web's default binding)", () => {
  const running = (patch: Partial<ReturnType<typeof createHarness>["state"]> = {}) => {
    const harness = createHarness({ activeRunActive: true, canStopRun: true, composerDraft: "", ...patch });
    const stops: string[] = [];
    harness.actions.stopActiveRun = () => stops.push("stop");
    const app = createUiTestApp(harness, { columns: 100, rows: 30, shortcuts: true });
    return { harness, app, stops };
  };

  test("stops the running turn from the empty composer, and never while there is a draft, a modal or no run", () => {
    const empty = running();
    empty.app.press("escape");
    expect(empty.stops).toEqual(["stop"]);

    const drafted = running({ composerDraft: "half a thought" });
    drafted.app.press("escape");
    expect(drafted.stops).toEqual([]);

    const modal = running({ modal: { kind: "command-palette" } });
    modal.app.press("escape");
    expect(modal.stops).toEqual([]);

    const idle = running({ activeRunActive: false, canStopRun: false });
    idle.app.press("escape");
    expect(idle.stops).toEqual([]);
  });

  test("a held Escape stops once", () => {
    const held = running();
    // Kitty's protocol: the press, then an auto-repeat.
    held.app.input("\x1b[27u");
    held.app.input("\x1b[27;1:2u");
    expect(held.stops).toEqual(["stop"]);
  });

  test("closes an open composer menu or thread find before it stops anything", () => {
    const menu = running();
    menu.app.type("/");
    menu.harness.state = { ...menu.harness.state, composerDraft: "/" };
    menu.app.press("escape");
    expect(menu.stops).toEqual([]);

    const find = running();
    find.app.press("ctrl+f");
    expect(screenText(find.app)).toContain("Find in thread");
    find.app.press("escape");
    expect(find.stops).toEqual([]);
    expect(screenText(find.app)).not.toContain("Find in thread");
    find.app.press("escape");
    expect(find.stops).toEqual(["stop"]);
  });
});

describe("thread.next and thread.previous on Ctrl+Tab (web's desktop bindings)", () => {
  test("Ctrl+Tab and Ctrl+Shift+Tab step through the sidebar's threads", () => {
    const harness = createHarness();
    const app = createUiTestApp(harness, { columns: 100, rows: 30, shortcuts: true });
    app.press("ctrl+tab");
    app.press("ctrl+shift+tab");
    expect(harness.calls.filter(([name]) => name === "selectThread")).toHaveLength(2);
  });
});

describe("thread.popout", () => {
  test("pops out the open thread, and never a draft", () => {
    const harness = createHarness({ activeThreadId: "t1" });
    const popped: string[] = [];
    harness.actions.popOutThread = (threadId) => popped.push(threadId);
    expect(invokeTuiKeybindingCommand("thread.popout", harness.state, harness.actions)).toBe(true);
    expect(invokeTuiKeybindingCommand("thread.popout", { ...harness.state, activeDraft: { draftId: "d" } as never }, harness.actions)).toBe(false);
    expect(popped).toEqual(["t1"]);
  });
});

describe("composer effort steps (web's ctrl+shift+, and ctrl+shift+.)", () => {
  test("Alt+< and Alt+> run them, as a legacy terminal and kitty's protocol report the keys", () => {
    const harness = createHarness();
    const app = createUiTestApp(harness, { columns: 100, rows: 30, shortcuts: true });
    const resolved = ["\x1b<", "\x1b>", "\x1b[44;4u", "\x1b[46;4u"];
    const efforts: string[] = [];
    harness.state = {
      ...harness.state,
      composerControls: { ...harness.state.composerControls, model: "m", provider: "p", effort: "medium" } as never,
      settings: {
        ...harness.state.settings,
        providerModels: [{ provider: "p", model: "m", label: "M", providerOptions: [{ id: "effort", label: "Effort", kind: "select", values: ["low", "medium", "high"] }] }] as never,
      },
    };
    harness.actions.setModelOption = undefined;
    harness.actions.setEffort = (effort) => efforts.push(effort);
    for (const data of resolved) app.input(data);
    expect(efforts).toEqual(["low", "high", "low", "high"]);
  });
});

describe("composer chords behind a dialog (web isComposerBehindModal)", () => {
  test("open the composer's controls from the chat, and do nothing while a dialog or settings covers it", () => {
    for (const [modal, expected] of [[{ kind: "none" }, ["mode", "branch", "diff"]], [{ kind: "connect" }, []], [{ kind: "settings" }, []]] as const) {
      const harness = createHarness({ modal });
      const opened: string[] = [];
      harness.actions.openPermissionsMenu = () => opened.push("mode");
      Object.assign(harness.actions, { branchToolbar: { open: (control: string) => opened.push(control) > 0, usePreviousWorktree: () => false, cycleHost: () => false } });
      const handler = createKeybindingAwareGlobalHandler(() => harness.state, () => harness.actions, { platform: "Linux x86_64" });
      harness.actions.toggleDiffDrawer = () => opened.push("diff");
      for (const name of ["a", "v"]) handler({ name: "char", text: name, base: name, event: "press", ctrl: false, alt: true, shift: false, alone: true });
      handler({ name: "char", text: "d", base: "d", event: "press", ctrl: true, alt: false, shift: false, alone: true });
      expect([modal.kind, opened]).toEqual([modal.kind, [...expected]]);
    }
  });
});
